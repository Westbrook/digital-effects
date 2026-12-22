//! Brass-tuned RMS/Peak Compressor with parallel Clean Blend.
//! Allocation-free and real-time safe.

use crate::conditioning::{db_to_linear, flush_denormal, linear_to_db};

pub struct Compressor {
    sample_rate: f32,
    env: f32,
    attack_coeff: f32,
    release_coeff: f32,

    // Parameters
    sustain: f32,   // 0.0..1.0 -> threshold -10..-42 dB, ratio 2:1..8:1
    attack_ms: f32, // 2..50 ms
    level_db: f32,  // -6..+12 dB
    blend: f32,     // 0.0..1.0
    pub bypassed: bool,
}

impl Compressor {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let mut c = Self {
            sample_rate: sr,
            env: 0.0,
            attack_coeff: 0.9,
            release_coeff: (-1.0 / (0.120 * sr)).exp(),
            sustain: 0.45,
            attack_ms: 12.0,
            level_db: 2.0,
            blend: 0.75,
            bypassed: true,
        };
        c.set_attack_ms(12.0);
        c
    }

    pub fn set_sustain(&mut self, sustain: f32) {
        self.sustain = sustain.clamp(0.0, 1.0);
    }

    pub fn set_attack_ms(&mut self, ms: f32) {
        self.attack_ms = ms.clamp(2.0, 50.0);
        self.attack_coeff = (-1.0 / (self.attack_ms * 0.001 * self.sample_rate)).exp();
    }

    pub fn set_level_db(&mut self, db: f32) {
        self.level_db = db.clamp(-6.0, 12.0);
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend = blend.clamp(0.0, 1.0);
    }

    pub fn reset(&mut self) {
        self.env = 0.0;
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        let abs_x = x.abs();
        let coeff = if abs_x > self.env {
            self.attack_coeff
        } else {
            self.release_coeff
        };
        self.env = flush_denormal(coeff * self.env + (1.0 - coeff) * abs_x);

        if self.bypassed {
            return x;
        }

        let thresh_db = -10.0 - self.sustain * 32.0;
        let ratio = 2.0 + self.sustain * 6.0;
        let env_db = linear_to_db(self.env);

        let gr_db = if env_db > thresh_db {
            (thresh_db - env_db) * (1.0 - 1.0 / ratio)
        } else {
            0.0
        };

        let gain = db_to_linear(gr_db + self.level_db);
        let wet = x * gain;
        x * (1.0 - self.blend) + wet * self.blend
    }
}
