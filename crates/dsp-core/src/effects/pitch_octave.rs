//! Windowed dual-tap time-domain pitch/octave shifter tuned for monophonic brass.
//! Zero heap allocations; uses fixed circular buffer.

use core::f32::consts::PI;
use crate::conditioning::flush_denormal;

const PITCH_BUF_SIZE: usize = 8192; // ~170ms @ 48 kHz

pub struct PitchOctave {
    sample_rate: f32,
    buf: [f32; PITCH_BUF_SIZE],
    write_idx: usize,
    phase: f32,
    window_samples: f32,

    // Parameters
    semitones: f32,
    blend: f32,
    tone_hz: f32,
    tone_coeff: f32,
    tone_z1: f32,
    pub bypassed: bool,
}

impl PitchOctave {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let window_samples = (0.048 * sr).clamp(512.0, 4096.0); // 48ms grain window
        let mut p = Self {
            sample_rate: sr,
            buf: [0.0; PITCH_BUF_SIZE],
            write_idx: 0,
            phase: 0.0,
            window_samples,
            semitones: -12.0,
            blend: 0.5,
            tone_hz: 6000.0,
            tone_coeff: 0.5,
            tone_z1: 0.0,
            bypassed: true,
        };
        p.update_tone_coeff();
        p
    }

    pub fn set_semitones(&mut self, semitones: f32) {
        self.semitones = semitones.clamp(-24.0, 12.0);
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend = blend.clamp(0.0, 1.0);
    }

    pub fn set_tone_hz(&mut self, hz: f32) {
        self.tone_hz = hz.clamp(600.0, 14000.0);
        self.update_tone_coeff();
    }

    fn update_tone_coeff(&mut self) {
        let rc = 1.0 / (2.0 * PI * self.tone_hz);
        let dt = 1.0 / self.sample_rate;
        self.tone_coeff = dt / (rc + dt);
    }

    pub fn reset(&mut self) {
        self.buf.fill(0.0);
        self.write_idx = 0;
        self.phase = 0.0;
        self.tone_z1 = 0.0;
    }

    #[inline(always)]
    fn read_linear(&self, delay_samples: f32) -> f32 {
        let d = delay_samples.clamp(1.0, (PITCH_BUF_SIZE - 3) as f32);
        let idx0_f = (self.write_idx as f32) - d;
        let idx0_wrapped = if idx0_f < 0.0 {
            idx0_f + PITCH_BUF_SIZE as f32
        } else {
            idx0_f
        };
        let i0 = (idx0_wrapped as usize) % PITCH_BUF_SIZE;
        let i1 = (i0 + 1) % PITCH_BUF_SIZE;
        let frac = idx0_wrapped - (i0 as f32).floor();
        let s0 = self.buf[i0];
        let s1 = self.buf[i1];
        s0 + (s1 - s0) * frac.clamp(0.0, 1.0)
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        // Always record into buffer so un-bypassing is click-free
        self.buf[self.write_idx] = x;

        let ratio = 2.0_f32.powf(self.semitones / 12.0);
        // Phasor rate: (1 - ratio) / window_samples
        let phase_inc = (1.0 - ratio) / self.window_samples;
        self.phase = (self.phase + phase_inc).rem_euclid(1.0);

        let p1 = self.phase;
        let p2 = (self.phase + 0.5).rem_euclid(1.0);

        // Raised cosine (Hann) crossfade windows
        let w1 = 0.5 * (1.0 - (2.0 * PI * p1).cos());
        let w2 = 0.5 * (1.0 - (2.0 * PI * p2).cos());

        let d1 = 2.0 + p1 * self.window_samples;
        let d2 = 2.0 + p2 * self.window_samples;

        let raw_shifted = self.read_linear(d1) * w1 + self.read_linear(d2) * w2;
        self.tone_z1 = flush_denormal(self.tone_z1 + self.tone_coeff * (raw_shifted - self.tone_z1));

        self.write_idx = (self.write_idx + 1) % PITCH_BUF_SIZE;

        if self.bypassed {
            x
        } else {
            x * (1.0 - self.blend) + self.tone_z1 * self.blend
        }
    }
}
