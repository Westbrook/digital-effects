//! Reverb building blocks: Schroeder allpass diffuser and an 8-line feedback delay network (FDN).
//!
//! The FDN uses a Householder (orthogonal) feedback matrix so the loop is lossless until the
//! per-line decay gains are applied; those are derived directly from a requested RT60, which keeps
//! tail length independent of room size and sample rate. A one-pole in each line gives frequency
//! dependent decay (HF damping). Line lengths are slowly modulated with Hermite-interpolated
//! reads to remove metallic ringing.

use super::delay_line::DelayLine;
use super::math::{fast_exp2, fast_sin_2pi, flush_denormal, one_pole_coeff, soft_clip};

/// Schroeder allpass diffuser with an integer delay.
pub struct Allpass {
    line: DelayLine,
    delay: usize,
    pub g: f32,
}

impl Allpass {
    pub fn new(delay_samples: usize, g: f32) -> Self {
        let d = delay_samples.max(2);
        Self { line: DelayLine::new(d + 2), delay: d, g }
    }

    pub fn reset(&mut self) {
        self.line.clear();
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        let d = self.line.tap(self.delay);
        let v = flush_denormal(x - self.g * d);
        self.line.push(v);
        d + self.g * v
    }
}

pub const FDN_LINES: usize = 8;
const CTRL_PERIOD: usize = 32;

const IN_SIGN: [f32; FDN_LINES] = [1.0, 1.0, -1.0, -1.0, 1.0, -1.0, 1.0, -1.0];
const OUT_SIGN: [f32; FDN_LINES] = [1.0, -1.0, 1.0, 1.0, -1.0, 1.0, -1.0, -1.0];
const LFO_RATES_HZ: [f32; FDN_LINES] = [0.11, 0.17, 0.23, 0.29, 0.13, 0.19, 0.31, 0.37];

pub struct Fdn {
    sr: f32,
    lines: [DelayLine; FDN_LINES],
    base: [f32; FDN_LINES],
    lp: [f32; FDN_LINES],
    gains: [f32; FDN_LINES],
    lp_coeff: f32,

    size: f32,
    size_target: f32,
    size_slew: f32,
    rt60: f32,
    inject_comp: f32,

    mod_depth: f32,
    lfo_phase: [f32; FDN_LINES],
    mod_cur: [f32; FDN_LINES],
    mod_step: [f32; FDN_LINES],
    ctrl: usize,
}

impl Fdn {
    /// `base_lens_48k`: line lengths (samples @ 48 kHz) at size 1.0.
    /// `max_scale`: the largest size multiplier that will ever be requested.
    /// `max_mod_samples_48k`: largest modulation excursion (samples @ 48 kHz).
    pub fn new(sample_rate: f32, base_lens_48k: &[f32; FDN_LINES], max_scale: f32, max_mod_samples_48k: f32) -> Self {
        let k = sample_rate / 48_000.0;
        let mut base = [0.0; FDN_LINES];
        for i in 0..FDN_LINES {
            base[i] = base_lens_48k[i] * k;
        }
        let max_len = |i: usize| (base[i] * max_scale + max_mod_samples_48k * k + 16.0) as usize;
        let lines = [
            DelayLine::new(max_len(0)),
            DelayLine::new(max_len(1)),
            DelayLine::new(max_len(2)),
            DelayLine::new(max_len(3)),
            DelayLine::new(max_len(4)),
            DelayLine::new(max_len(5)),
            DelayLine::new(max_len(6)),
            DelayLine::new(max_len(7)),
        ];
        let mut f = Self {
            sr: sample_rate,
            lines,
            base,
            lp: [0.0; FDN_LINES],
            gains: [0.9; FDN_LINES],
            lp_coeff: 0.5,
            size: 1.0,
            size_target: 1.0,
            size_slew: 2.0e-5,
            rt60: 2.0,
            inject_comp: 0.5,
            mod_depth: 0.0,
            lfo_phase: [0.0; FDN_LINES],
            mod_cur: [0.0; FDN_LINES],
            mod_step: [0.0; FDN_LINES],
            ctrl: 0,
        };
        for i in 0..FDN_LINES {
            f.lfo_phase[i] = i as f32 / FDN_LINES as f32;
        }
        f.set_damping_hz(6_000.0);
        f.update_control();
        f
    }

    pub fn reset(&mut self) {
        for l in &mut self.lines {
            l.clear();
        }
        self.lp = [0.0; FDN_LINES];
        self.mod_cur = [0.0; FDN_LINES];
        self.mod_step = [0.0; FDN_LINES];
        self.ctrl = 0;
    }

    pub fn set_size(&mut self, scale: f32) {
        self.size_target = scale.max(0.05);
    }

    pub fn snap_size(&mut self, scale: f32) {
        self.size = scale.max(0.05);
        self.size_target = self.size;
    }

    pub fn set_rt60(&mut self, seconds: f32) {
        self.rt60 = seconds.clamp(0.05, 120.0);
    }

    pub fn set_damping_hz(&mut self, hz: f32) {
        self.lp_coeff = one_pole_coeff(hz.clamp(500.0, self.sr * 0.45), self.sr).clamp(0.02, 1.0);
    }

    /// Modulation excursion in samples at the current sample rate.
    pub fn set_mod_depth_samples(&mut self, samples: f32) {
        self.mod_depth = samples.max(0.0);
    }

    /// Gain compensation for signals injected from the network's own output (shimmer, pitch
    /// feedback). A narrow-band injection into a tank with per-line gain `g` is amplified by up to
    /// `1/(1-g)`, so scaling by `(1-g)` keeps the outer feedback loop gain independent of decay
    /// time and size, which lets one coefficient keep the loop below unity for every setting.
    #[inline(always)]
    pub fn inject_comp(&self) -> f32 {
        self.inject_comp
    }

    fn update_control(&mut self) {
        let mut g_sum = 0.0;
        for i in 0..FDN_LINES {
            let d = self.base[i] * self.size;
            // 10^(-3·d/(rt60·sr)) = 2^(-3·log2(10)·d/(rt60·sr))
            self.gains[i] = fast_exp2(-9.965_784 * d / (self.rt60 * self.sr)).min(0.9999);

            self.lfo_phase[i] += LFO_RATES_HZ[i] * CTRL_PERIOD as f32 / self.sr;
            self.lfo_phase[i] -= self.lfo_phase[i].floor();
            let target = fast_sin_2pi(self.lfo_phase[i]) * self.mod_depth;
            self.mod_step[i] = (target - self.mod_cur[i]) / CTRL_PERIOD as f32;
            g_sum += self.gains[i];
        }
        let g = g_sum / FDN_LINES as f32;
        self.inject_comp = (1.0 - g).max(0.002);
    }

    /// One sample through the network. `input` is injected with an orthogonal sign pattern;
    /// `inject` is added to every line with the output sign pattern (shimmer / pitch feedback path).
    #[inline(always)]
    pub fn process(&mut self, input: f32, inject: f32) -> f32 {
        if self.ctrl == 0 {
            self.update_control();
            self.ctrl = CTRL_PERIOD;
        }
        self.ctrl -= 1;

        if self.size != self.size_target {
            let d = self.size_target - self.size;
            if d.abs() <= self.size_slew {
                self.size = self.size_target;
            } else {
                self.size += self.size_slew.copysign(d);
            }
        }

        let mut y = [0.0_f32; FDN_LINES];
        let mut sum = 0.0_f32;
        let mut out = 0.0_f32;
        for i in 0..FDN_LINES {
            self.mod_cur[i] += self.mod_step[i];
            let delay = self.base[i] * self.size + self.mod_cur[i];
            let x = self.lines[i].read_hermite(delay);
            self.lp[i] = flush_denormal(self.lp[i] + self.lp_coeff * (x * self.gains[i] - self.lp[i]));
            let v = self.lp[i];
            y[i] = v;
            sum += v;
            out += v * OUT_SIGN[i];
        }

        let k = sum * (2.0 / FDN_LINES as f32);
        for i in 0..FDN_LINES {
            // `inject` uses the output sign pattern so that a signal fed back from the output
            // (shimmer / pitch feedback) couples to the output coherently; a uniform injection
            // would be an eigenvector of the Householder matrix and cancel at the output taps.
            let w = IN_SIGN[i] * input + OUT_SIGN[i] * inject + y[i] - k;
            self.lines[i].push(flush_denormal(soft_clip(w)));
        }

        out * 0.353_553_4 // 1/sqrt(8)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LENS: [f32; FDN_LINES] = [1031.0, 1327.0, 1523.0, 1789.0, 2053.0, 2339.0, 2617.0, 2903.0];

    #[test]
    fn allpass_has_unity_energy_gain() {
        let mut ap = Allpass::new(113, 0.6);
        let mut e_in = 0.0;
        let mut e_out = 0.0;
        for n in 0..20_000 {
            let x = if n == 0 { 1.0 } else { 0.0 };
            let y = ap.process(x);
            e_in += x * x;
            e_out += y * y;
        }
        assert!((e_out / e_in - 1.0).abs() < 1e-3);
    }

    #[test]
    fn fdn_tail_matches_requested_rt60() {
        let sr = 48_000.0;
        let mut f = Fdn::new(sr, &LENS, 1.0, 0.0);
        f.set_rt60(1.5);
        f.set_damping_hz(20_000.0);
        let total = (sr * 4.0) as usize;
        let mut env = vec![0.0_f32; total];
        for n in 0..total {
            let x = if n == 0 { 1.0 } else { 0.0 };
            env[n] = f.process(x, 0.0).abs();
        }
        // Energy decay curve (Schroeder backward integration) and fit between -5 and -35 dB.
        let mut edc = vec![0.0_f64; total];
        let mut acc = 0.0_f64;
        for n in (0..total).rev() {
            acc += (env[n] as f64).powi(2);
            edc[n] = acc;
        }
        let db = |v: f64| 10.0 * (v / edc[0]).log10();
        let t5 = edc.iter().position(|&v| db(v) < -5.0).unwrap();
        let t35 = edc.iter().position(|&v| db(v) < -35.0).unwrap();
        let rt60 = (t35 - t5) as f32 / sr * 2.0;
        assert!((rt60 / 1.5 - 1.0).abs() < 0.25, "measured RT60 {rt60}");
    }

    #[test]
    fn fdn_is_stable_under_hot_constant_drive() {
        let mut f = Fdn::new(48_000.0, &LENS, 1.0, 8.0);
        f.set_rt60(100.0);
        f.set_mod_depth_samples(8.0);
        for n in 0..200_000 {
            let x = ((n as f32) * 0.05).sin();
            let y = f.process(x, 0.1 * x);
            assert!(y.is_finite() && y.abs() < 8.0);
        }
    }
}
