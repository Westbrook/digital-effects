//! Eventide H9-inspired spatial processor: Shimmer, Blackhole and Dual Pitch Delay.
//!
//! * **Shimmer / Blackhole** share an 8-line modulated FDN (see [`crate::dsp::reverb_blocks`]).
//!   The octave-up + fifth-up (Shimmer) or sub-octave + swell (Blackhole) signal is fed back into
//!   the tank through the FDN's `inject` path, so the pitch feedback blooms inside the reverb.
//! * **Dual Pitch Delay** is a cross-coupled pair of Hermite-read delays whose feedback passes
//!   through `DualTapShifter`s.
//! * Only the active mode runs. Switching modes fades the wet path out, clears the other mode's
//!   state and fades back in, so there is no click and no stale tail from the previous algorithm.
//! * All buffers are heap allocated from the sample rate in `new()`.

use super::{Effect, ParamSpec};
use crate::dsp::math::{fast_exp2, flush_denormal, one_pole_coeff, soft_clip};
use crate::dsp::pitch_shift::DualTapShifter;
use crate::dsp::reverb_blocks::{Allpass, Fdn, FDN_LINES};
use crate::dsp::{BypassFader, DelayLine, SlewSmoother, Smoother};

const P_MODE: u8 = 0;
const P_SIZE: u8 = 1;
const P_DECAY: u8 = 2;
const P_PITCH: u8 = 3;
const P_MOD: u8 = 4;
const P_TONE: u8 = 5;
const P_BLEND: u8 = 6;
const P_TRAILS: u8 = 7;

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::choice("h9Mode", P_MODE, 2, 0).choices("H9 algorithm", &["Shimmer", "Blackhole", "Dual Pitch Delay"]),
    ParamSpec::float("h9Size", P_SIZE, 0.0, 1.0, 0.65).ui("Space Size", "%", 0.01),
    ParamSpec::float("h9Decay", P_DECAY, 0.05, 0.99, 0.78).ui("Decay", "%", 0.01),
    ParamSpec::float("h9PitchAmount", P_PITCH, 0.0, 1.0, 0.55).ui("Shimmer (+1o/+5th)", "%", 0.01),
    ParamSpec::float("h9ModDepth", P_MOD, 0.0, 1.0, 0.45).ui("Orbital Mod", "%", 0.01),
    ParamSpec::float("h9ToneHz", P_TONE, 1_000.0, 12_000.0, 6_800.0).ui("Tone (LPF)", "Hz", 100.0),
    ParamSpec::float("h9Blend", P_BLEND, 0.0, 1.0, 0.45).ui("Wet / Dry Blend", "%", 0.01),
    ParamSpec::boolean("h9Trails", P_TRAILS, true).label("Trails"),
];

/// Outer-loop feedback coefficients. The injected level is
/// `coefficient · √pitch_amount · (1 − g)` where `g` is the tank's per-line gain (see
/// `Fdn::inject_comp`), tuned so the loop gain stays below unity at every parameter extreme
/// (see `feedback_loops_decay_at_extremes`).
const INJECT_SHIMMER: f32 = 5.5;
const INJECT_BLACKHOLE: f32 = 18.0;

/// High-pass corner of the pitch-feedback path.
const FB_HPF_HZ: f32 = 90.0;

const BASE_LENS: [f32; FDN_LINES] = [1399.0, 1777.0, 2111.0, 2593.0, 3079.0, 3571.0, 4057.0, 4561.0];
const MAX_SIZE_SCALE: f32 = 0.85 + 2.2;
const MAX_MOD_48K: f32 = 26.0;
const INPUT_GAIN: f32 = 0.40;

const MODE_SHIMMER: u8 = 0;
const MODE_BLACKHOLE: u8 = 1;
const MODE_DUAL: u8 = 2;

pub struct SpatialH9 {
    sample_rate: f32,
    mode: u8,
    pending_mode: Option<u8>,
    wet_gain: Smoother,

    size: f32,
    decay: f32,
    pitch_amount: Smoother,
    mod_depth: f32,
    tone_hz: f32,
    tone_coeff: f32,
    blend: Smoother,
    pub trails: bool,
    flush_when_dry: bool,
    bypass: BypassFader,

    // Shimmer / Blackhole
    diffusers: [Allpass; 4],
    fdn: Fdn,
    last_wet: f32,
    fb_lp: f32,
    fb_hp_coeff: f32,
    swell_env: f32,
    swell_coeff: f32,

    // Dual pitch delay
    delay_a: DelayLine,
    delay_b: DelayLine,
    delay_time: SlewSmoother,
    delay_lp_a: f32,
    delay_lp_b: f32,
    out_diffuser: Allpass,
    lfo_phase: f32,

    shifter_a: DualTapShifter,
    shifter_b: DualTapShifter,
}

impl SpatialH9 {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8_000.0);
        let k = sr / 48_000.0;
        let ap = |d: f32, g: f32| Allpass::new((d * k).round() as usize, g);
        let win = (2048.0 * k) as usize;
        let delay_len = (1.45 * sr) as usize;
        let mut h9 = Self {
            sample_rate: sr,
            mode: MODE_SHIMMER,
            pending_mode: None,
            wet_gain: Smoother::new(1.0, 8.0, sr),
            size: 0.65,
            decay: 0.78,
            pitch_amount: Smoother::new(0.55, 30.0, sr),
            mod_depth: 0.45,
            tone_hz: 6_800.0,
            tone_coeff: 0.5,
            blend: Smoother::new(0.45, 15.0, sr),
            trails: true,
            flush_when_dry: false,
            bypass: BypassFader::new(sr, 8.0, (1.6 * sr) as usize),

            diffusers: [ap(142.0, 0.55), ap(211.0, 0.55), ap(379.0, 0.52), ap(521.0, 0.52)],
            fdn: Fdn::new(sr, &BASE_LENS, MAX_SIZE_SCALE, MAX_MOD_48K),
            last_wet: 0.0,
            fb_lp: 0.0,
            fb_hp_coeff: one_pole_coeff(FB_HPF_HZ, sr).clamp(0.0001, 0.5),
            swell_env: 0.0,
            swell_coeff: 1.0 - (-1.0 / (0.052 * sr)).exp(),

            delay_a: DelayLine::new(delay_len),
            delay_b: DelayLine::new(delay_len),
            delay_time: SlewSmoother::new(0.38 * sr, 80.0, 0.5, sr),
            delay_lp_a: 0.0,
            delay_lp_b: 0.0,
            out_diffuser: ap(142.0, 0.2),
            lfo_phase: 0.0,

            shifter_a: DualTapShifter::new(2 * win, win as f32),
            shifter_b: DualTapShifter::new(2 * win, win as f32),
        };
        h9.update_tone();
        h9.refresh_tank();
        h9.fdn.snap_size(h9.size_scale());
        h9
    }

    pub fn set_mode(&mut self, mode: u8) {
        let m = mode.min(2);
        if m != self.mode {
            self.pending_mode = Some(m);
            self.wet_gain.set_target(0.0);
        } else {
            self.pending_mode = None;
            self.wet_gain.set_target(1.0);
        }
    }

    pub fn set_size(&mut self, size: f32) {
        self.size = size.clamp(0.0, 1.0);
        self.refresh_tank();
        self.refresh_delay();
    }

    pub fn set_decay(&mut self, decay: f32) {
        self.decay = decay.clamp(0.05, 0.99);
        self.refresh_tank();
    }

    pub fn set_pitch_amount(&mut self, amount: f32) {
        self.pitch_amount.set_target(amount.clamp(0.0, 1.0));
    }

    pub fn set_mod_depth(&mut self, depth: f32) {
        self.mod_depth = depth.clamp(0.0, 1.0);
        self.refresh_tank();
        self.out_diffuser.g = 0.45 * self.mod_depth;
    }

    pub fn set_tone_hz(&mut self, hz: f32) {
        self.tone_hz = hz.clamp(1_000.0, 12_000.0);
        self.update_tone();
        self.refresh_tank();
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend.set_target(blend.clamp(0.0, 1.0));
    }

    pub fn set_trails(&mut self, trails: bool) {
        self.trails = trails;
        if !trails && self.bypass.is_bypassed() {
            self.flush_when_dry = true;
        }
    }

    fn update_tone(&mut self) {
        self.tone_coeff = one_pole_coeff(self.tone_hz, self.sample_rate).clamp(0.01, 0.99);
    }

    fn size_scale(&self) -> f32 {
        if self.mode == MODE_BLACKHOLE { 0.85 + self.size * 2.2 } else { 0.45 + self.size * 1.15 }
    }

    /// Push size / decay / damping / modulation to the FDN for the current mode.
    fn refresh_tank(&mut self) {
        let k = self.sample_rate / 48_000.0;
        self.fdn.set_size(self.size_scale());
        let rt60 = if self.mode == MODE_BLACKHOLE {
            0.8 * fast_exp2(4.907 * self.decay) // 0.8 s … ~25 s
        } else {
            0.4 * fast_exp2(3.585 * self.decay) // 0.4 s … ~5 s
        };
        self.fdn.set_rt60(rt60);
        self.fdn.set_damping_hz(self.tone_hz);
        let amp = if self.mode == MODE_BLACKHOLE { 26.0 } else { 14.0 };
        self.fdn.set_mod_depth_samples(self.mod_depth * amp * k);
    }

    fn refresh_delay(&mut self) {
        let t = (0.060 + self.size * 1.15) * self.sample_rate;
        self.delay_time.set_target(t);
    }

    fn apply_pending_mode(&mut self) {
        if let Some(m) = self.pending_mode.take() {
            self.mode = m;
            self.clear_audio_state();
            self.fdn.snap_size(self.size_scale());
            self.refresh_tank();
            self.wet_gain.set_target(1.0);
        }
    }

    fn clear_audio_state(&mut self) {
        for ap in self.diffusers.iter_mut() {
            ap.reset();
        }
        self.out_diffuser.reset();
        self.fdn.reset();
        self.delay_a.clear();
        self.delay_b.clear();
        self.delay_lp_a = 0.0;
        self.delay_lp_b = 0.0;
        self.shifter_a.reset();
        self.shifter_b.reset();
        self.swell_env = 0.0;
        self.last_wet = 0.0;
        self.fb_lp = 0.0;
    }

    #[inline(always)]
    fn tank_sample(&mut self, feed: f32) -> f32 {
        let blackhole = self.mode == MODE_BLACKHOLE;
        let in_gain = if blackhole { INPUT_GAIN * 0.85 } else { INPUT_GAIN * 1.5 };
        let mut d = self.diffusers[0].process(feed * in_gain);
        d = self.diffusers[1].process(d);
        if blackhole {
            d = self.diffusers[2].process(d);
            d = self.diffusers[3].process(d);
        }

        let pa = self.pitch_amount.next();
        // Remove DC / sub-bass from the pitch-feedback path: those frequencies are fixed points
        // of a pitch shifter, so they would otherwise recirculate (and grow) indefinitely.
        self.fb_lp = flush_denormal(self.fb_lp + self.fb_hp_coeff * (self.last_wet - self.fb_lp));
        let src = self.last_wet - self.fb_lp;
        let comp = self.fdn.inject_comp();
        let inject = if !blackhole {
            let oct_up = self.shifter_a.process(src, 2.0);
            let fifth_up = self.shifter_b.process(src, 1.4983);
            (oct_up * 0.7 + fifth_up * 0.3) * pa.sqrt() * comp * INJECT_SHIMMER
        } else {
            let sub = self.shifter_a.process(src, 0.5);
            self.swell_env = flush_denormal(self.swell_env + self.swell_coeff * (d.abs() - self.swell_env));
            (sub * 0.35 + src * self.swell_env * 0.25) * pa.sqrt() * comp * INJECT_BLACKHOLE
        };

        let wet = flush_denormal(self.fdn.process(d, inject));
        self.last_wet = wet;
        wet
    }

    #[inline(always)]
    fn dual_delay_sample(&mut self, feed: f32) -> f32 {
        let t = self.delay_time.next();
        self.lfo_phase += 0.62 / self.sample_rate;
        self.lfo_phase -= self.lfo_phase.floor();
        let mod_amp = self.mod_depth * 0.0018 * self.sample_rate;
        let lfo_a = crate::dsp::math::fast_sin_2pi(self.lfo_phase);
        let lfo_b = crate::dsp::math::fast_sin_2pi(self.lfo_phase + 0.5);
        let max_d = self.delay_a.max_delay() - 4.0;
        let tap_a = self.delay_a.read_hermite((t + lfo_a * mod_amp).clamp(8.0, max_d));
        let tap_b = self.delay_b.read_hermite((t * 0.75 + lfo_b * mod_amp).clamp(8.0, max_d));

        self.delay_lp_a = flush_denormal(self.delay_lp_a + self.tone_coeff * (tap_a - self.delay_lp_a));
        self.delay_lp_b = flush_denormal(self.delay_lp_b + self.tone_coeff * (tap_b - self.delay_lp_b));

        let shifted_a = self.shifter_a.process(self.delay_lp_a, 2.0);
        let shifted_b = self.shifter_b.process(self.delay_lp_b, 1.4983);

        let pitch_mix = self.pitch_amount.next() * 0.65;
        let fb_a = self.delay_lp_a * (1.0 - pitch_mix) + shifted_a * pitch_mix;
        let fb_b = self.delay_lp_b * (1.0 - pitch_mix) + shifted_b * pitch_mix;

        let fb_gain = self.decay * 0.88;
        self.delay_a.push(flush_denormal(soft_clip(feed + fb_b * fb_gain)));
        self.delay_b.push(flush_denormal(soft_clip(feed * 0.85 + fb_a * fb_gain)));

        self.out_diffuser.process((self.delay_lp_a + self.delay_lp_b) * 0.42)
    }
}

impl Effect for SpatialH9 {
    fn process_block(&mut self, buf: &mut [f32]) {
        if self.is_idle() {
            return;
        }
        for s in buf.iter_mut() {
            let lvl = self.bypass.next_level();
            let x = *s;
            let feed = x * lvl;

            let wg = self.wet_gain.next();
            if self.pending_mode.is_some() && wg < 0.002 {
                self.apply_pending_mode();
            }

            let raw = if self.mode == MODE_DUAL { self.dual_delay_sample(feed) } else { self.tank_sample(feed) };
            self.bypass.track_wet(raw);
            let wet = raw * wg;

            let blend = self.blend.next();
            let wet_gain = if self.trails { 1.0 } else { lvl };
            *s = x * (1.0 - blend * 0.45 * lvl) + wet * blend * wet_gain;
        }

        if self.flush_when_dry && self.bypass.is_dry() {
            self.reset();
            self.flush_when_dry = false;
        }
    }

    fn reset(&mut self) {
        self.clear_audio_state();
        self.bypass.mark_silent();
    }

    fn set_bypassed(&mut self, bypassed: bool) {
        self.bypass.set_bypassed(bypassed);
        self.flush_when_dry = bypassed && !self.trails;
    }

    fn is_bypassed(&self) -> bool {
        self.bypass.is_bypassed()
    }

    fn set_param(&mut self, param: u8, value: f32) {
        if !value.is_finite() {
            return;
        }
        match param {
            P_MODE => self.set_mode(value.round().clamp(0.0, 2.0) as u8),
            P_SIZE => self.set_size(value),
            P_DECAY => self.set_decay(value),
            P_PITCH => self.set_pitch_amount(value),
            P_MOD => self.set_mod_depth(value),
            P_TONE => self.set_tone_hz(value),
            P_BLEND => self.set_blend(value),
            P_TRAILS => self.set_trails(value >= 0.5),
            _ => {}
        }
    }

    fn is_idle(&self) -> bool {
        self.bypass.is_idle() || (!self.trails && self.bypass.is_dry())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dsp::math::XorShift32;

    fn settle(h: &mut SpatialH9, blocks: usize) {
        for _ in 0..blocks {
            let mut b = vec![0.0_f32; 128];
            h.process_block(&mut b);
        }
    }

    /// Regression: the pitch-feedback loop used to recirculate DC/sub-bass (a fixed point of any
    /// pitch shifter) and run away after the input stopped. At extreme settings the tail must
    /// decay and the engine must eventually go idle.
    #[test]
    fn feedback_loops_decay_at_extremes() {
        let sr = 48_000.0;
        for mode in [0.0_f32, 1.0] {
            for &(decay, pitch, size, tone) in
                &[(0.99, 1.0, 0.0, 12_000.0), (0.99, 1.0, 1.0, 1_000.0), (0.5, 1.0, 1.0, 12_000.0), (0.78, 1.0, 0.65, 6_800.0)]
            {
                let mut h = SpatialH9::new(sr);
                h.set_param(P_MODE, mode);
                h.set_param(P_DECAY, decay);
                h.set_param(P_PITCH, pitch);
                h.set_param(P_SIZE, size);
                h.set_param(P_TONE, tone);
                h.set_param(P_BLEND, 1.0);
                h.set_bypassed(false);
                let mut n = 0usize;
                while n < 24_000 {
                    let mut b: Vec<f32> =
                        (0..128).map(|i| 0.25 * ((n + i) as f32 * 0.05).sin() + 0.1 * ((n + i) as f32 * 0.11).sin()).collect();
                    h.process_block(&mut b);
                    n += 128;
                }
                h.set_bypassed(true);
                let mut peak = |h: &mut SpatialH9, blocks: usize| {
                    let mut m = 0.0_f32;
                    for _ in 0..blocks {
                        let mut b = vec![0.0_f32; 128];
                        h.process_block(&mut b);
                        m = b.iter().fold(m, |a, v| a.max(v.abs()));
                    }
                    m
                };
                let early = (0..3).map(|_| peak(&mut h, 375)).fold(0.0_f32, f32::max);
                let _ = peak(&mut h, 375 * 6);
                let late = peak(&mut h, 375 * 4);
                assert!(late < early * 0.5 + 1e-6, "mode {mode} decay {decay} size {size} tone {tone}: tail grew ({early} -> {late})");
            }
        }
    }

    #[test]
    fn all_modes_are_bounded_at_extreme_settings() {
        for &sr in &[44_100.0_f32, 48_000.0, 96_000.0] {
            for mode in 0..3u8 {
                let mut h = SpatialH9::new(sr);
                h.set_bypassed(false);
                h.set_mode(mode);
                settle(&mut h, 4);
                h.set_decay(0.99);
                h.set_pitch_amount(1.0);
                h.set_mod_depth(1.0);
                h.set_size(1.0);
                h.set_blend(1.0);
                let mut rng = XorShift32(3);
                for _ in 0..(sr as usize * 4 / 128) {
                    let mut b: Vec<f32> = (0..128).map(|_| rng.next_bipolar() * 0.8).collect();
                    h.process_block(&mut b);
                    assert!(b.iter().all(|v| v.is_finite() && v.abs() < 6.0), "mode {mode} sr {sr}");
                }
            }
        }
    }

    #[test]
    fn wet_level_is_reasonable_in_every_mode() {
        for mode in 0..3u8 {
            let mut h = SpatialH9::new(48_000.0);
            h.set_bypassed(false);
            h.set_mode(mode);
            settle(&mut h, 4);
            h.set_blend(1.0);
            let mut rng = XorShift32(9);
            let (mut ei, mut eo) = (0.0_f64, 0.0_f64);
            for blk in 0..(48_000 * 4 / 128) {
                let mut b: Vec<f32> = (0..128).map(|_| rng.next_bipolar() * 0.3).collect();
                let dry = b.clone();
                h.process_block(&mut b);
                if blk > 600 {
                    for (o, d) in b.iter().zip(dry.iter()) {
                        ei += (*d as f64).powi(2);
                        eo += ((*o - *d * 0.55) as f64).powi(2);
                    }
                }
            }
            let ratio = (eo / ei).sqrt();
            assert!(ratio > 0.05 && ratio < 4.0, "mode {mode}: wet/in {ratio}");
        }
    }

    #[test]
    fn tail_survives_bypass_and_mode_switch_is_finite() {
        let mut h = SpatialH9::new(48_000.0);
        h.set_bypassed(false);
        h.set_blend(1.0);
        let mut b = vec![0.5_f32; 9600];
        h.process_block(&mut b);
        h.set_bypassed(true);
        let mut tail = vec![0.0_f32; 4800];
        h.process_block(&mut tail);
        assert!(tail[2400..].iter().map(|v| v * v).sum::<f32>() > 1e-4);
        h.set_mode(2);
        settle(&mut h, 200);
        h.reset();
        let mut z = vec![0.0_f32; 2048];
        h.process_block(&mut z);
        assert!(z.iter().all(|v| v.abs() < 1e-6));
    }
}
