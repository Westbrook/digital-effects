//! Schroeder-Moorer / Freeverb-style algorithmic reverb with Pre-Delay, HF Damping, and Modulated Hall LFO.
//! Fixed static buffers, zero heap allocations.

use core::f32::consts::PI;
use crate::conditioning::flush_denormal;

const NUM_COMBS: usize = 8;
const NUM_ALLPASS: usize = 4;
const MAX_PREDELAY: usize = 8192; // ~170ms @ 48kHz
const MAX_COMB_LEN: usize = 4096;
const MAX_AP_LEN: usize = 1536;

// Classic Freeverb comb & allpass lengths @ 44.1 kHz
const COMB_TUNINGS_44K: [usize; NUM_COMBS] = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const AP_TUNINGS_44K: [usize; NUM_ALLPASS] = [556, 441, 341, 225];

struct CombFilter {
    buf: [f32; MAX_COMB_LEN],
    len: usize,
    idx: usize,
    filter_store: f32,
}

impl CombFilter {
    const fn new() -> Self {
        Self {
            buf: [0.0; MAX_COMB_LEN],
            len: 1024,
            idx: 0,
            filter_store: 0.0,
        }
    }

    fn set_len(&mut self, len: usize) {
        self.len = len.clamp(64, MAX_COMB_LEN - 4);
        if self.idx >= self.len {
            self.idx = 0;
        }
    }

    fn reset(&mut self) {
        self.buf.fill(0.0);
        self.filter_store = 0.0;
        self.idx = 0;
    }

    #[inline(always)]
    fn process(&mut self, input: f32, feedback: f32, damp1: f32, damp2: f32) -> f32 {
        let output = self.buf[self.idx];
        self.filter_store = flush_denormal(output * damp2 + self.filter_store * damp1);
        self.buf[self.idx] = flush_denormal(input + self.filter_store * feedback);
        self.idx += 1;
        if self.idx >= self.len {
            self.idx = 0;
        }
        output
    }
}

struct AllpassFilter {
    buf: [f32; MAX_AP_LEN],
    len: usize,
    idx: usize,
}

impl AllpassFilter {
    const fn new() -> Self {
        Self {
            buf: [0.0; MAX_AP_LEN],
            len: 256,
            idx: 0,
        }
    }

    fn set_len(&mut self, len: usize) {
        self.len = len.clamp(32, MAX_AP_LEN - 4);
        if self.idx >= self.len {
            self.idx = 0;
        }
    }

    fn reset(&mut self) {
        self.buf.fill(0.0);
        self.idx = 0;
    }

    #[inline(always)]
    fn process(&mut self, input: f32) -> f32 {
        let buf_out = self.buf[self.idx];
        let output = -input + buf_out;
        self.buf[self.idx] = flush_denormal(input + buf_out * 0.5);
        self.idx += 1;
        if self.idx >= self.len {
            self.idx = 0;
        }
        output
    }
}

pub struct Reverb {
    sample_rate: f32,
    predelay_buf: [f32; MAX_PREDELAY],
    predelay_idx: usize,
    predelay_samples: usize,
    combs: [CombFilter; NUM_COMBS],
    allpasses: [AllpassFilter; NUM_ALLPASS],
    lfo_phase: f32,

    // Parameters
    decay: f32,      // 0.0..1.0 -> mapped to 0.60..0.955 feedback
    damping: f32,    // 0.0..1.0
    pre_delay_ms: f32,
    mod_depth: f32,  // 0.0..1.0 subtle chorus-like hall modulation
    blend: f32,      // 0.0..1.0
    pub trails: bool,
    pub bypassed: bool,
}

impl Reverb {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let scale = sr / 44_100.0;
        let mut combs = [
            CombFilter::new(),
            CombFilter::new(),
            CombFilter::new(),
            CombFilter::new(),
            CombFilter::new(),
            CombFilter::new(),
            CombFilter::new(),
            CombFilter::new(),
        ];
        for (i, c) in combs.iter_mut().enumerate() {
            c.set_len(((COMB_TUNINGS_44K[i] as f32) * scale) as usize);
        }

        let mut allpasses = [
            AllpassFilter::new(),
            AllpassFilter::new(),
            AllpassFilter::new(),
            AllpassFilter::new(),
        ];
        for (i, a) in allpasses.iter_mut().enumerate() {
            a.set_len(((AP_TUNINGS_44K[i] as f32) * scale) as usize);
        }

        let mut r = Self {
            sample_rate: sr,
            predelay_buf: [0.0; MAX_PREDELAY],
            predelay_idx: 0,
            predelay_samples: 0,
            combs,
            allpasses,
            lfo_phase: 0.0,
            decay: 0.65,
            damping: 0.40,
            pre_delay_ms: 18.0,
            mod_depth: 0.20,
            blend: 0.30,
            trails: true,
            bypassed: false,
        };
        r.set_pre_delay_ms(18.0);
        r
    }

    pub fn set_decay(&mut self, decay: f32) {
        self.decay = decay.clamp(0.0, 1.0);
    }

    pub fn set_damping(&mut self, damping: f32) {
        self.damping = damping.clamp(0.0, 1.0);
    }

    pub fn set_pre_delay_ms(&mut self, ms: f32) {
        self.pre_delay_ms = ms.clamp(0.0, 120.0);
        self.predelay_samples =
            ((self.pre_delay_ms * 0.001 * self.sample_rate) as usize).min(MAX_PREDELAY - 2);
    }

    pub fn set_mod_depth(&mut self, depth: f32) {
        self.mod_depth = depth.clamp(0.0, 1.0);
    }

    pub fn set_blend(&mut self, blend: f32) {
        self.blend = blend.clamp(0.0, 1.0);
    }

    pub fn reset(&mut self) {
        self.predelay_buf.fill(0.0);
        self.predelay_idx = 0;
        for c in &mut self.combs {
            c.reset();
        }
        for a in &mut self.allpasses {
            a.reset();
        }
        self.lfo_phase = 0.0;
    }

    #[inline(always)]
    pub fn process(&mut self, x: f32) -> f32 {
        if self.bypassed && !self.trails {
            return x;
        }

        let feed_in = if self.bypassed { 0.0 } else { x * 0.035 };

        // Pre-delay
        let read_idx = (self.predelay_idx + MAX_PREDELAY - self.predelay_samples) % MAX_PREDELAY;
        let pre = self.predelay_buf[read_idx];
        self.predelay_buf[self.predelay_idx] = feed_in;
        self.predelay_idx = (self.predelay_idx + 1) % MAX_PREDELAY;

        // Subtle hall modulation on feedback
        self.lfo_phase = (self.lfo_phase + 0.65 / self.sample_rate).fract();
        let lfo = (2.0 * PI * self.lfo_phase).sin() * self.mod_depth * 0.015;

        let feedback = (0.62 + self.decay * 0.345 + lfo).clamp(0.55, 0.975);
        let damp1 = self.damping * 0.45;
        let damp2 = 1.0 - damp1;

        let mut out = 0.0;
        for c in &mut self.combs {
            out += c.process(pre, feedback, damp1, damp2);
        }
        for a in &mut self.allpasses {
            out = a.process(out);
        }

        let wet = out * 1.4;
        if self.bypassed {
            // Trails mode: still emit decaying reverb tail over dry signal
            x + wet * self.blend
        } else {
            x * (1.0 - self.blend * 0.5) + wet * self.blend
        }
    }
}
