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

pub const MAX_NOTCHES: usize = 4;
const AF_FFT_SIZE: usize = 1024;
const AF_HOP_SIZE: usize = 512;
const AF_NOTCH_Q: f32 = 18.0;
const AF_MIN_FREQ_HZ: f32 = 120.0;
const AF_MAX_FREQ_HZ: f32 = 10_000.0;
const AF_MIN_RMS: f32 = 0.0056; // ~-45 dBFS

/// Real-time-safe automatic anti-feedback suppressor.
///
/// Monitors the post-notch signal with a pre-allocated 1024-point Hann-windowed radix-2 FFT
/// every 512 samples (≈10.7 ms @ 48 kHz) and places up to 4 surgical high-Q notch filters
/// (`Q = 18`) when a persistent, narrow, pure howling peak is detected. Harmonic-rich brass
/// tones are protected by checking both local spectral prominence and 2nd-harmonic ratio.
pub struct AntiFeedbackFilter {
    sample_rate: f32,
    enabled: bool,
    sensitivity: f32,
    notches: [Biquad; MAX_NOTCHES],
    notch_freqs: [f32; MAX_NOTCHES],
    notch_active: [bool; MAX_NOTCHES],
    next_slot: usize,
    // Pre-allocated FFT buffers (zero heap allocation in process()).
    ring: Box<[f32]>,
    ring_pos: usize,
    hop_count: usize,
    window: Box<[f32]>,
    re: Box<[f32]>,
    im: Box<[f32]>,
    mag: Box<[f32]>,
    // Persistence tracker for candidate howling frequency.
    cand_bin: usize,
    cand_streak: u32,
    cooldown_hops: u32,
}

impl AntiFeedbackFilter {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let ramp = (0.010 * sr) as u32;
        let mut window = vec![0.0_f32; AF_FFT_SIZE];
        let denom = (AF_FFT_SIZE - 1) as f32;
        for (i, w) in window.iter_mut().enumerate() {
            *w = 0.5 * (1.0 - (core::f32::consts::TAU * i as f32 / denom).cos());
        }
        Self {
            sample_rate: sr,
            enabled: false,
            sensitivity: 0.5,
            notches: [Biquad::identity(ramp); MAX_NOTCHES],
            notch_freqs: [0.0; MAX_NOTCHES],
            notch_active: [false; MAX_NOTCHES],
            next_slot: 0,
            ring: vec![0.0; AF_FFT_SIZE].into_boxed_slice(),
            ring_pos: 0,
            hop_count: 0,
            window: window.into_boxed_slice(),
            re: vec![0.0; AF_FFT_SIZE].into_boxed_slice(),
            im: vec![0.0; AF_FFT_SIZE].into_boxed_slice(),
            mag: vec![0.0; AF_FFT_SIZE / 2].into_boxed_slice(),
            cand_bin: 0,
            cand_streak: 0,
            cooldown_hops: 0,
        }
    }

    pub fn set_enabled(&mut self, enabled: bool) {
        if self.enabled == enabled {
            return;
        }
        self.enabled = enabled;
        self.cand_bin = 0;
        self.cand_streak = 0;
        self.cooldown_hops = 0;
        for i in 0..MAX_NOTCHES {
            if enabled && self.notch_active[i] {
                self.notches[i].set_target(Coeffs::notch(self.sample_rate, self.notch_freqs[i], AF_NOTCH_Q));
            } else {
                self.notches[i].set_target(Coeffs::IDENTITY);
            }
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled
    }

    pub fn set_sensitivity(&mut self, sens: f32) {
        if sens.is_finite() {
            self.sensitivity = sens.clamp(0.0, 1.0);
        }
    }

    pub fn clear_notches(&mut self) {
        for i in 0..MAX_NOTCHES {
            self.notch_active[i] = false;
            self.notch_freqs[i] = 0.0;
            self.notches[i].set_target(Coeffs::IDENTITY);
        }
        self.next_slot = 0;
        self.cand_bin = 0;
        self.cand_streak = 0;
        self.cooldown_hops = 0;
    }

    pub fn reset(&mut self) {
        self.ring.fill(0.0);
        self.ring_pos = 0;
        self.hop_count = 0;
        self.cand_bin = 0;
        self.cand_streak = 0;
        self.cooldown_hops = 0;
        for n in &mut self.notches {
            n.reset();
        }
    }

    pub fn notch_count(&self) -> u32 {
        self.notch_active.iter().filter(|&&a| a).count() as u32
    }

    /// Frequency in Hz for the `idx`-th active notch (compacted `0..notch_count()`), or `0.0`.
    pub fn notch_freq(&self, idx: u32) -> f32 {
        let mut seen = 0u32;
        for i in 0..MAX_NOTCHES {
            if self.notch_active[i] {
                if seen == idx {
                    return self.notch_freqs[i];
                }
                seen += 1;
            }
        }
        0.0
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        let mut y = if x.is_finite() { x } else { 0.0 };
        for n in &mut self.notches {
            if !n.is_idle_identity() {
                y = n.process(y);
            }
        }
        if !self.enabled {
            return y;
        }
        self.ring[self.ring_pos] = y;
        self.ring_pos = (self.ring_pos + 1) & (AF_FFT_SIZE - 1);
        self.hop_count += 1;
        if self.hop_count >= AF_HOP_SIZE {
            self.hop_count = 0;
            self.analyze_frame();
        }
        y
    }

    fn place_notch(&mut self, freq_hz: f32) {
        let freq = freq_hz.clamp(AF_MIN_FREQ_HZ, AF_MAX_FREQ_HZ.min(self.sample_rate * 0.45));
        // Ignore duplicates within ±3.5% of an already active notch.
        for i in 0..MAX_NOTCHES {
            if self.notch_active[i] && (self.notch_freqs[i] - freq).abs() / self.notch_freqs[i] < 0.035 {
                return;
            }
        }
        let slot = (0..MAX_NOTCHES).find(|&i| !self.notch_active[i]).unwrap_or_else(|| {
            let s = self.next_slot;
            self.next_slot = (self.next_slot + 1) % MAX_NOTCHES;
            s
        });
        self.notch_active[slot] = true;
        self.notch_freqs[slot] = freq;
        self.notches[slot].set_target(Coeffs::notch(self.sample_rate, freq, AF_NOTCH_Q));
        // Brief cooldown lets the new notch settle before evaluating the next candidate.
        self.cooldown_hops = 8;
        self.cand_bin = 0;
        self.cand_streak = 0;
    }

    fn analyze_frame(&mut self) {
        if self.cooldown_hops > 0 {
            self.cooldown_hops -= 1;
            return;
        }

        // Copy ring buffer in chronological order with Hann window and check RMS.
        let mut sum_sq = 0.0_f64;
        for i in 0..AF_FFT_SIZE {
            let s = self.ring[(self.ring_pos + i) & (AF_FFT_SIZE - 1)];
            sum_sq += (s * s) as f64;
            self.re[i] = s * self.window[i];
            self.im[i] = 0.0;
        }
        let rms = (sum_sq / AF_FFT_SIZE as f64).sqrt() as f32;
        if rms < AF_MIN_RMS {
            self.cand_streak = self.cand_streak.saturating_sub(1);
            return;
        }

        // In-place iterative radix-2 Cooley-Tukey FFT.
        let mut j = 0usize;
        for i in 1..AF_FFT_SIZE {
            let mut bit = AF_FFT_SIZE >> 1;
            while j & bit != 0 {
                j ^= bit;
                bit >>= 1;
            }
            j ^= bit;
            if i < j {
                self.re.swap(i, j);
                self.im.swap(i, j);
            }
        }
        let mut len = 2usize;
        while len <= AF_FFT_SIZE {
            let half = len >> 1;
            let angle = -core::f32::consts::TAU / len as f32;
            let w_step_r = angle.cos();
            let w_step_i = angle.sin();
            let mut start = 0usize;
            while start < AF_FFT_SIZE {
                let mut wr = 1.0_f32;
                let mut wi = 0.0_f32;
                for k in 0..half {
                    let i0 = start + k;
                    let i1 = i0 + half;
                    let tr = wr * self.re[i1] - wi * self.im[i1];
                    let ti = wr * self.im[i1] + wi * self.re[i1];
                    self.re[i1] = self.re[i0] - tr;
                    self.im[i1] = self.im[i0] - ti;
                    self.re[i0] += tr;
                    self.im[i0] += ti;
                    let next_wr = wr * w_step_r - wi * w_step_i;
                    wi = wr * w_step_i + wi * w_step_r;
                    wr = next_wr;
                }
                start += len;
            }
            len <<= 1;
        }

        let half_n = AF_FFT_SIZE / 2;
        for k in 0..half_n {
            let r = self.re[k];
            let im = self.im[k];
            self.mag[k] = (r * r + im * im).sqrt();
        }

        let bin_hz = self.sample_rate / AF_FFT_SIZE as f32;
        let min_bin = (AF_MIN_FREQ_HZ / bin_hz).ceil().max(4.0) as usize;
        let max_bin = (AF_MAX_FREQ_HZ / bin_hz).floor().min((half_n - 4) as f32) as usize;
        if min_bin >= max_bin {
            return;
        }

        // Find strongest local peak inside [min_bin, max_bin].
        let mut peak_bin = 0usize;
        let mut peak_mag = 0.0_f32;
        for k in min_bin..=max_bin {
            let m = self.mag[k];
            if m > peak_mag && m > self.mag[k - 1] && m > self.mag[k + 1] {
                peak_mag = m;
                peak_bin = k;
            }
        }
        if peak_bin == 0 || peak_mag < 1e-4 {
            self.cand_streak = 0;
            return;
        }

        // Local spectral floor around peak (excluding ±2 main-lobe bins).
        let lo = peak_bin.saturating_sub(14).max(1);
        let hi = (peak_bin + 14).min(half_n - 1);
        let mut floor_sum = 0.0_f32;
        let mut floor_cnt = 0u32;
        for k in lo..=hi {
            if k + 2 < peak_bin || k > peak_bin + 2 {
                floor_sum += self.mag[k];
                floor_cnt += 1;
            }
        }
        let local_mean = if floor_cnt > 0 { floor_sum / floor_cnt as f32 } else { 0.0 };
        let prominence_db = 20.0 * (peak_mag / local_mean.max(1e-6)).log10();

        // Thresholds scale smoothly with sensitivity (0 = conservative, 1 = aggressive).
        let sens = self.sensitivity;
        let req_prominence_db = 24.0 - sens * 10.0; // 24 dB .. 14 dB
        let req_hops = (26.0 - sens * 14.0).round() as u32; // ~280 ms .. ~130 ms @ 48 kHz

        // Reject harmonic-rich brass notes: acoustic feedback is mostly fundamental.
        let mut harmonic_rich = false;
        let h2 = peak_bin * 2;
        if h2 + 1 < half_n {
            let h2_mag = self.mag[h2 - 1].max(self.mag[h2]).max(self.mag[h2 + 1]);
            if h2_mag > peak_mag * 0.42 {
                harmonic_rich = true;
            }
        }

        if prominence_db >= req_prominence_db && !harmonic_rich {
            if self.cand_bin > 0 && peak_bin.abs_diff(self.cand_bin) <= 1 {
                self.cand_streak = self.cand_streak.saturating_add(1);
            } else {
                self.cand_bin = peak_bin;
                self.cand_streak = 1;
            }
            if self.cand_streak >= req_hops {
                // Parabolic interpolation on log-magnitude for sub-bin accuracy.
                let a = self.mag[peak_bin - 1].max(1e-9).ln();
                let b = self.mag[peak_bin].max(1e-9).ln();
                let c = self.mag[peak_bin + 1].max(1e-9).ln();
                let denom = a - 2.0 * b + c;
                let delta = if denom.abs() > 1e-6 {
                    (0.5 * (a - c) / denom).clamp(-0.5, 0.5)
                } else {
                    0.0
                };
                let freq = (peak_bin as f32 + delta) * bin_hz;
                self.place_notch(freq);
            }
        } else {
            self.cand_streak = self.cand_streak.saturating_sub(1);
            if self.cand_streak == 0 {
                self.cand_bin = 0;
            }
        }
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

    #[test]
    fn anti_feedback_detects_and_attenuates_sustained_howl() {
        let sr = 48_000.0;
        let howl_hz = 1_250.0_f32;
        let mut af = AntiFeedbackFilter::new(sr);
        af.set_enabled(true);
        af.set_sensitivity(0.6);

        let mut last_rms_sq = 0.0_f64;
        let total = 48_000; // 1.0 s
        for n in 0..total {
            let x = 0.4 * (n as f32 * core::f32::consts::TAU * howl_hz / sr).sin();
            let y = af.process(x);
            if n >= total - 4_096 {
                last_rms_sq += (y * y) as f64;
            }
        }
        assert!(af.notch_count() >= 1, "expected at least 1 notch for sustained howl");
        let f0 = af.notch_freq(0);
        assert!((f0 - howl_hz).abs() < 25.0, "notch freq {f0} far from {howl_hz}");
        let out_rms = (last_rms_sq / 4_096.0).sqrt() as f32;
        let in_rms = 0.4 * core::f32::consts::FRAC_1_SQRT_2;
        let atten_db = 20.0 * (in_rms / out_rms.max(1e-6)).log10();
        assert!(atten_db > 15.0, "expected >15 dB attenuation, got {atten_db:.1} dB");

        // Clearing notches restores transparency.
        af.clear_notches();
        assert_eq!(af.notch_count(), 0);
        let mut restored_sq = 0.0_f64;
        for n in 0..4_096 {
            let x = 0.4 * (n as f32 * core::f32::consts::TAU * howl_hz / sr).sin();
            let y = af.process(x);
            if n >= 2_048 {
                restored_sq += (y * y) as f64;
            }
        }
        let restored_rms = (restored_sq / 2_048.0).sqrt() as f32;
        assert!(restored_rms > in_rms * 0.85, "expected dry signal restored after clear");
    }

    #[test]
    fn anti_feedback_ignores_harmonic_brass_tone() {
        let sr = 48_000.0;
        let f0 = 233.08_f32; // Bb3
        let mut af = AntiFeedbackFilter::new(sr);
        af.set_enabled(true);
        af.set_sensitivity(0.8);
        for n in 0..48_000 {
            let ph = n as f32 * core::f32::consts::TAU * f0 / sr;
            let x = 0.3 * (ph.sin() + 0.7 * (2.0 * ph).sin() + 0.45 * (3.0 * ph).sin() + 0.25 * (4.0 * ph).sin());
            let _ = af.process(x);
        }
        assert_eq!(af.notch_count(), 0, "harmonic brass note should not trigger notch");
    }

    #[test]
    fn anti_feedback_survives_nan_and_bypass() {
        let mut af = AntiFeedbackFilter::new(48_000.0);
        af.set_enabled(false);
        let y = af.process(0.25);
        assert!((y - 0.25).abs() < 1e-6);
        af.set_enabled(true);
        assert!(af.process(f32::NAN).is_finite());
        assert!(af.process(f32::INFINITY).is_finite());
    }
}
