//! Strymon El Capistan–inspired tape echo with Fixed / Multi-Head / Sound-on-Sound modes.
//!
//! Modelled behaviours:
//! * **Capstan transport**: wow (0.7 Hz) + flutter (5.3 Hz) + slow random drift modulate the read
//!   position, with Hermite interpolation so the pitch wobble is smooth.
//! * **Speed changes**: the delay time is slew-limited (read speed stays within ±25 %), so turning
//!   the time knob produces the classic tape pitch dive/rise instead of a click.
//! * **Tape age**: two-pole HF roll-off (11 kHz → 1.6 kHz), amplitude-proportional "crinkle"
//!   noise and level-dependent saturation on the record head (gain-matched `tanh`, so quiet
//!   playing stays clean).
//! * **Feedback loop**: low-cut (head bump control) and saturating record stage keep repeats
//!   stable even at near-infinite regeneration (Sound-on-Sound).
//!
//! Bypass keeps repeats ringing (`trails`); `reset()` is the explicit Clear action.

use super::{Effect, ParamSpec};
use crate::dsp::math::{flush_denormal, one_pole_coeff, tanh_approx, XorShift32};
use crate::dsp::{BypassFader, DelayLine, Phasor, SlewSmoother, SmoothNoise, Smoother};

const P_HEAD: u8 = 0;
const P_TIME: u8 = 1;
const P_REPEATS: u8 = 2;
const P_WOW: u8 = 3;
const P_AGE: u8 = 4;
const P_BLEND: u8 = 5;
const P_TRAILS: u8 = 6;

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::choice("tapeHeadMode", P_HEAD, 2, 0).choices("Tape head mode", &["Fixed", "Multi-Head", "Sound-on-Sound"]),
    ParamSpec::float("tapeTimeMs", P_TIME, 60.0, 1_500.0, 380.0).ui("Tape Time", "ms", 5.0),
    ParamSpec::float("tapeRepeats", P_REPEATS, 0.0, 0.96, 0.48).ui("Repeats", "%", 0.01),
    ParamSpec::float("tapeWowFlutter", P_WOW, 0.0, 1.0, 0.30).ui("Wow & Flutter", "%", 0.01),
    ParamSpec::float("tapeAge", P_AGE, 0.0, 1.0, 0.35).ui("Tape Age", "%", 0.01),
    ParamSpec::float("tapeBlend", P_BLEND, 0.0, 1.0, 0.42).ui("Wet / Dry Blend", "%", 0.01),
    ParamSpec::boolean("tapeTrails", P_TRAILS, true).label("Trails"),
];

const MAX_DELAY_SEC: f32 = 1.5;
const CTRL_PERIOD: usize = 32;
const RECORD_DRIVE: f32 = 1.5;

pub struct TapeDelay {
    sample_rate: f32,
    line: DelayLine,
    delay: SlewSmoother,
    wow: Phasor,
    flutter: Phasor,
    drift: SmoothNoise,
    crinkle_rng: XorShift32,

    age_lp1: f32,
    age_lp2: f32,
    age_coeff: f32,
    ctrl_count: usize,
    lowcut_z: f32,
    lowcut_coeff: f32,

    head_mode: u8,
    tap2_gain: Smoother,
    repeats: Smoother,
    wow_flutter: Smoother,
    age: Smoother,
    blend: Smoother,
    flush_when_dry: bool,
    pub trails: bool,
    bypass: BypassFader,
}

impl TapeDelay {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let line = DelayLine::new(((MAX_DELAY_SEC + 0.25) * sr) as usize);
        let idle = line.len();
        let init = 0.380 * sr;
        Self {
            sample_rate: sr,
            line,
            delay: SlewSmoother::new(init, 120.0, 0.25, sr),
            wow: Phasor::new(0.0),
            flutter: Phasor::new(0.37),
            drift: SmoothNoise::new(0x9E37_79B9, 0.9, sr),
            crinkle_rng: XorShift32(0x1357_9BDF),
            age_lp1: 0.0,
            age_lp2: 0.0,
            age_coeff: 0.5,
            ctrl_count: 0,
            lowcut_z: 0.0,
            lowcut_coeff: one_pole_coeff(55.0, sr),
            head_mode: 0,
            tap2_gain: Smoother::new(0.0, 20.0, sr),
            repeats: Smoother::new(0.48, 25.0, sr),
            wow_flutter: Smoother::new(0.30, 40.0, sr),
            age: Smoother::new(0.35, 30.0, sr),
            blend: Smoother::new(0.42, 15.0, sr),
            flush_when_dry: false,
            trails: true,
            bypass: BypassFader::new(sr, 8.0, idle),
        }
    }

    pub fn set_head_mode(&mut self, mode: u8) {
        self.head_mode = mode.min(2);
        self.tap2_gain.set_target(if self.head_mode == 1 { 1.0 } else { 0.0 });
    }

    pub fn set_time_ms(&mut self, ms: f32) {
        let ms = ms.clamp(60.0, MAX_DELAY_SEC * 1000.0);
        let samples = (ms * 0.001 * self.sample_rate).clamp(128.0, self.line.max_delay() - 0.02 * self.sample_rate);
        self.delay.set_target(samples);
    }

    pub fn set_repeats(&mut self, repeats: f32) {
        self.repeats.set_target(repeats.clamp(0.0, 0.96));
    }

    pub fn set_wow_flutter(&mut self, amount: f32) {
        self.wow_flutter.set_target(amount.clamp(0.0, 1.0));
    }

    pub fn set_tape_age(&mut self, age: f32) {
        self.age.set_target(age.clamp(0.0, 1.0));
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend.set_target(blend.clamp(0.0, 1.0));
    }

    pub fn set_trails(&mut self, trails: bool) {
        self.trails = trails;
        if !trails && self.bypass.is_bypassed() {
            self.flush_when_dry = true;
        }
    }
}

impl Effect for TapeDelay {
    fn process_block(&mut self, buf: &mut [f32]) {
        if self.is_idle() {
            return;
        }
        let inv_sr = 1.0 / self.sample_rate;
        let sr = self.sample_rate;

        for s in buf.iter_mut() {
            let lvl = self.bypass.next_level();
            let x = *s;
            let age = self.age.next();

            if self.ctrl_count == 0 {
                // Control-rate: age → HF cutoff (11 kHz … 1.6 kHz).
                self.age_coeff = one_pole_coeff(11_000.0 - age * 9_400.0, sr);
                self.ctrl_count = CTRL_PERIOD;
            }
            self.ctrl_count -= 1;

            // Capstan wow + flutter + slow drift.
            self.wow.tick(0.72 * inv_sr);
            self.flutter.tick(5.3 * inv_sr);
            let drift = self.drift.next();
            let wf = self.wow_flutter.next();
            let mod_samples = (self.wow.sine() * 0.0032 + self.flutter.sine() * 0.0007 + drift * 0.0010) * sr * wf;

            let primary = self.delay.next() + mod_samples;
            let tap1 = self.line.read_hermite(primary);
            let t2 = self.tap2_gain.next();
            let raw = if t2 > 0.0005 {
                let tap2 = self.line.read_hermite(primary * 0.6667);
                tap1 * (1.0 - t2 * 0.32) + tap2 * (0.55 * t2)
            } else {
                tap1
            };

            // Tape age: two-pole HF loss + amplitude-scaled crinkle + gentle saturation.
            self.age_lp1 = flush_denormal(self.age_lp1 + self.age_coeff * (raw - self.age_lp1));
            self.age_lp2 = flush_denormal(self.age_lp2 + self.age_coeff * (self.age_lp1 - self.age_lp2));
            let crinkle = self.crinkle_rng.next_bipolar() * 0.0015 * age * raw.abs().min(1.0);
            let aged = tanh_approx(self.age_lp2 * (1.0 + age * 0.35) + crinkle);

            // Regeneration: low-cut, then record-head saturation (gain-matched tanh).
            let repeats = self.repeats.next();
            let fb_gain = if self.head_mode == 2 {
                (0.80 + repeats * 0.19).min(0.985)
            } else {
                repeats
            };
            self.lowcut_z = flush_denormal(self.lowcut_z + self.lowcut_coeff * (aged - self.lowcut_z));
            let fb = (aged - self.lowcut_z) * fb_gain;
            let record = tanh_approx((x * lvl + fb) * RECORD_DRIVE) * (1.0 / RECORD_DRIVE);
            self.line.push(flush_denormal(record));
            self.bypass.track_wet(aged);

            let wet_gain = if self.trails { 1.0 } else { lvl };
            let blend = self.blend.next();
            *s = x * (1.0 - blend * 0.5 * lvl) + aged * blend * wet_gain;
        }

        if self.flush_when_dry && self.bypass.is_dry() {
            self.reset();
            self.flush_when_dry = false;
        }
    }

    fn reset(&mut self) {
        self.line.clear();
        self.age_lp1 = 0.0;
        self.age_lp2 = 0.0;
        self.lowcut_z = 0.0;
        self.bypass.mark_silent();
    }

    fn set_bypassed(&mut self, bypassed: bool) {
        self.bypass.set_bypassed(bypassed);
        self.flush_when_dry = bypassed && !self.trails;
    }

    fn is_bypassed(&self) -> bool {
        self.bypass.is_bypassed()
    }

    fn set_param(&mut self, param: u8, value: f32) {
        if !value.is_finite() {
            return;
        }
        match param {
            P_HEAD => self.set_head_mode(value.round().max(0.0) as u8),
            P_TIME => self.set_time_ms(value),
            P_REPEATS => self.set_repeats(value),
            P_WOW => self.set_wow_flutter(value),
            P_AGE => self.set_tape_age(value),
            P_BLEND => self.set_blend(value),
            P_TRAILS => self.set_trails(value >= 0.5),
            _ => {}
        }
    }

    fn is_idle(&self) -> bool {
        self.bypass.is_idle() || (!self.trails && self.bypass.is_dry())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn near_infinite_sound_on_sound_loop_stays_bounded() {
        let sr = 48_000.0;
        let mut t = TapeDelay::new(sr);
        t.set_bypassed(false);
        t.set_head_mode(2);
        t.set_repeats(0.96);
        t.set_time_ms(120.0);
        t.set_blend(1.0);
        for n in 0..100 {
            let mut buf: Vec<f32> = (0..1024).map(|i| if n < 5 { 0.8 * ((n * 1024 + i) as f32 * 0.07).sin() } else { 0.0 }).collect();
            t.process_block(&mut buf);
            assert!(buf.iter().all(|v| v.is_finite() && v.abs() < 1.6));
        }
    }

    #[test]
    fn time_knob_change_never_jumps_the_output() {
        let sr = 48_000.0;
        let mut t = TapeDelay::new(sr);
        t.set_bypassed(false);
        t.set_blend(1.0);
        t.set_wow_flutter(0.0);
        let mut prev = 0.0_f32;
        let mut max_jump = 0.0_f32;
        for n in 0..300 {
            if n == 100 {
                t.set_time_ms(900.0);
            }
            let mut buf: Vec<f32> = (0..256).map(|i| 0.4 * (((n * 256 + i) as f32) * 0.03).sin()).collect();
            t.process_block(&mut buf);
            for &v in &buf {
                max_jump = max_jump.max((v - prev).abs());
                prev = v;
            }
        }
        assert!(max_jump < 0.6, "max jump {max_jump}");
    }
}
