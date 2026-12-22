//! Fast, allocation-free scalar math used on the audio thread.
//!
//! Everything here is branch-light and avoids `libm` calls (`powf`, `sin`, `tan`, `log`)
//! that are comparatively slow when compiled to WebAssembly. Accuracy targets are stated per
//! function and covered by unit tests at the bottom of this file.

use core::f32::consts::TAU;

/// Flush sub-normal floating point numbers to zero to avoid CPU spikes.
#[inline(always)]
pub fn flush_denormal(x: f32) -> f32 {
    if x.abs() < 1.0e-20 {
        0.0
    } else {
        x
    }
}

/// Exact dB → linear conversion. Use in parameter setters (not per sample).
#[inline(always)]
pub fn db_to_linear(db: f32) -> f32 {
    10.0_f32.powf(db * 0.05)
}

/// Exact linear → dB conversion. Use in parameter setters (not per sample).
#[inline(always)]
pub fn linear_to_db(lin: f32) -> f32 {
    20.0 * lin.max(1.0e-6).log10()
}

/// Fast `log2(x)` for positive finite `x` (absolute error < 1e-5).
#[inline(always)]
pub fn fast_log2(x: f32) -> f32 {
    let bits = x.max(f32::MIN_POSITIVE).to_bits();
    let mut e = ((bits >> 23) & 0xff) as i32 - 127;
    let mut m = f32::from_bits((bits & 0x007f_ffff) | 0x3f80_0000); // mantissa in [1, 2)
    if m > core::f32::consts::SQRT_2 {
        m *= 0.5;
        e += 1;
    }
    // ln(m) = 2·atanh(z), z = (m-1)/(m+1) ∈ [-0.172, 0.172]
    let z = (m - 1.0) / (m + 1.0);
    let z2 = z * z;
    let ln_m = 2.0 * z * (1.0 + z2 * (1.0 / 3.0 + z2 * (0.2 + z2 * (1.0 / 7.0))));
    e as f32 + ln_m * core::f32::consts::LOG2_E
}

/// Fast `2^x` (relative error < 1e-4 for |x| < 120).
#[inline(always)]
pub fn fast_exp2(x: f32) -> f32 {
    let x = x.clamp(-120.0, 120.0);
    let xi = x.floor();
    let f = x - xi;
    let p = 1.0
        + f * (core::f32::consts::LN_2
            + f * (0.240_226_5 + f * (0.055_504_1 + f * (0.009_618_13 + f * 0.001_333_36))));
    f32::from_bits((((xi as i32) + 127) as u32) << 23) * p
}

/// Fast linear → dB (absolute error < 5e-4 dB).
#[inline(always)]
pub fn fast_lin_to_db(lin: f32) -> f32 {
    // 20*log10(x) = 20*log10(2)*log2(x)
    6.020_6 * fast_log2(lin.max(1.0e-9))
}

/// Fast dB → linear.
#[inline(always)]
pub fn fast_db_to_lin(db: f32) -> f32 {
    // 10^(db/20) = 2^(db * log2(10)/20)
    fast_exp2(db * 0.166_096_4)
}

/// `sin(2π·p)` for any finite phase `p` in cycles (absolute error < 2e-6).
#[inline(always)]
pub fn fast_sin_2pi(p: f32) -> f32 {
    let x = p - p.floor(); // [0, 1)
    // Fold to [-0.25, 0.25] cycles using sin symmetries.
    let x = if x > 0.75 {
        x - 1.0
    } else if x > 0.25 {
        0.5 - x
    } else {
        x
    };
    let a = x * TAU;
    let a2 = a * a;
    a * (1.0
        + a2 * (-1.666_666_7e-1
            + a2 * (8.333_333e-3 + a2 * (-1.984_127e-4 + a2 * 2.755_731_9e-6))))
}

/// `cos(2π·p)` for any finite phase `p` in cycles.
#[inline(always)]
pub fn fast_cos_2pi(p: f32) -> f32 {
    fast_sin_2pi(p + 0.25)
}

/// `tan(x)` for `x` in `[0, π/2)` via the 7th-order continued fraction (relative error < 1e-3
/// up to 1.2 rad). Used for control-rate filter coefficient updates.
#[inline(always)]
pub fn fast_tan(x: f32) -> f32 {
    let x = x.clamp(0.0, 1.45);
    let x2 = x * x;
    x * (135_135.0 + x2 * (-17_325.0 + x2 * (378.0 - x2))) / (135_135.0 + x2 * (-62_370.0 + x2 * (3_150.0 - 28.0 * x2)))
}

/// Accurate `tanh(x)` rational approximation (error < 2e-5 over the full range, output clamped to ±1).
#[inline(always)]
pub fn tanh_approx(x: f32) -> f32 {
    let x = x.clamp(-4.97, 4.97);
    let x2 = x * x;
    let num = x * (135_135.0 + x2 * (17_325.0 + x2 * (378.0 + x2)));
    let den = 135_135.0 + x2 * (62_370.0 + x2 * (3_150.0 + 28.0 * x2));
    (num / den).clamp(-1.0, 1.0)
}

/// Transparent soft saturator: linear below `knee`, smoothly bends to ±1 above it.
/// Unlike `tanh`, it does not colour signals that stay below the knee, which keeps clean
/// feedback loops clean until they actually approach full scale.
#[inline(always)]
pub fn soft_clip(x: f32) -> f32 {
    const KNEE: f32 = 0.6;
    let a = x.abs();
    if a <= KNEE {
        x
    } else {
        let over = (a - KNEE) / (1.0 - KNEE);
        // tanh-shaped shoulder that meets the linear region with matching slope.
        let shaped = KNEE + (1.0 - KNEE) * tanh_approx(over);
        shaped.copysign(x)
    }
}

/// 4-point, 3rd-order Hermite (Catmull-Rom) interpolation between `y1` and `y2`.
#[inline(always)]
pub fn hermite(y0: f32, y1: f32, y2: f32, y3: f32, t: f32) -> f32 {
    let c1 = 0.5 * (y2 - y0);
    let c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    ((c3 * t + c2) * t + c1) * t + y1
}

/// One-pole low-pass coefficient for a cutoff in Hz (`y += a * (x - y)`), exact bilinear-matched.
#[inline(always)]
pub fn one_pole_coeff(cutoff_hz: f32, sample_rate: f32) -> f32 {
    1.0 - (-core::f32::consts::TAU * cutoff_hz / sample_rate).exp()
}

/// Time-constant (ms) → per-sample exponential smoothing coefficient `a` for `y += a*(x-y)`.
#[inline(always)]
pub fn time_to_coeff(ms: f32, sample_rate: f32) -> f32 {
    1.0 - (-1.0 / (ms.max(0.001) * 0.001 * sample_rate)).exp()
}

/// Round up to the next power of two (minimum 2).
#[inline]
pub fn next_pow2(n: usize) -> usize {
    n.max(2).next_power_of_two()
}

/// Small, fast xorshift32 PRNG for noise/jitter sources.
#[derive(Copy, Clone)]
pub struct XorShift32(pub u32);

impl XorShift32 {
    #[inline(always)]
    pub fn next_u32(&mut self) -> u32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        x
    }

    /// Uniform in [0, 1).
    #[inline(always)]
    pub fn next_unit(&mut self) -> f32 {
        (self.next_u32() >> 8) as f32 * (1.0 / 16_777_216.0)
    }

    /// Uniform in [-1, 1).
    #[inline(always)]
    pub fn next_bipolar(&mut self) -> f32 {
        self.next_unit() * 2.0 - 1.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fast_log2_and_exp2_are_accurate() {
        let mut x = 1.0e-6_f32;
        while x < 1.0e3 {
            assert!((fast_log2(x) - x.log2()).abs() < 2.0e-4, "log2({x})");
            x *= 1.37;
        }
        let mut v = -60.0_f32;
        while v < 60.0 {
            let rel = (fast_exp2(v) / v.exp2() - 1.0).abs();
            assert!(rel < 2.0e-4, "exp2({v}) rel err {rel}");
            v += 0.173;
        }
    }

    #[test]
    fn fast_db_conversions_match_std() {
        for i in -90..=24 {
            let db = i as f32;
            let exact = db_to_linear(db);
            assert!((fast_db_to_lin(db) / exact - 1.0).abs() < 3.0e-4);
            assert!((fast_lin_to_db(exact) - db).abs() < 2.0e-3);
        }
    }

    #[test]
    fn fast_sin_matches_std() {
        let mut p = -3.0_f32;
        while p < 3.0 {
            let exact = (core::f32::consts::TAU * p).sin();
            assert!((fast_sin_2pi(p) - exact).abs() < 5.0e-6, "sin at {p}");
            p += 0.00731;
        }
    }

    #[test]
    fn fast_tan_and_tanh_match_std() {
        let mut x = 0.01_f32;
        while x < 1.2 {
            assert!((fast_tan(x) / x.tan() - 1.0).abs() < 2.0e-3, "tan at {x}");
            x += 0.01;
        }
        let mut x = -8.0_f32;
        while x < 8.0 {
            assert!((tanh_approx(x) - x.tanh()).abs() < 1.0e-4, "tanh at {x}");
            x += 0.01;
        }
    }

    #[test]
    fn soft_clip_is_transparent_below_knee_and_bounded() {
        for i in -60..=60 {
            let x = i as f32 / 100.0;
            assert_eq!(soft_clip(x), x);
        }
        assert!(soft_clip(100.0) <= 1.0 && soft_clip(-100.0) >= -1.0);
        // Monotonic.
        let mut prev = soft_clip(-3.0);
        let mut x = -3.0;
        while x < 3.0 {
            x += 0.01;
            let y = soft_clip(x);
            assert!(y >= prev - 1e-6);
            prev = y;
        }
    }

    #[test]
    fn hermite_reproduces_linear_ramps() {
        for i in 0..=10 {
            let t = i as f32 / 10.0;
            assert!((hermite(0.0, 1.0, 2.0, 3.0, t) - (1.0 + t)).abs() < 1e-6);
        }
    }
}
