//! Algorithmic hall reverb: pre-delay → 4 allpass diffusers → 8-line Householder FDN.
//!
//! * Decay is specified as an RT60 (so the tail length does not depend on room size or sample
//!   rate); damping is a per-pass low-pass inside the loop, like a real room absorbing highs.
//! * The "hall modulation" now really modulates the *delay lengths* (Hermite-interpolated), which
//!   breaks up the metallic ringing a fixed comb bank gives, instead of wobbling the loop gain.
//! * All buffers are heap allocated from the sample rate; nothing lives on the audio stack.
//! * Trails: bypass stops feeding the tank, the tail rings out, `reset()` is "Clear".

use super::{Effect, ParamSpec};
use crate::dsp::math::{fast_exp2, flush_denormal};
use crate::dsp::reverb_blocks::{Allpass, Fdn, FDN_LINES};
use crate::dsp::{BypassFader, DelayLine, Smoother};

const P_DECAY: u8 = 0;
const P_DAMPING: u8 = 1;
const P_PREDELAY: u8 = 2;
const P_MOD: u8 = 3;
const P_BLEND: u8 = 4;
const P_TRAILS: u8 = 5;

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::float("reverbDecay", P_DECAY, 0.0, 1.0, 0.65).ui("Decay", "%", 0.01),
    ParamSpec::float("reverbDamping", P_DAMPING, 0.0, 1.0, 0.40).ui("HF Damping", "%", 0.01),
    ParamSpec::float("reverbPreDelayMs", P_PREDELAY, 0.0, 120.0, 18.0).ui("Pre-Delay", "ms", 1.0),
    ParamSpec::float("reverbModDepth", P_MOD, 0.0, 1.0, 0.20).ui("Hall Mod", "%", 0.01),
    ParamSpec::float("reverbBlend", P_BLEND, 0.0, 1.0, 0.30).ui("Wet / Dry Blend", "%", 0.01),
    ParamSpec::boolean("reverbTrails", P_TRAILS, true).label("Trails"),
];

/// Line lengths (samples @ 48 kHz): mutually prime-ish, 21–60 ms.
const BASE_LENS: [f32; FDN_LINES] = [1031.0, 1327.0, 1523.0, 1789.0, 2053.0, 2339.0, 2617.0, 2903.0];
/// Diffuser delays (samples @ 48 kHz).
const AP_LENS_48K: [f32; 4] = [142.0, 107.0, 379.0, 277.0];
/// Maximum delay-length modulation (samples @ 48 kHz).
const MAX_MOD_48K: f32 = 6.0;
const MAX_PREDELAY_MS: f32 = 120.0;
/// Input trim so that wet loudness lands where the old Freeverb voicing sat.
const INPUT_GAIN: f32 = 0.75;
const WET_GAIN: f32 = 1.0;

pub struct Reverb {
    sample_rate: f32,
    predelay: DelayLine,
    predelay_samples: Smoother,
    diffusers: [Allpass; 4],
    fdn: Fdn,

    blend: Smoother,
    pub trails: bool,
    flush_when_dry: bool,
    bypass: BypassFader,
}

impl Reverb {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8_000.0);
        let k = sr / 48_000.0;
        let ap = |i: usize, g: f32| Allpass::new((AP_LENS_48K[i] * k).round() as usize, g);
        let predelay = DelayLine::new((MAX_PREDELAY_MS * 0.001 * sr) as usize + 8);
        // The tail is slow to die at long RT60; idle once 1 s of near-silence has passed.
        let idle = (sr * 1.0) as usize;
        let mut r = Self {
            sample_rate: sr,
            predelay,
            predelay_samples: Smoother::new(18.0 * 0.001 * sr, 60.0, sr),
            diffusers: [ap(0, 0.6), ap(1, 0.6), ap(2, 0.55), ap(3, 0.55)],
            fdn: Fdn::new(sr, &BASE_LENS, 1.0, MAX_MOD_48K),
            blend: Smoother::new(0.30, 15.0, sr),
            trails: true,
            flush_when_dry: false,
            bypass: BypassFader::new(sr, 8.0, idle),
        };
        r.set_decay(0.65);
        r.set_damping(0.40);
        r.set_mod_depth(0.20);
        r
    }

    pub fn set_decay(&mut self, decay: f32) {
        let d = decay.clamp(0.0, 1.0);
        // 0.45 s … 6.3 s; quadratic-exponential taper matches the old Freeverb voicing (≈0.7 s @0.3, 1.4 s @0.65).
        self.fdn.set_rt60(0.45 * fast_exp2(3.807 * d * d));
    }

    pub fn set_damping(&mut self, damping: f32) {
        let d = damping.clamp(0.0, 1.0);
        // 14 kHz (bright) … 2.5 kHz (dark)
        self.fdn.set_damping_hz(14_000.0 * fast_exp2(-2.485_427 * d));
    }

    pub fn set_pre_delay_ms(&mut self, ms: f32) {
        let ms = ms.clamp(0.0, MAX_PREDELAY_MS);
        self.predelay_samples.set_target((ms * 0.001 * self.sample_rate).max(1.0));
    }

    pub fn set_mod_depth(&mut self, depth: f32) {
        let k = self.sample_rate / 48_000.0;
        self.fdn.set_mod_depth_samples(depth.clamp(0.0, 1.0) * MAX_MOD_48K * k * 0.8);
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
}

impl Effect for Reverb {
    fn process_block(&mut self, buf: &mut [f32]) {
        if self.is_idle() {
            return;
        }
        for s in buf.iter_mut() {
            let lvl = self.bypass.next_level();
            let x = *s;

            let pd = self.predelay_samples.next();
            let pre = self.predelay.read_linear(pd);
            self.predelay.push(x * lvl * INPUT_GAIN);

            let mut d = pre;
            for ap in self.diffusers.iter_mut() {
                d = ap.process(d);
            }
            let wet = flush_denormal(self.fdn.process(d, 0.0)) * WET_GAIN;
            self.bypass.track_wet(wet);

            let blend = self.blend.next();
            let wet_gain = if self.trails { 1.0 } else { lvl };
            *s = x * (1.0 - blend * 0.5 * lvl) + wet * blend * wet_gain;
        }

        if self.flush_when_dry && self.bypass.is_dry() {
            self.reset();
            self.flush_when_dry = false;
        }
    }

    fn reset(&mut self) {
        self.predelay.clear();
        for ap in self.diffusers.iter_mut() {
            ap.reset();
        }
        self.fdn.reset();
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
            P_DECAY => self.set_decay(value),
            P_DAMPING => self.set_damping(value),
            P_PREDELAY => self.set_pre_delay_ms(value),
            P_MOD => self.set_mod_depth(value),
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

    fn run_noise(r: &mut Reverb, secs: f32, amp: f32) -> (f32, f32) {
        let n = (r.sample_rate * secs) as usize;
        let mut rng = XorShift32(7);
        let mut e_in = 0.0_f64;
        let mut e_out = 0.0_f64;
        for chunk in 0..(n / 128) {
            let mut b: Vec<f32> = (0..128).map(|_| rng.next_bipolar() * amp).collect();
            let dry = b.clone();
            r.process_block(&mut b);
            if chunk > n / 256 {
                for (o, d) in b.iter().zip(dry.iter()) {
                    e_in += (*d as f64).powi(2);
                    e_out += ((*o - *d * (1.0 - 0.5 * 1.0)) as f64).powi(2);
                }
            }
        }
        ((e_in / (n as f64 / 2.0)).sqrt() as f32, (e_out / (n as f64 / 2.0)).sqrt() as f32)
    }

    #[test]
    fn wet_level_is_in_the_old_voicing_range() {
        let mut r = Reverb::new(48_000.0);
        r.set_bypassed(false);
        r.set_blend(1.0);
        let (rin, rout) = run_noise(&mut r, 3.0, 0.3);
        let ratio = rout / rin;
        // Old Freeverb voicing: wet RMS ≈ 0.25× input RMS at the default decay.
        assert!(ratio > 0.1 && ratio < 0.6, "wet/in ratio {ratio}");
    }

    #[test]
    fn tail_rings_out_after_bypass_and_clear_silences() {
        let mut r = Reverb::new(48_000.0);
        r.set_bypassed(false);
        r.set_blend(1.0);
        let mut b = vec![0.4_f32; 4800];
        r.process_block(&mut b);
        r.set_bypassed(true);
        let mut tail = vec![0.0_f32; 4800];
        r.process_block(&mut tail);
        let e: f32 = tail[2400..].iter().map(|v| v * v).sum();
        assert!(e > 1e-4, "tail energy {e}");
        r.reset();
        let mut after = vec![0.0_f32; 1024];
        r.process_block(&mut after);
        assert!(after.iter().all(|v| v.abs() < 1e-6));
    }

    #[test]
    fn bounded_at_extremes() {
        for sr in [44_100.0, 96_000.0] {
            let mut r = Reverb::new(sr);
            r.set_bypassed(false);
            r.set_decay(1.0);
            r.set_damping(0.0);
            r.set_mod_depth(1.0);
            r.set_blend(1.0);
            for n in 0..(sr as usize * 3 / 128) {
                let mut b: Vec<f32> = (0..128).map(|i| (((n * 128 + i) as f32) * 0.07).sin()).collect();
                r.process_block(&mut b);
                assert!(b.iter().all(|v| v.is_finite() && v.abs() < 4.0));
            }
        }
    }
}
