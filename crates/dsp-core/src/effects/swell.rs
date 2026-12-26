//! Auto-Swell / Slow Gear attack shaper for bowed-horn and ambient brass pad textures.
//!
//! Automatically detects tongued note onsets and smoothly fades the attack in over `attackMs`
//! using selectable linear, exponential, or S-curve bowing contours while keeping legato slurs
//! seamlessly open.

use super::{Effect, ParamSpec};
use crate::dsp::math::{db_to_linear, flush_denormal, time_to_coeff};
use crate::dsp::{BypassFader, Smoother};

const P_CURVE: u8 = 0;
const P_ATTACK: u8 = 1;
const P_SENS: u8 = 2;
const P_RELEASE: u8 = 3;
const P_BLEND: u8 = 4;

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::choice("swellCurve", P_CURVE, 2, 2).choices("Swell curve", &["Linear", "Exp", "S-Curve"]),
    ParamSpec::float("swellAttackMs", P_ATTACK, 20.0, 2_500.0, 420.0).ui("Attack Time", "ms", 10.0),
    ParamSpec::float("swellSens", P_SENS, 0.0, 1.0, 0.62).ui("Sensitivity", "%", 0.01),
    ParamSpec::float("swellReleaseMs", P_RELEASE, 40.0, 1_200.0, 260.0).ui("Reset Release", "ms", 10.0),
    ParamSpec::float("swellBlend", P_BLEND, 0.0, 1.0, 1.0).ui("Wet / Dry Blend", "%", 0.01),
];

pub struct AutoSwell {
    sample_rate: f32,
    curve: u8,
    env: f32,
    env_attack: f32,
    env_release: f32,
    trigger_lin: f32,
    phase: f32,
    attack_step: f32,
    release_step: f32,
    gate_open: bool,
    gain: f32,
    gain_smooth: f32,

    blend: Smoother,
    bypass: BypassFader,
}

impl AutoSwell {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let mut s = Self {
            sample_rate: sr,
            curve: 2,
            env: 0.0,
            env_attack: time_to_coeff(2.0, sr),
            env_release: time_to_coeff(35.0, sr),
            trigger_lin: db_to_linear(-40.6),
            phase: 0.0,
            attack_step: 1.0 / (0.420 * sr),
            release_step: 1.0 / (0.260 * sr),
            gate_open: false,
            gain: 0.0,
            gain_smooth: time_to_coeff(4.0, sr),
            blend: Smoother::new(1.0, 15.0, sr),
            bypass: BypassFader::new(sr, 5.0, 0),
        };
        s.set_sensitivity(0.62);
        s.set_attack_ms(420.0);
        s.set_release_ms(260.0);
        s
    }

    pub fn set_curve(&mut self, curve: u8) {
        self.curve = curve.min(2);
    }

    pub fn set_attack_ms(&mut self, ms: f32) {
        let sec = ms.clamp(20.0, 2_500.0) * 0.001;
        self.attack_step = 1.0 / (sec * self.sample_rate).max(1.0);
    }

    pub fn set_sensitivity(&mut self, sens: f32) {
        let s = sens.clamp(0.0, 1.0);
        // 0.0 = -22 dBFS (hard tongues only), 1.0 = -52 dBFS (delicate breath swells).
        let thresh_db = -22.0 - s * 30.0;
        self.trigger_lin = db_to_linear(thresh_db);
    }

    pub fn set_release_ms(&mut self, ms: f32) {
        let sec = ms.clamp(40.0, 1_200.0) * 0.001;
        self.release_step = 1.0 / (sec * self.sample_rate).max(1.0);
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend.set_target(blend.clamp(0.0, 1.0));
    }

    #[inline(always)]
    fn shape_curve(&self, p: f32) -> f32 {
        match self.curve {
            0 => p,
            1 => p * p,
            _ => p * p * (3.0 - 2.0 * p),
        }
    }

    #[inline(always)]
    fn track_env(&mut self, x: f32) {
        let a = x.abs();
        let c = if a > self.env { self.env_attack } else { self.env_release };
        self.env = flush_denormal(self.env + (a - self.env) * c);
    }

    #[inline(always)]
    fn process_sample(&mut self, x: f32) -> f32 {
        let lvl = self.bypass.next_level();
        let blend = self.blend.next();

        self.track_env(x);
        let open_thresh = self.trigger_lin;
        let close_thresh = open_thresh * 0.45;

        if !self.gate_open {
            if self.env >= open_thresh {
                self.gate_open = true;
            }
        } else if self.env < close_thresh {
            self.gate_open = false;
        }

        if self.gate_open {
            self.phase = (self.phase + self.attack_step).min(1.0);
        } else {
            self.phase = (self.phase - self.release_step).max(0.0);
        }

        let target = self.shape_curve(self.phase);
        self.gain = flush_denormal(self.gain + (target - self.gain) * self.gain_smooth);

        let wet = x * self.gain;
        let out = x * (1.0 - blend) + wet * blend;
        x + (out - x) * lvl
    }
}

impl Effect for AutoSwell {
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
        self.phase = 0.0;
        self.gate_open = false;
        self.gain = 0.0;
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
            P_CURVE => self.set_curve(value.round().clamp(0.0, 2.0) as u8),
            P_ATTACK => self.set_attack_ms(value),
            P_SENS => self.set_sensitivity(value),
            P_RELEASE => self.set_release_ms(value),
            P_BLEND => self.set_blend(value),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_swell_softens_attack_and_reaches_unity() {
        let sr = 48_000.0;
        let mut sw = AutoSwell::new(sr);
        sw.set_bypassed(false);
        sw.set_attack_ms(300.0);
        sw.set_sensitivity(0.8);
        sw.set_blend(1.0);
        // Settle the 5 ms bypass fader on silence before the note attacks.
        for _ in 0..400 {
            let _ = sw.process_sample(0.0);
        }

        let mut early_peak = 0.0_f32;
        let mut late_peak = 0.0_f32;
        for n in 0..32_000 {
            let x = 0.5 * (n as f32 * core::f32::consts::TAU * 220.0 / sr).sin();
            let y = sw.process_sample(x);
            if n < 2_400 {
                early_peak = early_peak.max(y.abs());
            } else if n > 24_000 {
                late_peak = late_peak.max(y.abs());
            }
        }
        assert!(early_peak < 0.08, "expected soft initial attack, got {early_peak}");
        assert!(late_peak > 0.45, "expected full sustain near 0.5, got {late_peak}");
    }
}
