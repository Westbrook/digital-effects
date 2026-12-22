//! Time-domain pitch shifting: a Hann-crossfaded dual-tap delay-line shifter plus a lightweight
//! pitch-period tracker that lets the shifter lock its grain length to whole periods of a
//! monophonic source (trombone) so the crossfaded taps stay phase-coherent.

use super::delay_line::DelayLine;
use super::math::{fast_sin_2pi, flush_denormal};

/// Dual-tap, Hann-windowed delay-line pitch shifter with Hermite interpolation.
///
/// Two read taps sweep through the delay line half a window apart; their `sin²/cos²` windows sum
/// to exactly 1, so a correlated signal crossfades without amplitude ripple.
pub struct DualTapShifter {
    line: DelayLine,
    phase: f32,
    window: f32,
    target_window: f32,
    min_delay: f32,
}

impl DualTapShifter {
    /// `max_window_samples`: the longest grain window that will ever be requested.
    pub fn new(max_window_samples: usize, default_window: f32) -> Self {
        Self {
            line: DelayLine::new(max_window_samples + 16),
            phase: 0.0,
            window: default_window,
            target_window: default_window,
            min_delay: 3.0,
        }
    }

    pub fn reset(&mut self) {
        self.line.clear();
        self.phase = 0.0;
        self.window = self.target_window;
    }

    /// Request a new window length (samples); it slews gently to avoid pitch wobble.
    pub fn set_window(&mut self, samples: f32) {
        let max = self.line.max_delay() - self.min_delay - 4.0;
        self.target_window = samples.clamp(64.0, max);
    }

    pub fn window(&self) -> f32 {
        self.window
    }

    /// Process one sample at pitch `ratio` (2.0 = +1 octave, 0.5 = −1 octave).
    #[inline(always)]
    pub fn process(&mut self, x: f32, ratio: f32) -> f32 {
        self.line.push(x);

        if self.window != self.target_window {
            let d = self.target_window - self.window;
            if d.abs() <= 0.02 {
                self.window = self.target_window;
            } else {
                self.window += 0.02_f32.copysign(d);
            }
        }

        let inc = (1.0 - ratio) / self.window;
        self.phase += inc;
        self.phase -= self.phase.floor();

        let p1 = self.phase;
        let p2 = if p1 >= 0.5 { p1 - 0.5 } else { p1 + 0.5 };
        let s = fast_sin_2pi(p1 * 0.5);
        let w1 = s * s; // sin²(π p1)
        let w2 = 1.0 - w1; // cos²(π p1) = sin²(π p2)

        let d1 = self.min_delay + p1 * self.window;
        let d2 = self.min_delay + p2 * self.window;
        flush_denormal(self.line.read_hermite(d1) * w1 + self.line.read_hermite(d2) * w2)
    }
}

/// Monophonic pitch-period tracker (normalised square-difference on a 6 kHz decimated copy).
///
/// Cost is ~50 MACs per input sample on average. Output period is in *input-rate* samples.
pub struct PeriodTracker {
    decim: usize,
    acc: f32,
    acc_count: usize,
    ring: [f32; RING_LEN],
    idx: usize,
    since_analysis: usize,
    min_lag: usize,
    max_lag: usize,
    period: f32,
    confidence: f32,
}

const RING_LEN: usize = 512;
const RING_MASK: usize = RING_LEN - 1;
const ANALYSIS_WINDOW: usize = 192;
const HOP: usize = 48; // decimated samples between analyses (~8 ms)

impl PeriodTracker {
    pub fn new(sample_rate: f32) -> Self {
        let decim = ((sample_rate / 6_000.0).round() as usize).clamp(1, 32);
        let dec_rate = sample_rate / decim as f32;
        let min_lag = ((dec_rate / 1_100.0).ceil() as usize).max(4);
        let max_lag = ((dec_rate / 45.0).floor() as usize).min(RING_LEN - ANALYSIS_WINDOW - 2);
        Self {
            decim,
            acc: 0.0,
            acc_count: 0,
            ring: [0.0; RING_LEN],
            idx: 0,
            since_analysis: 0,
            min_lag,
            max_lag,
            period: 0.0,
            confidence: 0.0,
        }
    }

    pub fn reset(&mut self) {
        self.ring = [0.0; RING_LEN];
        self.acc = 0.0;
        self.acc_count = 0;
        self.since_analysis = 0;
        self.period = 0.0;
        self.confidence = 0.0;
    }

    /// Detected period in input-rate samples (0 when unvoiced / unknown).
    #[inline(always)]
    pub fn period(&self) -> f32 {
        self.period
    }

    #[inline(always)]
    pub fn confidence(&self) -> f32 {
        self.confidence
    }

    #[inline(always)]
    pub fn push(&mut self, x: f32) {
        self.acc += x;
        self.acc_count += 1;
        if self.acc_count < self.decim {
            return;
        }
        let v = self.acc / self.decim as f32;
        self.acc = 0.0;
        self.acc_count = 0;
        self.idx = (self.idx + 1) & RING_MASK;
        self.ring[self.idx] = v;
        self.since_analysis += 1;
        if self.since_analysis >= HOP {
            self.since_analysis = 0;
            self.analyse();
        }
    }

    fn analyse(&mut self) {
        // Energy gate: do not track noise.
        let newest = self.idx;
        let mut energy = 0.0_f32;
        for i in 0..ANALYSIS_WINDOW {
            let v = self.ring[newest.wrapping_sub(i) & RING_MASK];
            energy += v * v;
        }
        if energy < 1.0e-5 * ANALYSIS_WINDOW as f32 {
            self.confidence *= 0.5;
            if self.confidence < 0.05 {
                self.period = 0.0;
            }
            return;
        }

        // Normalised square difference for every candidate lag.
        let mut best_lag = 0usize;
        let mut best_score = 2.0_f32;
        let mut scores = [2.0_f32; 3];
        let mut found = false;
        let mut prev2 = 2.0_f32;
        let mut prev1 = 2.0_f32;
        let mut prev_lag = 0usize;

        for lag in self.min_lag..=self.max_lag {
            let mut num = 0.0_f32;
            let mut den = 1.0e-12_f32;
            for i in 0..ANALYSIS_WINDOW {
                let a = self.ring[newest.wrapping_sub(i) & RING_MASK];
                let b = self.ring[newest.wrapping_sub(i + lag) & RING_MASK];
                let d = a - b;
                num += d * d;
                den += a * a + b * b;
            }
            let score = num / den;

            // Detect first local minimum below the voicing threshold (prefers the fundamental
            // over sub-multiples, avoiding octave errors).
            if prev1 < prev2 && prev1 <= score && prev1 < 0.30 && prev_lag > self.min_lag {
                best_lag = prev_lag;
                best_score = prev1;
                scores = [prev2, prev1, score];
                found = true;
                break;
            }
            prev2 = prev1;
            prev1 = score;
            prev_lag = lag;
        }

        if !found {
            self.confidence *= 0.7;
            return;
        }

        // Parabolic refinement of the minimum.
        let denom = scores[0] - 2.0 * scores[1] + scores[2];
        let offset = if denom.abs() > 1.0e-9 {
            (0.5 * (scores[0] - scores[2]) / denom).clamp(-0.5, 0.5)
        } else {
            0.0
        };
        let lag = best_lag as f32 + offset;
        let new_period = lag * self.decim as f32;
        self.period = if self.period > 0.0 && (new_period / self.period - 1.0).abs() < 0.2 {
            self.period + 0.5 * (new_period - self.period)
        } else {
            new_period
        };
        self.confidence = (1.0 - best_score).clamp(0.0, 1.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::f32::consts::PI;

    #[test]
    fn tracker_finds_period_of_harmonic_tone() {
        let sr = 48_000.0;
        for &f0 in &[58.27_f32, 116.54, 233.08, 466.16] {
            let mut t = PeriodTracker::new(sr);
            for n in 0..48_000 {
                let ph = 2.0 * PI * f0 * n as f32 / sr;
                let x = 0.4 * ph.sin() + 0.25 * (2.0 * ph).sin() + 0.15 * (3.0 * ph).sin();
                t.push(x);
            }
            let expected = sr / f0;
            assert!(t.period() > 0.0, "no period for {f0}");
            assert!((t.period() / expected - 1.0).abs() < 0.03, "f0 {f0}: got {} want {}", t.period(), expected);
        }
    }

    #[test]
    fn tracker_reports_unvoiced_for_silence() {
        let mut t = PeriodTracker::new(48_000.0);
        for _ in 0..20_000 {
            t.push(0.0);
        }
        assert_eq!(t.period(), 0.0);
    }

    #[test]
    fn shifter_octave_down_halves_frequency() {
        let sr = 48_000.0;
        let mut s = DualTapShifter::new(4096, 2304.0);
        let f = 440.0;
        let mut out = Vec::new();
        for n in 0..48_000 {
            let x = 0.5 * (2.0 * PI * f * n as f32 / sr).sin();
            out.push(s.process(x, 0.5));
        }
        let tail = &out[24_000..];
        let e_half = goertzel(tail, sr, 220.0);
        let e_orig = goertzel(tail, sr, 440.0);
        assert!(e_half > 8.0 * e_orig, "half {e_half} orig {e_orig}");
        assert!(tail.iter().all(|v| v.abs() < 0.6));
    }

    fn goertzel(x: &[f32], sr: f32, f: f32) -> f32 {
        let w = 2.0 * PI * f / sr;
        let c = 2.0 * w.cos();
        let (mut s1, mut s2) = (0.0, 0.0);
        for &v in x {
            let s0 = v + c * s1 - s2;
            s2 = s1;
            s1 = s0;
        }
        (s1 * s1 + s2 * s2 - c * s1 * s2) / (x.len() as f32)
    }
}
