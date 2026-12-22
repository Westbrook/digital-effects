//! Parameter smoothing and slew primitives (kills zipper noise and clicks on control changes).

use super::math::{flush_denormal, time_to_coeff};

/// Exponential (one-pole) parameter smoother. Cheap when settled: a single compare.
#[derive(Copy, Clone)]
pub struct Smoother {
    current: f32,
    target: f32,
    coeff: f32,
}

impl Smoother {
    pub fn new(initial: f32, time_ms: f32, sample_rate: f32) -> Self {
        Self {
            current: initial,
            target: initial,
            coeff: time_to_coeff(time_ms, sample_rate),
        }
    }

    #[inline(always)]
    pub fn set_target(&mut self, target: f32) {
        self.target = if target.is_finite() { target } else { self.target };
    }

    /// Jump immediately (no ramp), e.g. on reset or initial parameter load.
    #[inline(always)]
    pub fn snap(&mut self, value: f32) {
        self.current = value;
        self.target = value;
    }

    #[inline(always)]
    pub fn target(&self) -> f32 {
        self.target
    }

    #[inline(always)]
    pub fn current(&self) -> f32 {
        self.current
    }

    #[inline(always)]
    pub fn is_settled(&self) -> bool {
        self.current == self.target
    }

    #[inline(always)]
    pub fn next(&mut self) -> f32 {
        if self.current != self.target {
            let d = self.target - self.current;
            let next = self.current + d * self.coeff;
            // Snap when close, or when f32 rounding can no longer make progress.
            if d.abs() < 1.0e-6 * (1.0 + self.target.abs()) || next == self.current {
                self.current = self.target;
            } else {
                self.current = flush_denormal(next);
            }
        }
        self.current
    }
}

/// Smoother with a hard maximum slew rate (units per sample). Used for delay times so a knob
/// turn produces a bounded, musical pitch glide (tape / BBD behaviour) rather than a click.
#[derive(Copy, Clone)]
pub struct SlewSmoother {
    current: f32,
    target: f32,
    coeff: f32,
    max_step: f32,
}

impl SlewSmoother {
    pub fn new(initial: f32, time_ms: f32, max_step_per_sample: f32, sample_rate: f32) -> Self {
        Self {
            current: initial,
            target: initial,
            coeff: time_to_coeff(time_ms, sample_rate),
            max_step: max_step_per_sample.abs(),
        }
    }

    #[inline(always)]
    pub fn set_target(&mut self, target: f32) {
        if target.is_finite() {
            self.target = target;
        }
    }

    #[inline(always)]
    pub fn snap(&mut self, value: f32) {
        self.current = value;
        self.target = value;
    }

    #[inline(always)]
    pub fn current(&self) -> f32 {
        self.current
    }

    #[inline(always)]
    pub fn next(&mut self) -> f32 {
        if self.current != self.target {
            let d = self.target - self.current;
            if d.abs() < 1.0e-4 {
                self.current = self.target;
            } else {
                self.current += (d * self.coeff).clamp(-self.max_step, self.max_step);
            }
        }
        self.current
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smoother_converges_and_settles_exactly() {
        let mut s = Smoother::new(0.0, 5.0, 48_000.0);
        s.set_target(1.0);
        let mut last = 0.0;
        for _ in 0..48_000 {
            let v = s.next();
            assert!(v >= last);
            last = v;
        }
        assert!(s.is_settled());
        assert_eq!(s.current(), 1.0);
    }

    #[test]
    fn slew_never_exceeds_max_step() {
        let mut s = SlewSmoother::new(100.0, 10.0, 0.25, 48_000.0);
        s.set_target(20_000.0);
        let mut prev = s.current();
        for _ in 0..10_000 {
            let v = s.next();
            assert!((v - prev).abs() <= 0.25 + 1e-6);
            prev = v;
        }
    }
}
