//! ME-50-inspired Modulation block: Chorus, Flanger, Phaser and Tremolo.
//!
//! * **Chorus** – two quadrature-phase voices (8–24 ms) with Hermite-interpolated reads.
//! * **Flanger** – 0.6–6.5 ms comb with soft-limited feedback.
//! * **Phaser** – 4 first-order allpass stages swept exponentially; coefficients are updated at
//!   control rate (no per-sample `tan`).
//! * **Tremolo** – sine amplitude modulation.
//!
//! Rate, depth, feedback and blend are smoothed; switching mode fades the wet path out, swaps
//! modes on cleared state, and fades back in (no clicks, no stale buffer content).

use super::{Effect, ParamSpec};
use crate::dsp::math::{fast_exp2, fast_sin_2pi, fast_tan, flush_denormal, soft_clip};
use crate::dsp::{BypassFader, DelayLine, Phasor, Smoother};

const P_MODE: u8 = 0;
const P_RATE: u8 = 1;
const P_DEPTH: u8 = 2;
const P_FEEDBACK: u8 = 3;
const P_BLEND: u8 = 4;

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::choice("modMode", P_MODE, 3, 0).choices("Modulation mode", &["Chorus", "Flanger", "Phaser", "Tremolo"]),
    ParamSpec::float("modRateHz", P_RATE, 0.1, 8.0, 1.2).ui("LFO Rate", "Hz", 0.05),
    ParamSpec::float("modDepth", P_DEPTH, 0.0, 1.0, 0.55).ui("Depth", "%", 0.01),
    ParamSpec::float("modFeedback", P_FEEDBACK, 0.0, 0.85, 0.25).ui("Feedback", "%", 0.01),
    ParamSpec::float("modBlend", P_BLEND, 0.0, 1.0, 0.5).ui("Wet / Dry Blend", "%", 0.01),
];

const PHASER_CTRL: usize = 16;

pub struct Modulation {
    sample_rate: f32,
    line: DelayLine,
    lfo: Phasor,
    ap_z: [f32; 4],
    phaser_coeff: f32,
    phaser_step: f32,
    phaser_count: usize,

    mode: u8,
    pending_mode: Option<u8>,
    mode_gain: Smoother,
    rate: Smoother,
    depth: Smoother,
    feedback: Smoother,
    blend: Smoother,
    bypass: BypassFader,
}

impl Modulation {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        Self {
            sample_rate: sr,
            line: DelayLine::new((0.035 * sr) as usize + 16),
            lfo: Phasor::new(0.0),
            ap_z: [0.0; 4],
            phaser_coeff: 0.0,
            phaser_step: 0.0,
            phaser_count: 0,
            mode: 0,
            pending_mode: None,
            mode_gain: Smoother::new(1.0, 5.0, sr),
            rate: Smoother::new(1.2, 40.0, sr),
            depth: Smoother::new(0.55, 20.0, sr),
            feedback: Smoother::new(0.25, 20.0, sr),
            blend: Smoother::new(0.5, 15.0, sr),
            bypass: BypassFader::new(sr, 6.0, 0),
        }
    }

    pub fn set_mode(&mut self, mode: u8) {
        let m = mode.min(3);
        if m != self.mode {
            self.pending_mode = Some(m);
            self.mode_gain.set_target(0.0);
        }
    }

    pub fn set_rate_hz(&mut self, hz: f32) {
        self.rate.set_target(hz.clamp(0.1, 8.0));
    }

    pub fn set_depth(&mut self, depth: f32) {
        self.depth.set_target(depth.clamp(0.0, 1.0));
    }

    pub fn set_feedback(&mut self, fb: f32) {
        self.feedback.set_target(fb.clamp(0.0, 0.85));
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend.set_target(blend.clamp(0.0, 1.0));
    }

    fn clear_state(&mut self) {
        self.line.clear();
        self.ap_z = [0.0; 4];
        self.phaser_count = 0;
    }

    #[inline(always)]
    fn phaser_target_coeff(&self, lfo01: f32, depth: f32) -> f32 {
        // 220 Hz … ~2.6 kHz exponential sweep.
        let freq = 220.0 * fast_exp2(lfo01 * depth * 3.585);
        let t = fast_tan(core::f32::consts::PI * freq / self.sample_rate);
        (1.0 - t) / (1.0 + t)
    }
}

impl Effect for Modulation {
    fn process_block(&mut self, buf: &mut [f32]) {
        if self.bypass.is_dry() {
            self.observe_idle(buf);
            return;
        }
        let sr = self.sample_rate;
        let inv_sr = 1.0 / sr;
        let ms = 0.001 * sr;

        for s in buf.iter_mut() {
            let lvl = self.bypass.next_level();
            let x = *s;

            // Mode switch: wait for the wet path to fade out, then swap on cleared state.
            let mg = self.mode_gain.next();
            if let Some(m) = self.pending_mode {
                if mg < 0.002 {
                    self.mode = m;
                    self.pending_mode = None;
                    self.clear_state();
                    self.mode_gain.set_target(1.0);
                }
            }

            let phase = self.lfo.tick(self.rate.next() * inv_sr);
            let lfo = 0.5 * (1.0 + fast_sin_2pi(phase)); // 0..1
            let depth = self.depth.next();
            let fb = self.feedback.next();

            let wet = match self.mode {
                0 => {
                    // Chorus: two quadrature voices, 8–24 ms.
                    let lfo2 = 0.5 * (1.0 + fast_sin_2pi(phase + 0.25));
                    let d1 = (8.0 + lfo * depth * 16.0) * ms;
                    let d2 = (8.0 + lfo2 * depth * 16.0) * ms;
                    let v1 = self.line.read_hermite(d1);
                    let v2 = self.line.read_hermite(d2);
                    self.line.push(flush_denormal(x + (v1 + v2) * 0.5 * fb * 0.25));
                    (v1 + v2) * 0.5
                }
                1 => {
                    // Flanger: 0.6–6.5 ms comb with feedback.
                    let d = (0.6 + lfo * depth * 5.9) * ms;
                    let v = self.line.read_hermite(d);
                    self.line.push(flush_denormal(soft_clip(x + v * fb)));
                    v
                }
                2 => {
                    // Phaser: control-rate coefficient with linear interpolation.
                    if self.phaser_count == 0 {
                        let target = self.phaser_target_coeff(lfo, depth);
                        self.phaser_step = (target - self.phaser_coeff) / PHASER_CTRL as f32;
                        self.phaser_count = PHASER_CTRL;
                    }
                    self.phaser_count -= 1;
                    self.phaser_coeff += self.phaser_step;
                    let c = self.phaser_coeff;

                    let mut sig = x + self.ap_z[3] * fb * 0.6;
                    for z in self.ap_z.iter_mut() {
                        let y = -c * sig + *z;
                        *z = flush_denormal(sig + c * y);
                        sig = y;
                    }
                    sig
                }
                _ => {
                    // Tremolo: amplitude modulation (blend sets how much is wet).
                    x * (1.0 - depth * (1.0 - lfo))
                }
            };

            let blend = self.blend.next() * mg;
            let active = x * (1.0 - blend) + wet * blend;
            *s = x + lvl * (active - x);
        }
    }

    fn reset(&mut self) {
        self.clear_state();
    }

    fn set_bypassed(&mut self, bypassed: bool) {
        if !bypassed && self.bypass.is_dry() {
            // Phaser state restarts from rest; the chorus/flanger line is already warm.
            self.ap_z = [0.0; 4];
            self.phaser_count = 0;
        }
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
            P_MODE => self.set_mode(value.round().max(0.0) as u8),
            P_RATE => self.set_rate_hz(value),
            P_DEPTH => self.set_depth(value),
            P_FEEDBACK => self.set_feedback(value),
            P_BLEND => self.set_blend(value),
            _ => {}
        }
    }

    fn is_idle(&self) -> bool {
        self.bypass.is_dry()
    }

    fn observe_idle(&mut self, input: &[f32]) {
        // Keep the chorus/flanger delay line warm so engaging never starts from an empty line
        // (the wet path would otherwise step from silence to the signal once the first delayed
        // sample arrives). Phaser and tremolo have no input history to maintain.
        if self.mode <= 1 {
            for &x in input {
                self.line.push(x);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::f32::consts::PI;

    #[test]
    fn all_modes_stay_bounded_and_mode_switch_is_click_free() {
        let sr = 48_000.0;
        let mut m = Modulation::new(sr);
        m.set_bypassed(false);
        m.set_feedback(0.85);
        m.set_depth(1.0);
        m.set_blend(1.0);
        let mut prev = 0.0_f32;
        let mut max_jump = 0.0_f32;
        let mut n = 0usize;
        for round in 0..16 {
            m.set_mode((round % 4) as u8);
            for _ in 0..40 {
                let mut buf: Vec<f32> = (0..128)
                    .map(|i| 0.3 * (2.0 * PI * 220.0 * (n + i) as f32 / sr).sin())
                    .collect();
                n += 128;
                m.process_block(&mut buf);
                for &v in &buf {
                    assert!(v.is_finite() && v.abs() < 2.0);
                    max_jump = max_jump.max((v - prev).abs());
                    prev = v;
                }
            }
        }
        assert!(max_jump < 0.5, "max jump {max_jump}");
    }
}
