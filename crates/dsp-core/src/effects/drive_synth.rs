//! ME-50-inspired Overdrive / Fuzz / Square-Wave Synth with Clean Blend & Tone LPF.

use core::f32::consts::PI;
use crate::conditioning::flush_denormal;

pub struct DriveSynth {
    sample_rate: f32,
    mode: u8,     // 0: Warm OD, 1: Brass Fuzz, 2: Square Synth
    drive: f32,   // 0.0..1.0
    tone_hz: f32, // 600..8000 Hz
    tone_coeff: f32,
    tone_z1: f32,
    blend: f32,   // 0.0..1.0
    pub bypassed: bool,
}

impl DriveSynth {
    pub fn new(sample_rate: f32) -> Self {
        let mut d = Self {
            sample_rate: sample_rate.max(8000.0),
            mode: 0,
            drive: 0.45,
            tone_hz: 3200.0,
            tone_coeff: 0.5,
            tone_z1: 0.0,
            blend: 0.55,
            bypassed: true,
        };
        d.update_tone();
        d
    }

    pub fn set_mode(&mut self, mode: u8) {
        self.mode = mode.min(2);
    }

    pub fn set_drive(&mut self, drive: f32) {
        self.drive = drive.clamp(0.0, 1.0);
    }

    pub fn set_tone_hz(&mut self, hz: f32) {
        self.tone_hz = hz.clamp(600.0, 8000.0);
        self.update_tone();
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend = blend.clamp(0.0, 1.0);
    }

    fn update_tone(&mut self) {
        let rc = 1.0 / (2.0 * PI * self.tone_hz);
        let dt = 1.0 / self.sample_rate;
        self.tone_coeff = dt / (rc + dt);
    }

    pub fn reset(&mut self) {
        self.tone_z1 = 0.0;
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        if self.bypassed {
            return x;
        }

        let gain = 1.0 + self.drive * 18.0;
        let driven = x * gain;

        let shaped = match self.mode {
            0 => {
                // Warm Overdrive (asymmetric soft clip)
                (driven * 0.9).tanh() * 0.65
            }
            1 => {
                // Brass Fuzz (harder saturation + octave-ish asymmetry)
                let asym = driven + 0.12 * driven * driven;
                asym.clamp(-1.2, 1.2).tanh() * 0.55
            }
            _ => {
                // ME-50 Square Synth: gated comparator + smooth edge
                let gate_thresh = 0.015;
                if x.abs() < gate_thresh {
                    0.0
                } else {
                    (driven * 4.0).tanh() * 0.45
                }
            }
        };

        self.tone_z1 = flush_denormal(self.tone_z1 + self.tone_coeff * (shaped - self.tone_z1));
        x * (1.0 - self.blend) + self.tone_z1 * self.blend
    }
}
