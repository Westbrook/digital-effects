//! 3-Band Tone EQ + ME-50-style voicing presets (Flat, Warm Horn, Presence, Sub-Scoop).
//!
//! Low shelf @ 130 Hz, peaking mid @ 850 Hz, high shelf @ 3.5 kHz. Every edit ramps the biquad
//! coefficients over ~6 ms so dragging a slider never zippers, and flat bands cost nothing.

use super::{Effect, ParamSpec};
use crate::dsp::{Biquad, BypassFader, Coeffs};

const P_LOW: u8 = 0;
const P_MID: u8 = 1;
const P_HIGH: u8 = 2;
const P_VOICING: u8 = 3;

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::float("eqLowDb", P_LOW, -12.0, 12.0, 0.0).ui("Low (130 Hz)", "dB", 0.5),
    ParamSpec::float("eqMidDb", P_MID, -12.0, 12.0, 0.0).ui("Mid (850 Hz)", "dB", 0.5),
    ParamSpec::float("eqHighDb", P_HIGH, -12.0, 12.0, 0.0).ui("High (3.5 kHz)", "dB", 0.5),
    ParamSpec::choice("eqVoicing", P_VOICING, 3, 0).choices("EQ voicing", &["Flat", "Warm Horn", "Presence", "Sub-Scoop"]),
];

const LOW_HZ: f32 = 130.0;
const MID_HZ: f32 = 850.0;
const MID_Q: f32 = 0.9;
const HIGH_HZ: f32 = 3500.0;
const SHELF_Q: f32 = core::f32::consts::FRAC_1_SQRT_2;

pub struct ToneEq {
    sample_rate: f32,
    low: Biquad,
    mid: Biquad,
    high: Biquad,
    low_db: f32,
    mid_db: f32,
    high_db: f32,
    voicing: u8, // 0: Flat, 1: Warm, 2: Presence, 3: Sub-Scoop
    bypass: BypassFader,
}

impl ToneEq {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let ramp = (0.006 * sr) as u32;
        Self {
            sample_rate: sr,
            low: Biquad::identity(ramp),
            mid: Biquad::identity(ramp),
            high: Biquad::identity(ramp),
            low_db: 0.0,
            mid_db: 0.0,
            high_db: 0.0,
            voicing: 0,
            bypass: BypassFader::new(sr, 5.0, 0),
        }
    }

    pub fn set_low_db(&mut self, db: f32) {
        self.low_db = db.clamp(-12.0, 12.0);
        self.update_filters();
    }

    pub fn set_mid_db(&mut self, db: f32) {
        self.mid_db = db.clamp(-12.0, 12.0);
        self.update_filters();
    }

    pub fn set_high_db(&mut self, db: f32) {
        self.high_db = db.clamp(-12.0, 12.0);
        self.update_filters();
    }

    pub fn set_voicing(&mut self, voicing: u8) {
        self.voicing = voicing.min(3);
        self.update_filters();
    }

    fn voicing_offsets(&self) -> (f32, f32, f32) {
        match self.voicing {
            1 => (3.5, -1.5, -3.0), // Warm Horn
            2 => (-1.5, 2.5, 4.0),  // Presence
            3 => (-4.0, -3.0, 2.0), // Sub-Scoop
            _ => (0.0, 0.0, 0.0),   // Flat
        }
    }

    fn update_filters(&mut self) {
        let (vl, vm, vh) = self.voicing_offsets();
        let sr = self.sample_rate;
        self.low.set_target(Coeffs::low_shelf(sr, LOW_HZ, SHELF_Q, (self.low_db + vl).clamp(-15.0, 15.0)));
        self.mid.set_target(Coeffs::peaking(sr, MID_HZ, MID_Q, (self.mid_db + vm).clamp(-15.0, 15.0)));
        self.high.set_target(Coeffs::high_shelf(sr, HIGH_HZ, SHELF_Q, (self.high_db + vh).clamp(-15.0, 15.0)));
    }

    /// Combined magnitude response in dB at `freq` Hz (target coefficients), for UI/tests.
    pub fn response_db(&self, freq: f32) -> f32 {
        let (vl, vm, vh) = self.voicing_offsets();
        let sr = self.sample_rate;
        let m = Coeffs::low_shelf(sr, LOW_HZ, SHELF_Q, (self.low_db + vl).clamp(-15.0, 15.0)).magnitude(sr, freq)
            * Coeffs::peaking(sr, MID_HZ, MID_Q, (self.mid_db + vm).clamp(-15.0, 15.0)).magnitude(sr, freq)
            * Coeffs::high_shelf(sr, HIGH_HZ, SHELF_Q, (self.high_db + vh).clamp(-15.0, 15.0)).magnitude(sr, freq);
        20.0 * m.max(1.0e-9).log10()
    }
}

impl Effect for ToneEq {
    fn process_block(&mut self, buf: &mut [f32]) {
        if self.bypass.is_dry() {
            return;
        }
        for s in buf.iter_mut() {
            let lvl = self.bypass.next_level();
            let x = *s;
            let mut y = x;
            if !self.low.is_idle_identity() {
                y = self.low.process(y);
            }
            if !self.mid.is_idle_identity() {
                y = self.mid.process(y);
            }
            if !self.high.is_idle_identity() {
                y = self.high.process(y);
            }
            *s = x + lvl * (y - x);
        }
    }

    fn reset(&mut self) {
        self.low.reset();
        self.mid.reset();
        self.high.reset();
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
            P_LOW => self.set_low_db(value),
            P_MID => self.set_mid_db(value),
            P_HIGH => self.set_high_db(value),
            P_VOICING => self.set_voicing(value.round().max(0.0) as u8),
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

    #[test]
    fn response_matches_requested_gains() {
        let mut eq = ToneEq::new(48_000.0);
        eq.set_low_db(6.0);
        eq.set_high_db(-6.0);
        assert!((eq.response_db(30.0) - 6.0).abs() < 0.5);
        assert!((eq.response_db(18_000.0) + 6.0).abs() < 0.8);
        assert!(eq.response_db(850.0).abs() < 1.0);
    }

    #[test]
    fn flat_settings_are_bit_transparent() {
        let mut eq = ToneEq::new(48_000.0);
        eq.set_bypassed(false);
        let mut buf: Vec<f32> = (0..512).map(|i| (i as f32 * 0.1).sin()).collect();
        let orig = buf.clone();
        for _ in 0..200 {
            let mut b = orig.clone();
            eq.process_block(&mut b);
            assert_eq!(b, orig);
        }
        let _ = &mut buf;
    }
}
