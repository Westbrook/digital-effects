//! Heap-backed circular delay line with fractional (linear / Hermite) reads.
//!
//! Capacity is rounded up to a power of two so wrapping is a single mask. Allocation happens once
//! in `new()`; `push`/`read_*` never allocate.
//!
//! Convention: `read_*(d)` returns the sample pushed `d` samples ago, where `d = 1` is the most
//! recent `push`. Feedback loops that read *before* pushing must therefore use `d >= 1`.

use super::math::{hermite, next_pow2};

pub struct DelayLine {
    buf: Box<[f32]>,
    mask: usize,
    write: usize,
}

impl DelayLine {
    /// Create a delay line able to delay by up to `max_delay_samples` samples.
    pub fn new(max_delay_samples: usize) -> Self {
        let size = next_pow2(max_delay_samples + 8);
        Self {
            buf: vec![0.0; size].into_boxed_slice(),
            mask: size - 1,
            write: 0,
        }
    }

    /// Largest delay (in samples) that can be read with Hermite interpolation.
    #[inline(always)]
    pub fn max_delay(&self) -> f32 {
        (self.buf.len() - 4) as f32
    }

    #[inline(always)]
    pub fn len(&self) -> usize {
        self.buf.len()
    }

    #[inline(always)]
    pub fn is_empty(&self) -> bool {
        false
    }

    pub fn clear(&mut self) {
        self.buf.fill(0.0);
        self.write = 0;
    }

    #[inline(always)]
    pub fn push(&mut self, x: f32) {
        self.buf[self.write] = x;
        self.write = (self.write + 1) & self.mask;
    }

    /// Sample pushed `n` samples ago (integer, `n >= 1`).
    #[inline(always)]
    pub fn tap(&self, n: usize) -> f32 {
        self.buf[self.write.wrapping_sub(n) & self.mask]
    }

    /// Overwrite the sample pushed `n` samples ago (used by in-place allpass / overdub paths).
    #[inline(always)]
    pub fn set_tap(&mut self, n: usize, v: f32) {
        let i = self.write.wrapping_sub(n) & self.mask;
        self.buf[i] = v;
    }

    #[inline(always)]
    pub fn read_linear(&self, delay: f32) -> f32 {
        let d = delay.clamp(1.0, (self.buf.len() - 2) as f32);
        let di = d as usize;
        let f = d - di as f32;
        let a = self.buf[self.write.wrapping_sub(di) & self.mask];
        let b = self.buf[self.write.wrapping_sub(di + 1) & self.mask];
        a + (b - a) * f
    }

    /// 4-point Hermite read. Valid for `2 <= delay <= max_delay()`.
    #[inline(always)]
    pub fn read_hermite(&self, delay: f32) -> f32 {
        let d = delay.clamp(2.0, self.max_delay());
        let di = d as usize;
        let f = d - di as f32;
        let w = self.write;
        let m = self.mask;
        let newer = self.buf[w.wrapping_sub(di - 1) & m];
        let near = self.buf[w.wrapping_sub(di) & m];
        let far = self.buf[w.wrapping_sub(di + 1) & m];
        let oldest = self.buf[w.wrapping_sub(di + 2) & m];
        hermite(oldest, far, near, newer, 1.0 - f)
    }

    /// First-order allpass-interpolated read (flat magnitude; best for modulated resonators).
    /// State is carried by the caller in `z`.
    #[inline(always)]
    pub fn read_allpass(&self, delay: f32, z: &mut f32) -> f32 {
        let d = delay.clamp(1.0, (self.buf.len() - 2) as f32);
        let di = d as usize;
        let f = d - di as f32;
        let eta = (1.0 - f) / (1.0 + f);
        let a = self.buf[self.write.wrapping_sub(di) & self.mask];
        let b = self.buf[self.write.wrapping_sub(di + 1) & self.mask];
        let y = b + eta * (a - *z);
        *z = y;
        y
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn integer_reads_return_pushed_samples() {
        let mut d = DelayLine::new(64);
        for i in 0..40 {
            d.push(i as f32);
        }
        assert_eq!(d.tap(1), 39.0);
        assert_eq!(d.tap(10), 30.0);
        assert!((d.read_linear(10.0) - 30.0).abs() < 1e-6);
        assert!((d.read_hermite(10.0) - 30.0).abs() < 1e-5);
    }

    #[test]
    fn fractional_reads_interpolate_ramps() {
        let mut d = DelayLine::new(64);
        for i in 0..40 {
            d.push(i as f32);
        }
        // delay 10.5 → between samples 30 (10 ago) and 29 (11 ago)
        assert!((d.read_linear(10.5) - 29.5).abs() < 1e-5);
        assert!((d.read_hermite(10.5) - 29.5).abs() < 1e-4);
    }

    #[test]
    fn wraps_cleanly_over_many_cycles() {
        let mut d = DelayLine::new(100);
        for i in 0..10_000 {
            d.push(i as f32);
            if i > 200 {
                assert_eq!(d.tap(50), (i - 49) as f32);
            }
        }
    }
}
