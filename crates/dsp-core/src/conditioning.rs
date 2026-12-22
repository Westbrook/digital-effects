//! Input & output signal conditioning for brass microphone processing.
//! All structs are allocation-free in the audio path and safe for real-time callbacks.

pub use crate::dsp::math::{db_to_linear, flush_denormal, linear_to_db};
use crate::dsp::{Biquad, Coeffs};

const BUTTERWORTH_Q: f32 = core::f32::consts::FRAC_1_SQRT_2;

/// 2nd-order Butterworth high-pass. Cutoff changes glide (no zipper noise on the slider).
pub struct HighPassFilter {
    sample_rate: f32,
    cutoff_hz: f32,
    filter: Biquad,
}

impl HighPassFilter {
    pub fn new(sample_rate: f32, cutoff_hz: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let cutoff = cutoff_hz.clamp(20.0, 300.0);
        Self {
            sample_rate: sr,
            cutoff_hz: cutoff,
            filter: Biquad::new(Coeffs::highpass(sr, cutoff, BUTTERWORTH_Q), (0.010 * sr) as u32),
        }
    }

    pub fn set_cutoff(&mut self, cutoff_hz: f32) {
        let clamped = cutoff_hz.clamp(20.0, 300.0);
        if (clamped - self.cutoff_hz).abs() > 0.1 {
            self.cutoff_hz = clamped;
            self.filter.set_target(Coeffs::highpass(self.sample_rate, clamped, BUTTERWORTH_Q));
        }
    }

    pub fn reset(&mut self) {
        self.filter.reset();
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        self.filter.process(x)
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
        let coeff = if abs_x > self.envelope { self.env_attack } else { self.env_release };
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
        let g_coeff = if target_gain > self.gain { self.gain_attack } else { self.gain_release };
        self.gain = flush_denormal(g_coeff * self.gain + (1.0 - g_coeff) * target_gain);
        x * self.gain
    }
}

/// Look-ahead brickwall safety limiter capped at -0.5 dBFS (~0.944) to protect headphones and amps.
///
/// A 1 ms look-ahead lets the gain glide down *before* a peak arrives (a linear ramp, built from a
/// sliding minimum smoothed by a boxcar), so loud transients are turned down rather than clipped.
/// The final hard clamp only exists as a last-resort guard against NaN and numerical surprises.
pub struct SafetyLimiter {
    ceiling: f32,
    n: usize,
    audio: Box<[f32]>,
    targets: Box<[f32]>,
    mins: Box<[f32]>,
    idx: usize,
    min_val: f32,
    min_age: usize,
    box_sum: f64,
    release_coeff: f32,
    release_gain: f32,
    /// Number of samples the last-resort hard clamp had to catch (diagnostic; should stay ~0).
    pub guard_hits: u32,
}

impl SafetyLimiter {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let n = ((0.001 * sr) as usize).max(8);
        Self {
            ceiling: db_to_linear(-0.5),
            n,
            audio: vec![0.0; n].into_boxed_slice(),
            targets: vec![1.0; n].into_boxed_slice(),
            mins: vec![1.0; n].into_boxed_slice(),
            idx: 0,
            min_val: 1.0,
            min_age: 0,
            box_sum: n as f64,
            release_coeff: 1.0 - (-1.0 / (0.060 * sr)).exp(),
            release_gain: 1.0,
            guard_hits: 0,
        }
    }

    /// Added latency in samples (≈1 ms).
    pub fn latency_samples(&self) -> usize {
        self.n - 1
    }

    pub fn reset(&mut self) {
        self.audio.fill(0.0);
        self.targets.fill(1.0);
        self.mins.fill(1.0);
        self.idx = 0;
        self.min_val = 1.0;
        self.min_age = 0;
        self.box_sum = self.n as f64;
        self.release_gain = 1.0;
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        let x = if x.is_finite() { x } else { 0.0 };
        let n = self.n;
        let abs_x = x.abs();
        let target = if abs_x > self.ceiling { self.ceiling / abs_x } else { 1.0 };

        // Audio delayed by `n - 1` samples, paired with the gain computed from `n` targets.
        self.audio[self.idx] = x;
        let delayed = self.audio[if self.idx + 1 == n { 0 } else { self.idx + 1 }];
        self.targets[self.idx] = target;

        // Sliding minimum over the last `n` targets (recompute only when the min expires).
        if target <= self.min_val {
            self.min_val = target;
            self.min_age = 0;
        } else {
            self.min_age += 1;
            if self.min_age >= n {
                let mut m = target;
                let mut age = 0;
                for k in 0..n {
                    // k = 0 is the newest sample (just written at idx).
                    let v = self.targets[(self.idx + n - k) % n];
                    if v < m {
                        m = v;
                        age = k;
                    }
                }
                self.min_val = m;
                self.min_age = age;
            }
        }

        // Boxcar average of the sliding minimum → linear attack ramps.
        self.box_sum += (self.min_val - self.mins[self.idx]) as f64;
        self.mins[self.idx] = self.min_val;
        let attack_gain = (self.box_sum / n as f64) as f32;

        // Release stage: follow the attack ramp down instantly, recover exponentially.
        if attack_gain < self.release_gain {
            self.release_gain = attack_gain;
        } else {
            self.release_gain += (1.0 - self.release_gain) * self.release_coeff;
            if self.release_gain > attack_gain {
                self.release_gain = attack_gain;
            }
        }
        self.idx += 1;
        if self.idx == n {
            self.idx = 0;
        }

        let y = delayed * self.release_gain;
        if y.abs() > self.ceiling * 1.000_01 {
            self.guard_hits = self.guard_hits.saturating_add(1);
        }
        y.clamp(-self.ceiling, self.ceiling)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limiter_never_exceeds_ceiling_and_rarely_clamps() {
        let sr = 48_000.0;
        let mut lim = SafetyLimiter::new(sr);
        let ceiling = db_to_linear(-0.5);
        let mut peak = 0.0_f32;
        for n in 0..96_000 {
            // Loud burst starting at 1 s: 3.0 amplitude 440 Hz.
            let amp = if n > 48_000 { 3.0 } else { 0.2 };
            let x = amp * (n as f32 * core::f32::consts::TAU * 440.0 / sr).sin();
            let y = lim.process(x);
            peak = peak.max(y.abs());
        }
        assert!(peak <= ceiling + 1e-6);
        // The look-ahead ramp should handle nearly everything; hard clamping stays negligible.
        assert!(lim.guard_hits < 10, "hard-clamped samples: {}", lim.guard_hits);
    }

    #[test]
    fn limiter_is_transparent_below_ceiling_after_latency() {
        let sr = 48_000.0;
        let mut lim = SafetyLimiter::new(sr);
        let lat = lim.latency_samples();
        let input: Vec<f32> = (0..4800).map(|n| 0.5 * (n as f32 * 0.05).sin()).collect();
        let out: Vec<f32> = input.iter().map(|&x| lim.process(x)).collect();
        for n in 100..4800 {
            assert!((out[n] - input[n - lat]).abs() < 1e-5, "n={n}");
        }
    }

    #[test]
    fn limiter_recovers_after_a_peak() {
        let mut lim = SafetyLimiter::new(48_000.0);
        for n in 0..2000 {
            let x = if n == 100 { 4.0 } else { 0.3 };
            lim.process(x);
        }
        for _ in 0..(48_000 / 2) {
            lim.process(0.3);
        }
        let y = lim.process(0.3);
        assert!((y - 0.3).abs() < 1e-3);
    }

    #[test]
    fn limiter_survives_nan() {
        let mut lim = SafetyLimiter::new(48_000.0);
        assert!(lim.process(f32::NAN).is_finite());
        assert!(lim.process(f32::INFINITY).is_finite());
    }

    #[test]
    fn hpf_blocks_dc_and_passes_mids() {
        let sr = 48_000.0;
        let mut hpf = HighPassFilter::new(sr, 120.0);
        let mut last = 0.0;
        for _ in 0..48_000 {
            last = hpf.process(0.5);
        }
        assert!(last.abs() < 1e-3);
        let mut hpf = HighPassFilter::new(sr, 120.0);
        let mut peak = 0.0_f32;
        for n in 0..48_000 {
            let y = hpf.process((n as f32 * core::f32::consts::TAU * 1000.0 / sr).sin());
            if n > 4_000 {
                peak = peak.max(y.abs());
            }
        }
        assert!(peak > 0.98);
    }
}
