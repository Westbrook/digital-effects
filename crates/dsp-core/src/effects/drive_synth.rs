//! ME-50-inspired Overdrive / Fuzz / Square-Wave Synth with clean blend and tone control.
//!
//! The waveshaper runs at 2× oversampling through a linear-phase half-band filter, which keeps
//! the aliasing that plagues naive `tanh` distortion (inharmonic "fizz" on high notes) ~70 dB
//! down. The clean path is delay-compensated so blending dry and driven signals does not comb.

use super::{Effect, ParamSpec};
use crate::dsp::math::{flush_denormal, one_pole_coeff, tanh_approx, time_to_coeff};
use crate::dsp::{BypassFader, IntDelay, Oversampler2x, Smoother, OVERSAMPLE_LATENCY};

const P_MODE: u8 = 0;
const P_DRIVE: u8 = 1;
const P_TONE: u8 = 2;
const P_BLEND: u8 = 3;

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::choice("driveMode", P_MODE, 2, 0).choices("Drive mode", &["Warm OD", "Brass Fuzz", "Square Synth"]),
    ParamSpec::float("driveAmount", P_DRIVE, 0.0, 1.0, 0.45).ui("Drive", "%", 0.01),
    ParamSpec::float("driveToneHz", P_TONE, 600.0, 8_000.0, 3_200.0).ui("Tone (LPF)", "Hz", 50.0),
    ParamSpec::float("driveBlend", P_BLEND, 0.0, 1.0, 0.55).ui("Clean / Wet Blend", "%", 0.01),
];

#[inline(always)]
fn shape(mode: u8, driven: f32) -> f32 {
    match mode {
        // Warm overdrive: symmetric soft clip.
        0 => tanh_approx(driven * 0.9) * 0.65,
        // Brass fuzz: harder, asymmetric saturation (even harmonics).
        1 => tanh_approx((driven + 0.12 * driven * driven).clamp(-1.2, 1.2)) * 0.55,
        // Square synth: comparator-like hard tanh.
        _ => tanh_approx(driven * 4.0) * 0.45,
    }
}

pub struct DriveSynth {
    sample_rate: f32,
    mode: u8,
    prev_mode: u8,
    mode_fade: f32,
    mode_fade_step: f32,
    drive: Smoother,
    blend: Smoother,
    tone_hz: f32,
    tone_coeff: f32,
    tone_z1: f32,
    dc_x1: f32,
    dc_y1: f32,
    dc_r: f32,
    gate_env: f32,
    gate_gain: f32,
    gate_env_release: f32,
    gate_attack: f32,
    gate_release: f32,
    os: Oversampler2x,
    dry_delay: IntDelay<OVERSAMPLE_LATENCY>,
    bypass: BypassFader,
}

impl DriveSynth {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let mut d = Self {
            sample_rate: sr,
            mode: 0,
            prev_mode: 0,
            mode_fade: 1.0,
            mode_fade_step: 1.0 / (0.006 * sr),
            drive: Smoother::new(0.45, 20.0, sr),
            blend: Smoother::new(0.55, 15.0, sr),
            tone_hz: 3_200.0,
            tone_coeff: 0.5,
            tone_z1: 0.0,
            dc_x1: 0.0,
            dc_y1: 0.0,
            dc_r: 1.0 - core::f32::consts::TAU * 12.0 / sr,
            gate_env: 0.0,
            gate_gain: 0.0,
            gate_env_release: (-1.0 / (0.010 * sr)).exp(),
            gate_attack: time_to_coeff(1.0, sr),
            gate_release: time_to_coeff(25.0, sr),
            os: Oversampler2x::new(),
            dry_delay: IntDelay::new(),
            bypass: BypassFader::new(sr, 6.0, 0),
        };
        d.set_tone_hz(3_200.0);
        d
    }

    pub fn set_mode(&mut self, mode: u8) {
        let m = mode.min(2);
        if m != self.mode {
            self.prev_mode = self.mode;
            self.mode = m;
            self.mode_fade = 0.0;
        }
    }

    pub fn set_drive(&mut self, drive: f32) {
        self.drive.set_target(drive.clamp(0.0, 1.0));
    }

    pub fn set_tone_hz(&mut self, hz: f32) {
        self.tone_hz = hz.clamp(600.0, 8_000.0);
        self.tone_coeff = one_pole_coeff(self.tone_hz, self.sample_rate);
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend.set_target(blend.clamp(0.0, 1.0));
    }
}

impl Effect for DriveSynth {
    fn process_block(&mut self, buf: &mut [f32]) {
        if self.bypass.is_dry() {
            return;
        }
        for s in buf.iter_mut() {
            let lvl = self.bypass.next_level();
            let x = *s;
            let gain = 1.0 + self.drive.next() * 18.0;

            // Smooth comparator gate for square-synth mode (replaces a hard, glitchy threshold).
            let ax = x.abs();
            self.gate_env = flush_denormal(if ax > self.gate_env { ax } else { ax + (self.gate_env - ax) * self.gate_env_release });
            let gate_target = if self.gate_env > 0.015 { 1.0 } else { 0.0 };
            let gate_coeff = if gate_target > self.gate_gain { self.gate_attack } else { self.gate_release };
            self.gate_gain = flush_denormal(self.gate_gain + gate_coeff * (gate_target - self.gate_gain));

            let (mode, prev, fade) = (self.mode, self.prev_mode, self.mode_fade);
            if self.mode_fade < 1.0 {
                self.mode_fade = (self.mode_fade + self.mode_fade_step).min(1.0);
            }
            let in_gate = if mode == 2 || prev == 2 { self.gate_gain } else { 1.0 };
            let driven_in = x * gain;
            let shaped = self.os.process(driven_in, |v| {
                let a = shape(mode, v);
                if fade >= 1.0 {
                    if mode == 2 { a * in_gate } else { a }
                } else {
                    let b = shape(prev, v);
                    let ga = if mode == 2 { in_gate } else { 1.0 };
                    let gb = if prev == 2 { in_gate } else { 1.0 };
                    b * gb * (1.0 - fade) + a * ga * fade
                }
            });

            // DC blocker (asymmetric shapers generate DC) then tone low-pass.
            let dc_free = shaped - self.dc_x1 + self.dc_r * self.dc_y1;
            self.dc_x1 = shaped;
            self.dc_y1 = flush_denormal(dc_free);
            self.tone_z1 = flush_denormal(self.tone_z1 + self.tone_coeff * (dc_free - self.tone_z1));

            let dry = self.dry_delay.process(x);
            let blend = self.blend.next();
            let active = dry * (1.0 - blend) + self.tone_z1 * blend;
            *s = x + lvl * (active - x);
        }
    }

    fn reset(&mut self) {
        self.os.reset();
        self.dry_delay.reset();
        self.tone_z1 = 0.0;
        self.dc_x1 = 0.0;
        self.dc_y1 = 0.0;
        self.gate_env = 0.0;
        self.gate_gain = 0.0;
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
            P_MODE => self.set_mode(value.round().max(0.0) as u8),
            P_DRIVE => self.set_drive(value),
            P_TONE => self.set_tone_hz(value),
            P_BLEND => self.set_blend(value),
            _ => {}
        }
    }

    fn is_idle(&self) -> bool {
        self.bypass.is_dry()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::f32::consts::PI;

    fn goertzel(x: &[f32], sr: f32, f: f32) -> f32 {
        let w = 2.0 * PI * f / sr;
        let c = 2.0 * w.cos();
        let (mut s1, mut s2) = (0.0, 0.0);
        for &v in x {
            let s0 = v + c * s1 - s2;
            s2 = s1;
            s1 = s0;
        }
        (s1 * s1 + s2 * s2 - c * s1 * s2) / x.len() as f32
    }

    /// A 9.1 kHz tone driven hard produces a 3rd harmonic at 27.3 kHz that aliases to 20.7 kHz at
    /// 48 kHz. With 2× oversampling that alias should be far below the naive implementation.
    #[test]
    fn oversampling_suppresses_aliased_harmonics() {
        let sr = 48_000.0_f32;
        let f = 9_100.0_f32;
        let n = 48_000;
        let input: Vec<f32> = (0..n).map(|i| 0.5 * (2.0 * PI * f * i as f32 / sr).sin()).collect();

        let mut d = DriveSynth::new(sr);
        d.set_bypassed(false);
        d.set_mode(0);
        d.set_drive(1.0);
        d.set_blend(1.0);
        d.set_tone_hz(8_000.0);
        let mut out = input.clone();
        d.process_block(&mut out);

        let naive: Vec<f32> = input.iter().map(|&x| shape(0, x * 19.0)).collect();
        let alias_hz = 3.0 * f - sr; // |27300 - 48000| = 20700
        let alias_hz = alias_hz.abs();
        let a_os = goertzel(&out[24_000..], sr, alias_hz);
        let a_naive = goertzel(&naive[24_000..], sr, alias_hz);
        assert!(a_os * 10.0 < a_naive, "oversampled {a_os} vs naive {a_naive}");
    }

    #[test]
    fn asymmetric_fuzz_has_no_dc_offset() {
        let sr = 48_000.0;
        let mut d = DriveSynth::new(sr);
        d.set_bypassed(false);
        d.set_mode(1);
        d.set_blend(1.0);
        d.set_drive(0.8);
        let mut buf: Vec<f32> = (0..96_000).map(|i| 0.3 * (2.0 * PI * 196.0 * i as f32 / sr).sin()).collect();
        d.process_block(&mut buf);
        let mean: f32 = buf[48_000..].iter().sum::<f32>() / 48_000.0;
        assert!(mean.abs() < 0.01, "dc {mean}");
    }
}
