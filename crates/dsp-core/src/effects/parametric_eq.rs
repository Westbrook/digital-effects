//! Deep 4-band parametric EQ (low shelf, two bells, high shelf) built on RBJ-cookbook biquads.
//!
//! Coefficients ramp over ~8 ms on every edit (no zipper noise while dragging the curve), bands
//! sitting at 0 dB are skipped entirely, and [`ParametricEq::response_db`] exposes the exact
//! analytic response so the UI curve and the DSP can never disagree.

use super::{Effect, ParamSpec};
use crate::dsp::{Biquad, BypassFader, Coeffs};

pub const NUM_BANDS: usize = 4;

const fn band_params(
    f: &'static str,
    g: &'static str,
    q: &'static str,
    fl: &'static str,
    gl: &'static str,
    ql: &'static str,
    base: u8,
    freq: f32,
    qd: f32,
) -> [ParamSpec; 3] {
    [
        ParamSpec::float(f, base, 25.0, 20_000.0, freq).ui(fl, "Hz", 5.0),
        ParamSpec::float(g, base + 1, -15.0, 15.0, 0.0).ui(gl, "dB", 0.5),
        ParamSpec::float(q, base + 2, 0.35, 10.0, qd).ui(ql, "Q", 0.05),
    ]
}

const B0: [ParamSpec; 3] = band_params("peqBand0Freq", "peqBand0Gain", "peqBand0Q", "Low Shelf Freq", "Low Shelf Gain", "Low Shelf Q", 0, 110.0, 0.75);
const B1: [ParamSpec; 3] = band_params("peqBand1Freq", "peqBand1Gain", "peqBand1Q", "Low-Mid Freq", "Low-Mid Gain", "Low-Mid Q", 3, 420.0, 1.4);
const B2: [ParamSpec; 3] = band_params("peqBand2Freq", "peqBand2Gain", "peqBand2Q", "High-Mid Freq", "High-Mid Gain", "High-Mid Q", 6, 1800.0, 1.4);
const B3: [ParamSpec; 3] = band_params("peqBand3Freq", "peqBand3Gain", "peqBand3Q", "High Shelf Freq", "High Shelf Gain", "High Shelf Q", 9, 4800.0, 0.75);

pub const PARAMS: &[ParamSpec] = &[
    B0[0], B0[1], B0[2], B1[0], B1[1], B1[2], B2[0], B2[1], B2[2], B3[0], B3[1], B3[2],
];

#[derive(Copy, Clone, PartialEq)]
enum BandType {
    LowShelf,
    Peaking,
    HighShelf,
}

struct EqBand {
    kind: BandType,
    freq_hz: f32,
    gain_db: f32,
    q: f32,
    filter: Biquad,
}

impl EqBand {
    fn new(kind: BandType, freq_hz: f32, q: f32, ramp: u32) -> Self {
        Self { kind, freq_hz, gain_db: 0.0, q, filter: Biquad::identity(ramp) }
    }

    fn coeffs(&self, sr: f32) -> Coeffs {
        let freq = self.freq_hz.clamp(25.0, sr * 0.45);
        let gain = self.gain_db.clamp(-15.0, 15.0);
        let q = self.q.clamp(0.35, 10.0);
        match self.kind {
            BandType::LowShelf => Coeffs::low_shelf(sr, freq, q, gain),
            BandType::Peaking => Coeffs::peaking(sr, freq, q, gain),
            BandType::HighShelf => Coeffs::high_shelf(sr, freq, q, gain),
        }
    }
}

pub struct ParametricEq {
    sample_rate: f32,
    bands: [EqBand; NUM_BANDS],
    bypass: BypassFader,
}

impl ParametricEq {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let ramp = (0.008 * sr) as u32;
        Self {
            sample_rate: sr,
            bands: [
                EqBand::new(BandType::LowShelf, 110.0, 0.75, ramp),
                EqBand::new(BandType::Peaking, 420.0, 1.4, ramp),
                EqBand::new(BandType::Peaking, 1800.0, 1.4, ramp),
                EqBand::new(BandType::HighShelf, 4800.0, 0.75, ramp),
            ],
            bypass: BypassFader::new(sr, 5.0, 0),
        }
    }

    fn refresh(&mut self, band: usize) {
        let c = self.bands[band].coeffs(self.sample_rate);
        self.bands[band].filter.set_target(c);
    }

    pub fn set_band_freq(&mut self, band: usize, freq_hz: f32) {
        if band < NUM_BANDS && freq_hz.is_finite() {
            self.bands[band].freq_hz = freq_hz;
            self.refresh(band);
        }
    }

    pub fn set_band_gain(&mut self, band: usize, gain_db: f32) {
        if band < NUM_BANDS && gain_db.is_finite() {
            self.bands[band].gain_db = gain_db;
            self.refresh(band);
        }
    }

    pub fn set_band_q(&mut self, band: usize, q: f32) {
        if band < NUM_BANDS && q.is_finite() {
            self.bands[band].q = q;
            self.refresh(band);
        }
    }

    /// Exact combined magnitude response (dB) of the target curve at `freq` Hz.
    pub fn response_db(&self, freq: f32) -> f32 {
        let mut m = 1.0_f32;
        for b in &self.bands {
            m *= b.coeffs(self.sample_rate).magnitude(self.sample_rate, freq);
        }
        20.0 * m.max(1.0e-9).log10()
    }
}

impl Effect for ParametricEq {
    fn process_block(&mut self, buf: &mut [f32]) {
        if self.bypass.is_dry() {
            return;
        }
        for s in buf.iter_mut() {
            let lvl = self.bypass.next_level();
            let x = *s;
            let mut y = x;
            for b in self.bands.iter_mut() {
                if !b.filter.is_idle_identity() {
                    y = b.filter.process(y);
                }
            }
            *s = x + lvl * (y - x);
        }
    }

    fn reset(&mut self) {
        for b in &mut self.bands {
            b.filter.reset();
        }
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
        let band = (param / 3) as usize;
        match param % 3 {
            0 => self.set_band_freq(band, value),
            1 => self.set_band_gain(band, value),
            _ => self.set_band_q(band, value),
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
    fn response_hits_requested_peak_gain() {
        let mut eq = ParametricEq::new(48_000.0);
        eq.set_band_freq(2, 2_000.0);
        eq.set_band_gain(2, 9.0);
        eq.set_band_q(2, 2.0);
        assert!((eq.response_db(2_000.0) - 9.0).abs() < 0.05);
        assert!(eq.response_db(100.0).abs() < 0.6);
    }

    #[test]
    fn measured_gain_matches_analytic_response() {
        let sr = 48_000.0;
        let mut eq = ParametricEq::new(sr);
        eq.set_bypassed(false);
        eq.set_band_freq(1, 500.0);
        eq.set_band_gain(1, -10.0);
        eq.set_band_q(1, 1.0);
        let f = 500.0_f32;
        let mut buf: Vec<f32> = (0..48_000).map(|i| 0.1 * (2.0 * core::f32::consts::PI * f * i as f32 / sr).sin()).collect();
        eq.process_block(&mut buf);
        let rms = |v: &[f32]| (v.iter().map(|x| x * x).sum::<f32>() / v.len() as f32).sqrt();
        let measured = 20.0 * (rms(&buf[24_000..]) / (0.1 / 2.0_f32.sqrt())).log10();
        assert!((measured - eq.response_db(f)).abs() < 0.1, "measured {measured}");
    }
}
