//! Oscillator / modulation-source primitives and the click-free bypass fader.

use super::math::{fast_sin_2pi, flush_denormal, XorShift32};

/// Normalised phase accumulator in cycles, always kept in `[0, 1)`.
#[derive(Copy, Clone)]
pub struct Phasor {
    pub phase: f32,
}

impl Phasor {
    pub const fn new(phase: f32) -> Self {
        Self { phase }
    }

    /// Advance by `inc` cycles/sample and return the new phase.
    #[inline(always)]
    pub fn tick(&mut self, inc: f32) -> f32 {
        self.phase += inc;
        self.phase -= self.phase.floor();
        self.phase
    }

    #[inline(always)]
    pub fn sine(&self) -> f32 {
        fast_sin_2pi(self.phase)
    }

    #[inline(always)]
    pub fn sine_offset(&self, offset_cycles: f32) -> f32 {
        fast_sin_2pi(self.phase + offset_cycles)
    }

    /// Bipolar triangle in `[-1, 1]`.
    #[inline(always)]
    pub fn triangle(&self) -> f32 {
        1.0 - 4.0 * (self.phase - 0.5).abs()
    }
}

/// Band-limited random drift in roughly `[-1, 1]` (tape speed drift, analog-style wander).
#[derive(Copy, Clone)]
pub struct SmoothNoise {
    rng: XorShift32,
    state: f32,
    coeff: f32,
    gain: f32,
}

impl SmoothNoise {
    /// `cutoff_hz` sets how quickly the drift wanders.
    pub fn new(seed: u32, cutoff_hz: f32, sample_rate: f32) -> Self {
        let coeff = 1.0 - (-core::f32::consts::TAU * cutoff_hz / sample_rate).exp();
        // A one-pole on uniform white noise (variance 1/3) has output variance (1/3)·a/(2−a).
        // Normalise to ≈0.4 std-dev so the drift rarely touches the ±1 clamp.
        let gain = 0.4 / (coeff / (3.0 * (2.0 - coeff))).sqrt();
        Self { rng: XorShift32(seed | 1), state: 0.0, coeff, gain }
    }

    #[inline(always)]
    pub fn next(&mut self) -> f32 {
        let n = self.rng.next_bipolar();
        self.state = flush_denormal(self.state + self.coeff * (n - self.state));
        (self.state * self.gain).clamp(-1.0, 1.0)
    }
}

/// Click-free bypass control shared by every effect.
///
/// * Non-trailing effects: `level()` crossfades dry → wet; when fully bypassed (`is_dry()`),
///   `process_block` can early-out so a disabled effect costs nothing.
/// * Trailing effects (delay/reverb/…): `level()` scales the *input feed*; the wet path keeps
///   running so captured audio keeps ringing out. `track_wet` watches the wet output and flips
///   `is_idle()` once nothing audible has come out for a full buffer cycle, at which point the
///   effect can be skipped entirely.
#[derive(Copy, Clone)]
pub struct BypassFader {
    bypassed: bool,
    level: f32,
    step: f32,
    quiet: u32,
    idle_after: u32,
}

const IDLE_THRESHOLD: f32 = 2.0e-6; // ≈ -114 dBFS

impl BypassFader {
    /// `idle_after_samples`: how long the wet output must stay silent before the effect is idle
    /// (use the effect's longest buffer length). Pass `0` for non-trailing effects.
    pub fn new(sample_rate: f32, ramp_ms: f32, idle_after_samples: usize) -> Self {
        let ramp = (ramp_ms * 0.001 * sample_rate).max(1.0);
        Self {
            bypassed: true,
            level: 0.0,
            step: 1.0 / ramp,
            quiet: idle_after_samples as u32,
            idle_after: idle_after_samples as u32,
        }
    }

    #[inline(always)]
    pub fn set_bypassed(&mut self, bypassed: bool) {
        if !bypassed && self.bypassed {
            self.quiet = 0;
        }
        self.bypassed = bypassed;
    }

    #[inline(always)]
    pub fn is_bypassed(&self) -> bool {
        self.bypassed
    }

    #[inline(always)]
    pub fn level(&self) -> f32 {
        self.level
    }

    /// Advance the ramp one sample and return the engagement level in `[0, 1]`.
    #[inline(always)]
    pub fn next_level(&mut self) -> f32 {
        if self.bypassed {
            if self.level > 0.0 {
                self.level = (self.level - self.step).max(0.0);
            }
        } else if self.level < 1.0 {
            self.level = (self.level + self.step).min(1.0);
        }
        self.level
    }

    /// Fully dry and settled (non-trailing effects can skip all work).
    #[inline(always)]
    pub fn is_dry(&self) -> bool {
        self.bypassed && self.level == 0.0
    }

    #[inline(always)]
    pub fn track_wet(&mut self, wet: f32) {
        if wet.abs() > IDLE_THRESHOLD {
            self.quiet = 0;
        } else if self.quiet < self.idle_after {
            self.quiet += 1;
        }
    }

    /// Bypassed, faded out, and the tail has fully decayed.
    #[inline(always)]
    pub fn is_idle(&self) -> bool {
        self.bypassed && self.level == 0.0 && self.quiet >= self.idle_after
    }

    /// Call after wiping an effect's buffers: nothing left to ring out.
    pub fn mark_silent(&mut self) {
        self.quiet = self.idle_after;
    }

    /// Call whenever new audio may have entered internal state while "dry" (e.g. a looper).
    pub fn mark_active(&mut self) {
        self.quiet = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phasor_stays_in_unit_range_and_wraps() {
        let mut p = Phasor::new(0.0);
        for _ in 0..100_000 {
            let v = p.tick(0.0123);
            assert!((0.0..1.0).contains(&v));
        }
    }

    #[test]
    fn smooth_noise_is_bounded_and_not_constant() {
        let mut n = SmoothNoise::new(1234, 3.0, 48_000.0);
        let (mut lo, mut hi) = (f32::MAX, f32::MIN);
        for _ in 0..200_000 {
            let v = n.next();
            lo = lo.min(v);
            hi = hi.max(v);
        }
        assert!(lo >= -1.0 && hi <= 1.0 && hi - lo > 0.2);
    }

    #[test]
    fn bypass_fader_ramps_and_goes_idle() {
        let mut b = BypassFader::new(48_000.0, 5.0, 1000);
        assert!(b.is_idle());
        b.set_bypassed(false);
        assert!(!b.is_idle());
        for _ in 0..1000 {
            b.next_level();
        }
        assert_eq!(b.level(), 1.0);
        b.set_bypassed(true);
        for _ in 0..1000 {
            b.next_level();
            b.track_wet(0.0);
        }
        assert!(b.is_dry());
        assert!(b.is_idle());
        b.set_bypassed(false);
        b.set_bypassed(true);
        b.track_wet(0.5);
        assert!(!b.is_idle());
    }
}
