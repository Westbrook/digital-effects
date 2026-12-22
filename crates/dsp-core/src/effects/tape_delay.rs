//! Strymon El Capistan V2-inspired dTape Echo & Sound-on-Sound Micro-Looper.
//! Features Fixed, Multi-Head, and Sound-on-Sound modes, capstan Wow & Flutter,
//! Tape Age HF rolloff + bias saturation, and smooth tape-speed pitch glide.

use core::f32::consts::PI;
use crate::conditioning::flush_denormal;

const TAPE_BUF_SIZE: usize = 131_072; // ~2.73s @ 48 kHz (power of 2)
const TAPE_BUF_MASK: usize = TAPE_BUF_SIZE - 1;

pub struct TapeDelay {
    sample_rate: f32,
    buf: Box<[f32]>,
    write_idx: usize,
    smoothed_delay_samples: f32,
    target_delay_samples: f32,
    wow_phase: f32,
    flutter_phase: f32,
    age_lpf_z1: f32,
    rng_state: u32,

    // Parameters
    head_mode: u8,   // 0: Fixed, 1: Multi-Head, 2: Sound-on-Sound
    time_ms: f32,    // 60..1500 ms
    repeats: f32,    // 0.0..0.96
    wow_flutter: f32, // 0.0..1.0
    tape_age: f32,   // 0.0..1.0
    blend: f32,      // 0.0..1.0
    pub trails: bool,
    pub bypassed: bool,
}

impl TapeDelay {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let init_delay = (0.380 * sr).clamp(64.0, (TAPE_BUF_SIZE - 1024) as f32);
        Self {
            sample_rate: sr,
            buf: vec![0.0; TAPE_BUF_SIZE].into_boxed_slice(),
            write_idx: 0,
            smoothed_delay_samples: init_delay,
            target_delay_samples: init_delay,
            wow_phase: 0.0,
            flutter_phase: 0.0,
            age_lpf_z1: 0.0,
            rng_state: 0x9E37_79B9,
            head_mode: 0,
            time_ms: 380.0,
            repeats: 0.48,
            wow_flutter: 0.30,
            tape_age: 0.35,
            blend: 0.42,
            trails: true,
            bypassed: true,
        }
    }

    pub fn set_head_mode(&mut self, mode: u8) {
        self.head_mode = mode.min(2);
    }

    pub fn set_time_ms(&mut self, ms: f32) {
        self.time_ms = ms.clamp(60.0, 1500.0);
        self.target_delay_samples =
            (self.time_ms * 0.001 * self.sample_rate).clamp(128.0, (TAPE_BUF_SIZE - 2048) as f32);
    }

    pub fn set_repeats(&mut self, repeats: f32) {
        self.repeats = repeats.clamp(0.0, 0.96);
    }

    pub fn set_wow_flutter(&mut self, amount: f32) {
        self.wow_flutter = amount.clamp(0.0, 1.0);
    }

    pub fn set_tape_age(&mut self, age: f32) {
        self.tape_age = age.clamp(0.0, 1.0);
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend = blend.clamp(0.0, 1.0);
    }

    pub fn reset(&mut self) {
        self.buf.fill(0.0);
        self.write_idx = 0;
        self.age_lpf_z1 = 0.0;
    }

    #[inline(always)]
    fn next_crinkle(&mut self) -> f32 {
        let mut x = self.rng_state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.rng_state = x;
        ((x as f32) / (u32::MAX as f32)) * 2.0 - 1.0
    }

    #[inline(always)]
    fn read_cubic(&self, delay_samples: f32) -> f32 {
        let d = delay_samples.clamp(4.0, (TAPE_BUF_SIZE - 8) as f32);
        let pos = (self.write_idx as f32) - d;
        let wrapped = pos.rem_euclid(TAPE_BUF_SIZE as f32);
        let i1 = (wrapped as usize) & TAPE_BUF_MASK;
        let i0 = (i1 + TAPE_BUF_SIZE - 1) & TAPE_BUF_MASK;
        let i2 = (i1 + 1) & TAPE_BUF_MASK;
        let i3 = (i1 + 2) & TAPE_BUF_MASK;
        let t = wrapped - (i1 as f32);

        let y0 = self.buf[i0];
        let y1 = self.buf[i1];
        let y2 = self.buf[i2];
        let y3 = self.buf[i3];

        // Catmull-Rom cubic interpolation for smooth pitch glide & wow/flutter
        let c0 = y1;
        let c1 = 0.5 * (y2 - y0);
        let c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
        let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
        ((c3 * t + c2) * t + c1) * t + c0
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        if self.bypassed && !self.trails {
            return x;
        }

        // Smooth delay time for authentic tape speed pitch glide
        self.smoothed_delay_samples = flush_denormal(
            self.smoothed_delay_samples + (self.target_delay_samples - self.smoothed_delay_samples) * 0.0018,
        );

        // Dual-LFO capstan Wow (0.7 Hz) + Flutter (5.3 Hz)
        self.wow_phase = (self.wow_phase + 0.72 / self.sample_rate).fract();
        self.flutter_phase = (self.flutter_phase + 5.3 / self.sample_rate).fract();
        let wow = (2.0 * PI * self.wow_phase).sin();
        let flutter = (2.0 * PI * self.flutter_phase).sin();
        let mod_samples = (wow * 0.0032 + flutter * 0.0007) * self.sample_rate * self.wow_flutter;

        let primary_delay = self.smoothed_delay_samples + mod_samples;
        let tap1 = self.read_cubic(primary_delay);

        let raw_wet = match self.head_mode {
            1 => {
                // Multi-head: add 2/3 rhythmic tape head
                let tap2 = self.read_cubic(primary_delay * 0.6667);
                tap1 * 0.68 + tap2 * 0.55
            }
            _ => tap1,
        };

        // Tape Age: progressive HF rolloff (11kHz down to 1.6kHz) + subtle crinkle + bias saturation
        let cutoff_hz = 11000.0 - self.tape_age * 9400.0;
        let rc = 1.0 / (2.0 * PI * cutoff_hz);
        let dt = 1.0 / self.sample_rate;
        let lpf_coeff = dt / (rc + dt);
        self.age_lpf_z1 = flush_denormal(self.age_lpf_z1 + lpf_coeff * (raw_wet - self.age_lpf_z1));

        let crinkle = self.next_crinkle() * 0.0015 * self.tape_age * raw_wet.abs().min(1.0);
        let aged = (self.age_lpf_z1 * (1.0 + self.tape_age * 0.35) + crinkle).tanh();

        let feed_in = if self.bypassed { 0.0 } else { x };
        let fb_gain = if self.head_mode == 2 {
            // Sound-on-Sound mode: high retention loop with gentle tape wear
            (0.80 + self.repeats * 0.19).min(0.985)
        } else {
            self.repeats
        };

        self.buf[self.write_idx] = flush_denormal((feed_in + aged * fb_gain).tanh());
        self.write_idx = (self.write_idx + 1) & TAPE_BUF_MASK;

        if self.bypassed {
            x + aged * self.blend
        } else {
            x * (1.0 - self.blend * 0.5) + aged * self.blend
        }
    }
}
