//! Expressive Ring Modulator with sine/triangle carrier and envelope-following frequency sweep.

use core::f32::consts::PI;
use crate::conditioning::flush_denormal;

pub struct RingMod {
    sample_rate: f32,
    phase: f32,
    env: f32,
    env_attack: f32,
    env_release: f32,

    // Parameters
    freq_hz: f32,
    waveform: u8, // 0 = Sine, 1 = Triangle
    env_mod: f32, // 0.0..1.0 (sweeps carrier freq up with horn dynamics)
    blend: f32,
    pub bypassed: bool,
}

impl RingMod {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        Self {
            sample_rate: sr,
            phase: 0.0,
            env: 0.0,
            env_attack: (-1.0 / (0.008 * sr)).exp(),
            env_release: (-1.0 / (0.140 * sr)).exp(),
            freq_hz: 110.0,
            waveform: 0,
            env_mod: 0.25,
            blend: 0.5,
            bypassed: true,
        }
    }

    pub fn set_freq_hz(&mut self, hz: f32) {
        self.freq_hz = hz.clamp(2.0, 1200.0);
    }

    pub fn set_waveform(&mut self, waveform: u8) {
        self.waveform = if waveform == 0 { 0 } else { 1 };
    }

    pub fn set_env_mod(&mut self, amount: f32) {
        self.env_mod = amount.clamp(0.0, 1.0);
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend = blend.clamp(0.0, 1.0);
    }

    pub fn reset(&mut self) {
        self.phase = 0.0;
        self.env = 0.0;
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        let abs_x = x.abs();
        let coeff = if abs_x > self.env {
            self.env_attack
        } else {
            self.env_release
        };
        self.env = flush_denormal(coeff * self.env + (1.0 - coeff) * abs_x);

        let mod_freq = (self.freq_hz * (1.0 + self.env * self.env_mod * 4.0)).clamp(2.0, 2400.0);
        self.phase = (self.phase + mod_freq / self.sample_rate).fract();

        let carrier = if self.waveform == 0 {
            (2.0 * PI * self.phase).sin()
        } else {
            // Triangle wave in [-1, 1]
            1.0 - 4.0 * (self.phase - 0.5).abs()
        };

        if self.bypassed {
            x
        } else {
            let wet = x * carrier;
            x * (1.0 - self.blend) + wet * self.blend
        }
    }
}
