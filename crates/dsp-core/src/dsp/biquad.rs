//! RBJ-cookbook biquad filters with click-free coefficient ramping and analytic response.

use super::math::flush_denormal;
use core::f32::consts::PI;

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct Coeffs {
    pub b0: f32,
    pub b1: f32,
    pub b2: f32,
    pub a1: f32,
    pub a2: f32,
}

impl Coeffs {
    pub const IDENTITY: Coeffs = Coeffs { b0: 1.0, b1: 0.0, b2: 0.0, a1: 0.0, a2: 0.0 };

    #[inline]
    fn normalized(b0: f32, b1: f32, b2: f32, a0: f32, a1: f32, a2: f32) -> Self {
        let inv = 1.0 / a0;
        Self { b0: b0 * inv, b1: b1 * inv, b2: b2 * inv, a1: a1 * inv, a2: a2 * inv }
    }

    fn clamp_freq(freq: f32, sr: f32) -> f32 {
        freq.clamp(10.0, sr * 0.45)
    }

    pub fn peaking(sr: f32, freq: f32, q: f32, gain_db: f32) -> Self {
        if gain_db.abs() < 0.005 {
            return Self::IDENTITY;
        }
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * Self::clamp_freq(freq, sr) / sr;
        let alpha = w0.sin() / (2.0 * q.max(0.05));
        let c = w0.cos();
        Self::normalized(1.0 + alpha * a, -2.0 * c, 1.0 - alpha * a, 1.0 + alpha / a, -2.0 * c, 1.0 - alpha / a)
    }

    /// Low shelf; `q` of 0.7071 gives the classic maximally-flat slope.
    pub fn low_shelf(sr: f32, freq: f32, q: f32, gain_db: f32) -> Self {
        if gain_db.abs() < 0.005 {
            return Self::IDENTITY;
        }
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * Self::clamp_freq(freq, sr) / sr;
        let (s, c) = (w0.sin(), w0.cos());
        let alpha = s / (2.0 * q.max(0.05));
        let t = 2.0 * a.sqrt() * alpha;
        Self::normalized(
            a * ((a + 1.0) - (a - 1.0) * c + t),
            2.0 * a * ((a - 1.0) - (a + 1.0) * c),
            a * ((a + 1.0) - (a - 1.0) * c - t),
            (a + 1.0) + (a - 1.0) * c + t,
            -2.0 * ((a - 1.0) + (a + 1.0) * c),
            (a + 1.0) + (a - 1.0) * c - t,
        )
    }

    pub fn high_shelf(sr: f32, freq: f32, q: f32, gain_db: f32) -> Self {
        if gain_db.abs() < 0.005 {
            return Self::IDENTITY;
        }
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * Self::clamp_freq(freq, sr) / sr;
        let (s, c) = (w0.sin(), w0.cos());
        let alpha = s / (2.0 * q.max(0.05));
        let t = 2.0 * a.sqrt() * alpha;
        Self::normalized(
            a * ((a + 1.0) + (a - 1.0) * c + t),
            -2.0 * a * ((a - 1.0) + (a + 1.0) * c),
            a * ((a + 1.0) + (a - 1.0) * c - t),
            (a + 1.0) - (a - 1.0) * c + t,
            2.0 * ((a - 1.0) - (a + 1.0) * c),
            (a + 1.0) - (a - 1.0) * c - t,
        )
    }

    pub fn lowpass(sr: f32, freq: f32, q: f32) -> Self {
        let w0 = 2.0 * PI * Self::clamp_freq(freq, sr) / sr;
        let (s, c) = (w0.sin(), w0.cos());
        let alpha = s / (2.0 * q.max(0.05));
        Self::normalized((1.0 - c) * 0.5, 1.0 - c, (1.0 - c) * 0.5, 1.0 + alpha, -2.0 * c, 1.0 - alpha)
    }

    pub fn highpass(sr: f32, freq: f32, q: f32) -> Self {
        let w0 = 2.0 * PI * Self::clamp_freq(freq, sr) / sr;
        let (s, c) = (w0.sin(), w0.cos());
        let alpha = s / (2.0 * q.max(0.05));
        Self::normalized((1.0 + c) * 0.5, -(1.0 + c), (1.0 + c) * 0.5, 1.0 + alpha, -2.0 * c, 1.0 - alpha)
    }

    pub fn notch(sr: f32, freq: f32, q: f32) -> Self {
        let w0 = 2.0 * PI * Self::clamp_freq(freq, sr) / sr;
        let (s, c) = (w0.sin(), w0.cos());
        let alpha = s / (2.0 * q.max(0.05));
        Self::normalized(1.0, -2.0 * c, 1.0, 1.0 + alpha, -2.0 * c, 1.0 - alpha)
    }

    /// Magnitude response in linear gain at `freq` Hz.
    pub fn magnitude(&self, sr: f32, freq: f32) -> f32 {
        let w = 2.0 * PI * freq / sr;
        let (c1, s1) = (w.cos(), w.sin());
        let (c2, s2) = ((2.0 * w).cos(), (2.0 * w).sin());
        let nr = self.b0 + self.b1 * c1 + self.b2 * c2;
        let ni = -(self.b1 * s1 + self.b2 * s2);
        let dr = 1.0 + self.a1 * c1 + self.a2 * c2;
        let di = -(self.a1 * s1 + self.a2 * s2);
        ((nr * nr + ni * ni) / (dr * dr + di * di).max(1.0e-30)).sqrt()
    }

    pub fn is_identity(&self) -> bool {
        *self == Self::IDENTITY
    }

    /// True when every coefficient is finite and the poles are inside the unit circle.
    pub fn is_stable(&self) -> bool {
        self.a1.is_finite()
            && self.a2.is_finite()
            && self.a2.abs() < 1.0
            && self.a1.abs() < 1.0 + self.a2
            && self.b0.is_finite()
            && self.b1.is_finite()
            && self.b2.is_finite()
    }
}

/// Transposed Direct Form II biquad whose coefficients glide linearly to a new target over a
/// short ramp, so EQ/filter edits never zipper or click.
#[derive(Copy, Clone)]
pub struct Biquad {
    cur: Coeffs,
    target: Coeffs,
    step: Coeffs,
    ramp_left: u32,
    ramp_len: u32,
    z1: f32,
    z2: f32,
}

impl Biquad {
    pub fn new(coeffs: Coeffs, ramp_samples: u32) -> Self {
        Self {
            cur: coeffs,
            target: coeffs,
            step: Coeffs { b0: 0.0, b1: 0.0, b2: 0.0, a1: 0.0, a2: 0.0 },
            ramp_left: 0,
            ramp_len: ramp_samples.max(1),
            z1: 0.0,
            z2: 0.0,
        }
    }

    pub fn identity(ramp_samples: u32) -> Self {
        Self::new(Coeffs::IDENTITY, ramp_samples)
    }

    /// Set target coefficients; they are reached after the configured ramp.
    pub fn set_target(&mut self, c: Coeffs) {
        if !c.is_stable() {
            return;
        }
        let n = self.ramp_len as f32;
        self.target = c;
        self.step = Coeffs {
            b0: (c.b0 - self.cur.b0) / n,
            b1: (c.b1 - self.cur.b1) / n,
            b2: (c.b2 - self.cur.b2) / n,
            a1: (c.a1 - self.cur.a1) / n,
            a2: (c.a2 - self.cur.a2) / n,
        };
        self.ramp_left = self.ramp_len;
    }

    /// Jump straight to the coefficients (used on construction / reset).
    pub fn set_immediate(&mut self, c: Coeffs) {
        if c.is_stable() {
            self.cur = c;
            self.target = c;
            self.ramp_left = 0;
        }
    }

    pub fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    /// True when the filter is exactly transparent and holds no state: safe to skip entirely.
    #[inline(always)]
    pub fn is_idle_identity(&self) -> bool {
        self.ramp_left == 0 && self.cur == Coeffs::IDENTITY && self.z1 == 0.0 && self.z2 == 0.0
    }

    #[inline(always)]
    pub fn is_settled_identity(&self) -> bool {
        self.ramp_left == 0 && self.cur == Coeffs::IDENTITY
    }

    pub fn current(&self) -> Coeffs {
        self.cur
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        if self.ramp_left > 0 {
            self.ramp_left -= 1;
            if self.ramp_left == 0 {
                self.cur = self.target;
            } else {
                self.cur.b0 += self.step.b0;
                self.cur.b1 += self.step.b1;
                self.cur.b2 += self.step.b2;
                self.cur.a1 += self.step.a1;
                self.cur.a2 += self.step.a2;
            }
        }
        let c = &self.cur;
        let y = c.b0 * x + self.z1;
        self.z1 = flush_denormal(c.b1 * x - c.a1 * y + self.z2);
        self.z2 = flush_denormal(c.b2 * x - c.a2 * y);
        y
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peaking_gain_matches_request_at_center() {
        let sr = 48_000.0;
        for &g in &[-12.0_f32, -3.0, 3.0, 9.0] {
            let c = Coeffs::peaking(sr, 1_000.0, 1.2, g);
            let db = 20.0 * c.magnitude(sr, 1_000.0).log10();
            assert!((db - g).abs() < 0.01, "gain {g} measured {db}");
            assert!(c.is_stable());
        }
    }

    #[test]
    fn shelves_reach_target_gain_far_from_corner() {
        let sr = 48_000.0;
        let lo = Coeffs::low_shelf(sr, 200.0, 0.707, 6.0);
        assert!((20.0 * lo.magnitude(sr, 20.0).log10() - 6.0).abs() < 0.1);
        let hi = Coeffs::high_shelf(sr, 4_000.0, 0.707, -6.0);
        assert!((20.0 * hi.magnitude(sr, 20_000.0).log10() + 6.0).abs() < 0.2);
    }

    #[test]
    fn coefficient_ramp_has_no_discontinuity() {
        let sr = 48_000.0;
        let mut bq = Biquad::new(Coeffs::peaking(sr, 800.0, 1.0, 0.0), 256);
        bq.set_target(Coeffs::peaking(sr, 800.0, 1.0, 12.0));
        let mut prev = 0.0;
        let mut max_jump: f32 = 0.0;
        for n in 0..2_000 {
            let x = (2.0 * PI * 200.0 * n as f32 / sr).sin() * 0.5;
            let y = bq.process(x);
            max_jump = max_jump.max((y - prev).abs());
            prev = y;
        }
        assert!(max_jump < 0.2, "max sample jump {max_jump}");
    }
}
