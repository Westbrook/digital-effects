//! 3-Band Tone EQ + ME-50-style Voicing Presets (Flat, Warm Horn, Presence, Sub-Scoop).
//! Uses 3 biquad filters (Low Shelf @ 130Hz, Peaking Mid @ 850Hz, High Shelf @ 3.5kHz).

use core::f32::consts::PI;
use crate::conditioning::flush_denormal;

#[derive(Copy, Clone)]
struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

impl Biquad {
    const fn identity() -> Self {
        Self {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    fn set_peaking(&mut self, sr: f32, freq: f32, q: f32, gain_db: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * freq / sr;
        let alpha = w0.sin() / (2.0 * q);
        let cos_w0 = w0.cos();
        let a0_inv = 1.0 / (1.0 + alpha / a);

        self.b0 = (1.0 + alpha * a) * a0_inv;
        self.b1 = (-2.0 * cos_w0) * a0_inv;
        self.b2 = (1.0 - alpha * a) * a0_inv;
        self.a1 = (-2.0 * cos_w0) * a0_inv;
        self.a2 = (1.0 - alpha / a) * a0_inv;
    }

    fn set_low_shelf(&mut self, sr: f32, freq: f32, gain_db: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * freq / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 * 0.5 * 2.0_f32.sqrt();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let a0_inv = 1.0 / ((a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha);

        self.b0 = (a * ((a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha)) * a0_inv;
        self.b1 = (2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0)) * a0_inv;
        self.b2 = (a * ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha)) * a0_inv;
        self.a1 = (-2.0 * ((a - 1.0) + (a + 1.0) * cos_w0)) * a0_inv;
        self.a2 = ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha) * a0_inv;
    }

    fn set_high_shelf(&mut self, sr: f32, freq: f32, gain_db: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * freq / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 * 0.5 * 2.0_f32.sqrt();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let a0_inv = 1.0 / ((a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha);

        self.b0 = (a * ((a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha)) * a0_inv;
        self.b1 = (-2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0)) * a0_inv;
        self.b2 = (a * ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha)) * a0_inv;
        self.a1 = (2.0 * ((a - 1.0) - (a + 1.0) * cos_w0)) * a0_inv;
        self.a2 = ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha) * a0_inv;
    }

    #[inline(always)]
    fn process(&mut self, x: f32) -> f32 {
        let y = self.b0 * x + self.z1;
        self.z1 = flush_denormal(self.b1 * x - self.a1 * y + self.z2);
        self.z2 = flush_denormal(self.b2 * x - self.a2 * y);
        y
    }
}

pub struct ToneEq {
    sample_rate: f32,
    low: Biquad,
    mid: Biquad,
    high: Biquad,
    low_db: f32,
    mid_db: f32,
    high_db: f32,
    voicing: u8, // 0: Flat, 1: Warm, 2: Presence, 3: Sub-Scoop
    pub bypassed: bool,
}

impl ToneEq {
    pub fn new(sample_rate: f32) -> Self {
        let mut eq = Self {
            sample_rate: sample_rate.max(8000.0),
            low: Biquad::identity(),
            mid: Biquad::identity(),
            high: Biquad::identity(),
            low_db: 0.0,
            mid_db: 0.0,
            high_db: 0.0,
            voicing: 0,
            bypassed: true,
        };
        eq.update_filters();
        eq
    }

    pub fn set_low_db(&mut self, db: f32) {
        self.low_db = db.clamp(-12.0, 12.0);
        self.update_filters();
    }

    pub fn set_mid_db(&mut self, db: f32) {
        self.mid_db = db.clamp(-12.0, 12.0);
        self.update_filters();
    }

    pub fn set_high_db(&mut self, db: f32) {
        self.high_db = db.clamp(-12.0, 12.0);
        self.update_filters();
    }

    pub fn set_voicing(&mut self, voicing: u8) {
        self.voicing = voicing.min(3);
        self.update_filters();
    }

    fn update_filters(&mut self) {
        let (v_low, v_mid, v_high) = match self.voicing {
            1 => (3.5, -1.5, -3.0),  // Warm Horn
            2 => (-1.5, 2.5, 4.0),   // Presence Cut
            3 => (-4.0, -3.0, 2.0),  // Sub-Scoop
            _ => (0.0, 0.0, 0.0),    // Flat
        };
        self.low.set_low_shelf(self.sample_rate, 130.0, (self.low_db + v_low).clamp(-15.0, 15.0));
        self.mid.set_peaking(self.sample_rate, 850.0, 0.9, (self.mid_db + v_mid).clamp(-15.0, 15.0));
        self.high.set_high_shelf(self.sample_rate, 3500.0, (self.high_db + v_high).clamp(-15.0, 15.0));
    }

    pub fn reset(&mut self) {
        self.low.reset();
        self.mid.reset();
        self.high.reset();
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        if self.bypassed {
            return x;
        }
        let y1 = self.low.process(x);
        let y2 = self.mid.process(y1);
        self.high.process(y2)
    }
}
