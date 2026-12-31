//! Granular delay / pitch shifter in the spirit of the Red Panda Particle 1.
//!
//! An 8-voice overlap-add grain engine reading a circular capture buffer.
//!
//! Compared with the first version:
//! * the buffer is sized from the sample rate (it is ~2.7 s at any rate, not 2.7 s at 48 kHz only);
//! * grains use Hermite interpolation and a `sin²` window driven by a phase accumulator (no `cos`
//!   per grain per sample);
//! * every grain is *geometrically constrained* so it can never overrun the write head (pitch-up
//!   grains used to cross it and click), including while frozen;
//! * overlapping grains are gain-normalised so density no longer changes loudness;
//! * Freeze really freezes: the write head stops and grains loop the captured audio.

use super::{Effect, ParamSpec};
use crate::dsp::math::{fast_exp2, fast_sin_2pi, flush_denormal, hermite, next_pow2, soft_clip, XorShift32};
use crate::dsp::{BypassFader, Smoother};

const P_MODE: u8 = 0;
const P_BLEND: u8 = 1;
const P_FEEDBACK: u8 = 2;
const P_DELAY_PITCH: u8 = 3;
const P_PARAM: u8 = 4;
const P_CHOP: u8 = 5;
const P_FREEZE: u8 = 6;
const P_TRAILS: u8 = 7;
const P_DELAY_SCATTER: u8 = 8;
const P_PITCH_SPREAD: u8 = 9;
const P_TRIGGER_JITTER: u8 = 10;

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::choice("granularMode", P_MODE, 7, 0).choices(
        "Granular mode",
        &[
            "Delay + Density",
            "Delay + LFO",
            "Delay + Reverse",
            "Delay + Rnd Pitch",
            "Delay + Random",
            "Pitch + Detune",
            "Pitch + LFO",
            "Pitch + Density",
        ],
    ),
    ParamSpec::float("granularBlend", P_BLEND, 0.0, 1.0, 0.5).ui("Wet / Dry Blend", "%", 0.01),
    ParamSpec::float("granularFeedback", P_FEEDBACK, 0.0, 0.95, 0.4).ui("Feedback", "%", 0.01),
    ParamSpec::float("granularDelayPitch", P_DELAY_PITCH, 0.0, 1.0, 0.35).ui("Delay / Pitch", "%", 0.01),
    ParamSpec::float("granularParam", P_PARAM, 0.0, 1.0, 0.5).ui("Mode Param", "%", 0.01),
    ParamSpec::float("granularChop", P_CHOP, 0.0, 1.0, 0.35).ui("Chop / Auto-Freeze", "%", 0.01),
    ParamSpec::boolean("granularFreeze", P_FREEZE, false).label("Freeze"),
    ParamSpec::boolean("granularTrails", P_TRAILS, true).label("Trails"),
    ParamSpec::float("granularDelayScatter", P_DELAY_SCATTER, 0.0, 1.0, 0.0).ui("Delay Scatter (±)", "%", 0.01),
    ParamSpec::float("granularPitchSpread", P_PITCH_SPREAD, 0.0, 1.0, 0.0).ui("Pitch Spread (±)", "%", 0.01),
    ParamSpec::float("granularTriggerJitter", P_TRIGGER_JITTER, 0.0, 1.0, 0.0).ui("Trigger Jitter", "%", 0.01),
];

const MAX_GRAINS: usize = 8;
/// Longest nominal delay (2.2 s) + longest grain (0.36 s) + headroom.
const BUFFER_SECONDS: f32 = 2.7;
const MIN_DIST: f32 = 4.0;
const FADE_SAMPLES: f32 = 192.0;

#[derive(Copy, Clone)]
struct Grain {
    active: bool,
    pos: f64,
    rate: f32,
    phase: f32,
    phase_inc: f32,
    fade: f32,
    fading: bool,
}

impl Grain {
    const IDLE: Grain = Grain { active: false, pos: 0.0, rate: 1.0, phase: 0.0, phase_inc: 0.0, fade: 1.0, fading: false };
}

pub struct GranularDelay {
    sample_rate: f32,
    buf: Box<[f32]>,
    mask: usize,
    write_idx: usize,
    filled: usize,
    grains: [Grain; MAX_GRAINS],
    until_next_grain: u32,
    lfo_phase: f32,
    rng: XorShift32,
    env: f32,
    env_coeff: f32,
    auto_frozen: bool,
    was_frozen: bool,
    norm: Smoother,

    mode: u8,
    blend: Smoother,
    feedback: Smoother,
    delay_pitch: f32,
    param: f32,
    chop: f32,
    delay_scatter: f32,
    pitch_spread: f32,
    trigger_jitter: f32,
    pub freeze: bool,
    pub trails: bool,
    bypass: BypassFader,
}

impl GranularDelay {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8_000.0);
        let size = next_pow2((BUFFER_SECONDS * sr) as usize);
        Self {
            sample_rate: sr,
            buf: vec![0.0; size].into_boxed_slice(),
            mask: size - 1,
            write_idx: 0,
            filled: 0,
            grains: [Grain::IDLE; MAX_GRAINS],
            until_next_grain: 0,
            lfo_phase: 0.0,
            rng: XorShift32(0x1234_5678),
            env: 0.0,
            env_coeff: 1.0 - (-1.0 / (0.010 * sr)).exp(),
            auto_frozen: false,
            was_frozen: false,
            norm: Smoother::new(0.7, 40.0, sr),
            mode: 0,
            blend: Smoother::new(0.5, 15.0, sr),
            feedback: Smoother::new(0.4, 25.0, sr),
            delay_pitch: 0.35,
            param: 0.5,
            chop: 0.35,
            delay_scatter: 0.0,
            pitch_spread: 0.0,
            trigger_jitter: 0.0,
            freeze: false,
            trails: true,
            bypass: BypassFader::new(sr, 8.0, size),
        }
    }

    pub fn set_mode(&mut self, mode: u8) {
        self.mode = mode.min(7);
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend.set_target(blend.clamp(0.0, 1.0));
    }

    pub fn set_feedback(&mut self, fb: f32) {
        self.feedback.set_target(fb.clamp(0.0, 0.95));
    }

    pub fn set_delay_pitch(&mut self, val: f32) {
        self.delay_pitch = val.clamp(0.0, 1.0);
    }

    pub fn set_knob(&mut self, val: f32) {
        self.param = val.clamp(0.0, 1.0);
    }

    pub fn set_chop(&mut self, val: f32) {
        self.chop = val.clamp(0.0, 1.0);
        if self.chop <= 0.5 {
            self.auto_frozen = false;
        }
    }

    pub fn set_freeze(&mut self, freeze: bool) {
        self.freeze = freeze;
    }

    pub fn set_trails(&mut self, trails: bool) {
        self.trails = trails;
    }

    pub fn set_delay_scatter(&mut self, val: f32) {
        self.delay_scatter = val.clamp(0.0, 1.0);
    }

    pub fn set_pitch_spread(&mut self, val: f32) {
        self.pitch_spread = val.clamp(0.0, 1.0);
    }

    pub fn set_trigger_jitter(&mut self, val: f32) {
        self.trigger_jitter = val.clamp(0.0, 1.0);
    }

    #[inline(always)]
    fn read_hermite_at(&self, pos: f64) -> f32 {
        let i = pos as usize; // pos is always in [0, len)
        let t = (pos - i as f64) as f32;
        let m = self.mask;
        hermite(
            self.buf[(i.wrapping_sub(1)) & m],
            self.buf[i & m],
            self.buf[(i + 1) & m],
            self.buf[(i + 2) & m],
            t,
        )
    }

    fn spawn_grain(&mut self, frozen: bool) {
        let sr = self.sample_rate;
        let k = sr / 48_000.0;
        let Some(slot) = self.grains.iter().position(|g| !g.active) else {
            self.until_next_grain = (96.0 * k) as u32;
            return;
        };
        let n = self.buf.len() as f32;

        // Chop ≤ 0.5 sets grain size (35–360 ms); above 0.5 keeps compact repeat slices.
        let grain_ms = if self.chop <= 0.5 { 35.0 + (self.chop * 2.0) * 325.0 } else { 60.0 + (1.0 - self.chop) * 200.0 };
        let mut len = (grain_ms * 0.001 * sr).clamp(256.0 * k, 24_000.0 * k);

        let is_pitch_mode = self.mode >= 5;
        let lfo = fast_sin_2pi(self.lfo_phase);
        let base_delay = if is_pitch_mode { 0.035 * sr } else { (0.020 + self.delay_pitch * 2.180) * sr };

        let mut delay = base_delay;
        let mut rate = 1.0_f32;
        let density: f32;
        match self.mode {
            0 => density = 0.25 + self.param * 0.70,
            1 => {
                delay = base_delay * (1.0 + lfo * 0.35 * self.param);
                density = 0.45;
            }
            2 => {
                if self.rng.next_unit() < self.param {
                    rate = -1.0;
                }
                density = 0.45;
            }
            3 => {
                let semi = (self.rng.next_unit() * 2.0 - 1.0) * 12.0 * self.param;
                rate = fast_exp2(semi / 12.0);
                density = 0.45;
            }
            4 => {
                let scatter = self.rng.next_unit() * self.param * base_delay;
                delay = base_delay - scatter;
                density = 0.40;
            }
            5 => {
                let base_semi = (self.delay_pitch * 2.0 - 1.0) * 12.0;
                let detune = (self.rng.next_unit() * 2.0 - 1.0) * 1.5 * self.param;
                rate = fast_exp2((base_semi + detune) / 12.0);
                density = 0.50;
            }
            6 => {
                let sweep = (self.delay_pitch * 2.0 - 1.0) * 12.0 * lfo;
                rate = fast_exp2(sweep / 12.0);
                density = 0.50;
            }
            _ => {
                let base_semi = (self.delay_pitch * 2.0 - 1.0) * 12.0;
                rate = fast_exp2(base_semi / 12.0);
                density = 0.20 + self.param * 0.75;
            }
        }

        // Independent dispersion modifiers (0.0 leaves every existing mode unchanged).
        if self.delay_scatter > 0.0 {
            let spread = (self.rng.next_unit() * 2.0 - 1.0) * self.delay_scatter * base_delay;
            delay += spread;
        }
        if self.pitch_spread > 0.0 {
            let extra_semi = (self.rng.next_unit() * 2.0 - 1.0) * 12.0 * self.pitch_spread;
            let sign = if rate < 0.0 { -1.0 } else { 1.0 };
            rate = sign * (rate.abs() * fast_exp2(extra_semi / 12.0)).clamp(0.25, 4.0);
        }

        // Geometry: distance behind the write head must stay within [MIN_DIST, max_dist] for the
        // grain's whole life. While recording the head advances 1/sample, frozen it does not.
        let closing = if frozen { rate } else { rate - 1.0 };
        let max_dist = if frozen { self.filled as f32 } else { n } - 8.0;
        if max_dist < 512.0 * k {
            self.until_next_grain = (256.0 * k) as u32;
            return;
        }
        let mut dist = delay.clamp(MIN_DIST, max_dist);
        if closing > 1.0e-4 {
            dist = dist.max(MIN_DIST + len * closing).min(max_dist);
            len = len.min((dist - MIN_DIST) / closing);
        } else if closing < -1.0e-4 {
            len = len.min((max_dist - dist) / -closing);
        }
        if len < 64.0 * k {
            self.until_next_grain = (128.0 * k) as u32;
            return;
        }

        let pos = (self.write_idx as f64 - dist as f64).rem_euclid(n as f64);
        self.grains[slot] = Grain { active: true, pos, rate, phase: 0.0, phase_inc: 1.0 / len, fade: 1.0, fading: false };

        let jitter = if self.trigger_jitter > 0.0 {
            1.0 + (self.rng.next_unit() * 2.0 - 1.0) * 0.75 * self.trigger_jitter
        } else {
            1.0
        };
        let interval = len * (1.0 - density * 0.72) * jitter;
        self.until_next_grain = interval.max(96.0 * k) as u32;
        // Equal-power-ish normalisation of the expected overlap (Hann at 50% overlap sums to 1).
        let overlap = 0.5 * len / interval.max(1.0);
        self.norm.set_target(0.8 / overlap.max(0.7).sqrt());
    }
}

impl Effect for GranularDelay {
    fn process_block(&mut self, buf: &mut [f32]) {
        if self.bypass.is_idle() {
            return;
        }
        let n = self.buf.len();
        let nf = n as f64;

        // Bypassed without trails: nothing audible, but keep listening so Freeze can capture.
        if self.bypass.is_dry() && !self.trails {
            for g in self.grains.iter_mut() {
                g.active = false;
            }
            if !(self.freeze) {
                for &x in buf.iter() {
                    self.buf[self.write_idx] = x;
                    self.write_idx = (self.write_idx + 1) & self.mask;
                }
                self.filled = (self.filled + buf.len()).min(n);
            }
            return;
        }

        for s in buf.iter_mut() {
            let lvl = self.bypass.next_level();
            let x = *s;

            // Envelope follower for Chop > 0.5 auto-freeze (with hysteresis).
            self.env = flush_denormal(self.env + self.env_coeff * (x.abs() - self.env));
            if self.chop > 0.52 {
                let thresh = 0.005 + (1.0 - self.chop) * 0.15;
                if self.env < thresh {
                    self.auto_frozen = true;
                } else if self.env > thresh * 1.5 {
                    self.auto_frozen = false;
                }
            } else {
                self.auto_frozen = false;
            }
            let frozen = self.freeze || self.auto_frozen;
            if frozen != self.was_frozen {
                // In-flight grains were planned against the other head motion; fade them out.
                for g in self.grains.iter_mut() {
                    g.fading = true;
                }
                self.was_frozen = frozen;
            }

            let lfo_hz = if self.mode == 6 { 0.2 + self.param * 6.0 } else { 0.15 + self.param * 2.0 };
            self.lfo_phase += lfo_hz / self.sample_rate;
            self.lfo_phase -= self.lfo_phase.floor();

            if self.until_next_grain == 0 {
                self.spawn_grain(frozen);
            } else {
                self.until_next_grain -= 1;
            }

            let head = self.write_idx as f64;
            let mut wet = 0.0_f32;
            for gi in 0..MAX_GRAINS {
                let g = self.grains[gi];
                if !g.active {
                    continue;
                }
                let mut dd = head - g.pos;
                if dd < 0.0 {
                    dd += nf;
                }
                if dd < 3.0 || dd > nf - 4.0 {
                    self.grains[gi].active = false;
                    continue;
                }
                let sample = self.read_hermite_at(g.pos);
                let w = fast_sin_2pi(0.5 * g.phase);
                wet += sample * w * w * g.fade;

                let gm = &mut self.grains[gi];
                gm.pos += gm.rate as f64;
                if gm.pos >= nf {
                    gm.pos -= nf;
                } else if gm.pos < 0.0 {
                    gm.pos += nf;
                }
                gm.phase += gm.phase_inc;
                if gm.fading {
                    gm.fade -= 1.0 / FADE_SAMPLES;
                    if gm.fade <= 0.0 {
                        gm.active = false;
                    }
                }
                if gm.phase >= 1.0 {
                    gm.active = false;
                }
            }

            let wet = flush_denormal(wet * self.norm.next());
            self.bypass.track_wet(wet);

            if !frozen {
                let feed = x * lvl + wet * self.feedback.next();
                self.buf[self.write_idx] = flush_denormal(soft_clip(feed));
                self.write_idx = (self.write_idx + 1) & self.mask;
                if self.filled < n {
                    self.filled += 1;
                }
            }

            let blend = self.blend.next();
            let wet_gain = if self.trails { 1.0 } else { lvl };
            *s = x * (1.0 - blend * lvl) + wet * blend * wet_gain;
        }
    }

    fn reset(&mut self) {
        self.buf.fill(0.0);
        self.write_idx = 0;
        self.filled = 0;
        for g in self.grains.iter_mut() {
            g.active = false;
        }
        self.until_next_grain = 0;
        self.env = 0.0;
        self.auto_frozen = false;
        self.was_frozen = false;
        self.freeze = false;
        self.bypass.mark_silent();
    }

    fn set_bypassed(&mut self, bypassed: bool) {
        self.bypass.set_bypassed(bypassed);
    }

    fn is_bypassed(&self) -> bool {
        self.bypass.is_bypassed()
    }

    fn set_param(&mut self, param: u8, value: f32) {
        if !value.is_finite() {
            return;
        }
        match param {
            P_MODE => self.set_mode(value.round().clamp(0.0, 7.0) as u8),
            P_BLEND => self.set_blend(value),
            P_FEEDBACK => self.set_feedback(value),
            P_DELAY_PITCH => self.set_delay_pitch(value),
            P_PARAM => self.set_knob(value),
            P_CHOP => self.set_chop(value),
            P_FREEZE => self.set_freeze(value >= 0.5),
            P_TRAILS => self.set_trails(value >= 0.5),
            P_DELAY_SCATTER => self.set_delay_scatter(value),
            P_PITCH_SPREAD => self.set_pitch_spread(value),
            P_TRIGGER_JITTER => self.set_trigger_jitter(value),
            _ => {}
        }
    }

    fn is_idle(&self) -> bool {
        self.bypass.is_idle()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(sr: f32, n: usize, offset: usize) -> Vec<f32> {
        (0..n).map(|i| 0.4 * ((i + offset) as f32 * 2.0 * core::f32::consts::PI * 220.0 / sr).sin()).collect()
    }

    fn max_step(v: &[f32]) -> f32 {
        v.windows(2).map(|w| (w[1] - w[0]).abs()).fold(0.0, f32::max)
    }

    #[test]
    fn every_mode_is_finite_bounded_and_click_free_at_extremes() {
        for &sr in &[44_100.0_f32, 48_000.0, 96_000.0] {
            for mode in 0..8u8 {
                for &dp in &[0.0_f32, 1.0] {
                    let mut g = GranularDelay::new(sr);
                    g.set_bypassed(false);
                    g.set_mode(mode);
                    g.set_blend(1.0);
                    // Without feedback so the step check measures grain joins, not pitch-feedback
                    // build-up (which is intentionally bright); feedback is covered below.
                    g.set_feedback(0.0);
                    g.set_delay_pitch(dp);
                    g.set_knob(1.0);
                    let mut off = 0;
                    let mut worst = 0.0_f32;
                    let mut worst_at = 0usize;
                    for _ in 0..(sr as usize * 3 / 128) {
                        let mut b = tone(sr, 128, off);
                        off += 128;
                        g.process_block(&mut b);
                        assert!(b.iter().all(|v| v.is_finite() && v.abs() < 2.0), "mode {mode} sr {sr}");
                        let st = max_step(&b);
                        if st > worst {
                            worst = st;
                            worst_at = off;
                        }
                    }
                    let _ = worst_at;
                    // A pure 220 Hz tone at 0.4 amplitude has max step ≈ 0.012; allow plenty of
                    // headroom for grain superposition but catch true discontinuities.
                    assert!(worst < 0.5, "mode {mode} sr {sr} dp {dp}: step {worst} at {worst_at}");
                }
            }
        }
    }

    #[test]
    fn maximum_feedback_stays_bounded_in_every_mode() {
        for mode in 0..8u8 {
            let sr = 48_000.0;
            let mut g = GranularDelay::new(sr);
            g.set_bypassed(false);
            g.set_mode(mode);
            g.set_blend(1.0);
            g.set_feedback(0.95);
            g.set_delay_pitch(1.0);
            g.set_knob(1.0);
            let mut off = 0;
            for _ in 0..(sr as usize * 6 / 128) {
                let mut b = tone(sr, 128, off);
                off += 128;
                g.process_block(&mut b);
                assert!(b.iter().all(|v| v.is_finite() && v.abs() < 3.0), "mode {mode}");
            }
        }
    }

    #[test]
    fn freeze_sustains_after_input_stops() {
        let sr = 48_000.0;
        let mut g = GranularDelay::new(sr);
        g.set_bypassed(false);
        g.set_mode(5);
        g.set_delay_pitch(0.5);
        g.set_blend(1.0);
        g.set_feedback(0.0);
        let mut off = 0;
        for _ in 0..200 {
            let mut b = tone(sr, 128, off);
            off += 128;
            g.process_block(&mut b);
        }
        g.set_freeze(true);
        let mut e = 0.0_f32;
        for _ in 0..400 {
            let mut b = vec![0.0_f32; 128];
            g.process_block(&mut b);
            assert!(b.iter().all(|v| v.is_finite()));
            e = b.iter().map(|v| v * v).sum::<f32>();
        }
        assert!(e > 0.01, "frozen output energy {e}");
    }

    #[test]
    fn reset_silences_everything() {
        let sr = 48_000.0;
        let mut g = GranularDelay::new(sr);
        g.set_bypassed(false);
        g.set_blend(1.0);
        for k in 0..100 {
            let mut b = tone(sr, 128, k * 128);
            g.process_block(&mut b);
        }
        g.reset();
        let mut b = vec![0.0_f32; 4096];
        g.process_block(&mut b);
        assert!(b.iter().all(|v| v.abs() < 1e-6));
    }
}
