//! `dsp-core`: Real-time safe Rust DSP engine for live trombone effects.
//! Designed to run identically inside a WebAssembly `AudioWorklet` and native `CoreAudio`/`cpal`.
//!
//! Signal flow: input trim → high-pass → noise gate → reorderable effect chain → output gain →
//! look-ahead safety limiter. Each effect processes the whole block in place and is skipped when
//! it reports itself idle, so a disabled effect costs (almost) nothing.
//!
//! * Effects are registered once in [`effects`] (see the checklist there).
//! * The WASM surface is small and generic: `dsp_set_param`, `dsp_set_effect_bypass`,
//!   `dsp_clear_effect`, `dsp_commit_chain_order`; the web client learns parameter names from the
//!   generated `dsp-schema.json`, so new effects need no ABI or worklet changes.

pub mod conditioning;
pub mod dsp;
pub mod effects;

use conditioning::{db_to_linear, AntiFeedbackFilter, HighPassFilter, NoiseGate, SafetyLimiter};
use dsp::Smoother;
pub use effects::{Effect, EffectId, EffectSpec, ParamKind, ParamSpec, EFFECT_SPECS, NUM_EFFECTS};
use effects::{
    bitcrusher::Bitcrusher, compressor::Compressor, delay::Delay, drive_synth::DriveSynth,
    env_filter::EnvFilter, granular::GranularDelay, looper::Looper, modulation::Modulation,
    parametric_eq::ParametricEq, pitch_octave::PitchOctave, reverb::Reverb, ring_mod::RingMod,
    spatial_h9::SpatialH9, swell::AutoSwell, tape_delay::TapeDelay, tone_eq::ToneEq,
};

pub const MAX_BLOCK_SIZE: usize = 1024;

/// Pseudo effect id used by [`DspEngine::set_param`] for engine-level (non-effect) parameters.
pub const ENGINE_EFFECT_ID: u8 = 255;

pub mod engine_param {
    pub const INPUT_TRIM_DB: u8 = 0;
    pub const OUTPUT_GAIN_DB: u8 = 1;
    pub const HPF_HZ: u8 = 2;
    pub const GATE_THRESHOLD_DB: u8 = 3;
    pub const GATE_ENABLED: u8 = 4;
    pub const BYPASS: u8 = 5;
    pub const PANIC_MUTE: u8 = 6;
    pub const FEEDBACK_GUARD_ENABLED: u8 = 7;
    pub const FEEDBACK_SENSITIVITY: u8 = 8;
}

/// Engine-level parameters (exported to the schema under the pseudo effect id 255).
pub const ENGINE_PARAMS: &[ParamSpec] = &[
    ParamSpec::float("inputTrimDb", engine_param::INPUT_TRIM_DB, -24.0, 24.0, 0.0).ui("Input Trim", "dB", 0.5),
    ParamSpec::float("outputGainDb", engine_param::OUTPUT_GAIN_DB, -60.0, 12.0, 0.0).ui("Monitor Gain", "dB", 0.5),
    ParamSpec::float("hpfHz", engine_param::HPF_HZ, 20.0, 300.0, 50.0).ui("High-Pass Filter", "Hz", 5.0),
    ParamSpec::float("gateThresholdDb", engine_param::GATE_THRESHOLD_DB, -90.0, -6.0, -55.0).ui("Gate Threshold", "dB", 1.0),
    ParamSpec::boolean("gateEnabled", engine_param::GATE_ENABLED, true).label("Noise Gate"),
    ParamSpec::boolean("bypass", engine_param::BYPASS, false).label("Bypass All"),
    ParamSpec::boolean("panicMute", engine_param::PANIC_MUTE, false).label("Panic Mute"),
    ParamSpec::boolean("feedbackGuardEnabled", engine_param::FEEDBACK_GUARD_ENABLED, false).label("Anti-Feedback Guard"),
    ParamSpec::float("feedbackSensitivity", engine_param::FEEDBACK_SENSITIVITY, 0.0, 1.0, 0.5).ui("Notch Sensitivity", "%", 0.01),
];

/// Input conditioning → reorderable effect chain → safety limiter.
pub struct DspEngine {
    sample_rate: f32,
    input_trim: Smoother,
    output_gain: Smoother,
    hpf: HighPassFilter,
    feedback_guard: AntiFeedbackFilter,
    gate: NoiseGate,
    gate_enabled: bool,
    limiter: SafetyLimiter,
    bypass_all: bool,
    panic_mute: bool,
    work: Box<[f32]>,

    pub chain_order: [EffectId; NUM_EFFECTS],
    pub compressor: Compressor,
    pub swell: AutoSwell,
    pub env_filter: EnvFilter,
    pub tone_eq: ToneEq,
    pub parametric_eq: ParametricEq,
    pub pitch_octave: PitchOctave,
    pub drive_synth: DriveSynth,
    pub bitcrusher: Bitcrusher,
    pub ring_mod: RingMod,
    pub modulation: Modulation,
    pub delay: Delay,
    pub tape_delay: TapeDelay,
    pub granular: GranularDelay,
    pub reverb: Reverb,
    pub spatial_h9: SpatialH9,
    pub looper: Looper,

    // Metering (updated per block)
    pub input_peak: f32,
    pub output_peak: f32,
    pub input_rms: f32,
    pub output_rms: f32,
    pub clipped: bool,
    pub gate_open: bool,
}

impl DspEngine {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let mut chain_order = [EffectId::Compressor; NUM_EFFECTS];
        let default_order = [
            EffectId::Compressor,
            EffectId::Swell,
            EffectId::EnvFilter,
            EffectId::ToneEq,
            EffectId::ParametricEq,
            EffectId::PitchOctave,
            EffectId::DriveSynth,
            EffectId::Bitcrusher,
            EffectId::RingMod,
            EffectId::Modulation,
            EffectId::Delay,
            EffectId::TapeDelay,
            EffectId::Granular,
            EffectId::Reverb,
            EffectId::SpatialH9,
            EffectId::Looper,
        ];
        for (slot, id) in chain_order.iter_mut().zip(default_order.iter()) {
            *slot = *id;
        }
        Self {
            sample_rate: sr,
            input_trim: Smoother::new(1.0, 5.0, sr),
            output_gain: Smoother::new(1.0, 5.0, sr),
            hpf: HighPassFilter::new(sr, 50.0),
            feedback_guard: AntiFeedbackFilter::new(sr),
            gate: NoiseGate::new(sr),
            gate_enabled: true,
            limiter: SafetyLimiter::new(sr),
            bypass_all: false,
            panic_mute: false,
            work: vec![0.0; MAX_BLOCK_SIZE].into_boxed_slice(),
            chain_order,
            compressor: Compressor::new(sr),
            swell: AutoSwell::new(sr),
            env_filter: EnvFilter::new(sr),
            tone_eq: ToneEq::new(sr),
            parametric_eq: ParametricEq::new(sr),
            pitch_octave: PitchOctave::new(sr),
            drive_synth: DriveSynth::new(sr),
            bitcrusher: Bitcrusher::new(sr),
            ring_mod: RingMod::new(sr),
            modulation: Modulation::new(sr),
            delay: Delay::new(sr),
            tape_delay: TapeDelay::new(sr),
            granular: GranularDelay::new(sr),
            reverb: Reverb::new(sr),
            spatial_h9: SpatialH9::new(sr),
            looper: Looper::new(sr),
            input_peak: 0.0,
            output_peak: 0.0,
            input_rms: 0.0,
            output_rms: 0.0,
            clipped: false,
            gate_open: false,
        }
    }

    /// The single place that maps an [`EffectId`] to its concrete effect.
    pub fn effect_mut(&mut self, id: EffectId) -> &mut dyn Effect {
        match id {
            EffectId::PitchOctave => &mut self.pitch_octave,
            EffectId::RingMod => &mut self.ring_mod,
            EffectId::Reverb => &mut self.reverb,
            EffectId::Granular => &mut self.granular,
            EffectId::Compressor => &mut self.compressor,
            EffectId::ToneEq => &mut self.tone_eq,
            EffectId::DriveSynth => &mut self.drive_synth,
            EffectId::Modulation => &mut self.modulation,
            EffectId::Delay => &mut self.delay,
            EffectId::TapeDelay => &mut self.tape_delay,
            EffectId::SpatialH9 => &mut self.spatial_h9,
            EffectId::Looper => &mut self.looper,
            EffectId::ParametricEq => &mut self.parametric_eq,
            EffectId::EnvFilter => &mut self.env_filter,
            EffectId::Bitcrusher => &mut self.bitcrusher,
            EffectId::Swell => &mut self.swell,
        }
    }

    /// Generic parameter entry point. `effect_id == ENGINE_EFFECT_ID` addresses engine params.
    pub fn set_param(&mut self, effect_id: u8, param_id: u8, value: f32) {
        if !value.is_finite() {
            return;
        }
        if effect_id == ENGINE_EFFECT_ID {
            self.set_engine_param(param_id, value);
        } else if let Some(id) = EffectId::from_u8(effect_id) {
            self.effect_mut(id).set_param(param_id, value);
        }
    }

    fn set_engine_param(&mut self, param_id: u8, value: f32) {
        match param_id {
            engine_param::INPUT_TRIM_DB => self.set_input_trim_db(value),
            engine_param::OUTPUT_GAIN_DB => self.set_output_gain_db(value),
            engine_param::HPF_HZ => self.set_hpf_hz(value),
            engine_param::GATE_THRESHOLD_DB => self.set_gate_threshold_db(value),
            engine_param::GATE_ENABLED => self.set_gate_enabled(value >= 0.5),
            engine_param::BYPASS => self.set_bypass(value >= 0.5),
            engine_param::PANIC_MUTE => self.set_panic_mute(value >= 0.5),
            engine_param::FEEDBACK_GUARD_ENABLED => self.set_feedback_guard_enabled(value >= 0.5),
            engine_param::FEEDBACK_SENSITIVITY => self.set_feedback_sensitivity(value),
            _ => {}
        }
    }

    pub fn set_input_trim_db(&mut self, db: f32) {
        self.input_trim.set_target(db_to_linear(db.clamp(-24.0, 24.0)));
    }

    pub fn set_output_gain_db(&mut self, db: f32) {
        self.output_gain.set_target(db_to_linear(db.clamp(-60.0, 12.0)));
    }

    pub fn set_hpf_hz(&mut self, hz: f32) {
        self.hpf.set_cutoff(hz);
    }

    pub fn set_gate_threshold_db(&mut self, db: f32) {
        self.gate.set_threshold_db(db);
    }

    pub fn set_gate_enabled(&mut self, enabled: bool) {
        self.gate_enabled = enabled;
    }

    pub fn set_feedback_guard_enabled(&mut self, enabled: bool) {
        self.feedback_guard.set_enabled(enabled);
    }

    pub fn set_feedback_sensitivity(&mut self, sens: f32) {
        self.feedback_guard.set_sensitivity(sens);
    }

    pub fn clear_notches(&mut self) {
        self.feedback_guard.clear_notches();
    }

    pub fn notch_count(&self) -> u32 {
        self.feedback_guard.notch_count()
    }

    pub fn notch_freq(&self, idx: u32) -> f32 {
        self.feedback_guard.notch_freq(idx)
    }

    pub fn set_bypass(&mut self, bypass: bool) {
        self.bypass_all = bypass;
    }

    pub fn set_panic_mute(&mut self, mute: bool) {
        self.panic_mute = mute;
        if mute {
            self.panic_kill_wet();
        }
    }

    /// Instantly clears all wet/feedback/delay/granular/reverb buffers without cutting dry audio.
    /// (Loops are user content and are *not* cleared by panic.)
    pub fn panic_kill_wet(&mut self) {
        for id in EffectId::ALL {
            if id != EffectId::Looper {
                self.effect_mut(id).reset();
            }
        }
    }

    pub fn swap_chain_slots(&mut self, a: usize, b: usize) -> bool {
        if a < NUM_EFFECTS && b < NUM_EFFECTS {
            self.chain_order.swap(a, b);
            true
        } else {
            false
        }
    }

    /// Replace the chain order. Must be a permutation of all effect ids; returns false otherwise.
    pub fn set_chain_order_slice(&mut self, order: &[u8]) -> bool {
        if order.len() != NUM_EFFECTS {
            return false;
        }
        let mut parsed = self.chain_order;
        let mut seen = [false; NUM_EFFECTS];
        for (i, &v) in order.iter().enumerate() {
            match EffectId::from_u8(v) {
                Some(id) if !seen[id as usize] => {
                    seen[id as usize] = true;
                    parsed[i] = id;
                }
                _ => return false,
            }
        }
        self.chain_order = parsed;
        true
    }

    pub fn set_effect_bypass(&mut self, effect_id: u8, bypassed: bool) {
        if let Some(id) = EffectId::from_u8(effect_id) {
            self.effect_mut(id).set_bypassed(bypassed);
        }
    }

    /// Clears any buffered audio/state for a single effect without affecting other effects.
    pub fn clear_effect(&mut self, effect_id: u8) {
        if let Some(id) = EffectId::from_u8(effect_id) {
            self.effect_mut(id).reset();
        }
    }

    pub fn reset(&mut self) {
        self.hpf.reset();
        self.feedback_guard.reset();
        self.gate.reset();
        self.limiter.reset();
        self.panic_kill_wet();
        self.input_peak = 0.0;
        self.output_peak = 0.0;
        self.input_rms = 0.0;
        self.output_rms = 0.0;
        self.clipped = false;
    }

    /// Process a mono audio block from `input` into `output`. Zero heap allocations, zero locks.
    pub fn process_block(&mut self, input: &[f32], output: &mut [f32]) {
        let len = input.len().min(output.len());
        let mut start = 0;
        let mut in_peak = 0.0_f32;
        let mut out_peak = 0.0_f32;
        let mut in_sq = 0.0_f64;
        let mut out_sq = 0.0_f64;
        let mut any_clip = false;

        while start < len {
            let n = (len - start).min(MAX_BLOCK_SIZE);
            let mut work = core::mem::take(&mut self.work);
            let buf = &mut work[..n];

            // Stage 1: trim, meter, high-pass, anti-feedback notch bank, gate.
            let silent = self.panic_mute;
            for (i, w) in buf.iter_mut().enumerate() {
                let x = input[start + i];
                let raw = if x.is_finite() { x } else { 0.0 };
                let trimmed = raw * self.input_trim.next();
                let a = trimmed.abs();
                in_peak = in_peak.max(a);
                any_clip |= a >= 0.99;
                in_sq += (trimmed * trimmed) as f64;
                *w = if silent || self.bypass_all {
                    trimmed
                } else {
                    let hp = self.hpf.process(trimmed);
                    let guarded = self.feedback_guard.process(hp);
                    if self.gate_enabled { self.gate.process(guarded) } else { guarded }
                };
            }

            // Stage 2: effect chain (whole block per effect, idle effects skipped).
            if !silent && !self.bypass_all {
                for slot in 0..NUM_EFFECTS {
                    let id = self.chain_order[slot];
                    let fx = self.effect_mut(id);
                    if fx.is_idle() {
                        fx.observe_idle(buf);
                    } else {
                        fx.process_block(buf);
                    }
                }
            }

            // Stage 3: output gain, limiter, meters.
            for (i, w) in buf.iter().enumerate() {
                let limited = self.limiter.process(if silent { 0.0 } else { *w * self.output_gain.next() });
                let y = if silent { 0.0 } else { limited };
                output[start + i] = y;
                out_peak = out_peak.max(y.abs());
                out_sq += (y * y) as f64;
            }

            self.work = work;
            start += n;
        }

        if len > 0 {
            let inv_n = 1.0 / (len as f64);
            self.input_peak = in_peak;
            self.output_peak = out_peak;
            self.input_rms = (in_sq * inv_n).sqrt() as f32;
            self.output_rms = (out_sq * inv_n).sqrt() as f32;
            self.clipped = any_clip;
            self.gate_open = if self.gate_enabled { self.gate.is_open } else { true };
        }
    }

    pub fn sample_rate(&self) -> f32 {
        self.sample_rate
    }

    /// Fixed latency added by the engine itself (look-ahead limiter), in samples.
    pub fn latency_samples(&self) -> usize {
        self.limiter.latency_samples()
    }
}

// ============================================================================
// WebAssembly C-ABI Exports (Single-threaded AudioWorkletGlobalScope)
// ============================================================================

static mut ENGINE: Option<DspEngine> = None;
static mut INPUT_BUF: [f32; MAX_BLOCK_SIZE] = [0.0; MAX_BLOCK_SIZE];
static mut OUTPUT_BUF: [f32; MAX_BLOCK_SIZE] = [0.0; MAX_BLOCK_SIZE];
static mut CHAIN_BUF: [u8; 64] = [0; 64];

#[inline(always)]
unsafe fn with_engine(f: impl FnOnce(&mut DspEngine)) {
    if let Some(e) = (*core::ptr::addr_of_mut!(ENGINE)).as_mut() {
        f(e);
    }
}

#[inline(always)]
unsafe fn read_engine<T>(default: T, f: impl FnOnce(&DspEngine) -> T) -> T {
    (*core::ptr::addr_of!(ENGINE)).as_ref().map_or(default, f)
}

#[no_mangle]
pub extern "C" fn dsp_init(sample_rate: f32) {
    unsafe {
        ENGINE = Some(DspEngine::new(sample_rate));
    }
}

#[no_mangle]
pub extern "C" fn dsp_num_effects() -> u32 {
    NUM_EFFECTS as u32
}

#[no_mangle]
pub extern "C" fn dsp_get_latency_samples() -> u32 {
    unsafe { read_engine(0, |e| e.latency_samples() as u32) }
}

#[no_mangle]
pub extern "C" fn dsp_get_input_ptr() -> *mut f32 {
    core::ptr::addr_of_mut!(INPUT_BUF) as *mut f32
}

#[no_mangle]
pub extern "C" fn dsp_get_output_ptr() -> *const f32 {
    core::ptr::addr_of!(OUTPUT_BUF) as *const f32
}

#[no_mangle]
pub extern "C" fn dsp_process(num_samples: usize) {
    let n = num_samples.min(MAX_BLOCK_SIZE);
    unsafe {
        with_engine(|e| {
            let input_slice = core::slice::from_raw_parts(core::ptr::addr_of!(INPUT_BUF) as *const f32, n);
            let output_slice = core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(OUTPUT_BUF) as *mut f32, n);
            e.process_block(input_slice, output_slice);
        });
    }
}

/// Set any parameter. `effect_id` 255 addresses engine-level parameters. Ids come from
/// `web/src/audio/dsp-schema.json` (generated from the Rust registry).
#[no_mangle]
pub extern "C" fn dsp_set_param(effect_id: u8, param_id: u8, value: f32) {
    unsafe { with_engine(|e| e.set_param(effect_id, param_id, value)); }
}

#[no_mangle]
pub extern "C" fn dsp_panic_kill_wet() {
    unsafe { with_engine(|e| e.panic_kill_wet()); }
}

#[no_mangle]
pub extern "C" fn dsp_swap_chain_slots(a: u8, b: u8) {
    unsafe { with_engine(|e| { e.swap_chain_slots(a as usize, b as usize); }); }
}

/// Pointer to a 64-byte scratch buffer for [`dsp_commit_chain_order`].
#[no_mangle]
pub extern "C" fn dsp_get_chain_buf_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(CHAIN_BUF) as *mut u8
}

/// Apply the chain order previously written into the chain buffer. Returns 1 on success.
#[no_mangle]
pub extern "C" fn dsp_commit_chain_order(len: usize) -> i32 {
    let mut ok = false;
    unsafe {
        with_engine(|e| {
            let n = len.min(64);
            let slice = core::slice::from_raw_parts(core::ptr::addr_of!(CHAIN_BUF) as *const u8, n);
            ok = e.set_chain_order_slice(slice);
        });
    }
    ok as i32
}

#[no_mangle]
pub extern "C" fn dsp_set_effect_bypass(effect_id: u8, bypassed: i32) {
    unsafe { with_engine(|e| e.set_effect_bypass(effect_id, bypassed != 0)); }
}

#[no_mangle]
pub extern "C" fn dsp_clear_effect(effect_id: u8) {
    unsafe { with_engine(|e| e.clear_effect(effect_id)); }
}

// Looper Params & Status
#[no_mangle]
pub extern "C" fn dsp_looper_trigger_track(track: u8) {
    unsafe { with_engine(|e| e.looper.trigger_track(track as usize)); }
}
#[no_mangle]
pub extern "C" fn dsp_looper_stop_track(track: u8) {
    unsafe { with_engine(|e| e.looper.stop_track(track as usize)); }
}
#[no_mangle]
pub extern "C" fn dsp_looper_clear_track(track: u8) {
    unsafe { with_engine(|e| e.looper.clear_track(track as usize)); }
}
#[no_mangle]
pub extern "C" fn dsp_looper_undo_track(track: u8) {
    unsafe { with_engine(|e| e.looper.undo_track(track as usize)); }
}
#[no_mangle]
pub extern "C" fn dsp_looper_set_track_level(track: u8, level: f32) {
    unsafe { with_engine(|e| e.looper.set_track_level(track as usize, level)); }
}
#[no_mangle]
pub extern "C" fn dsp_looper_set_track_reverse(track: u8, rev: i32) {
    unsafe { with_engine(|e| e.looper.set_track_reverse(track as usize, rev != 0)); }
}
#[no_mangle]
pub extern "C" fn dsp_looper_set_track_half_speed(track: u8, half: i32) {
    unsafe { with_engine(|e| e.looper.set_track_half_speed(track as usize, half != 0)); }
}
#[no_mangle]
pub extern "C" fn dsp_looper_set_sync(sync: i32) {
    unsafe { with_engine(|e| e.looper.set_sync(sync != 0)); }
}
#[no_mangle]
pub extern "C" fn dsp_looper_set_dub_feedback(fb: f32) {
    unsafe { with_engine(|e| e.looper.set_dub_feedback(fb)); }
}
#[no_mangle]
pub extern "C" fn dsp_looper_set_mix(mix: f32) {
    unsafe { with_engine(|e| e.looper.set_mix(mix)); }
}
#[no_mangle]
pub extern "C" fn dsp_looper_stop_all() {
    unsafe { with_engine(|e| e.looper.stop_all()); }
}
#[no_mangle]
pub extern "C" fn dsp_looper_clear_all() {
    unsafe { with_engine(|e| e.looper.reset()); }
}
#[no_mangle]
pub extern "C" fn dsp_looper_get_track_state(track: u8) -> u8 {
    unsafe { (*core::ptr::addr_of!(ENGINE)).as_ref().map_or(0, |e| e.looper.track_state(track as usize)) }
}
#[no_mangle]
pub extern "C" fn dsp_looper_get_track_progress(track: u8) -> f32 {
    unsafe { (*core::ptr::addr_of!(ENGINE)).as_ref().map_or(0.0, |e| e.looper.track_progress(track as usize)) }
}
#[no_mangle]
pub extern "C" fn dsp_looper_get_track_len_sec(track: u8) -> f32 {
    unsafe { (*core::ptr::addr_of!(ENGINE)).as_ref().map_or(0.0, |e| e.looper.track_len_sec(track as usize)) }
}

// Metering Getters
#[no_mangle]
pub extern "C" fn dsp_get_input_peak() -> f32 {
    unsafe { (*core::ptr::addr_of!(ENGINE)).as_ref().map_or(0.0, |e| e.input_peak) }
}
#[no_mangle]
pub extern "C" fn dsp_get_output_peak() -> f32 {
    unsafe { (*core::ptr::addr_of!(ENGINE)).as_ref().map_or(0.0, |e| e.output_peak) }
}
#[no_mangle]
pub extern "C" fn dsp_get_input_rms() -> f32 {
    unsafe { (*core::ptr::addr_of!(ENGINE)).as_ref().map_or(0.0, |e| e.input_rms) }
}
#[no_mangle]
pub extern "C" fn dsp_get_output_rms() -> f32 {
    unsafe { (*core::ptr::addr_of!(ENGINE)).as_ref().map_or(0.0, |e| e.output_rms) }
}
#[no_mangle]
pub extern "C" fn dsp_get_clipped() -> i32 {
    unsafe { (*core::ptr::addr_of!(ENGINE)).as_ref().map_or(0, |e| if e.clipped { 1 } else { 0 }) }
}
#[no_mangle]
pub extern "C" fn dsp_get_gate_open() -> i32 {
    unsafe { (*core::ptr::addr_of!(ENGINE)).as_ref().map_or(1, |e| if e.gate_open { 1 } else { 0 }) }
}

#[no_mangle]
pub extern "C" fn dsp_clear_notches() {
    unsafe { with_engine(|e| e.clear_notches()); }
}
#[no_mangle]
pub extern "C" fn dsp_get_notch_count() -> u32 {
    unsafe { read_engine(0, |e| e.notch_count()) }
}
#[no_mangle]
pub extern "C" fn dsp_get_notch_freq(idx: u32) -> f32 {
    unsafe { read_engine(0.0, |e| e.notch_freq(idx)) }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use core::f32::consts::PI;

    fn all_effects_on(engine: &mut DspEngine) {
        for id in 0..NUM_EFFECTS as u8 {
            engine.set_effect_bypass(id, false);
        }
    }

    #[test]
    fn limiter_caps_hot_signal_below_ceiling() {
        let mut engine = DspEngine::new(48_000.0);
        engine.set_gate_enabled(false);
        engine.set_input_trim_db(18.0);
        let mut input = [0.0_f32; 128];
        let mut output = [0.0_f32; 128];

        for b in 0..20 {
            for i in 0..128 {
                let t = ((b * 128 + i) as f32) / 48_000.0;
                input[i] = 0.8 * (2.0 * PI * 116.54 * t).sin();
            }
            engine.process_block(&input, &mut output);
            for &s in &output {
                assert!(s.is_finite());
                assert!(s.abs() <= 0.95, "Exceeded safety limiter ceiling: {}", s);
            }
        }
    }

    #[test]
    fn panic_mute_outputs_silence() {
        let mut engine = DspEngine::new(48_000.0);
        engine.set_panic_mute(true);
        let input = [0.5_f32; 128];
        let mut output = [1.0_f32; 128];
        engine.process_block(&input, &mut output);
        assert!(output.iter().all(|&s| s == 0.0));
    }

    #[test]
    fn nan_input_is_sanitized() {
        let mut engine = DspEngine::new(48_000.0);
        let input = [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 0.25];
        let mut output = [0.0_f32; 4];
        engine.process_block(&input, &mut output);
        assert!(output.iter().all(|s| s.is_finite()));
    }

    #[test]
    fn full_chain_with_every_effect_on_is_finite_and_bounded() {
        for &sr in &[44_100.0_f32, 48_000.0, 96_000.0] {
            let mut engine = DspEngine::new(sr);
            engine.set_gate_enabled(false);
            all_effects_on(&mut engine);
            let mut input = [0.0_f32; 128];
            let mut output = [0.0_f32; 128];
            for b in 0..120 {
                for i in 0..128 {
                    let t = (b * 128 + i) as f32 / sr;
                    input[i] = 0.3 * (2.0 * PI * 116.54 * t).sin();
                }
                engine.process_block(&input, &mut output);
                assert!(output.iter().all(|s| s.is_finite() && s.abs() <= 0.95), "sr {sr} block {b}");
            }
        }
    }

    #[test]
    fn chain_reordering_validates_unique_slots() {
        let n = NUM_EFFECTS as u8;
        let mut engine = DspEngine::new(48_000.0);
        let reversed: Vec<u8> = (0..n).rev().collect();
        assert!(engine.set_chain_order_slice(&reversed));
        // A rejected order must leave the previous one intact.
        let mut duplicate: Vec<u8> = (0..n).collect();
        duplicate[0] = 1;
        assert!(!engine.set_chain_order_slice(&duplicate));
        assert!(!engine.set_chain_order_slice(&[0, 1, 2]));
        let mut out_of_range: Vec<u8> = (0..n).collect();
        out_of_range[n as usize - 1] = 99;
        assert!(!engine.set_chain_order_slice(&out_of_range));
        assert_eq!(engine.chain_order[0] as u8, n - 1);
        assert!(engine.swap_chain_slots(0, 1));
        assert!(!engine.swap_chain_slots(0, NUM_EFFECTS));
        assert_eq!(engine.chain_order[0] as u8, n - 2);
    }

    #[test]
    fn registry_ids_are_dense_and_round_trip() {
        for (i, spec) in EFFECT_SPECS.iter().enumerate() {
            assert_eq!(spec.id as usize, i, "ids must be dense and in registration order");
            assert_eq!(EffectId::from_u8(i as u8), Some(spec.id));
        }
        assert!(EffectId::from_u8(NUM_EFFECTS as u8).is_none());
    }

    #[test]
    fn generic_param_entry_point_reaches_effects_and_engine() {
        let mut engine = DspEngine::new(48_000.0);
        engine.set_param(EffectId::Delay as u8, 1, 0.5);
        engine.set_param(ENGINE_EFFECT_ID, engine_param::BYPASS, 1.0);
        assert!(engine.bypass_all);
        engine.set_param(ENGINE_EFFECT_ID, engine_param::BYPASS, 0.0);
        assert!(!engine.bypass_all);
        // Garbage must be ignored, not panic.
        engine.set_param(200, 3, 1.0);
        engine.set_param(EffectId::Delay as u8, 250, 1.0);
        engine.set_param(EffectId::Delay as u8, 1, f32::NAN);
    }

    #[test]
    fn idle_effects_are_skipped_and_dry_signal_passes_unchanged() {
        let mut engine = DspEngine::new(48_000.0);
        engine.set_gate_enabled(false);
        engine.set_hpf_hz(20.0);
        let input: Vec<f32> = (0..2048).map(|n| 0.4 * (n as f32 * 0.07).sin()).collect();
        let mut out = vec![0.0_f32; 2048];
        engine.process_block(&input, &mut out);
        let lat = engine.latency_samples();
        // Everything bypassed: only HPF + limiter latency remain (no clipping at 0.4).
        let e_in: f32 = input[1000..1500].iter().map(|v| v * v).sum();
        let e_out: f32 = out[1000 + lat..1500 + lat].iter().map(|v| v * v).sum();
        assert!((e_out / e_in - 1.0).abs() < 0.2, "{e_in} vs {e_out}");
    }

    #[test]
    fn block_size_does_not_change_the_result() {
        let sr = 48_000.0;
        let input: Vec<f32> = (0..4096).map(|n| 0.3 * (n as f32 * 2.0 * PI * 233.0 / sr).sin()).collect();
        let run = |block: usize| {
            let mut e = DspEngine::new(sr);
            e.set_gate_enabled(false);
            all_effects_on(&mut e);
            let mut out = vec![0.0_f32; input.len()];
            for (i, o) in input.chunks(block).zip(out.chunks_mut(block)) {
                e.process_block(i, o);
            }
            out
        };
        let a = run(128);
        let b = run(512);
        // Control-rate updates are block-independent, so results should match closely.
        let max_diff = a.iter().zip(b.iter()).map(|(x, y)| (x - y).abs()).fold(0.0_f32, f32::max);
        assert!(max_diff < 5e-3, "block-size dependence: {max_diff}");
    }

    #[test]
    fn buffered_effects_preserve_trails_on_bypass_and_clear_on_reset() {
        let buffered_ids = [
            EffectId::Reverb as u8,
            EffectId::Granular as u8,
            EffectId::Delay as u8,
            EffectId::TapeDelay as u8,
            EffectId::SpatialH9 as u8,
        ];
        for id in buffered_ids {
            let mut engine = DspEngine::new(48_000.0);
            engine.set_gate_enabled(false);
            engine.set_hpf_hz(120.0);
            engine.set_effect_bypass(id, false);
            engine.delay.set_time_ms(80.0);
            engine.delay.set_feedback(0.75);
            engine.tape_delay.set_time_ms(80.0);
            engine.tape_delay.set_repeats(0.75);

            // Feed 0.4s of tone to populate buffers
            let mut input = [0.0_f32; 128];
            let mut output = [0.0_f32; 128];
            for b in 0..150 {
                for i in 0..128 {
                    let t = (b * 128 + i) as f32 / 48_000.0;
                    input[i] = 0.4 * (2.0 * PI * 220.0 * t).sin();
                }
                engine.process_block(&input, &mut output);
            }

            // Bypass effect while feeding silence: trails must continue
            engine.set_effect_bypass(id, true);
            let silence = [0.0_f32; 128];
            let mut max_tail = 0.0_f32;
            for _ in 0..40 {
                engine.process_block(&silence, &mut output);
                for &s in &output {
                    max_tail = max_tail.max(s.abs());
                }
            }
            assert!(max_tail > 1e-4, "Effect {} did not preserve trails when bypassed", id);

            // Clear effect buffer: after flushing the limiter look-ahead, output must be silence
            engine.clear_effect(id);
            engine.process_block(&silence, &mut output);
            engine.process_block(&silence, &mut output);
            let after_clear = output.iter().fold(0.0_f32, |acc, &s| acc.max(s.abs()));
            assert!(after_clear < 1e-6, "Effect {} did not clear buffer: {}", id, after_clear);
        }
    }
}
