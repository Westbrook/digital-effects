//! Expressive Envelope Filter / Auto-Wah built on a Topology-Preserving Transform (TPT) SVF.
//!
//! Designed for funk/fusion brass: fast envelope tracking opens a warm, resonant filter on every
//! tongued articulation while the TPT integrator topology stays rock-solid across rapid sweeps
//! and high resonance at every sample rate.

use super::{Effect, ParamSpec};
use crate::dsp::math::{flush_denormal, tanh_approx, time_to_coeff};
use crate::dsp::{BypassFader, Smoother};
use core::f32::consts::PI;

const P_MODE: u8 = 0;
const P_DIR: u8 = 1;
const P_SENS: u8 = 2;
const P_FREQ: u8 = 3;
const P_RES: u8 = 4;
const P_DECAY: u8 = 5;
const P_BLEND: u8 = 6;

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::choice("envFilterMode", P_MODE, 2, 0).choices("Filter mode", &["LP", "BP", "HP"]),
    ParamSpec::choice("envFilterDir", P_DIR, 1, 0).choices("Sweep direction", &["Up", "Down"]),
    ParamSpec::float("envFilterSens", P_SENS, 0.0, 1.0, 0.62).ui("Sensitivity", "%", 0.01),
    ParamSpec::float("envFilterFreqHz", P_FREQ, 80.0, 2_500.0, 280.0).ui("Base Cutoff", "Hz", 10.0),
    ParamSpec::float("envFilterRes", P_RES, 0.6, 8.0, 3.2).ui("Resonance", "Q", 0.1),
    ParamSpec::float("envFilterDecayMs", P_DECAY, 30.0, 800.0, 180.0).ui("Envelope Decay", "ms", 5.0),
    ParamSpec::float("envFilterBlend", P_BLEND, 0.0, 1.0, 0.85).ui("Wet / Dry Blend", "%", 0.01),
];

pub struct EnvFilter {
    sample_rate: f32,
    mode: u8,
    dir: u8,
    env: f32,
    env_attack: f32,
    env_release: f32,
    ic1eq: f32,
    ic2eq: f32,

    sens: Smoother,
    base_freq: Smoother,
    res: Smoother,
    blend: Smoother,
    bypass: BypassFader,
}

impl EnvFilter {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        Self {
            sample_rate: sr,
            mode: 0,
            dir: 0,
            env: 0.0,
            env_attack: time_to_coeff(3.0, sr),
            env_release: time_to_coeff(180.0, sr),
            ic1eq: 0.0,
            ic2eq: 0.0,
            sens: Smoother::new(0.62, 15.0, sr),
            base_freq: Smoother::new(280.0, 15.0, sr),
            res: Smoother::new(3.2, 15.0, sr),
            blend: Smoother::new(0.85, 15.0, sr),
            bypass: BypassFader::new(sr, 5.0, 0),
        }
    }

    pub fn set_mode(&mut self, mode: u8) {
        self.mode = mode.min(2);
    }

    pub fn set_direction(&mut self, dir: u8) {
        self.dir = dir.min(1);
    }

    pub fn set_sensitivity(&mut self, sens: f32) {
        self.sens.set_target(sens.clamp(0.0, 1.0));
    }

    pub fn set_base_freq_hz(&mut self, hz: f32) {
        self.base_freq.set_target(hz.clamp(80.0, 2_500.0));
    }

    pub fn set_resonance(&mut self, q: f32) {
        self.res.set_target(q.clamp(0.6, 8.0));
    }

    pub fn set_decay_ms(&mut self, ms: f32) {
        self.env_release = time_to_coeff(ms.clamp(30.0, 800.0), self.sample_rate);
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend.set_target(blend.clamp(0.0, 1.0));
    }

    #[inline(always)]
    fn track_env(&mut self, x: f32) -> f32 {
        let a = x.abs();
        let c = if a > self.env { self.env_attack } else { self.env_release };
        self.env = flush_denormal(self.env + (a - self.env) * c);
        self.env
    }

    #[inline(always)]
    fn process_sample(&mut self, x: f32) -> f32 {
        let lvl = self.bypass.next_level();
        let sens = self.sens.next();
        let base_hz = self.base_freq.next();
        let q = self.res.next();
        let blend = self.blend.next();

        let env = self.track_env(x);
        // Scale envelope musically: sensitivity 0..1 yields gentle to dramatic sweeps.
        let drive = (env * (1.2 + sens * 7.5)).min(1.0);
        let octaves = if self.dir == 0 { drive * 3.8 } else { -drive * 3.2 };
        let max_fc = self.sample_rate * 0.40;
        let fc = (base_hz * 2.0_f32.powf(octaves)).clamp(55.0, max_fc);

        // Cytomic / ZDF Topology-Preserving Transform SVF.
        let g = (PI * fc / self.sample_rate).tan();
        let k = 1.0 / q;
        let a1 = 1.0 / (1.0 + g * (g + k));
        let a2 = g * a1;
        let a3 = g * a2;

        // Slight analog op-amp soft clip into the SVF core keeps self-res sweeps warm.
        let v_in = tanh_approx(x * 0.9);
        let v3 = v_in - self.ic2eq;
        let v1 = a1 * self.ic1eq + a2 * v3;
        let v2 = self.ic2eq + a2 * self.ic1eq + a3 * v3;
        self.ic1eq = flush_denormal((2.0 * v1 - self.ic1eq).clamp(-8.0, 8.0));
        self.ic2eq = flush_denormal((2.0 * v2 - self.ic2eq).clamp(-8.0, 8.0));

        let filtered = match self.mode {
            0 => v2,
            1 => v1 * (k.sqrt().max(0.55)),
            _ => v_in - k * v1 - v2,
        };
        let wet = tanh_approx(filtered * 0.95);
        let out = x * (1.0 - blend) + wet * blend;
        x + (out - x) * lvl
    }
}

impl Effect for EnvFilter {
    fn process_block(&mut self, buf: &mut [f32]) {
        for s in buf.iter_mut() {
            *s = self.process_sample(*s);
        }
    }

    fn observe_idle(&mut self, input: &[f32]) {
        for &x in input {
            self.track_env(x);
        }
    }

    fn reset(&mut self) {
        self.env = 0.0;
        self.ic1eq = 0.0;
        self.ic2eq = 0.0;
    }

    fn set_bypassed(&mut self, bypassed: bool) {
        self.bypass.set_bypassed(bypassed);
    }

    fn is_bypassed(&self) -> bool {
        self.bypass.is_bypassed()
    }

    fn is_idle(&self) -> bool {
        self.bypass.is_dry()
    }

    fn set_param(&mut self, param: u8, value: f32) {
        if !value.is_finite() {
            return;
        }
        match param {
            P_MODE => self.set_mode(value.round().clamp(0.0, 2.0) as u8),
            P_DIR => self.set_direction(value.round().clamp(0.0, 1.0) as u8),
            P_SENS => self.set_sensitivity(value),
            P_FREQ => self.set_base_freq_hz(value),
            P_RES => self.set_resonance(value),
            P_DECAY => self.set_decay_ms(value),
            P_BLEND => self.set_blend(value),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_filter_opens_cutoff_on_loud_attack() {
        let sr = 48_000.0;
        let mut ef = EnvFilter::new(sr);
        ef.set_bypassed(false);
        ef.set_mode(0); // LP
        ef.set_direction(0); // Up
        ef.set_base_freq_hz(180.0);
        ef.set_sensitivity(0.9);
        ef.set_blend(1.0);

        // Compare high-frequency pass-through for quiet vs loud 1.2 kHz tone.
        let run_rms = |f: &mut EnvFilter, amp: f32| {
            let mut sum_sq = 0.0_f64;
            for n in 0..8_000 {
                let x = amp * (n as f32 * core::f32::consts::TAU * 1_200.0 / sr).sin();
                let y = f.process_sample(x);
                if n >= 4_000 {
                    sum_sq += (y * y) as f64;
                }
            }
            (sum_sq / 4_000.0).sqrt() as f32 / amp
        };

        let quiet_gain = run_rms(&mut ef, 0.01);
        ef.reset();
        ef.set_bypassed(false);
        let loud_gain = run_rms(&mut ef, 0.5);
        assert!(loud_gain > quiet_gain * 3.0, "expected envelope sweep to open LP: quiet={quiet_gain}, loud={loud_gain}");
    }
}
