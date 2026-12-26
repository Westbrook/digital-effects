//! Brass-tuned feed-forward compressor with soft knee, dB-domain gain smoothing and parallel blend.
//!
//! Modelled on the "Sustain / Attack / Level" simplicity of the Boss ME-50 compressor, but with a
//! studio-style gain computer: peak detector → dB conversion → soft-knee gain computer →
//! attack/release smoothing of the *gain reduction in dB* (so gain changes are always smooth, even
//! at the zero crossings of a low trombone note).

use super::{Effect, ParamSpec};
use crate::dsp::math::{fast_db_to_lin, fast_lin_to_db, flush_denormal, time_to_coeff};
use crate::dsp::{BypassFader, Smoother};

const KNEE_DB: f32 = 8.0;
const RELEASE_MS: f32 = 120.0;
const DETECTOR_RELEASE_MS: f32 = 8.0;

const P_SUSTAIN: u8 = 0;
const P_ATTACK: u8 = 1;
const P_LEVEL: u8 = 2;
const P_BLEND: u8 = 3;

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::float("compSustain", P_SUSTAIN, 0.0, 1.0, 0.45).ui("Sustain", "%", 0.01),
    ParamSpec::float("compAttackMs", P_ATTACK, 2.0, 50.0, 12.0).ui("Attack", "ms", 1.0),
    ParamSpec::float("compLevelDb", P_LEVEL, -6.0, 12.0, 2.0).ui("Makeup Level", "dB", 0.5),
    ParamSpec::float("compBlend", P_BLEND, 0.0, 1.0, 0.75).ui("Parallel Blend", "%", 0.01),
];

pub struct Compressor {
    sample_rate: f32,
    detector: f32,
    detector_release: f32,
    gr_db: f32,
    attack_coeff: f32,
    release_coeff: f32,

    sustain: Smoother,
    level_db: Smoother,
    blend: Smoother,
    attack_ms: f32,
    bypass: BypassFader,
}

impl Compressor {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let mut c = Self {
            sample_rate: sr,
            detector: 0.0,
            detector_release: 1.0 - time_to_coeff(DETECTOR_RELEASE_MS, sr),
            gr_db: 0.0,
            attack_coeff: 0.0,
            release_coeff: time_to_coeff(RELEASE_MS, sr),
            sustain: Smoother::new(0.45, 15.0, sr),
            level_db: Smoother::new(2.0, 15.0, sr),
            blend: Smoother::new(0.75, 15.0, sr),
            attack_ms: 12.0,
            bypass: BypassFader::new(sr, 5.0, 0),
        };
        c.set_attack_ms(12.0);
        c
    }

    pub fn set_sustain(&mut self, sustain: f32) {
        self.sustain.set_target(sustain.clamp(0.0, 1.0));
    }

    pub fn set_attack_ms(&mut self, ms: f32) {
        self.attack_ms = ms.clamp(2.0, 50.0);
        self.attack_coeff = time_to_coeff(self.attack_ms, self.sample_rate);
    }

    pub fn set_level_db(&mut self, db: f32) {
        self.level_db.set_target(db.clamp(-6.0, 12.0));
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend.set_target(blend.clamp(0.0, 1.0));
    }

    /// Current gain reduction in dB (≤ 0), for metering.
    pub fn gain_reduction_db(&self) -> f32 {
        self.gr_db
    }

    #[inline(always)]
    fn process(&mut self, x: f32) -> f32 {
        let lvl = self.bypass.next_level();
        let sustain = self.sustain.next();
        let makeup_db = self.level_db.next();
        let blend = self.blend.next();

        // Peak detector with instant attack, ~8 ms release (rectifier smoothing).
        let a = x.abs();
        self.detector = flush_denormal(if a > self.detector { a } else { a + (self.detector - a) * self.detector_release });

        let env_db = fast_lin_to_db(self.detector);
        let thresh_db = -10.0 - sustain * 32.0;
        let slope = 1.0 - 1.0 / (2.0 + sustain * 6.0);
        let over = env_db - thresh_db;
        let target_gr = if 2.0 * over < -KNEE_DB {
            0.0
        } else if 2.0 * over.abs() <= KNEE_DB {
            let t = over + KNEE_DB * 0.5;
            -slope * t * t / (2.0 * KNEE_DB)
        } else {
            -slope * over
        };

        let coeff = if target_gr < self.gr_db { self.attack_coeff } else { self.release_coeff };
        self.gr_db = flush_denormal(self.gr_db + coeff * (target_gr - self.gr_db));

        let gain = fast_db_to_lin(self.gr_db + makeup_db);
        let active = x * (1.0 - blend) + x * gain * blend;
        x + lvl * (active - x)
    }
}

impl Effect for Compressor {
    fn process_block(&mut self, buf: &mut [f32]) {
        if self.bypass.is_dry() {
            return;
        }
        for s in buf.iter_mut() {
            *s = self.process(*s);
        }
    }

    fn reset(&mut self) {
        self.detector = 0.0;
        self.gr_db = 0.0;
    }

    fn set_bypassed(&mut self, bypassed: bool) {
        self.bypass.set_bypassed(bypassed);
    }

    fn is_bypassed(&self) -> bool {
        self.bypass.is_bypassed()
    }

    fn set_param(&mut self, param: u8, value: f32) {
        if !value.is_finite() {
            return;
        }
        match param {
            P_SUSTAIN => self.set_sustain(value),
            P_ATTACK => self.set_attack_ms(value),
            P_LEVEL => self.set_level_db(value),
            P_BLEND => self.set_blend(value),
            _ => {}
        }
    }

    fn is_idle(&self) -> bool {
        self.bypass.is_dry()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::f32::consts::PI;

    fn run_sine(c: &mut Compressor, amp: f32, n: usize) -> f32 {
        let mut buf: Vec<f32> = (0..n).map(|i| amp * (2.0 * PI * 220.0 * i as f32 / 48_000.0).sin()).collect();
        c.process_block(&mut buf);
        let tail = &buf[n / 2..];
        (tail.iter().map(|v| v * v).sum::<f32>() / tail.len() as f32).sqrt()
    }

    #[test]
    fn compresses_loud_signals_more_than_quiet_ones() {
        let mut c = Compressor::new(48_000.0);
        c.set_bypassed(false);
        c.set_sustain(0.8);
        c.set_blend(1.0);
        c.set_level_db(0.0);
        for _ in 0..4 {
            run_sine(&mut c, 0.5, 9_600);
        }
        let quiet = run_sine(&mut c, 0.02, 48_000);
        let loud = run_sine(&mut c, 0.5, 48_000);
        let dyn_in = 20.0 * (0.5_f32 / 0.02).log10();
        let dyn_out = 20.0 * (loud / quiet).log10();
        assert!(dyn_out < dyn_in - 6.0, "in {dyn_in} dB out {dyn_out} dB");
    }

    #[test]
    fn bypass_is_transparent_when_settled() {
        let mut c = Compressor::new(48_000.0);
        let mut buf = vec![0.3_f32; 256];
        c.process_block(&mut buf);
        assert!(buf.iter().all(|&v| v == 0.3));
    }
}
