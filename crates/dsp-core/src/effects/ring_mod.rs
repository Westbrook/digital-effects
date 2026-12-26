//! Expressive ring modulator with sine/triangle carrier and an envelope-following frequency sweep
//! (louder playing pushes the carrier up, giving brass its "robot growl").
//!
//! The carrier phase is accumulated in normalised cycles with a polynomial sine (no `libm`),
//! frequency / sweep depth / blend are smoothed, and the waveform switch is cross-faded.

use super::{Effect, ParamSpec};
use crate::dsp::math::flush_denormal;
use crate::dsp::{BypassFader, Phasor, Smoother};

const P_FREQ: u8 = 0;
const P_WAVE: u8 = 1;
const P_ENV: u8 = 2;
const P_BLEND: u8 = 3;

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::float("ringFreqHz", P_FREQ, 2.0, 1_200.0, 110.0).ui("Carrier Freq", "Hz", 1.0),
    ParamSpec::choice("ringWaveform", P_WAVE, 1, 0).choices("Carrier waveform", &["Sine", "Triangle"]),
    ParamSpec::float("ringEnvMod", P_ENV, 0.0, 1.0, 0.25).ui("Envelope Sweep", "%", 0.01),
    ParamSpec::float("ringBlend", P_BLEND, 0.0, 1.0, 0.5).ui("Wet / Dry Blend", "%", 0.01),
];

pub struct RingMod {
    sample_rate: f32,
    phasor: Phasor,
    env: f32,
    env_attack: f32,
    env_release: f32,

    freq: Smoother,
    env_mod: Smoother,
    blend: Smoother,
    waveform: u8,
    wave_mix: Smoother, // 0 = sine, 1 = triangle
    bypass: BypassFader,
}

impl RingMod {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        Self {
            sample_rate: sr,
            phasor: Phasor::new(0.0),
            env: 0.0,
            env_attack: (-1.0 / (0.008 * sr)).exp(),
            env_release: (-1.0 / (0.140 * sr)).exp(),
            freq: Smoother::new(110.0, 25.0, sr),
            env_mod: Smoother::new(0.25, 25.0, sr),
            blend: Smoother::new(0.5, 15.0, sr),
            waveform: 0,
            wave_mix: Smoother::new(0.0, 8.0, sr),
            bypass: BypassFader::new(sr, 5.0, 0),
        }
    }

    pub fn set_freq_hz(&mut self, hz: f32) {
        self.freq.set_target(hz.clamp(2.0, 1_200.0));
    }

    pub fn set_waveform(&mut self, waveform: u8) {
        self.waveform = if waveform == 0 { 0 } else { 1 };
        self.wave_mix.set_target(self.waveform as f32);
    }

    pub fn set_env_mod(&mut self, amount: f32) {
        self.env_mod.set_target(amount.clamp(0.0, 1.0));
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend.set_target(blend.clamp(0.0, 1.0));
    }
}

impl Effect for RingMod {
    fn process_block(&mut self, buf: &mut [f32]) {
        if self.bypass.is_dry() {
            return;
        }
        let inv_sr = 1.0 / self.sample_rate;
        for s in buf.iter_mut() {
            let lvl = self.bypass.next_level();
            let x = *s;

            let ax = x.abs();
            let coeff = if ax > self.env { self.env_attack } else { self.env_release };
            self.env = flush_denormal(coeff * self.env + (1.0 - coeff) * ax);

            let mod_freq = (self.freq.next() * (1.0 + self.env * self.env_mod.next() * 4.0)).clamp(2.0, 2_400.0);
            self.phasor.tick(mod_freq * inv_sr);

            let wm = self.wave_mix.next();
            let carrier = if wm <= 0.0 {
                self.phasor.sine()
            } else if wm >= 1.0 {
                self.phasor.triangle()
            } else {
                self.phasor.sine() * (1.0 - wm) + self.phasor.triangle() * wm
            };

            let blend = self.blend.next();
            let active = x * (1.0 - blend) + x * carrier * blend;
            *s = x + lvl * (active - x);
        }
    }

    fn reset(&mut self) {
        self.phasor.phase = 0.0;
        self.env = 0.0;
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
            P_FREQ => self.set_freq_hz(value),
            P_WAVE => self.set_waveform(value.round().max(0.0) as u8),
            P_ENV => self.set_env_mod(value),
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

    #[test]
    fn sidebands_appear_at_sum_and_difference_frequencies() {
        let sr = 48_000.0;
        let mut r = RingMod::new(sr);
        r.set_bypassed(false);
        r.set_freq_hz(300.0);
        r.set_env_mod(0.0);
        r.set_blend(1.0);
        for _ in 0..50 {
            let mut warm = vec![0.0_f32; 1024];
            r.process_block(&mut warm);
        }
        let mut buf: Vec<f32> = (0..48_000).map(|i| 0.5 * (2.0 * PI * 1_000.0 * i as f32 / sr).sin()).collect();
        r.process_block(&mut buf);
        let g = |f: f32| {
            let w = 2.0 * PI * f / sr;
            let c = 2.0 * w.cos();
            let (mut s1, mut s2) = (0.0_f32, 0.0_f32);
            for &v in &buf[24_000..] {
                let s0 = v + c * s1 - s2;
                s2 = s1;
                s1 = s0;
            }
            s1 * s1 + s2 * s2 - c * s1 * s2
        };
        assert!(g(700.0) > 100.0 * g(1_000.0));
        assert!(g(1_300.0) > 100.0 * g(1_000.0));
    }
}
