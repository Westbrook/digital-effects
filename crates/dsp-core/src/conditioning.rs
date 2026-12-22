//! Input & output signal conditioning for brass microphone processing.
//! All structs are allocation-free and safe for real-time audio callbacks.

use core::f32::consts::PI;

/// Flush sub-normal floating point numbers to zero to avoid CPU spikes.
#[inline(always)]
pub fn flush_denormal(x: f32) -> f32 {
    if x.abs() < 1.0e-20 {
        0.0
    } else {
        x
    }
}

#[inline(always)]
pub fn db_to_linear(db: f32) -> f32 {
    10.0_f32.powf(db * 0.05)
}

#[inline(always)]
pub fn linear_to_db(lin: f32) -> f32 {
    20.0 * lin.max(1.0e-6).log10()
}

/// 2nd-order Butterworth High-Pass Filter (biquad, Direct Form II Transposed).
pub struct HighPassFilter {
    sample_rate: f32,
    cutoff_hz: f32,
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

impl HighPassFilter {
    pub fn new(sample_rate: f32, cutoff_hz: f32) -> Self {
        let mut hpf = Self {
            sample_rate: sample_rate.max(8000.0),
            cutoff_hz: cutoff_hz.clamp(20.0, 300.0),
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
            z1: 0.0,
            z2: 0.0,
        };
        hpf.update_coefficients();
        hpf
    }

    pub fn set_cutoff(&mut self, cutoff_hz: f32) {
        let clamped = cutoff_hz.clamp(20.0, 300.0);
        if (clamped - self.cutoff_hz).abs() > 0.1 {
            self.cutoff_hz = clamped;
            self.update_coefficients();
        }
    }

    pub fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    fn update_coefficients(&mut self) {
        let w0 = 2.0 * PI * self.cutoff_hz / self.sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let q = core::f32::consts::FRAC_1_SQRT_2;
        let alpha = sin_w0 / (2.0 * q);
        let a0_inv = 1.0 / (1.0 + alpha);

        self.b0 = ((1.0 + cos_w0) * 0.5) * a0_inv;
        self.b1 = (-(1.0 + cos_w0)) * a0_inv;
        self.b2 = ((1.0 + cos_w0) * 0.5) * a0_inv;
        self.a1 = (-2.0 * cos_w0) * a0_inv;
        self.a2 = (1.0 - alpha) * a0_inv;
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        let y = self.b0 * x + self.z1;
        self.z1 = flush_denormal(self.b1 * x - self.a1 * y + self.z2);
        self.z2 = flush_denormal(self.b2 * x - self.a2 * y);
        y
    }
}

/// Smooth RMS/Peak noise gate tuned for brass mic bleed and laptop mic noise floors.
pub struct NoiseGate {
    threshold_lin: f32,
    envelope: f32,
    gain: f32,
    env_attack: f32,
    env_release: f32,
    gain_attack: f32,
    gain_release: f32,
    pub is_open: bool,
}

impl NoiseGate {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        Self {
            threshold_lin: db_to_linear(-55.0),
            envelope: 0.0,
            gain: 0.0,
            env_attack: (-1.0 / (0.002 * sr)).exp(),
            env_release: (-1.0 / (0.040 * sr)).exp(),
            gain_attack: (-1.0 / (0.003 * sr)).exp(),
            gain_release: (-1.0 / (0.120 * sr)).exp(),
            is_open: false,
        }
    }

    pub fn set_threshold_db(&mut self, db: f32) {
        self.threshold_lin = db_to_linear(db.clamp(-90.0, -6.0));
    }

    pub fn reset(&mut self) {
        self.envelope = 0.0;
        self.gain = 0.0;
        self.is_open = false;
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        let abs_x = x.abs();
        let coeff = if abs_x > self.envelope {
            self.env_attack
        } else {
            self.env_release
        };
        self.envelope = flush_denormal(coeff * self.envelope + (1.0 - coeff) * abs_x);

        // Hysteresis: open at threshold, close at -4 dB below threshold
        let open_thresh = self.threshold_lin;
        let close_thresh = self.threshold_lin * 0.63;
        if self.envelope >= open_thresh {
            self.is_open = true;
        } else if self.envelope < close_thresh {
            self.is_open = false;
        }

        let target_gain = if self.is_open { 1.0 } else { 0.0 };
        let g_coeff = if target_gain > self.gain {
            self.gain_attack
        } else {
            self.gain_release
        };
        self.gain = flush_denormal(g_coeff * self.gain + (1.0 - g_coeff) * target_gain);
        x * self.gain
    }
}

/// Fast brickwall safety limiter capped at -0.5 dBFS (~0.944) to protect headphones and amps.
pub struct SafetyLimiter {
    ceiling: f32,
    envelope: f32,
    release_coeff: f32,
}

impl SafetyLimiter {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        Self {
            ceiling: db_to_linear(-0.5),
            envelope: 0.0,
            release_coeff: (-1.0 / (0.060 * sr)).exp(),
        }
    }

    pub fn reset(&mut self) {
        self.envelope = 0.0;
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        let abs_x = x.abs();
        if abs_x > self.envelope {
            // Instant attack on peaks
            self.envelope = abs_x;
        } else {
            self.envelope = flush_denormal(self.release_coeff * self.envelope + (1.0 - self.release_coeff) * abs_x);
        }

        let gain = if self.envelope > self.ceiling {
            self.ceiling / self.envelope
        } else {
            1.0
        };
        let limited = x * gain;
        // Hard safety clamp against single-sample inter-block spikes or NaN
        if limited.is_finite() {
            limited.clamp(-self.ceiling, self.ceiling)
        } else {
            0.0
        }
    }
}
