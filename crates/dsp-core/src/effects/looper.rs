//! Two-track looper inspired by the Boss RC-500: record / play / overdub / undo-redo, reverse,
//! half-speed, and optional sync of track 2 to the length of track 1.
//!
//! Quality notes (vs. the first version):
//! * **True loop-point crossfade.** After a loop is closed the track keeps listening for a few
//!   milliseconds (the *post-roll*) and blends that audio into the loop head, so the wrap is
//!   continuous. The old code faded both ends to silence and dipped the loop every cycle.
//! * Half-speed overdub writes each cell once (it used to write twice and double the input).
//! * Overdub saturation uses the transparent `soft_clip` rather than `tanh`.
//! * Buffers are sized from the sample rate (30 s per track at any rate).
//! * Play / stop use a short gain ramp, so stopping a loop never clicks, and bypass fades the loop
//!   output rather than switching it.

use super::{Effect, ParamSpec};
use crate::dsp::math::{flush_denormal, hermite, soft_clip};
use crate::dsp::{BypassFader, Smoother};

const P_SYNC: u8 = 0;
const P_DUB_FB: u8 = 1;
const P_MIX: u8 = 2;
// Track params: 3 + track*3 + {0: level, 1: reverse, 2: half}

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::boolean("looperSync", P_SYNC, true).label("Sync"),
    ParamSpec::float("looperDubFeedback", P_DUB_FB, 0.3, 1.0, 0.95).ui("Dub Retention", "%", 0.01),
    ParamSpec::float("looperMix", P_MIX, 0.0, 1.5, 1.0).ui("Looper Mix", "%", 0.01),
    ParamSpec::float("looperTrack0Level", 3, 0.0, 1.5, 0.95).ui("Track 1 Level", "%", 0.01),
    ParamSpec::boolean("looperTrack0Rev", 4, false).label("Track 1 Reverse"),
    ParamSpec::boolean("looperTrack0Half", 5, false).label("Track 1 Half Speed"),
    ParamSpec::float("looperTrack1Level", 6, 0.0, 1.5, 0.95).ui("Track 2 Level", "%", 0.01),
    ParamSpec::boolean("looperTrack1Rev", 7, false).label("Track 2 Reverse"),
    ParamSpec::boolean("looperTrack1Half", 8, false).label("Track 2 Half Speed"),
];

const MAX_LOOP_SECONDS: f32 = 30.0;
const XFADE_MS: f32 = 4.0;
const PLAY_RAMP_MS: f32 = 5.0;

#[repr(u8)]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum TrackState {
    Empty = 0,
    Recording = 1,
    Playing = 2,
    Overdubbing = 3,
    Stopped = 4,
}

struct LoopTrack {
    buf: Box<[f32]>,
    undo_buf: Box<[f32]>,
    max_len: usize,
    xfade: usize,
    ramp_step: f32,
    state: TrackState,
    len: usize,
    undo_len: usize,
    has_undo: bool,
    pos: f64,
    level: Smoother,
    gain: f32,
    reverse: bool,
    half_speed: bool,
    rec_idx: usize,
    last_wi: usize,
    // Post-roll capture used for the loop-point crossfade.
    post_idx: usize,
    post_left: usize,
}

impl LoopTrack {
    fn new(sample_rate: f32) -> Self {
        let max_len = (MAX_LOOP_SECONDS * sample_rate) as usize;
        let xfade = ((XFADE_MS * 0.001 * sample_rate) as usize).max(8);
        let cap = max_len + xfade + 8;
        Self {
            buf: vec![0.0; cap].into_boxed_slice(),
            undo_buf: vec![0.0; cap].into_boxed_slice(),
            max_len,
            xfade,
            ramp_step: 1.0 / (PLAY_RAMP_MS * 0.001 * sample_rate).max(1.0),
            state: TrackState::Empty,
            len: 0,
            undo_len: 0,
            has_undo: false,
            pos: 0.0,
            level: Smoother::new(0.95, 10.0, sample_rate),
            gain: 0.0,
            reverse: false,
            half_speed: false,
            rec_idx: 0,
            last_wi: usize::MAX,
            post_idx: 0,
            post_left: 0,
        }
    }

    fn clear(&mut self) {
        let wipe = (self.len + self.xfade + 8).min(self.buf.len());
        self.buf[..wipe].fill(0.0);
        let wipe_u = (self.undo_len + self.xfade + 8).min(self.undo_buf.len());
        self.undo_buf[..wipe_u].fill(0.0);
        self.state = TrackState::Empty;
        self.len = 0;
        self.undo_len = 0;
        self.has_undo = false;
        self.pos = 0.0;
        self.rec_idx = 0;
        self.gain = 0.0;
        self.post_left = 0;
        self.last_wi = usize::MAX;
    }

    fn snapshot_for_undo(&mut self) {
        if self.len > 0 && self.len <= self.max_len {
            self.undo_buf[..self.len].copy_from_slice(&self.buf[..self.len]);
            self.undo_len = self.len;
            self.has_undo = true;
        }
    }

    fn undo_or_redo(&mut self) {
        if !self.has_undo || self.undo_len == 0 {
            return;
        }
        let swap_len = self.len.max(self.undo_len).min(self.max_len);
        for i in 0..swap_len {
            core::mem::swap(&mut self.buf[i], &mut self.undo_buf[i]);
        }
        core::mem::swap(&mut self.len, &mut self.undo_len);
        self.post_left = 0;
        if self.len == 0 {
            self.state = TrackState::Empty;
            self.pos = 0.0;
        } else if self.pos >= self.len as f64 {
            self.pos = 0.0;
        }
    }

    /// Close a recording of `raw_len` samples into a loop of `len` samples and start the
    /// crossfade bookkeeping. `buf[len..raw_len]` already holds audio recorded past the loop end.
    fn finalize_loop(&mut self, raw_len: usize, len: usize) {
        self.len = len;
        let xf = self.xfade;
        if len <= xf * 4 {
            self.post_left = 0;
            return;
        }
        if raw_len < len {
            // Sync padded the loop with silence: fade the recorded tail out and the head in.
            self.buf[raw_len..len].fill(0.0);
            for i in 0..xf.min(raw_len) {
                let t = i as f32 / xf as f32;
                self.buf[raw_len - 1 - i] *= t;
                self.buf[i] *= t;
            }
            self.post_left = 0;
        } else if len >= self.max_len {
            // No audio exists past the end of a full buffer; short fades only.
            for i in 0..xf {
                let t = i as f32 / xf as f32;
                self.buf[len - 1 - i] *= t;
                self.buf[i] *= t;
            }
            self.post_left = 0;
        } else {
            let have = (raw_len - len).min(xf);
            self.post_idx = len + have;
            self.post_left = xf - have;
            if self.post_left == 0 {
                self.blend_head();
            }
        }
    }

    /// Blend the post-roll (what followed the loop end) into the loop head.
    fn blend_head(&mut self) {
        let xf = self.xfade;
        let len = self.len;
        for i in 0..xf {
            let t = i as f32 / xf as f32;
            let post = self.buf[len + i];
            self.buf[i] = post * (1.0 - t) + self.buf[i] * t;
        }
    }

    #[inline(always)]
    fn read_interp(&self) -> f32 {
        let len = self.len;
        let i = self.pos as usize;
        let t = (self.pos - i as f64) as f32;
        if t == 0.0 {
            return self.buf[i % len];
        }
        hermite(
            self.buf[(i + len - 1) % len],
            self.buf[i % len],
            self.buf[(i + 1) % len],
            self.buf[(i + 2) % len],
            t,
        )
    }

    #[inline(always)]
    fn advance_playhead(&mut self) {
        if self.len == 0 {
            return;
        }
        let step = if self.half_speed { 0.5 } else { 1.0 };
        let lenf = self.len as f64;
        if self.reverse {
            self.pos -= step;
            if self.pos < 0.0 {
                self.pos += lenf;
            }
        } else {
            self.pos += step;
            if self.pos >= lenf {
                self.pos -= lenf;
            }
        }
    }

    #[inline(always)]
    fn tick(&mut self, x: f32, dub_fb: f32) -> f32 {
        if self.post_left > 0 {
            self.buf[self.post_idx] = flush_denormal(x);
            self.post_idx += 1;
            self.post_left -= 1;
            if self.post_left == 0 {
                self.blend_head();
            }
        }
        match self.state {
            TrackState::Empty => 0.0,
            TrackState::Recording => {
                if self.rec_idx < self.max_len {
                    self.buf[self.rec_idx] = flush_denormal(x);
                    self.rec_idx += 1;
                } else {
                    // Auto-close at capacity.
                    self.finalize_loop(self.max_len, self.max_len);
                    self.pos = 0.0;
                    self.gain = 1.0;
                    self.state = TrackState::Playing;
                }
                0.0
            }
            TrackState::Playing | TrackState::Overdubbing | TrackState::Stopped => {
                let target_on = self.state != TrackState::Stopped;
                if target_on {
                    self.gain = (self.gain + self.ramp_step).min(1.0);
                } else {
                    self.gain = (self.gain - self.ramp_step).max(0.0);
                }
                if self.len == 0 || (!target_on && self.gain == 0.0) {
                    return 0.0;
                }
                let s = self.read_interp();
                let out = s * self.level.next() * self.gain;
                if self.state == TrackState::Overdubbing {
                    // Write each cell once, even at half speed.
                    let wi = (self.pos as usize) % self.len;
                    if wi != self.last_wi {
                        self.buf[wi] = flush_denormal(soft_clip(self.buf[wi] * dub_fb + x));
                        self.last_wi = wi;
                    }
                }
                self.advance_playhead();
                out
            }
        }
    }
}

pub struct Looper {
    sample_rate: f32,
    tracks: [LoopTrack; 2],
    pub sync_tracks: bool,
    pub dub_feedback: f32,
    mix: Smoother,
    bypass: BypassFader,
}

impl Looper {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8_000.0);
        Self {
            sample_rate: sr,
            tracks: [LoopTrack::new(sr), LoopTrack::new(sr)],
            sync_tracks: true,
            dub_feedback: 0.95,
            mix: Smoother::new(1.0, 15.0, sr),
            bypass: BypassFader::new(sr, 8.0, 0),
        }
    }

    pub fn trigger_track(&mut self, idx: usize) {
        if idx >= 2 {
            return;
        }
        let master_len = if idx == 1 && self.sync_tracks { self.tracks[0].len } else { 0 };
        let master_pos = self.tracks[0].pos;
        let sync = self.sync_tracks;

        let t = &mut self.tracks[idx];
        match t.state {
            TrackState::Empty => {
                t.rec_idx = 0;
                t.pos = 0.0;
                t.state = TrackState::Recording;
            }
            TrackState::Recording => {
                let raw_len = t.rec_idx.max(64).min(t.max_len);
                if master_len > 64 && sync {
                    // Quantise track 2 to the nearest integer multiple (1x–4x) of track 1.
                    let mult = ((raw_len as f32) / (master_len as f32)).round().clamp(1.0, 4.0) as usize;
                    let synced_len = (master_len * mult).min(t.max_len);
                    t.finalize_loop(raw_len, synced_len);
                    t.pos = master_pos.rem_euclid(synced_len as f64);
                } else {
                    t.finalize_loop(raw_len, raw_len);
                    t.pos = 0.0;
                }
                t.gain = 1.0;
                t.state = TrackState::Playing;
            }
            TrackState::Playing => {
                t.snapshot_for_undo();
                t.last_wi = usize::MAX;
                t.state = TrackState::Overdubbing;
            }
            TrackState::Overdubbing => {
                t.state = TrackState::Playing;
            }
            TrackState::Stopped => {
                if t.len > 0 {
                    if idx == 1 && sync && master_len > 0 {
                        t.pos = master_pos.rem_euclid(t.len as f64);
                    }
                    t.state = TrackState::Playing;
                } else {
                    t.rec_idx = 0;
                    t.state = TrackState::Recording;
                }
            }
        }
    }

    pub fn stop_track(&mut self, idx: usize) {
        if idx >= 2 {
            return;
        }
        let t = &mut self.tracks[idx];
        match t.state {
            TrackState::Recording => {
                if t.rec_idx > 64 {
                    let raw = t.rec_idx.min(t.max_len);
                    t.finalize_loop(raw, raw);
                    t.pos = 0.0;
                    t.gain = 0.0;
                    t.state = TrackState::Stopped;
                } else {
                    t.clear();
                }
            }
            TrackState::Playing | TrackState::Overdubbing => {
                t.state = TrackState::Stopped;
            }
            _ => {}
        }
    }

    pub fn clear_track(&mut self, idx: usize) {
        if idx < 2 {
            self.tracks[idx].clear();
        }
    }

    pub fn undo_track(&mut self, idx: usize) {
        if idx < 2 {
            self.tracks[idx].undo_or_redo();
        }
    }

    pub fn set_track_level(&mut self, idx: usize, level: f32) {
        if idx < 2 {
            self.tracks[idx].level.set_target(level.clamp(0.0, 1.5));
        }
    }

    pub fn set_track_reverse(&mut self, idx: usize, rev: bool) {
        if idx < 2 {
            self.tracks[idx].reverse = rev;
        }
    }

    pub fn set_track_half_speed(&mut self, idx: usize, half: bool) {
        if idx < 2 {
            self.tracks[idx].half_speed = half;
        }
    }

    pub fn set_sync(&mut self, sync: bool) {
        self.sync_tracks = sync;
    }

    pub fn set_dub_feedback(&mut self, fb: f32) {
        self.dub_feedback = fb.clamp(0.3, 1.0);
    }

    pub fn set_mix(&mut self, mix: f32) {
        self.mix.set_target(mix.clamp(0.0, 1.5));
    }

    pub fn stop_all(&mut self) {
        self.stop_track(0);
        self.stop_track(1);
    }

    pub fn track_state(&self, idx: usize) -> u8 {
        if idx < 2 { self.tracks[idx].state as u8 } else { 0 }
    }

    pub fn track_progress(&self, idx: usize) -> f32 {
        if idx >= 2 {
            return 0.0;
        }
        let t = &self.tracks[idx];
        match t.state {
            TrackState::Recording => (t.rec_idx as f32) / (t.max_len as f32),
            TrackState::Playing | TrackState::Overdubbing | TrackState::Stopped => {
                if t.len > 0 {
                    ((t.pos / t.len as f64) as f32).clamp(0.0, 1.0)
                } else {
                    0.0
                }
            }
            TrackState::Empty => 0.0,
        }
    }

    pub fn track_len_sec(&self, idx: usize) -> f32 {
        if idx < 2 { (self.tracks[idx].len as f32) / self.sample_rate } else { 0.0 }
    }
}

impl Effect for Looper {
    fn process_block(&mut self, buf: &mut [f32]) {
        if self.bypass.is_idle() {
            return;
        }
        let fb = self.dub_feedback;
        for s in buf.iter_mut() {
            let lvl = self.bypass.next_level();
            let x = *s;
            let mut loop_sum = 0.0_f32;
            for t in self.tracks.iter_mut() {
                loop_sum += t.tick(x, fb);
            }
            *s = x + loop_sum * self.mix.next() * lvl;
        }
    }

    /// Clears both loops (the per-effect Clear button). Bypass state is untouched.
    fn reset(&mut self) {
        self.tracks[0].clear();
        self.tracks[1].clear();
    }

    fn set_bypassed(&mut self, bypassed: bool) {
        self.bypass.set_bypassed(bypassed);
    }

    fn is_bypassed(&self) -> bool {
        self.bypass.is_bypassed()
    }

    fn is_idle(&self) -> bool {
        self.bypass.is_idle()
    }

    fn set_param(&mut self, param: u8, value: f32) {
        if !value.is_finite() {
            return;
        }
        match param {
            P_SYNC => self.set_sync(value >= 0.5),
            P_DUB_FB => self.set_dub_feedback(value),
            P_MIX => self.set_mix(value),
            3..=8 => {
                let track = ((param - 3) / 3) as usize;
                match (param - 3) % 3 {
                    0 => self.set_track_level(track, value),
                    1 => self.set_track_reverse(track, value >= 0.5),
                    _ => self.set_track_half_speed(track, value >= 0.5),
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SR: f32 = 48_000.0;

    fn sine(n: usize, start: usize, freq: f32, amp: f32) -> Vec<f32> {
        (0..n).map(|i| amp * (((start + i) as f32) * core::f32::consts::TAU * freq / SR).sin()).collect()
    }

    fn run(l: &mut Looper, input: &[f32]) -> Vec<f32> {
        let mut out = input.to_vec();
        for c in out.chunks_mut(128) {
            l.process_block(c);
        }
        out
    }

    fn active_looper() -> Looper {
        let mut l = Looper::new(SR);
        l.set_bypassed(false);
        // let the bypass ramp finish
        run(&mut l, &vec![0.0; 1024]);
        l
    }

    #[test]
    fn state_machine_record_play_overdub_undo_clear() {
        let mut l = active_looper();
        assert_eq!(l.track_state(0), TrackState::Empty as u8);
        l.trigger_track(0);
        assert_eq!(l.track_state(0), TrackState::Recording as u8);
        run(&mut l, &sine(9_600, 0, 220.0, 0.4));
        l.trigger_track(0);
        assert_eq!(l.track_state(0), TrackState::Playing as u8);
        assert!((l.track_len_sec(0) - 0.2).abs() < 0.001);

        // Loop plays back on top of silence input.
        let out = run(&mut l, &vec![0.0; 9_600]);
        let e: f32 = out.iter().map(|v| v * v).sum();
        assert!(e > 100.0, "loop energy {e}");

        l.trigger_track(0);
        assert_eq!(l.track_state(0), TrackState::Overdubbing as u8);
        run(&mut l, &sine(9_600, 0, 330.0, 0.2));
        l.trigger_track(0);
        assert_eq!(l.track_state(0), TrackState::Playing as u8);

        let before_undo: f32 = run(&mut l, &vec![0.0; 9_600]).iter().map(|v| v * v).sum();
        l.undo_track(0);
        let after_undo: f32 = run(&mut l, &vec![0.0; 9_600]).iter().map(|v| v * v).sum();
        assert!(after_undo < before_undo, "undo should remove the overdub ({after_undo} vs {before_undo})");

        l.stop_track(0);
        assert_eq!(l.track_state(0), TrackState::Stopped as u8);
        run(&mut l, &vec![0.0; 1024]);
        let silent = run(&mut l, &vec![0.0; 1024]);
        assert!(silent.iter().all(|v| v.abs() < 1e-6));

        l.clear_track(0);
        assert_eq!(l.track_state(0), TrackState::Empty as u8);
        assert_eq!(l.track_len_sec(0), 0.0);
    }

    #[test]
    fn loop_wrap_is_continuous_after_postroll_blend() {
        let mut l = active_looper();
        l.trigger_track(0);
        // 223 Hz does not divide the loop length, so a raw wrap would be a jump.
        run(&mut l, &sine(10_000, 0, 223.0, 0.5));
        l.trigger_track(0);
        // The player keeps playing through the loop point; the post-roll captures that.
        run(&mut l, &sine(2_000, 10_000, 223.0, 0.5));
        let t = &l.tracks[0];
        let jump = (t.buf[0] - t.buf[t.len - 1]).abs();
        let natural = 0.5 * core::f32::consts::TAU * 223.0 / SR;
        assert!(jump < natural * 2.0, "wrap jump {jump} vs natural step {natural}");
        // The body of the loop is untouched.
        let expect = 0.5 * ((t.xfade * 3) as f32 * core::f32::consts::TAU * 223.0 / SR).sin();
        assert!((t.buf[t.xfade * 3] - expect).abs() < 1e-4);
    }

    #[test]
    fn half_speed_overdub_does_not_double_input() {
        let mut l = active_looper();
        l.trigger_track(0);
        run(&mut l, &vec![0.0; 4_800]);
        l.trigger_track(0); // loop of silence
        run(&mut l, &vec![0.0; 1_024]); // let the post-roll finish
        l.set_track_half_speed(0, true);
        l.set_dub_feedback(1.0);
        l.trigger_track(0); // overdub
        run(&mut l, &vec![0.1; 4_800]);
        l.trigger_track(0);
        let t = &l.tracks[0];
        let max = t.buf[..t.len].iter().fold(0.0_f32, |m, v| m.max(v.abs()));
        assert!(max < 0.11, "single write expected, got {max}");
    }

    #[test]
    fn sync_quantises_track_two_to_track_one() {
        let mut l = active_looper();
        l.trigger_track(0);
        run(&mut l, &sine(12_000, 0, 200.0, 0.3));
        l.trigger_track(0);
        l.trigger_track(1);
        run(&mut l, &sine(25_000, 0, 200.0, 0.3));
        l.trigger_track(1);
        assert!((l.track_len_sec(1) / l.track_len_sec(0) - 2.0).abs() < 0.01);
    }

    #[test]
    fn bypass_fades_and_freezes_then_goes_idle() {
        let mut l = active_looper();
        l.trigger_track(0);
        run(&mut l, &sine(4_800, 0, 220.0, 0.4));
        l.trigger_track(0);
        l.set_bypassed(true);
        run(&mut l, &vec![0.0; 2048]);
        assert!(l.is_idle());
        l.set_bypassed(false);
        assert!(!l.is_idle());
    }

    #[test]
    fn buffers_scale_with_sample_rate() {
        let l = Looper::new(96_000.0);
        assert!(l.tracks[0].max_len >= 96_000 * 29);
    }
}
