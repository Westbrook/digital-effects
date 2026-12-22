//! ME-50-inspired Modulation block: Chorus, Flanger, Phaser, and Tremolo.
//! Fixed static delay buffer, zero heap allocations.

use core::f32::consts::PI;
use crate::conditioning::flush_denormal;

const MOD_BUF_SIZE: usize = 4096;
const MOD_BUF_MASK: usize = MOD_BUF_SIZE - 1;

pub struct Modulation {
    sample_rate: f32,
    buf: [f32; MOD_BUF_SIZE],
    write_idx: usize,
    lfo_phase: f32,
    ap_z: [f32; 4],

    // Parameters
    mode: u8,      // 0: Chorus, 1: Flanger, 2: Phaser, 3: Tremolo
    rate_hz: f32,  // 0.1..8.0 Hz
    depth: f32,    // 0.0..1.0
    feedback: f32, // 0.0..0.85
    blend: f32,    // 0.0..1.0
    pub bypassed: bool,
}

impl Modulation {
    pub fn new(sample_rate: f32) -> Self {
        Self {
            sample_rate: sample_rate.max(8000.0),
            buf: [0.0; MOD_BUF_SIZE],
            write_idx: 0,
            lfo_phase: 0.0,
            ap_z: [0.0; 4],
            mode: 0,
            rate_hz: 1.2,
            depth: 0.55,
            feedback: 0.25,
            blend: 0.5,
            bypassed: true,
        }
    }

    pub fn set_mode(&mut self, mode: u8) {
        self.mode = mode.min(3);
    }

    pub fn set_rate_hz(&mut self, hz: f32) {
        self.rate_hz = hz.clamp(0.1, 8.0);
    }

    pub fn set_depth(&mut self, depth: f32) {
        self.depth = depth.clamp(0.0, 1.0);
    }

    pub fn set_feedback(&mut self, fb: f32) {
        self.feedback = fb.clamp(0.0, 0.85);
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend = blend.clamp(0.0, 1.0);
    }

    pub fn reset(&mut self) {
        self.buf.fill(0.0);
        self.ap_z = [0.0; 4];
        self.write_idx = 0;
        self.lfo_phase = 0.0;
    }

    #[inline(always)]
    fn read_linear(&self, delay_samples: f32) -> f32 {
        let pos = (self.write_idx as f32) - delay_samples.clamp(1.0, (MOD_BUF_SIZE - 4) as f32);
        let wrapped = pos.rem_euclid(MOD_BUF_SIZE as f32);
        let i0 = (wrapped as usize) & MOD_BUF_MASK;
        let i1 = (i0 + 1) & MOD_BUF_MASK;
        let frac = wrapped - (i0 as f32);
        self.buf[i0] + (self.buf[i1] - self.buf[i0]) * frac
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        self.lfo_phase = (self.lfo_phase + self.rate_hz / self.sample_rate).fract();
        let lfo = 0.5 * (1.0 + (2.0 * PI * self.lfo_phase).sin()); // 0.0..1.0

        if self.bypassed {
            self.buf[self.write_idx] = x;
            self.write_idx = (self.write_idx + 1) & MOD_BUF_MASK;
            return x;
        }

        let wet = match self.mode {
            0 => {
                // Chorus: 8ms .. 24ms modulated delay
                let delay_ms = 8.0 + lfo * self.depth * 16.0;
                let d_samp = delay_ms * 0.001 * self.sample_rate;
                let delayed = self.read_linear(d_samp);
                self.buf[self.write_idx] = flush_denormal(x + delayed * self.feedback * 0.25);
                self.write_idx = (self.write_idx + 1) & MOD_BUF_MASK;
                delayed
            }
            1 => {
                // Flanger: 0.6ms .. 6.5ms comb with feedback
                let delay_ms = 0.6 + lfo * self.depth * 5.9;
                let d_samp = delay_ms * 0.001 * self.sample_rate;
                let delayed = self.read_linear(d_samp);
                self.buf[self.write_idx] = flush_denormal(x + delayed * self.feedback);
                self.write_idx = (self.write_idx + 1) & MOD_BUF_MASK;
                delayed
            }
            2 => {
                // 4-stage Allpass Phaser
                let freq = 220.0 + lfo * self.depth * 2400.0;
                let w0 = (PI * freq / self.sample_rate).clamp(0.01, 1.4);
                let coeff = (1.0 - w0.tan()) / (1.0 + w0.tan());
                let mut sig = x + self.ap_z[3] * self.feedback * 0.6;
                for s in 0..4 {
                    let y = -coeff * sig + self.ap_z[s];
                    self.ap_z[s] = flush_denormal(sig + coeff * y);
                    sig = y;
                }
                sig
            }
            _ => {
                // Tremolo: amplitude modulation
                let amp = 1.0 - self.depth * (1.0 - lfo);
                x * amp
            }
        };

        x * (1.0 - self.blend) + wet * self.blend
    }
}
