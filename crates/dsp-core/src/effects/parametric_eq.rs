//! Deep 4-Band Parametric EQ (Low Shelf, Low-Mid Bell, High-Mid Bell, High Shelf).
//! Uses RBJ Audio EQ Cookbook biquad filters with per-sample Direct Form II Transposed processing.

use crate::conditioning::flush_denormal;
use core::f32::consts::PI;

#[derive(Copy, Clone)]
enum BandType {
    LowShelf,
    Peaking,
    HighShelf,
}

#[derive(Copy, Clone)]
struct EqBand {
    band_type: BandType,
    freq_hz: f32,
    gain_db: f32,
    q: f32,
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

impl EqBand {
    fn new(band_type: BandType, freq_hz: f32, gain_db: f32, q: f32, sample_rate: f32) -> Self {
        let mut band = Self {
            band_type,
            freq_hz,
            gain_db,
            q,
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
            z1: 0.0,
            z2: 0.0,
        };
        band.update(sample_rate);
        band
    }

    fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    fn update(&mut self, sample_rate: f32) {
        let sr = sample_rate.max(8000.0);
        let freq = self.freq_hz.clamp(25.0, sr * 0.45);
        let db = self.gain_db.clamp(-15.0, 15.0);
        let q = self.q.clamp(0.35, 10.0);

        let a = 10.0_f32.powf(db / 40.0);
        let w0 = 2.0 * PI * freq / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q);

        let (b0, b1, b2, a0, a1, a2) = match self.band_type {
            BandType::Peaking => (
                1.0 + alpha * a,
                -2.0 * cos_w0,
                1.0 - alpha * a,
                1.0 + alpha / a,
                -2.0 * cos_w0,
                1.0 - alpha / a,
            ),
            BandType::LowShelf => {
                let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
                (
                    a * ((a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha),
                    2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0),
                    a * ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha),
                    (a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha,
                    -2.0 * ((a - 1.0) + (a + 1.0) * cos_w0),
                    (a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha,
                )
            }
            BandType::HighShelf => {
                let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
                (
                    a * ((a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha),
                    -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0),
                    a * ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha),
                    (a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha,
                    2.0 * ((a - 1.0) - (a + 1.0) * cos_w0),
                    (a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha,
                )
            }
        };

        let inv_a0 = 1.0 / a0;
        self.b0 = b0 * inv_a0;
        self.b1 = b1 * inv_a0;
        self.b2 = b2 * inv_a0;
        self.a1 = a1 * inv_a0;
        self.a2 = a2 * inv_a0;
    }

    #[inline(always)]
    fn process(&mut self, x: f32) -> f32 {
        let y = self.b0 * x + self.z1;
        self.z1 = flush_denormal(self.b1 * x - self.a1 * y + self.z2);
        self.z2 = flush_denormal(self.b2 * x - self.a2 * y);
        y
    }
}

pub struct ParametricEq {
    sample_rate: f32,
    bands: [EqBand; 4],
    pub bypassed: bool,
}

impl ParametricEq {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        Self {
            sample_rate: sr,
            bands: [
                EqBand::new(BandType::LowShelf, 110.0, 0.0, 0.75, sr),
                EqBand::new(BandType::Peaking, 420.0, 0.0, 1.4, sr),
                EqBand::new(BandType::Peaking, 1800.0, 0.0, 1.4, sr),
                EqBand::new(BandType::HighShelf, 4800.0, 0.0, 0.75, sr),
            ],
            bypassed: true,
        }
    }

    pub fn set_band_freq(&mut self, band: usize, freq_hz: f32) {
        if band < 4 {
            self.bands[band].freq_hz = freq_hz;
            self.bands[band].update(self.sample_rate);
        }
    }

    pub fn set_band_gain(&mut self, band: usize, gain_db: f32) {
        if band < 4 {
            self.bands[band].gain_db = gain_db;
            self.bands[band].update(self.sample_rate);
        }
    }

    pub fn set_band_q(&mut self, band: usize, q: f32) {
        if band < 4 {
            self.bands[band].q = q;
            self.bands[band].update(self.sample_rate);
        }
    }

    pub fn reset(&mut self) {
        for b in &mut self.bands {
            b.reset();
        }
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        if self.bypassed {
            return x;
        }
        let mut s = x;
        s = self.bands[0].process(s);
        s = self.bands[1].process(s);
        s = self.bands[2].process(s);
        self.bands[3].process(s)
    }
}
