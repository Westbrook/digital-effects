//! Pitch / Octave shifter tuned for monophonic brass.
//!
//! A Hann-crossfaded dual-tap delay-line shifter whose grain window is *locked to whole periods*
//! of the tracked note (see [`PeriodTracker`]). Because both read taps are an integer number of
//! periods apart, they crossfade in phase — which removes most of the warble/tremolo that plain
//! time-domain pitch shifters add to sustained low notes. When no stable pitch is found (breath,
//! attacks, rests) it falls back to a fixed 48 ms window.

use super::{Effect, ParamSpec};
use crate::dsp::math::fast_exp2;
use crate::dsp::pitch_shift::{DualTapShifter, PeriodTracker};
use crate::dsp::{Biquad, BypassFader, Coeffs, Smoother};

const P_SEMITONES: u8 = 0;
const P_BLEND: u8 = 1;
const P_TONE: u8 = 2;

pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::float("pitchSemitones", P_SEMITONES, -24.0, 12.0, -12.0).ui("Pitch Shift", "st", 0.5),
    ParamSpec::float("pitchBlend", P_BLEND, 0.0, 1.0, 0.5).ui("Wet / Dry Blend", "%", 0.01),
    ParamSpec::float("pitchToneHz", P_TONE, 600.0, 14_000.0, 6_000.0).ui("Voice Tone (LPF)", "Hz", 100.0),
];

const WINDOW_UPDATE_INTERVAL: usize = 64;
const DEFAULT_WINDOW_SEC: f32 = 0.048;
const TARGET_WINDOW_SEC: f32 = 0.055;
const MIN_WINDOW_SEC: f32 = 0.028;
const MAX_WINDOW_SEC: f32 = 0.090;

pub struct PitchOctave {
    sample_rate: f32,
    shifter: DualTapShifter,
    tracker: PeriodTracker,
    tone: Biquad,
    semitones: Smoother,
    blend: Smoother,
    tone_hz: f32,
    window_countdown: usize,
    current_window: f32,
    bypass: BypassFader,
}

impl PitchOctave {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let default_window = DEFAULT_WINDOW_SEC * sr;
        let mut tone = Biquad::identity((0.006 * sr) as u32);
        tone.set_immediate(Coeffs::lowpass(sr, 6_000.0, core::f32::consts::FRAC_1_SQRT_2));
        Self {
            sample_rate: sr,
            shifter: DualTapShifter::new((MAX_WINDOW_SEC * sr) as usize + 64, default_window),
            tracker: PeriodTracker::new(sr),
            tone,
            semitones: Smoother::new(-12.0, 30.0, sr),
            blend: Smoother::new(0.5, 15.0, sr),
            tone_hz: 6_000.0,
            window_countdown: 0,
            current_window: default_window,
            bypass: BypassFader::new(sr, 8.0, 0),
        }
    }

    pub fn set_semitones(&mut self, semitones: f32) {
        self.semitones.set_target(semitones.clamp(-24.0, 12.0));
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend.set_target(blend.clamp(0.0, 1.0));
    }

    pub fn set_tone_hz(&mut self, hz: f32) {
        self.tone_hz = hz.clamp(600.0, 14_000.0);
        self.tone.set_target(Coeffs::lowpass(self.sample_rate, self.tone_hz, core::f32::consts::FRAC_1_SQRT_2));
    }

    /// Currently selected grain window in samples (for diagnostics).
    pub fn window_samples(&self) -> f32 {
        self.shifter.window()
    }

    fn choose_window(&mut self) {
        let sr = self.sample_rate;
        let default = DEFAULT_WINDOW_SEC * sr;
        let period = self.tracker.period();
        let target = if period > 0.0 && self.tracker.confidence() > 0.55 {
            let k = (TARGET_WINDOW_SEC * sr / (2.0 * period)).round().max(1.0);
            (2.0 * k * period).clamp(MIN_WINDOW_SEC * sr, MAX_WINDOW_SEC * sr)
        } else {
            default
        };
        // Hysteresis: ignore tiny changes so the taps are not constantly re-targeted.
        if (target / self.current_window - 1.0).abs() > 0.015 {
            self.current_window = target;
            self.shifter.set_window(target);
        }
    }
}

impl Effect for PitchOctave {
    fn process_block(&mut self, buf: &mut [f32]) {
        if self.bypass.is_dry() {
            return;
        }
        for s in buf.iter_mut() {
            let lvl = self.bypass.next_level();
            let x = *s;

            self.tracker.push(x);
            if self.window_countdown == 0 {
                self.choose_window();
                self.window_countdown = WINDOW_UPDATE_INTERVAL;
            }
            self.window_countdown -= 1;

            let ratio = fast_exp2(self.semitones.next() * (1.0 / 12.0));
            let wet = self.tone.process(self.shifter.process(x, ratio));
            let blend = self.blend.next();
            let active = x * (1.0 - blend) + wet * blend;
            *s = x + lvl * (active - x);
        }
    }

    fn reset(&mut self) {
        self.shifter.reset();
        self.tracker.reset();
        self.tone.reset();
        self.current_window = DEFAULT_WINDOW_SEC * self.sample_rate;
        self.shifter.set_window(self.current_window);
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
            P_SEMITONES => self.set_semitones(value),
            P_BLEND => self.set_blend(value),
            P_TONE => self.set_tone_hz(value),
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

    fn goertzel(x: &[f32], sr: f32, f: f32) -> f32 {
        let w = 2.0 * PI * f / sr;
        let c = 2.0 * w.cos();
        let (mut s1, mut s2) = (0.0, 0.0);
        for &v in x {
            let s0 = v + c * s1 - s2;
            s2 = s1;
            s1 = s0;
        }
        (s1 * s1 + s2 * s2 - c * s1 * s2) / x.len() as f32
    }

    #[test]
    fn octave_down_of_brass_tone_has_clean_subharmonic() {
        let sr = 48_000.0;
        let f0 = 146.83_f32; // D3
        let mut p = PitchOctave::new(sr);
        p.set_bypassed(false);
        p.set_blend(1.0);
        p.set_semitones(-12.0);
        p.set_tone_hz(14_000.0);
        let mut buf: Vec<f32> = (0..96_000)
            .map(|n| {
                let ph = 2.0 * PI * f0 * n as f32 / sr;
                0.3 * ph.sin() + 0.15 * (2.0 * ph).sin() + 0.08 * (3.0 * ph).sin()
            })
            .collect();
        p.process_block(&mut buf);
        let tail = &buf[48_000..];
        let sub = goertzel(tail, sr, f0 / 2.0);
        let spurious = goertzel(tail, sr, f0 * 0.75);
        assert!(sub > 30.0 * spurious, "sub {sub} spurious {spurious}");
        assert!(p.window_samples() > 0.025 * sr, "window {}", p.window_samples());
    }
}
