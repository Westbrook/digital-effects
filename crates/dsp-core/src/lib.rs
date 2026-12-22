//! `dsp-core`: Real-time safe Rust DSP engine for live trombone effects.
//! Designed to run identically inside a WebAssembly `AudioWorklet` and native `CoreAudio`/`cpal`.

pub mod conditioning;
pub mod effects;

use conditioning::{db_to_linear, flush_denormal, HighPassFilter, NoiseGate, SafetyLimiter};
use effects::{
    granular::GranularDelay, pitch_octave::PitchOctave, reverb::Reverb, ring_mod::RingMod, EffectId,
};

pub const MAX_BLOCK_SIZE: usize = 1024;
pub const NUM_EFFECTS: usize = 4;

/// Phase 2 V1 complete DSP engine:
/// Input Conditioning -> Reorderable 4-Slot Chain (Pitch/Octave, Ring Mod, Granular, Reverb) -> Safety Limiter.
pub struct DspEngine {
    sample_rate: f32,
    input_trim: f32,
    target_input_trim: f32,
    output_gain: f32,
    target_output_gain: f32,
    hpf: HighPassFilter,
    gate: NoiseGate,
    gate_enabled: bool,
    limiter: SafetyLimiter,
    bypass_all: bool,
    panic_mute: bool,

    // Reorderable 4-slot effect chain
    pub chain_order: [EffectId; NUM_EFFECTS],
    pub pitch_octave: PitchOctave,
    pub ring_mod: RingMod,
    pub reverb: Reverb,
    pub granular: GranularDelay,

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
        Self {
            sample_rate: sr,
            input_trim: 1.0,
            target_input_trim: 1.0,
            output_gain: 1.0,
            target_output_gain: 1.0,
            hpf: HighPassFilter::new(sr, 50.0),
            gate: NoiseGate::new(sr),
            gate_enabled: true,
            limiter: SafetyLimiter::new(sr),
            bypass_all: false,
            panic_mute: false,
            chain_order: [
                EffectId::PitchOctave,
                EffectId::RingMod,
                EffectId::Granular,
                EffectId::Reverb,
            ],
            pitch_octave: PitchOctave::new(sr),
            ring_mod: RingMod::new(sr),
            reverb: Reverb::new(sr),
            granular: GranularDelay::new(sr),
            input_peak: 0.0,
            output_peak: 0.0,
            input_rms: 0.0,
            output_rms: 0.0,
            clipped: false,
            gate_open: false,
        }
    }

    pub fn set_input_trim_db(&mut self, db: f32) {
        self.target_input_trim = db_to_linear(db.clamp(-24.0, 24.0));
    }

    pub fn set_output_gain_db(&mut self, db: f32) {
        self.target_output_gain = db_to_linear(db.clamp(-60.0, 12.0));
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

    pub fn set_bypass(&mut self, bypass: bool) {
        self.bypass_all = bypass;
    }

    pub fn set_panic_mute(&mut self, mute: bool) {
        self.panic_mute = mute;
        if mute {
            self.panic_kill_wet();
        }
    }

    /// Instantly clears all wet/feedback/granular/reverb buffers without cutting dry audio or crashing.
    pub fn panic_kill_wet(&mut self) {
        self.pitch_octave.reset();
        self.ring_mod.reset();
        self.granular.reset();
        self.reverb.reset();
    }

    /// Sets the 4-slot effect execution order if valid (contains each EffectId once).
    pub fn set_chain_order(&mut self, s0: u8, s1: u8, s2: u8, s3: u8) -> bool {
        if let (Some(e0), Some(e1), Some(e2), Some(e3)) = (
            EffectId::from_u8(s0),
            EffectId::from_u8(s1),
            EffectId::from_u8(s2),
            EffectId::from_u8(s3),
        ) {
            let arr = [e0, e1, e2, e3];
            for i in 0..NUM_EFFECTS {
                for j in (i + 1)..NUM_EFFECTS {
                    if arr[i] == arr[j] {
                        return false;
                    }
                }
            }
            self.chain_order = arr;
            return true;
        }
        false
    }

    pub fn set_effect_bypass(&mut self, effect_id: u8, bypassed: bool) {
        match EffectId::from_u8(effect_id) {
            Some(EffectId::PitchOctave) => self.pitch_octave.bypassed = bypassed,
            Some(EffectId::RingMod) => self.ring_mod.bypassed = bypassed,
            Some(EffectId::Reverb) => self.reverb.bypassed = bypassed,
            Some(EffectId::Granular) => self.granular.bypassed = bypassed,
            None => {}
        }
    }

    pub fn reset(&mut self) {
        self.hpf.reset();
        self.gate.reset();
        self.limiter.reset();
        self.panic_kill_wet();
        self.input_peak = 0.0;
        self.output_peak = 0.0;
        self.input_rms = 0.0;
        self.output_rms = 0.0;
        self.clipped = false;
    }

    /// Process a single mono audio block from `input` into `output`.
    /// Zero heap allocations, zero locks.
    pub fn process_block(&mut self, input: &[f32], output: &mut [f32]) {
        let len = input.len().min(output.len());
        if len == 0 {
            return;
        }

        let mut in_peak: f32 = 0.0;
        let mut out_peak: f32 = 0.0;
        let mut in_sq_sum: f32 = 0.0;
        let mut out_sq_sum: f32 = 0.0;
        let mut any_clip = false;

        let smooth = 0.005;

        for i in 0..len {
            let raw = if input[i].is_finite() { input[i] } else { 0.0 };
            self.input_trim =
                flush_denormal(self.input_trim + (self.target_input_trim - self.input_trim) * smooth);
            self.output_gain =
                flush_denormal(self.output_gain + (self.target_output_gain - self.output_gain) * smooth);

            let trimmed = raw * self.input_trim;
            let abs_in = trimmed.abs();
            if abs_in > in_peak {
                in_peak = abs_in;
            }
            if abs_in >= 0.99 {
                any_clip = true;
            }
            in_sq_sum += trimmed * trimmed;

            let processed = if self.panic_mute {
                0.0
            } else if self.bypass_all {
                self.limiter.process(trimmed * self.output_gain)
            } else {
                let hp = self.hpf.process(trimmed);
                let mut sig = if self.gate_enabled {
                    self.gate.process(hp)
                } else {
                    hp
                };

                for slot in 0..NUM_EFFECTS {
                    sig = match self.chain_order[slot] {
                        EffectId::PitchOctave => self.pitch_octave.process(sig),
                        EffectId::RingMod => self.ring_mod.process(sig),
                        EffectId::Granular => self.granular.process(sig),
                        EffectId::Reverb => self.reverb.process(sig),
                    };
                }

                self.limiter.process(sig * self.output_gain)
            };

            output[i] = processed;
            let abs_out = processed.abs();
            if abs_out > out_peak {
                out_peak = abs_out;
            }
            out_sq_sum += processed * processed;
        }

        let inv_n = 1.0 / (len as f32);
        self.input_peak = in_peak;
        self.output_peak = out_peak;
        self.input_rms = (in_sq_sum * inv_n).sqrt();
        self.output_rms = (out_sq_sum * inv_n).sqrt();
        self.clipped = any_clip;
        self.gate_open = if self.gate_enabled {
            self.gate.is_open
        } else {
            true
        };
    }

    pub fn sample_rate(&self) -> f32 {
        self.sample_rate
    }
}

// ============================================================================
// WebAssembly C-ABI Exports (Single-threaded AudioWorkletGlobalScope)
// ============================================================================

static mut ENGINE: Option<DspEngine> = None;
static mut INPUT_BUF: [f32; MAX_BLOCK_SIZE] = [0.0; MAX_BLOCK_SIZE];
static mut OUTPUT_BUF: [f32; MAX_BLOCK_SIZE] = [0.0; MAX_BLOCK_SIZE];

#[inline(always)]
unsafe fn with_engine(f: impl FnOnce(&mut DspEngine)) {
    if let Some(e) = (*core::ptr::addr_of_mut!(ENGINE)).as_mut() {
        f(e);
    }
}

#[no_mangle]
pub extern "C" fn dsp_init(sample_rate: f32) {
    unsafe {
        ENGINE = Some(DspEngine::new(sample_rate));
    }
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
            let input_slice =
                core::slice::from_raw_parts(core::ptr::addr_of!(INPUT_BUF) as *const f32, n);
            let output_slice =
                core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(OUTPUT_BUF) as *mut f32, n);
            e.process_block(input_slice, output_slice);
        });
    }
}

// Conditioning & Global Controls
#[no_mangle]
pub extern "C" fn dsp_set_input_trim_db(db: f32) {
    unsafe { with_engine(|e| e.set_input_trim_db(db)); }
}

#[no_mangle]
pub extern "C" fn dsp_set_output_gain_db(db: f32) {
    unsafe { with_engine(|e| e.set_output_gain_db(db)); }
}

#[no_mangle]
pub extern "C" fn dsp_set_hpf_hz(hz: f32) {
    unsafe { with_engine(|e| e.set_hpf_hz(hz)); }
}

#[no_mangle]
pub extern "C" fn dsp_set_gate_threshold_db(db: f32) {
    unsafe { with_engine(|e| e.set_gate_threshold_db(db)); }
}

#[no_mangle]
pub extern "C" fn dsp_set_gate_enabled(enabled: i32) {
    unsafe { with_engine(|e| e.set_gate_enabled(enabled != 0)); }
}

#[no_mangle]
pub extern "C" fn dsp_set_bypass(bypass: i32) {
    unsafe { with_engine(|e| e.set_bypass(bypass != 0)); }
}

#[no_mangle]
pub extern "C" fn dsp_set_panic_mute(mute: i32) {
    unsafe { with_engine(|e| e.set_panic_mute(mute != 0)); }
}

#[no_mangle]
pub extern "C" fn dsp_panic_kill_wet() {
    unsafe { with_engine(|e| e.panic_kill_wet()); }
}

#[no_mangle]
pub extern "C" fn dsp_set_chain_order(s0: u8, s1: u8, s2: u8, s3: u8) {
    unsafe { with_engine(|e| { e.set_chain_order(s0, s1, s2, s3); }); }
}

#[no_mangle]
pub extern "C" fn dsp_set_effect_bypass(effect_id: u8, bypassed: i32) {
    unsafe { with_engine(|e| e.set_effect_bypass(effect_id, bypassed != 0)); }
}

// Pitch/Octave Params
#[no_mangle]
pub extern "C" fn dsp_pitch_set_semitones(semitones: f32) {
    unsafe { with_engine(|e| e.pitch_octave.set_semitones(semitones)); }
}

#[no_mangle]
pub extern "C" fn dsp_pitch_set_blend(blend: f32) {
    unsafe { with_engine(|e| e.pitch_octave.set_blend(blend)); }
}

#[no_mangle]
pub extern "C" fn dsp_pitch_set_tone_hz(hz: f32) {
    unsafe { with_engine(|e| e.pitch_octave.set_tone_hz(hz)); }
}

// Ring Mod Params
#[no_mangle]
pub extern "C" fn dsp_ring_set_freq_hz(hz: f32) {
    unsafe { with_engine(|e| e.ring_mod.set_freq_hz(hz)); }
}

#[no_mangle]
pub extern "C" fn dsp_ring_set_waveform(waveform: u8) {
    unsafe { with_engine(|e| e.ring_mod.set_waveform(waveform)); }
}

#[no_mangle]
pub extern "C" fn dsp_ring_set_env_mod(amount: f32) {
    unsafe { with_engine(|e| e.ring_mod.set_env_mod(amount)); }
}

#[no_mangle]
pub extern "C" fn dsp_ring_set_blend(blend: f32) {
    unsafe { with_engine(|e| e.ring_mod.set_blend(blend)); }
}

// Reverb Params
#[no_mangle]
pub extern "C" fn dsp_reverb_set_decay(decay: f32) {
    unsafe { with_engine(|e| e.reverb.set_decay(decay)); }
}

#[no_mangle]
pub extern "C" fn dsp_reverb_set_damping(damping: f32) {
    unsafe { with_engine(|e| e.reverb.set_damping(damping)); }
}

#[no_mangle]
pub extern "C" fn dsp_reverb_set_pre_delay_ms(ms: f32) {
    unsafe { with_engine(|e| e.reverb.set_pre_delay_ms(ms)); }
}

#[no_mangle]
pub extern "C" fn dsp_reverb_set_mod_depth(depth: f32) {
    unsafe { with_engine(|e| e.reverb.set_mod_depth(depth)); }
}

#[no_mangle]
pub extern "C" fn dsp_reverb_set_blend(blend: f32) {
    unsafe { with_engine(|e| e.reverb.set_blend(blend)); }
}

#[no_mangle]
pub extern "C" fn dsp_reverb_set_trails(trails: i32) {
    unsafe { with_engine(|e| e.reverb.trails = trails != 0); }
}

// Granular Freeze/Delay Params
#[no_mangle]
pub extern "C" fn dsp_granular_set_mode(mode: u8) {
    unsafe { with_engine(|e| e.granular.set_mode(mode)); }
}

#[no_mangle]
pub extern "C" fn dsp_granular_set_blend(blend: f32) {
    unsafe { with_engine(|e| e.granular.set_blend(blend)); }
}

#[no_mangle]
pub extern "C" fn dsp_granular_set_feedback(fb: f32) {
    unsafe { with_engine(|e| e.granular.set_feedback(fb)); }
}

#[no_mangle]
pub extern "C" fn dsp_granular_set_delay_pitch(val: f32) {
    unsafe { with_engine(|e| e.granular.set_delay_pitch(val)); }
}

#[no_mangle]
pub extern "C" fn dsp_granular_set_param(val: f32) {
    unsafe { with_engine(|e| e.granular.set_param(val)); }
}

#[no_mangle]
pub extern "C" fn dsp_granular_set_chop(val: f32) {
    unsafe { with_engine(|e| e.granular.set_chop(val)); }
}

#[no_mangle]
pub extern "C" fn dsp_granular_set_freeze(freeze: i32) {
    unsafe { with_engine(|e| e.granular.set_freeze(freeze != 0)); }
}

#[no_mangle]
pub extern "C" fn dsp_granular_set_trails(trails: i32) {
    unsafe { with_engine(|e| e.granular.trails = trails != 0); }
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

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use core::f32::consts::PI;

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
    fn hpf_attenuates_sub_rumble_and_passes_trombone_fundamental() {
        let mut engine = DspEngine::new(48_000.0);
        engine.set_gate_enabled(false);
        engine.reverb.bypassed = true;
        engine.set_hpf_hz(60.0);

        let mut run_sine = |freq_hz: f32| -> f32 {
            engine.reset();
            let mut input = [0.0_f32; 128];
            let mut output = [0.0_f32; 128];
            for b in 0..40 {
                for i in 0..128 {
                    let t = (b * 128 + i) as f32 / 48_000.0;
                    input[i] = 0.25 * (2.0 * PI * freq_hz * t).sin();
                }
                engine.process_block(&input, &mut output);
            }
            (output.iter().map(|s| s * s).sum::<f32>() / 128.0).sqrt()
        };

        let rms_15hz = run_sine(15.0);
        let rms_116hz = run_sine(116.54);
        assert!(rms_15hz < rms_116hz * 0.2, "15Hz={}, 116Hz={}", rms_15hz, rms_116hz);
    }

    #[test]
    fn pitch_ring_and_reverb_produce_clean_finite_output() {
        let mut engine = DspEngine::new(48_000.0);
        engine.set_gate_enabled(false);
        engine.pitch_octave.bypassed = false;
        engine.pitch_octave.set_semitones(-12.0);
        engine.pitch_octave.set_blend(0.5);
        engine.ring_mod.bypassed = false;
        engine.ring_mod.set_freq_hz(140.0);
        engine.ring_mod.set_blend(0.4);
        engine.reverb.bypassed = false;
        engine.reverb.set_decay(0.8);
        engine.reverb.set_blend(0.4);

        let mut input = [0.0_f32; 128];
        let mut output = [0.0_f32; 128];
        for b in 0..50 {
            for i in 0..128 {
                let t = (b * 128 + i) as f32 / 48_000.0;
                input[i] = 0.3 * (2.0 * PI * 116.54 * t).sin();
            }
            engine.process_block(&input, &mut output);
            assert!(output.iter().all(|s| s.is_finite()));
        }

        engine.hpf.reset();
        engine.panic_kill_wet();
        let silence = [0.0_f32; 128];
        engine.process_block(&silence, &mut output);
        let tail_energy: f32 = output.iter().map(|s| s.abs()).sum();
        assert!(tail_energy < 1.0e-5, "Reverb tail not cleared: {}", tail_energy);
    }

    #[test]
    fn granular_all_modes_and_freeze_are_stable() {
        let mut engine = DspEngine::new(48_000.0);
        engine.set_gate_enabled(false);
        engine.reverb.bypassed = true;
        engine.granular.bypassed = false;
        engine.granular.set_blend(1.0);
        engine.granular.set_feedback(0.65);
        engine.granular.set_delay_pitch(0.02);

        let mut input = [0.0_f32; 128];
        let mut output = [0.0_f32; 128];

        for mode in 0..8 {
            engine.granular.set_mode(mode);
            engine.granular.set_freeze(false);
            for b in 0..40 {
                for i in 0..128 {
                    let t = (b * 128 + i) as f32 / 48_000.0;
                    input[i] = 0.35 * (2.0 * PI * 146.83 * t).sin();
                }
                engine.process_block(&input, &mut output);
                assert!(output.iter().all(|s| s.is_finite()));
            }
            // Test freeze sustains finite audio when input drops to zero
            engine.granular.set_freeze(true);
            let silence = [0.0_f32; 128];
            let mut frozen_energy = 0.0_f32;
            for _ in 0..10 {
                engine.process_block(&silence, &mut output);
                assert!(output.iter().all(|s| s.is_finite()));
                frozen_energy += output.iter().map(|s| s.abs()).sum::<f32>();
            }
            assert!(frozen_energy > 0.01, "Mode {} freeze produced silence", mode);
        }
    }

    #[test]
    fn chain_reordering_validates_unique_slots() {
        let mut engine = DspEngine::new(48_000.0);
        assert!(engine.set_chain_order(2, 3, 0, 1));
        assert_eq!(
            engine.chain_order,
            [
                EffectId::Reverb,
                EffectId::Granular,
                EffectId::PitchOctave,
                EffectId::RingMod
            ]
        );
        assert!(!engine.set_chain_order(1, 1, 2, 3));
    }
}
