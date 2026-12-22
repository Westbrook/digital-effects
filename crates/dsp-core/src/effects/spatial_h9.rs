//! Eventide H9-inspired Spatial & Pitch Processor (Shimmer, Blackhole, Dual Pitch Delay).
//! Uses a 4-channel Hadamard FDN tank, dual-tap Hann-windowed pitch shifters,
//! and dual long delay lines—all heap-allocated once in `new()` with zero allocations in `process()`.

use crate::conditioning::flush_denormal;
use core::f32::consts::PI;

const PITCH_BUF_SIZE: usize = 4096;
const PITCH_BUF_MASK: usize = PITCH_BUF_SIZE - 1;

const TANK_MAX_LEN: usize = 16384;
const TANK_MASK: usize = TANK_MAX_LEN - 1;

const DUAL_DELAY_MAX: usize = 131072; // ~2.73s @ 48 kHz
const DUAL_DELAY_MASK: usize = DUAL_DELAY_MAX - 1;

const AP_BUF_SIZE: usize = 2048;
const AP_BUF_MASK: usize = AP_BUF_SIZE - 1;

struct MicroPitchShifter {
    buf: Box<[f32]>,
    write_idx: usize,
    phase: f32,
}

impl MicroPitchShifter {
    fn new() -> Self {
        Self {
            buf: vec![0.0; PITCH_BUF_SIZE].into_boxed_slice(),
            write_idx: 0,
            phase: 0.0,
        }
    }

    fn reset(&mut self) {
        self.buf.fill(0.0);
        self.write_idx = 0;
        self.phase = 0.0;
    }

    #[inline(always)]
    fn read_linear(&self, delay_samples: f32) -> f32 {
        let pos = (self.write_idx as f32) - delay_samples;
        let wrapped = pos.rem_euclid(PITCH_BUF_SIZE as f32);
        let i0 = (wrapped as usize) & PITCH_BUF_MASK;
        let i1 = (i0 + 1) & PITCH_BUF_MASK;
        let frac = wrapped - (i0 as f32);
        self.buf[i0] + (self.buf[i1] - self.buf[i0]) * frac
    }

    #[inline(always)]
    fn process(&mut self, x: f32, ratio: f32, window_samples: f32) -> f32 {
        self.buf[self.write_idx] = x;

        let step = (1.0 - ratio) / window_samples.max(256.0);
        self.phase = (self.phase + step).rem_euclid(1.0);

        let p1 = self.phase;
        let p2 = (self.phase + 0.5).rem_euclid(1.0);

        let d1 = 16.0 + p1 * window_samples;
        let d2 = 16.0 + p2 * window_samples;

        let w1 = 0.5 * (1.0 - (2.0 * PI * p1).cos());
        let w2 = 0.5 * (1.0 - (2.0 * PI * p2).cos());

        let s1 = self.read_linear(d1);
        let s2 = self.read_linear(d2);

        self.write_idx = (self.write_idx + 1) & PITCH_BUF_MASK;
        s1 * w1 + s2 * w2
    }
}

struct DiffuserAllpass {
    buf: Box<[f32]>,
    write_idx: usize,
    delay: usize,
}

impl DiffuserAllpass {
    fn new(delay: usize) -> Self {
        Self {
            buf: vec![0.0; AP_BUF_SIZE].into_boxed_slice(),
            write_idx: 0,
            delay: delay.clamp(16, AP_BUF_SIZE - 4),
        }
    }

    fn reset(&mut self) {
        self.buf.fill(0.0);
        self.write_idx = 0;
    }

    #[inline(always)]
    fn process(&mut self, x: f32, g: f32) -> f32 {
        let read_idx = (self.write_idx + AP_BUF_SIZE - self.delay) & AP_BUF_MASK;
        let buf_out = self.buf[read_idx];
        let v = flush_denormal(x - g * buf_out);
        self.buf[self.write_idx] = v;
        self.write_idx = (self.write_idx + 1) & AP_BUF_MASK;
        flush_denormal(buf_out + g * v)
    }
}

pub struct SpatialH9 {
    sample_rate: f32,
    mode: u8,         // 0 = Shimmer, 1 = Blackhole, 2 = Dual Pitch Delay
    size: f32,        // 0.0..1.0
    decay: f32,       // 0.05..0.99
    pitch_amount: f32,// 0.0..1.0
    mod_depth: f32,   // 0.0..1.0
    tone_hz: f32,     // 1000..12000
    tone_coeff: f32,
    blend: f32,       // 0.0..1.0
    pub trails: bool,
    pub bypassed: bool,

    // Input diffusers
    ap1: DiffuserAllpass,
    ap2: DiffuserAllpass,
    ap3: DiffuserAllpass,
    ap4: DiffuserAllpass,

    // 4-channel Hadamard FDN tank
    tanks: [Box<[f32]>; 4],
    tank_idx: [usize; 4],
    tank_lp: [f32; 4],

    // Dual pitch delay buffers (Mode 2)
    delay_a: Box<[f32]>,
    delay_b: Box<[f32]>,
    delay_write_idx: usize,
    delay_lp_a: f32,
    delay_lp_b: f32,
    smoothed_delay_a: f32,

    // Pitch shifters
    shifter_a: MicroPitchShifter,
    shifter_b: MicroPitchShifter,

    // Modulation & swell state
    lfo_phase: f32,
    swell_env: f32,
}

impl SpatialH9 {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let scale = sr / 48_000.0;
        let mut h9 = Self {
            sample_rate: sr,
            mode: 0,
            size: 0.65,
            decay: 0.78,
            pitch_amount: 0.55,
            mod_depth: 0.45,
            tone_hz: 6800.0,
            tone_coeff: 0.5,
            blend: 0.45,
            trails: true,
            bypassed: true,

            ap1: DiffuserAllpass::new((142.0 * scale) as usize),
            ap2: DiffuserAllpass::new((211.0 * scale) as usize),
            ap3: DiffuserAllpass::new((379.0 * scale) as usize),
            ap4: DiffuserAllpass::new((521.0 * scale) as usize),

            tanks: [
                vec![0.0; TANK_MAX_LEN].into_boxed_slice(),
                vec![0.0; TANK_MAX_LEN].into_boxed_slice(),
                vec![0.0; TANK_MAX_LEN].into_boxed_slice(),
                vec![0.0; TANK_MAX_LEN].into_boxed_slice(),
            ],
            tank_idx: [0; 4],
            tank_lp: [0.0; 4],

            delay_a: vec![0.0; DUAL_DELAY_MAX].into_boxed_slice(),
            delay_b: vec![0.0; DUAL_DELAY_MAX].into_boxed_slice(),
            delay_write_idx: 0,
            delay_lp_a: 0.0,
            delay_lp_b: 0.0,
            smoothed_delay_a: 0.38 * sr,

            shifter_a: MicroPitchShifter::new(),
            shifter_b: MicroPitchShifter::new(),

            lfo_phase: 0.0,
            swell_env: 0.0,
        };
        h9.update_tone_coeff();
        h9
    }

    pub fn set_mode(&mut self, mode: u8) {
        self.mode = mode.min(2);
    }

    pub fn set_size(&mut self, size: f32) {
        self.size = size.clamp(0.0, 1.0);
    }

    pub fn set_decay(&mut self, decay: f32) {
        self.decay = decay.clamp(0.05, 0.99);
    }

    pub fn set_pitch_amount(&mut self, amount: f32) {
        self.pitch_amount = amount.clamp(0.0, 1.0);
    }

    pub fn set_mod_depth(&mut self, depth: f32) {
        self.mod_depth = depth.clamp(0.0, 1.0);
    }

    pub fn set_tone_hz(&mut self, hz: f32) {
        self.tone_hz = hz.clamp(1000.0, 12000.0);
        self.update_tone_coeff();
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend = blend.clamp(0.0, 1.0);
    }

    fn update_tone_coeff(&mut self) {
        let dt = 1.0 / self.sample_rate;
        let rc = 1.0 / (2.0 * PI * self.tone_hz);
        self.tone_coeff = (dt / (rc + dt)).clamp(0.01, 0.99);
    }

    pub fn reset(&mut self) {
        self.ap1.reset();
        self.ap2.reset();
        self.ap3.reset();
        self.ap4.reset();
        for t in &mut self.tanks {
            t.fill(0.0);
        }
        self.tank_idx = [0; 4];
        self.tank_lp = [0.0; 4];
        self.delay_a.fill(0.0);
        self.delay_b.fill(0.0);
        self.delay_write_idx = 0;
        self.delay_lp_a = 0.0;
        self.delay_lp_b = 0.0;
        self.shifter_a.reset();
        self.shifter_b.reset();
        self.swell_env = 0.0;
    }

    #[inline(always)]
    fn read_tank(&self, ch: usize, delay_samples: f32) -> f32 {
        let pos = (self.tank_idx[ch] as f32) - delay_samples;
        let wrapped = pos.rem_euclid(TANK_MAX_LEN as f32);
        let i0 = (wrapped as usize) & TANK_MASK;
        let i1 = (i0 + 1) & TANK_MASK;
        let frac = wrapped - (i0 as f32);
        self.tanks[ch][i0] + (self.tanks[ch][i1] - self.tanks[ch][i0]) * frac
    }

    #[inline(always)]
    fn read_dual_delay(buf: &[f32], write_idx: usize, delay_samples: f32) -> f32 {
        let pos = (write_idx as f32) - delay_samples;
        let wrapped = pos.rem_euclid(DUAL_DELAY_MAX as f32);
        let i0 = (wrapped as usize) & DUAL_DELAY_MASK;
        let i1 = (i0 + 1) & DUAL_DELAY_MASK;
        let frac = wrapped - (i0 as f32);
        buf[i0] + (buf[i1] - buf[i0]) * frac
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        if self.bypassed && !self.trails {
            return x;
        }

        let feed_in = if self.bypassed { 0.0 } else { x };

        // Orbital chorus LFO
        let lfo_hz = if self.mode == 1 { 0.35 } else { 0.62 };
        self.lfo_phase = (self.lfo_phase + lfo_hz / self.sample_rate).fract();
        let lfo0 = (2.0 * PI * self.lfo_phase).sin();
        let lfo1 = (2.0 * PI * (self.lfo_phase + 0.25)).sin();
        let lfo2 = (2.0 * PI * (self.lfo_phase + 0.50)).sin();
        let lfo3 = (2.0 * PI * (self.lfo_phase + 0.75)).sin();

        let wet = if self.mode == 2 {
            // Mode 2: Dual Pitch-Shifted Delays
            let target_delay = (0.060 + self.size * 1.15) * self.sample_rate;
            self.smoothed_delay_a = flush_denormal(
                self.smoothed_delay_a + (target_delay - self.smoothed_delay_a) * 0.002,
            );
            let mod_a = lfo0 * self.mod_depth * 0.0018 * self.sample_rate;
            let mod_b = lfo2 * self.mod_depth * 0.0018 * self.sample_rate;

            let tap_a = Self::read_dual_delay(&self.delay_a, self.delay_write_idx, self.smoothed_delay_a + mod_a);
            let tap_b = Self::read_dual_delay(&self.delay_b, self.delay_write_idx, self.smoothed_delay_a * 0.75 + mod_b);

            self.delay_lp_a = flush_denormal(self.delay_lp_a + self.tone_coeff * (tap_a - self.delay_lp_a));
            self.delay_lp_b = flush_denormal(self.delay_lp_b + self.tone_coeff * (tap_b - self.delay_lp_b));

            // Shifter A: +12 st (octave up); Shifter B: +7 st (fifth) or -12 st blended by pitch_amount
            let shifted_a = self.shifter_a.process(self.delay_lp_a, 2.0, 2048.0);
            let shifted_b = self.shifter_b.process(self.delay_lp_b, 1.4983, 2048.0);

            let pitch_mix = self.pitch_amount * 0.65;
            let fb_a = self.delay_lp_a * (1.0 - pitch_mix) + shifted_a * pitch_mix;
            let fb_b = self.delay_lp_b * (1.0 - pitch_mix) + shifted_b * pitch_mix;

            let fb_gain = self.decay * 0.88;
            // Cross-coupled dual pitch delay
            self.delay_a[self.delay_write_idx] = flush_denormal((feed_in + fb_b * fb_gain).tanh());
            self.delay_b[self.delay_write_idx] = flush_denormal((feed_in * 0.85 + fb_a * fb_gain).tanh());
            self.delay_write_idx = (self.delay_write_idx + 1) & DUAL_DELAY_MASK;

            let diffused = self.ap1.process((self.delay_lp_a + self.delay_lp_b) * 0.55, 0.45 * self.mod_depth);
            diffused
        } else {
            // Mode 0 (Shimmer) & Mode 1 (Blackhole): 4-Channel Hadamard FDN Tank
            let mut diff = self.ap1.process(feed_in * 0.45, 0.55);
            diff = self.ap2.process(diff, 0.55);
            if self.mode == 1 {
                diff = self.ap3.process(diff, 0.52);
                diff = self.ap4.process(diff, 0.52);
            }

            let sr_scale = self.sample_rate / 48_000.0;
            let size_scale = if self.mode == 1 {
                0.85 + self.size * 2.2
            } else {
                0.45 + self.size * 1.15
            };

            let base_lens = [1399.0, 1777.0, 2111.0, 2593.0];
            let lfos = [lfo0, lfo1, lfo2, lfo3];
            let mod_amp = self.mod_depth * (if self.mode == 1 { 26.0 } else { 14.0 }) * sr_scale;

            let mut taps = [0.0_f32; 4];
            for ch in 0..4 {
                let d = (base_lens[ch] * sr_scale * size_scale + lfos[ch] * mod_amp)
                    .clamp(32.0, (TANK_MAX_LEN - 8) as f32);
                let raw = self.read_tank(ch, d);
                self.tank_lp[ch] = flush_denormal(
                    self.tank_lp[ch] + self.tone_coeff * (raw - self.tank_lp[ch]),
                );
                taps[ch] = self.tank_lp[ch];
            }

            // Hadamard 4x4 orthogonal mixing matrix
            let a = taps[0];
            let b = taps[1];
            let c = taps[2];
            let d = taps[3];
            let had = [
                0.5 * (a + b + c + d),
                0.5 * (a - b + c - d),
                0.5 * (a + b - c - d),
                0.5 * (a - b - c + d),
            ];

            let tank_sum = (taps[0] + taps[1] + taps[2] + taps[3]) * 0.25;

            let extra_fb = if self.mode == 0 {
                // Shimmer: octave up + fifth up pitch-shifted feedback
                let oct_up = self.shifter_a.process(tank_sum, 2.0, 2048.0);
                let fifth_up = self.shifter_b.process(tank_sum, 1.4983, 2048.0);
                (oct_up * 0.7 + fifth_up * 0.3) * self.pitch_amount * 0.62
            } else {
                // Blackhole: sub-octave gravity + inverse swell envelope
                let sub = self.shifter_a.process(tank_sum, 0.5, 2560.0);
                self.swell_env = flush_denormal(
                    self.swell_env + 0.0004 * (diff.abs() - self.swell_env),
                );
                sub * self.pitch_amount * 0.35 + tank_sum * self.swell_env * self.pitch_amount * 0.25
            };

            let fb_gain = if self.mode == 1 {
                (0.55 + self.decay * 0.43).clamp(0.50, 0.985)
            } else {
                (0.45 + self.decay * 0.50).clamp(0.40, 0.96)
            };

            for ch in 0..4 {
                let in_ch = diff + had[ch] * fb_gain + extra_fb * fb_gain;
                self.tanks[ch][self.tank_idx[ch]] = flush_denormal(in_ch.tanh());
                self.tank_idx[ch] = (self.tank_idx[ch] + 1) & TANK_MASK;
            }

            (taps[0] - taps[1] + taps[2] - taps[3]) * 0.45
        };

        if self.bypassed {
            x + wet * self.blend
        } else {
            x * (1.0 - self.blend * 0.45) + wet * self.blend
        }
    }
}
