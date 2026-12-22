//! Clean / Analog-warmth Delay with Tap-Tempo friendly time_ms, feedback, tone LPF, and trails.
//! Uses Box<[f32]> allocated once at initialization; zero allocations in process().

use core::f32::consts::PI;
use crate::conditioning::flush_denormal;

const MAX_DELAY_SAMPLES: usize = 96_000; // 2.0s @ 48 kHz

pub struct Delay {
    sample_rate: f32,
    buf: Box<[f32]>,
    write_idx: usize,
    delay_samples: f32,

    // Parameters
    time_ms: f32,  // 40..1500 ms
    feedback: f32, // 0.0..0.92
    tone_hz: f32,  // 1000..12000 Hz
    tone_coeff: f32,
    tone_z1: f32,
    blend: f32,    // 0.0..1.0
    pub trails: bool,
    pub bypassed: bool,
}

impl Delay {
    pub fn new(sample_rate: f32) -> Self {
        let mut d = Self {
            sample_rate: sample_rate.max(8000.0),
            buf: vec![0.0; MAX_DELAY_SAMPLES].into_boxed_slice(),
            write_idx: 0,
            delay_samples: 0.35 * sample_rate.max(8000.0),
            time_ms: 350.0,
            feedback: 0.42,
            tone_hz: 4500.0,
            tone_coeff: 0.5,
            tone_z1: 0.0,
            blend: 0.35,
            trails: true,
            bypassed: true,
        };
        d.set_time_ms(350.0);
        d.update_tone();
        d
    }

    pub fn set_time_ms(&mut self, ms: f32) {
        self.time_ms = ms.clamp(40.0, 1500.0);
        self.delay_samples =
            (self.time_ms * 0.001 * self.sample_rate).clamp(64.0, (MAX_DELAY_SAMPLES - 4) as f32);
    }

    pub fn set_feedback(&mut self, fb: f32) {
        self.feedback = fb.clamp(0.0, 0.92);
    }

    pub fn set_tone_hz(&mut self, hz: f32) {
        self.tone_hz = hz.clamp(1000.0, 12000.0);
        self.update_tone();
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend = blend.clamp(0.0, 1.0);
    }

    fn update_tone(&mut self) {
        let rc = 1.0 / (2.0 * PI * self.tone_hz);
        let dt = 1.0 / self.sample_rate;
        self.tone_coeff = dt / (rc + dt);
    }

    pub fn reset(&mut self) {
        self.buf.fill(0.0);
        self.write_idx = 0;
        self.tone_z1 = 0.0;
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        if self.bypassed && !self.trails {
            return x;
        }

        let pos = (self.write_idx as f32) - self.delay_samples;
        let wrapped = if pos < 0.0 {
            pos + MAX_DELAY_SAMPLES as f32
        } else {
            pos
        };
        let i0 = (wrapped as usize) % MAX_DELAY_SAMPLES;
        let i1 = (i0 + 1) % MAX_DELAY_SAMPLES;
        let frac = wrapped - (i0 as f32);
        let raw_delayed = self.buf[i0] + (self.buf[i1] - self.buf[i0]) * frac;

        self.tone_z1 = flush_denormal(self.tone_z1 + self.tone_coeff * (raw_delayed - self.tone_z1));

        let feed_in = if self.bypassed { 0.0 } else { x };
        self.buf[self.write_idx] = flush_denormal((feed_in + self.tone_z1 * self.feedback).tanh());
        self.write_idx = (self.write_idx + 1) % MAX_DELAY_SAMPLES;

        if self.bypassed {
            x + self.tone_z1 * self.blend
        } else {
            x * (1.0 - self.blend * 0.5) + self.tone_z1 * self.blend
        }
    }
}
