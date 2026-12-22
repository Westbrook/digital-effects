//! Multi-Track Looper inspired by Boss RC-500 / Sheeran Looper +.
//! 2 synced or free-running tracks with Rec/Play/Overdub, Undo/Redo, Reverse, Half-Speed (0.5x),
//! and click-free loop boundary crossfading. Heap-allocated once in `new()`.

use crate::conditioning::flush_denormal;

const MAX_LOOP_SAMPLES: usize = 48_000 * 30; // 30s per track @ 48 kHz
const XFADE_SAMPLES: usize = 64;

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
    state: TrackState,
    len: usize,
    undo_len: usize,
    has_undo: bool,
    pos: f32,
    level: f32,
    reverse: bool,
    half_speed: bool,
    rec_idx: usize,
}

impl LoopTrack {
    fn new() -> Self {
        Self {
            buf: vec![0.0; MAX_LOOP_SAMPLES].into_boxed_slice(),
            undo_buf: vec![0.0; MAX_LOOP_SAMPLES].into_boxed_slice(),
            state: TrackState::Empty,
            len: 0,
            undo_len: 0,
            has_undo: false,
            pos: 0.0,
            level: 0.95,
            reverse: false,
            half_speed: false,
            rec_idx: 0,
        }
    }

    fn clear(&mut self) {
        if self.len > 0 {
            self.buf[..self.len].fill(0.0);
        }
        self.state = TrackState::Empty;
        self.len = 0;
        self.undo_len = 0;
        self.has_undo = false;
        self.pos = 0.0;
        self.rec_idx = 0;
    }

    fn snapshot_for_undo(&mut self) {
        if self.len > 0 && self.len <= MAX_LOOP_SAMPLES {
            self.undo_buf[..self.len].copy_from_slice(&self.buf[..self.len]);
            self.undo_len = self.len;
            self.has_undo = true;
        }
    }

    fn undo_or_redo(&mut self) {
        if !self.has_undo || self.undo_len == 0 {
            return;
        }
        let swap_len = self.len.max(self.undo_len).min(MAX_LOOP_SAMPLES);
        for i in 0..swap_len {
            let tmp = self.buf[i];
            self.buf[i] = self.undo_buf[i];
            self.undo_buf[i] = tmp;
        }
        core::mem::swap(&mut self.len, &mut self.undo_len);
        if self.len == 0 {
            self.state = TrackState::Empty;
            self.pos = 0.0;
        } else if self.pos >= self.len as f32 {
            self.pos = 0.0;
        }
    }

    #[inline(always)]
    fn apply_boundary_xfade(&mut self) {
        if self.len <= XFADE_SAMPLES * 2 {
            return;
        }
        for i in 0..XFADE_SAMPLES {
            let t = (i as f32) / (XFADE_SAMPLES as f32);
            self.buf[i] *= t;
            let tail_idx = self.len - 1 - i;
            self.buf[tail_idx] *= t;
        }
    }

    #[inline(always)]
    fn read_interp(&self) -> f32 {
        if self.len == 0 {
            return 0.0;
        }
        let p = self.pos.rem_euclid(self.len as f32);
        let i0 = (p as usize) % self.len;
        let i1 = (i0 + 1) % self.len;
        let frac = p - (i0 as f32);
        self.buf[i0] + (self.buf[i1] - self.buf[i0]) * frac
    }

    #[inline(always)]
    fn advance_playhead(&mut self) {
        if self.len == 0 {
            return;
        }
        let step = if self.half_speed { 0.5 } else { 1.0 };
        if self.reverse {
            self.pos -= step;
            if self.pos < 0.0 {
                self.pos += self.len as f32;
            }
        } else {
            self.pos += step;
            if self.pos >= self.len as f32 {
                self.pos -= self.len as f32;
            }
        }
    }
}

pub struct Looper {
    sample_rate: f32,
    tracks: [LoopTrack; 2],
    pub sync_tracks: bool,
    pub dub_feedback: f32,
    pub mix: f32,
    pub bypassed: bool,
}

impl Looper {
    pub fn new(sample_rate: f32) -> Self {
        Self {
            sample_rate: sample_rate.max(8000.0),
            tracks: [LoopTrack::new(), LoopTrack::new()],
            sync_tracks: true,
            dub_feedback: 0.95,
            mix: 1.0,
            bypassed: true,
        }
    }

    pub fn trigger_track(&mut self, idx: usize) {
        if idx >= 2 {
            return;
        }
        let master_len = if idx == 1 && self.sync_tracks {
            self.tracks[0].len
        } else {
            0
        };
        let master_pos = self.tracks[0].pos;

        let t = &mut self.tracks[idx];
        match t.state {
            TrackState::Empty => {
                t.rec_idx = 0;
                t.pos = 0.0;
                t.state = TrackState::Recording;
            }
            TrackState::Recording => {
                let raw_len = t.rec_idx.max(64).min(MAX_LOOP_SAMPLES);
                if master_len > 64 && self.sync_tracks {
                    // Quantize Track 2 length to nearest integer multiple (1x, 2x, 3x, 4x) of Track 1
                    let mult = ((raw_len as f32) / (master_len as f32)).round().clamp(1.0, 4.0) as usize;
                    let synced_len = (master_len * mult).min(MAX_LOOP_SAMPLES);
                    if synced_len > raw_len {
                        t.buf[raw_len..synced_len].fill(0.0);
                    }
                    t.len = synced_len;
                    t.pos = master_pos.rem_euclid(synced_len as f32);
                } else {
                    t.len = raw_len;
                    t.pos = 0.0;
                }
                t.apply_boundary_xfade();
                t.state = TrackState::Playing;
            }
            TrackState::Playing => {
                t.snapshot_for_undo();
                t.state = TrackState::Overdubbing;
            }
            TrackState::Overdubbing => {
                t.state = TrackState::Playing;
            }
            TrackState::Stopped => {
                if t.len > 0 {
                    if idx == 1 && self.sync_tracks && master_len > 0 {
                        t.pos = master_pos.rem_euclid(t.len as f32);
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
                    t.len = t.rec_idx.min(MAX_LOOP_SAMPLES);
                    t.apply_boundary_xfade();
                    t.pos = 0.0;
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
            self.tracks[idx].level = level.clamp(0.0, 1.5);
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
        self.mix = mix.clamp(0.0, 1.5);
    }

    pub fn stop_all(&mut self) {
        self.stop_track(0);
        self.stop_track(1);
    }

    pub fn reset(&mut self) {
        self.tracks[0].clear();
        self.tracks[1].clear();
    }

    pub fn track_state(&self, idx: usize) -> u8 {
        if idx < 2 {
            self.tracks[idx].state as u8
        } else {
            0
        }
    }

    pub fn track_progress(&self, idx: usize) -> f32 {
        if idx >= 2 {
            return 0.0;
        }
        let t = &self.tracks[idx];
        match t.state {
            TrackState::Recording => (t.rec_idx as f32) / (MAX_LOOP_SAMPLES as f32),
            TrackState::Playing | TrackState::Overdubbing | TrackState::Stopped => {
                if t.len > 0 {
                    (t.pos / (t.len as f32)).clamp(0.0, 1.0)
                } else {
                    0.0
                }
            }
            TrackState::Empty => 0.0,
        }
    }

    pub fn track_len_sec(&self, idx: usize) -> f32 {
        if idx < 2 {
            (self.tracks[idx].len as f32) / self.sample_rate
        } else {
            0.0
        }
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        if self.bypassed {
            return x;
        }

        let mut loop_sum = 0.0_f32;
        for t in &mut self.tracks {
            match t.state {
                TrackState::Empty | TrackState::Stopped => {}
                TrackState::Recording => {
                    if t.rec_idx < MAX_LOOP_SAMPLES {
                        t.buf[t.rec_idx] = flush_denormal(x);
                        t.rec_idx += 1;
                    } else {
                        // Auto-wrap to Playing at max capacity
                        t.len = MAX_LOOP_SAMPLES;
                        t.apply_boundary_xfade();
                        t.pos = 0.0;
                        t.state = TrackState::Playing;
                    }
                }
                TrackState::Playing => {
                    let s = t.read_interp();
                    loop_sum += s * t.level;
                    t.advance_playhead();
                }
                TrackState::Overdubbing => {
                    let s = t.read_interp();
                    loop_sum += s * t.level;
                    if t.len > 0 {
                        let wi = (t.pos as usize) % t.len;
                        t.buf[wi] = flush_denormal((t.buf[wi] * self.dub_feedback + x).tanh());
                    }
                    t.advance_playhead();
                }
            }
        }

        x + loop_sum * self.mix
    }
}
