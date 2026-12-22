//! Red Panda Particle 1-inspired Granular Delay & Pitch Shifter.
//! Allocation-free fixed circular buffer + 8-grain overlap-add engine.

use core::f32::consts::PI;
use crate::conditioning::flush_denormal;

const GRANULAR_BUF_SIZE: usize = 131_072; // ~2.73s @ 48 kHz (power of 2)
const GRANULAR_BUF_MASK: usize = GRANULAR_BUF_SIZE - 1;
const MAX_GRAINS: usize = 8;

#[derive(Copy, Clone, Default)]
struct Grain {
    active: bool,
    read_pos: f32,
    rate: f32,
    age: usize,
    len: usize,
}

pub struct GranularDelay {
    sample_rate: f32,
    buf: Box<[f32]>,
    write_idx: usize,
    grains: [Grain; MAX_GRAINS],
    samples_until_next_grain: usize,
    lfo_phase: f32,
    rng_state: u32,
    env: f32,
    auto_frozen: bool,

    // Parameters
    mode: u8,         // 0..7 (5 delay modes, 3 pitch modes)
    blend: f32,       // 0.0..1.0
    feedback: f32,    // 0.0..0.95
    delay_pitch: f32, // 0.0..1.0 normalized
    param: f32,       // 0.0..1.0 mode-specific
    chop: f32,        // 0.0..1.0 (<=0.5 grain size, >0.5 auto-freeze threshold)
    pub freeze: bool,
    pub trails: bool,
    pub bypassed: bool,
}

impl GranularDelay {
    pub fn new(sample_rate: f32) -> Self {
        Self {
            sample_rate: sample_rate.max(8000.0),
            buf: vec![0.0; GRANULAR_BUF_SIZE].into_boxed_slice(),
            write_idx: 0,
            grains: [Grain::default(); MAX_GRAINS],
            samples_until_next_grain: 0,
            lfo_phase: 0.0,
            rng_state: 0x1234_5678,
            env: 0.0,
            auto_frozen: false,
            mode: 0,
            blend: 0.5,
            feedback: 0.4,
            delay_pitch: 0.35,
            param: 0.5,
            chop: 0.35,
            freeze: false,
            trails: true,
            bypassed: true,
        }
    }

    pub fn set_mode(&mut self, mode: u8) {
        self.mode = mode.min(7);
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend = blend.clamp(0.0, 1.0);
    }

    pub fn set_feedback(&mut self, fb: f32) {
        self.feedback = fb.clamp(0.0, 0.95);
    }

    pub fn set_delay_pitch(&mut self, val: f32) {
        self.delay_pitch = val.clamp(0.0, 1.0);
    }

    pub fn set_param(&mut self, val: f32) {
        self.param = val.clamp(0.0, 1.0);
    }

    pub fn set_chop(&mut self, val: f32) {
        self.chop = val.clamp(0.0, 1.0);
        if self.chop <= 0.5 {
            self.auto_frozen = false;
        }
    }

    pub fn set_freeze(&mut self, freeze: bool) {
        self.freeze = freeze;
    }

    pub fn reset(&mut self) {
        self.buf.fill(0.0);
        self.write_idx = 0;
        for g in &mut self.grains {
            g.active = false;
        }
        self.samples_until_next_grain = 0;
        self.env = 0.0;
        self.auto_frozen = false;
        self.freeze = false;
    }

    #[inline(always)]
    fn next_rand(&mut self) -> f32 {
        let mut x = self.rng_state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.rng_state = x;
        (x as f32) / (u32::MAX as f32)
    }

    #[inline(always)]
    fn read_linear(&self, pos: f32) -> f32 {
        let wrapped = pos.rem_euclid(GRANULAR_BUF_SIZE as f32);
        let i0 = (wrapped as usize) & GRANULAR_BUF_MASK;
        let i1 = (i0 + 1) & GRANULAR_BUF_MASK;
        let frac = wrapped - (i0 as f32);
        let s0 = self.buf[i0];
        let s1 = self.buf[i1];
        s0 + (s1 - s0) * frac
    }

    fn spawn_grain(&mut self) {
        let slot = match self.grains.iter().position(|g| !g.active) {
            Some(i) => i,
            None => 0,
        };

        // Chop below 0.5 controls grain size (35ms..360ms); above 0.5 keeps compact repeat slices
        let grain_ms = if self.chop <= 0.5 {
            35.0 + (self.chop * 2.0) * 325.0
        } else {
            60.0 + (1.0 - self.chop) * 200.0
        };
        let grain_len = ((grain_ms * 0.001 * self.sample_rate) as usize).clamp(256, 24_000);

        let is_pitch_mode = self.mode >= 5;
        let lfo_val = (2.0 * PI * self.lfo_phase).sin();

        let base_delay_samples = if is_pitch_mode {
            // Pitch modes use tight initial delay
            0.035 * self.sample_rate
        } else {
            // Delay modes: 20ms .. 2200ms
            (0.020 + self.delay_pitch * 2.180) * self.sample_rate
        };

        let mut delay_samples = base_delay_samples;
        let mut rate = 1.0_f32;
        let density_factor: f32;

        match self.mode {
            0 => {
                // Delay + Density: Param sets grain onset density
                density_factor = 0.25 + self.param * 0.70;
            }
            1 => {
                // Delay + LFO (time stretch / scrub)
                delay_samples = (base_delay_samples * (1.0 + lfo_val * 0.35 * self.param))
                    .clamp(128.0, (GRANULAR_BUF_SIZE - 1024) as f32);
                density_factor = 0.45;
            }
            2 => {
                // Delay + Reverse: Param sets probability of reverse grain
                if self.next_rand() < self.param {
                    rate = -1.0;
                }
                density_factor = 0.45;
            }
            3 => {
                // Delay + Random Pitch: Param sets max pitch jump (+/- 12 semitones)
                let semi = (self.next_rand() * 2.0 - 1.0) * 12.0 * self.param;
                rate = 2.0_f32.powf(semi / 12.0);
                density_factor = 0.45;
            }
            4 => {
                // Delay + Random: Param sets time scatter around max delay
                let scatter = self.next_rand() * self.param * base_delay_samples;
                delay_samples = (base_delay_samples - scatter).max(128.0);
                density_factor = 0.40;
            }
            5 => {
                // Pitch + Detune: delay_pitch = base shift, Param = random detune
                let base_semi = (self.delay_pitch * 2.0 - 1.0) * 12.0;
                let detune = (self.next_rand() * 2.0 - 1.0) * 1.5 * self.param;
                rate = 2.0_f32.powf((base_semi + detune) / 12.0);
                density_factor = 0.50;
            }
            6 => {
                // Pitch + LFO: delay_pitch = sweep range, Param = LFO speed
                let sweep_semi = (self.delay_pitch * 2.0 - 1.0) * 12.0 * lfo_val;
                rate = 2.0_f32.powf(sweep_semi / 12.0);
                density_factor = 0.50;
            }
            _ => {
                // Pitch + Density: fixed pitch shift, Param = grain density
                let base_semi = (self.delay_pitch * 2.0 - 1.0) * 12.0;
                rate = 2.0_f32.powf(base_semi / 12.0);
                density_factor = 0.20 + self.param * 0.75;
            }
        }

        let start_pos = (self.write_idx as f32) - delay_samples;
        self.grains[slot] = Grain {
            active: true,
            read_pos: start_pos,
            rate,
            age: 0,
            len: grain_len,
        };

        // Inter-onset interval (smaller = denser overlapping grains)
        let interval = ((grain_len as f32) * (1.0 - density_factor * 0.72)) as usize;
        self.samples_until_next_grain = interval.max(96);
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        // Envelope follower for Chop > 0.5 auto-freeze
        let abs_x = x.abs();
        self.env = flush_denormal(self.env * 0.995 + abs_x * 0.005);
        if self.chop > 0.52 {
            let thresh = 0.005 + (1.0 - self.chop) * 0.15;
            self.auto_frozen = self.env < thresh;
        } else {
            self.auto_frozen = false;
        }

        let is_frozen = self.freeze || self.auto_frozen;

        // LFO update (faster in Pitch+LFO mode)
        let lfo_hz = if self.mode == 6 {
            0.2 + self.param * 6.0
        } else {
            0.15 + self.param * 2.0
        };
        self.lfo_phase = (self.lfo_phase + lfo_hz / self.sample_rate).fract();

        if self.bypassed && !self.trails {
            // Always listen into circular buffer so Freeze captures recent audio
            if !is_frozen {
                self.buf[self.write_idx] = x;
                self.write_idx = (self.write_idx + 1) & GRANULAR_BUF_MASK;
            }
            return x;
        }

        if self.samples_until_next_grain == 0 {
            self.spawn_grain();
        } else {
            self.samples_until_next_grain -= 1;
        }

        let mut wet = 0.0_f32;
        for g in &mut self.grains {
            if !g.active {
                continue;
            }
            let pos = g.read_pos.rem_euclid(GRANULAR_BUF_SIZE as f32);
            let i0 = (pos as usize) & GRANULAR_BUF_MASK;
            let i1 = (i0 + 1) & GRANULAR_BUF_MASK;
            let frac = pos - (i0 as f32);
            let sample = self.buf[i0] + (self.buf[i1] - self.buf[i0]) * frac;

            let win = 0.5 * (1.0 - (2.0 * PI * (g.age as f32) / (g.len as f32)).cos());
            wet += sample * win;

            g.read_pos += g.rate;
            g.age += 1;
            if g.age >= g.len {
                g.active = false;
            }
        }

        // Soft saturation on feedback path
        let wet_norm = (wet * 0.65).tanh();

        if !is_frozen {
            let feed_in = if self.bypassed { 0.0 } else { x };
            self.buf[self.write_idx] = flush_denormal((feed_in + wet_norm * self.feedback).tanh());
            self.write_idx = (self.write_idx + 1) & GRANULAR_BUF_MASK;
        } else if self.mode < 5 {
            // V1-style delay freeze: allow delay_pitch knob to scrub/recycle frozen buffer
            let _ = self.read_linear(self.write_idx as f32);
        }

        if self.bypassed {
            x + wet_norm * self.blend
        } else {
            x * (1.0 - self.blend) + wet_norm * self.blend
        }
    }
}
