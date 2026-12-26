//! Clean / analog-warmth delay with trails, tone-shaped repeats and glide-free time changes.
//!
//! * Hermite-interpolated read with a *slew-limited* delay time, so turning the time knob gives a
//!   musical pitch glide (like a BBD or tape unit) instead of a click.
//! * The feedback loop is where the character lives: tone low-pass, a gentle low-cut so repeats
//!   never build up mud, and a transparent soft clipper that only engages near full scale. The dry
//!   input is never saturated.
//! * Bypass stops feeding input but lets captured repeats ring out (`trails`); `reset()` is the
//!   explicit "Clear" action.

use super::{Effect, ParamSpec};
use crate::dsp::math::{flush_denormal, one_pole_coeff, soft_clip};
use crate::dsp::{BypassFader, DelayLine, SlewSmoother, Smoother};

const P_TIME: u8 = 0;
const P_FEEDBACK: u8 = 1;
const P_TONE: u8 = 2;
const P_BLEND: u8 = 3;
const P_TRAILS: u8 = 4;

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::float("delayTimeMs", P_TIME, 40.0, 1_500.0, 350.0).ui("Delay Time", "ms", 5.0),
    ParamSpec::float("delayFeedback", P_FEEDBACK, 0.0, 0.92, 0.42).ui("Feedback", "%", 0.01),
    ParamSpec::float("delayToneHz", P_TONE, 1_000.0, 12_000.0, 4_500.0).ui("Analog Tone", "Hz", 100.0),
    ParamSpec::float("delayBlend", P_BLEND, 0.0, 1.0, 0.35).ui("Wet / Dry Blend", "%", 0.01),
    ParamSpec::boolean("delayTrails", P_TRAILS, true).label("Trails"),
];

const MAX_DELAY_SEC: f32 = 1.5;

pub struct Delay {
    sample_rate: f32,
    line: DelayLine,
    delay: SlewSmoother,
    feedback: Smoother,
    blend: Smoother,
    tone_coeff: f32,
    tone_z: f32,
    lowcut_coeff: f32,
    lowcut_z: f32,
    time_ms: f32,
    flush_when_dry: bool,
    pub trails: bool,
    bypass: BypassFader,
}

impl Delay {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let line = DelayLine::new((MAX_DELAY_SEC * sr) as usize + 64);
        let idle = line.len();
        let init = 0.35 * sr;
        let mut d = Self {
            sample_rate: sr,
            line,
            delay: SlewSmoother::new(init, 60.0, 0.5, sr),
            feedback: Smoother::new(0.42, 25.0, sr),
            blend: Smoother::new(0.35, 15.0, sr),
            tone_coeff: 0.5,
            tone_z: 0.0,
            lowcut_coeff: one_pole_coeff(70.0, sr),
            lowcut_z: 0.0,
            time_ms: 350.0,
            flush_when_dry: false,
            trails: true,
            bypass: BypassFader::new(sr, 8.0, idle),
        };
        d.set_tone_hz(4_500.0);
        d
    }

    pub fn set_time_ms(&mut self, ms: f32) {
        self.time_ms = ms.clamp(40.0, MAX_DELAY_SEC * 1000.0);
        let samples = (self.time_ms * 0.001 * self.sample_rate).clamp(64.0, self.line.max_delay() - 8.0);
        self.delay.set_target(samples);
    }

    pub fn set_feedback(&mut self, fb: f32) {
        self.feedback.set_target(fb.clamp(0.0, 0.92));
    }

    pub fn set_tone_hz(&mut self, hz: f32) {
        self.tone_coeff = one_pole_coeff(hz.clamp(1_000.0, 12_000.0), self.sample_rate);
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

impl Effect for Delay {
    fn process_block(&mut self, buf: &mut [f32]) {
        if self.is_idle() {
            return;
        }
        for s in buf.iter_mut() {
            let lvl = self.bypass.next_level();
            let x = *s;

            let d = self.delay.next();
            let raw = self.line.read_hermite(d);
            self.tone_z = flush_denormal(self.tone_z + self.tone_coeff * (raw - self.tone_z));
            let wet = self.tone_z;

            // Feedback path: low-cut (keeps repeats tight) → gain → transparent soft clip.
            self.lowcut_z = flush_denormal(self.lowcut_z + self.lowcut_coeff * (wet - self.lowcut_z));
            let fb = (wet - self.lowcut_z) * self.feedback.next();

            self.line.push(flush_denormal(soft_clip(x * lvl + fb)));
            self.bypass.track_wet(wet);

            let wet_gain = if self.trails { 1.0 } else { lvl };
            let blend = self.blend.next();
            *s = x * (1.0 - blend * 0.5 * lvl) + wet * blend * wet_gain;
        }

        if self.flush_when_dry && self.bypass.is_dry() {
            self.reset();
            self.flush_when_dry = false;
        }
    }

    fn reset(&mut self) {
        self.line.clear();
        self.tone_z = 0.0;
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
            P_TIME => self.set_time_ms(value),
            P_FEEDBACK => self.set_feedback(value),
            P_TONE => self.set_tone_hz(value),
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
    fn echoes_arrive_at_the_set_time_and_decay_by_feedback() {
        let sr = 48_000.0;
        let mut d = Delay::new(sr);
        d.set_bypassed(false);
        d.set_time_ms(100.0);
        d.set_feedback(0.5);
        d.set_blend(1.0);
        d.set_tone_hz(12_000.0);
        // Let the slewed delay time settle, then fire an impulse.
        for _ in 0..200 {
            let mut warm = vec![0.0_f32; 480];
            d.process_block(&mut warm);
        }
        let mut buf = vec![0.0_f32; 48_000];
        buf[0] = 0.5;
        d.process_block(&mut buf);
        let find_peak = |lo: usize, hi: usize| {
            buf[lo..hi]
                .iter()
                .fold(0.0_f32, |m, v| m.max(v.abs()))
        };
        let first = find_peak(4_700, 4_900);
        let second = find_peak(9_500, 9_700);
        assert!(first > 0.1, "first echo {first}");
        assert!(second < first * 0.8 && second > first * 0.2, "second {second} first {first}");
    }

    #[test]
    fn input_is_not_saturated_when_feedback_is_zero() {
        let mut d = Delay::new(48_000.0);
        d.set_bypassed(false);
        d.set_feedback(0.0);
        d.set_blend(0.0);
        let mut buf = vec![0.55_f32; 4_800];
        d.process_block(&mut buf);
        // With blend 0 the dry path is untouched (no tanh colouration).
        assert!((buf[4_000] - 0.55).abs() < 1e-3);
    }
}
