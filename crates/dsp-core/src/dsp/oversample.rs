//! 2× oversampling around non-linear stages (waveshapers) using a linear-phase half-band FIR.
//!
//! A 31-tap Kaiser-windowed half-band suppresses images/aliases by roughly 70 dB. Only the
//! 16 odd-offset taps (plus a pure-delay centre path) are non-zero, so the polyphase form costs
//! ~17 MACs per input sample for the up-sampler and ~17 for the down-sampler.
//!
//! Total latency is `OVERSAMPLE_LATENCY` samples at the base rate; callers that blend dry and
//! processed signals must delay the dry path by that amount (`IntDelay`).

use core::f32::consts::PI;

const HALF: usize = 16; // number of non-zero odd taps per side-pair
const RING: usize = 32; // power of two ≥ HALF + 1
const MASK: usize = RING - 1;
/// End-to-end latency of `Oversampler2x` at the base sample rate.
pub const OVERSAMPLE_LATENCY: usize = 15;

fn bessel_i0(x: f32) -> f32 {
    let mut sum = 1.0_f32;
    let mut term = 1.0_f32;
    let q = x * x * 0.25;
    for k in 1..30 {
        term *= q / (k * k) as f32;
        sum += term;
    }
    sum
}

/// Fixed-size integer delay used to time-align the dry path with oversampled processing.
#[derive(Copy, Clone)]
pub struct IntDelay<const N: usize> {
    buf: [f32; N],
    idx: usize,
}

impl<const N: usize> IntDelay<N> {
    pub const fn new() -> Self {
        Self { buf: [0.0; N], idx: 0 }
    }

    pub fn reset(&mut self) {
        self.buf = [0.0; N];
        self.idx = 0;
    }

    /// Returns the input delayed by exactly `N` samples.
    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        let y = self.buf[self.idx];
        self.buf[self.idx] = x;
        self.idx += 1;
        if self.idx == N {
            self.idx = 0;
        }
        y
    }
}

impl<const N: usize> Default for IntDelay<N> {
    fn default() -> Self {
        Self::new()
    }
}

pub struct Oversampler2x {
    taps: [f32; HALF], // h[2i-15] for i in 0..16 (already scaled for unity DC gain)
    up_hist: [f32; RING],
    up_idx: usize,
    even_hist: [f32; RING],
    odd_hist: [f32; RING],
    down_idx: usize,
}

impl Default for Oversampler2x {
    fn default() -> Self {
        Self::new()
    }
}

impl Oversampler2x {
    pub fn new() -> Self {
        let beta = 7.0_f32;
        let denom = bessel_i0(beta);
        let mut raw = [0.0_f32; HALF];
        let mut sum_odd = 0.0_f32;
        for (i, t) in raw.iter_mut().enumerate() {
            let n = (2 * i) as f32 - 15.0; // odd offsets -15..=15
            let r = n / 15.0;
            let w = bessel_i0(beta * (1.0 - r * r).max(0.0).sqrt()) / denom;
            let sinc = (PI * n * 0.5).sin() / (PI * n * 0.5) * 0.5; // half-band: 0.5·sinc(n/2)
            *t = sinc * w;
            sum_odd += *t;
        }
        // Normalise so the full filter (odd taps + centre 0.5) has unity DC gain.
        let scale = 0.5 / sum_odd;
        for t in raw.iter_mut() {
            *t *= scale;
        }
        Self {
            taps: raw,
            up_hist: [0.0; RING],
            up_idx: 0,
            even_hist: [0.0; RING],
            odd_hist: [0.0; RING],
            down_idx: 0,
        }
    }

    pub fn reset(&mut self) {
        self.up_hist = [0.0; RING];
        self.even_hist = [0.0; RING];
        self.odd_hist = [0.0; RING];
        self.up_idx = 0;
        self.down_idx = 0;
    }

    /// Run `shape` at 2× the sample rate and return the decimated result.
    #[inline(always)]
    pub fn process(&mut self, x: f32, mut shape: impl FnMut(f32) -> f32) -> f32 {
        // --- up-sample ---
        self.up_idx = (self.up_idx + 1) & MASK;
        self.up_hist[self.up_idx] = x;
        let mut even = 0.0;
        for i in 0..HALF {
            even += self.taps[i] * self.up_hist[(self.up_idx.wrapping_sub(i)) & MASK];
        }
        even *= 2.0;
        let odd = self.up_hist[(self.up_idx.wrapping_sub(7)) & MASK];

        // --- non-linearity at 2× ---
        let e = shape(even);
        let o = shape(odd);

        // --- down-sample ---
        self.down_idx = (self.down_idx + 1) & MASK;
        self.even_hist[self.down_idx] = e;
        self.odd_hist[self.down_idx] = o;
        let mut acc = 0.5 * self.odd_hist[(self.down_idx.wrapping_sub(8)) & MASK];
        for i in 0..HALF {
            acc += self.taps[i] * self.even_hist[(self.down_idx.wrapping_sub(i)) & MASK];
        }
        acc
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_shaper_is_a_pure_delay_with_flat_gain() {
        let mut os = Oversampler2x::new();
        let sr = 48_000.0_f32;
        let f = 1_000.0_f32;
        let mut max_err = 0.0_f32;
        for n in 0..4_000 {
            let x = (2.0 * PI * f * n as f32 / sr).sin();
            let y = os.process(x, |v| v);
            if n > 200 {
                let reference = (2.0 * PI * f * (n as f32 - OVERSAMPLE_LATENCY as f32) / sr).sin();
                max_err = max_err.max((y - reference).abs());
            }
        }
        assert!(max_err < 5.0e-3, "max error {max_err}");
    }

    #[test]
    fn int_delay_delays_exactly() {
        let mut d = IntDelay::<5>::new();
        let mut out = [0.0; 12];
        for (i, o) in out.iter_mut().enumerate() {
            *o = d.process(i as f32 + 1.0);
        }
        assert_eq!(&out[..5], &[0.0; 5]);
        assert_eq!(out[5], 1.0);
        assert_eq!(out[11], 7.0);
    }
}
