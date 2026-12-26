//! Bitcrusher & Lo-Fi degrader with sample-rate-independent decimation, wavefolding, and tone LPF.
//!
//! Covers classic 8-bit/12-bit sampler grit, West-coast wavefolded brass textures, and warm
//! band-limited radio/tape lo-fi degradation while keeping aliasing smooth via a post warmth filter.

use super::{Effect, ParamSpec};
use crate::dsp::math::{flush_denormal, tanh_approx};
use crate::dsp::{Biquad, BypassFader, Coeffs, Smoother};

const P_MODE: u8 = 0;
const P_BITS: u8 = 1;
const P_RATE: u8 = 2;
const P_DRIVE: u8 = 3;
const P_TONE: u8 = 4;
const P_BLEND: u8 = 5;

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::choice("crushMode", P_MODE, 2, 0).choices("Lo-Fi mode", &["Crush", "Fold", "Tape Lo-Fi"]),
    ParamSpec::float("crushBits", P_BITS, 2.0, 16.0, 7.0).ui("Bit Depth", "bit", 0.5),
    ParamSpec::float("crushRate", P_RATE, 1.0, 32.0, 6.0).ui("Downsample", "x", 0.5),
    ParamSpec::float("crushDrive", P_DRIVE, 0.0, 1.0, 0.25).ui("Pre-Drive", "%", 0.01),
    ParamSpec::float("crushToneHz", P_TONE, 600.0, 16_000.0, 5_200.0).ui("Warmth (LPF)", "Hz", 100.0),
    ParamSpec::float("crushBlend", P_BLEND, 0.0, 1.0, 0.55).ui("Wet / Dry Blend", "%", 0.01),
];

pub struct Bitcrusher {
    sample_rate: f32,
    rate_scale: f32,
    mode: u8,
    phase: f32,
    held: f32,
    tone: Biquad,
    lofi_hp: Biquad,

    bits: Smoother,
    rate: Smoother,
    drive: Smoother,
    blend: Smoother,
    tone_hz: f32,
    bypass: BypassFader,
}

impl Bitcrusher {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let ramp = (0.010 * sr) as u32;
        Self {
            sample_rate: sr,
            // Keeps downsample timbre consistent across 44.1 / 48 / 96 / 192 kHz hosts.
            rate_scale: sr / 48_000.0,
            mode: 0,
            phase: 0.0,
            held: 0.0,
            tone: Biquad::new(Coeffs::lowpass(sr, 5_200.0, 0.7071), ramp),
            lofi_hp: Biquad::new(Coeffs::highpass(sr, 180.0, 0.7071), ramp),
            bits: Smoother::new(7.0, 15.0, sr),
            rate: Smoother::new(6.0, 15.0, sr),
            drive: Smoother::new(0.25, 15.0, sr),
            blend: Smoother::new(0.55, 15.0, sr),
            tone_hz: 5_200.0,
            bypass: BypassFader::new(sr, 5.0, 0),
        }
    }

    pub fn set_mode(&mut self, mode: u8) {
        self.mode = mode.min(2);
    }

    pub fn set_bits(&mut self, bits: f32) {
        self.bits.set_target(bits.clamp(2.0, 16.0));
    }

    pub fn set_rate(&mut self, rate: f32) {
        self.rate.set_target(rate.clamp(1.0, 32.0));
    }

    pub fn set_drive(&mut self, drive: f32) {
        self.drive.set_target(drive.clamp(0.0, 1.0));
    }

    pub fn set_tone_hz(&mut self, hz: f32) {
        let clamped = hz.clamp(600.0, 16_000.0);
        if (clamped - self.tone_hz).abs() > 1.0 {
            self.tone_hz = clamped;
            self.tone.set_target(Coeffs::lowpass(self.sample_rate, clamped, 0.7071));
        }
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend.set_target(blend.clamp(0.0, 1.0));
    }

    #[inline(always)]
    fn quantize(x: f32, levels: f32) -> f32 {
        (x * levels).round() / levels
    }

    #[inline(always)]
    fn process_sample(&mut self, x: f32) -> f32 {
        let lvl = self.bypass.next_level();
        let bits = self.bits.next();
        let rate = self.rate.next() * self.rate_scale;
        let drive = self.drive.next();
        let blend = self.blend.next();

        let step = 1.0 / rate.max(1.0);
        self.phase += step;
        let trig = self.phase >= 1.0;
        if trig {
            self.phase -= self.phase.floor();
        }

        let gain = 1.0 + drive * 3.5;
        let driven = tanh_approx(x * gain);
        let levels = 2.0_f32.powf((bits - 1.0).max(1.0));

        if trig {
            let shaped = match self.mode {
                0 => Self::quantize(driven, levels),
                1 => {
                    // Wavefolder pushes harmonic density before bit quantization.
                    let folded = (driven * (1.0 + drive * 2.2) * core::f32::consts::FRAC_PI_2).sin();
                    Self::quantize(folded, levels)
                }
                _ => {
                    // Tape Lo-Fi: gentler quantization blended with slight analog compression.
                    let q = Self::quantize(driven, levels * 1.5);
                    tanh_approx(q * 0.7 + driven * 0.3)
                }
            };
            self.held = flush_denormal(shaped);
        }

        let mut wet = if self.mode == 2 {
            self.lofi_hp.process(self.held)
        } else {
            self.held
        };
        wet = self.tone.process(wet);
        let out = x * (1.0 - blend) + wet * blend;
        x + (out - x) * lvl
    }
}

impl Effect for Bitcrusher {
    fn process_block(&mut self, buf: &mut [f32]) {
        for s in buf.iter_mut() {
            *s = self.process_sample(*s);
        }
    }

    fn reset(&mut self) {
        self.phase = 0.0;
        self.held = 0.0;
        self.tone.reset();
        self.lofi_hp.reset();
    }

    fn set_bypassed(&mut self, bypassed: bool) {
        self.bypass.set_bypassed(bypassed);
    }

    fn is_bypassed(&self) -> bool {
        self.bypass.is_bypassed()
    }

    fn is_idle(&self) -> bool {
        self.bypass.is_dry()
    }

    fn set_param(&mut self, param: u8, value: f32) {
        if !value.is_finite() {
            return;
        }
        match param {
            P_MODE => self.set_mode(value.round().clamp(0.0, 2.0) as u8),
            P_BITS => self.set_bits(value),
            P_RATE => self.set_rate(value),
            P_DRIVE => self.set_drive(value),
            P_TONE => self.set_tone_hz(value),
            P_BLEND => self.set_blend(value),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bitcrusher_reduces_resolution_and_changes_harmonics() {
        let sr = 48_000.0;
        let mut bc = Bitcrusher::new(sr);
        bc.set_bypassed(false);
        bc.set_bits(3.0);
        bc.set_rate(12.0);
        bc.set_blend(1.0);
        bc.set_tone_hz(14_000.0);

        let mut diff_energy = 0.0_f64;
        for n in 0..4_800 {
            let x = 0.4 * (n as f32 * core::f32::consts::TAU * 330.0 / sr).sin();
            let y = bc.process_sample(x);
            if n > 1_000 {
                let d = (y - x) as f64;
                diff_energy += d * d;
            }
        }
        assert!(diff_energy > 10.0, "expected audible crushing, diff_energy={diff_energy}");
    }
}
