//! `dsp-core`: Real-time safe Rust DSP engine for live trombone effects.
//! Designed to run identically inside a WebAssembly `AudioWorklet` and native `CoreAudio`/`cpal`.

pub mod conditioning;
pub mod effects;

use conditioning::{db_to_linear, flush_denormal, HighPassFilter, NoiseGate, SafetyLimiter};
use effects::{
    compressor::Compressor, delay::Delay, drive_synth::DriveSynth, granular::GranularDelay,
    looper::Looper, modulation::Modulation, parametric_eq::ParametricEq,
    pitch_octave::PitchOctave, reverb::Reverb, ring_mod::RingMod, spatial_h9::SpatialH9,
    tape_delay::TapeDelay, tone_eq::ToneEq, EffectId,
};

pub const MAX_BLOCK_SIZE: usize = 1024;
pub const NUM_EFFECTS: usize = 13;

/// Phase 6 complete ME-50 + Particle 1 + El Capistan + Eventide H9 + Looper + Parametric EQ DSP engine:
/// Input Conditioning -> Reorderable 13-Slot Chain -> Safety Limiter.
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

    // Reorderable 13-slot effect chain
    pub chain_order: [EffectId; NUM_EFFECTS],
    pub compressor: Compressor,
    pub tone_eq: ToneEq,
    pub parametric_eq: ParametricEq,
    pub pitch_octave: PitchOctave,
    pub drive_synth: DriveSynth,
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
                EffectId::Compressor,
                EffectId::ToneEq,
                EffectId::ParametricEq,
                EffectId::PitchOctave,
                EffectId::DriveSynth,
                EffectId::RingMod,
                EffectId::Modulation,
                EffectId::Delay,
                EffectId::TapeDelay,
                EffectId::Granular,
                EffectId::Reverb,
                EffectId::SpatialH9,
                EffectId::Looper,
            ],
            compressor: Compressor::new(sr),
            tone_eq: ToneEq::new(sr),
            parametric_eq: ParametricEq::new(sr),
            pitch_octave: PitchOctave::new(sr),
            drive_synth: DriveSynth::new(sr),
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

    /// Instantly clears all wet/feedback/delay/granular/reverb buffers without cutting dry audio.
    pub fn panic_kill_wet(&mut self) {
        self.compressor.reset();
        self.tone_eq.reset();
        self.parametric_eq.reset();
        self.pitch_octave.reset();
        self.drive_synth.reset();
        self.ring_mod.reset();
        self.modulation.reset();
        self.delay.reset();
        self.tape_delay.reset();
        self.granular.reset();
        self.reverb.reset();
        self.spatial_h9.reset();
    }

    pub fn swap_chain_slots(&mut self, a: usize, b: usize) -> bool {
        if a < NUM_EFFECTS && b < NUM_EFFECTS {
            self.chain_order.swap(a, b);
            true
        } else {
            false
        }
    }

    pub fn set_chain_order_slice(&mut self, order: &[u8]) -> bool {
        if order.len() != NUM_EFFECTS {
            return false;
        }
        let mut parsed = [EffectId::PitchOctave; NUM_EFFECTS];
        for (i, &v) in order.iter().enumerate() {
            match EffectId::from_u8(v) {
                Some(id) => parsed[i] = id,
                None => return false,
            }
        }
        for i in 0..NUM_EFFECTS {
            for j in (i + 1)..NUM_EFFECTS {
                if parsed[i] == parsed[j] {
                    return false;
                }
            }
        }
        self.chain_order = parsed;
        true
    }

    pub fn set_effect_bypass(&mut self, effect_id: u8, bypassed: bool) {
        match EffectId::from_u8(effect_id) {
            Some(EffectId::PitchOctave) => self.pitch_octave.bypassed = bypassed,
            Some(EffectId::RingMod) => self.ring_mod.bypassed = bypassed,
            Some(EffectId::Reverb) => self.reverb.bypassed = bypassed,
            Some(EffectId::Granular) => self.granular.bypassed = bypassed,
            Some(EffectId::Compressor) => self.compressor.bypassed = bypassed,
            Some(EffectId::ToneEq) => self.tone_eq.bypassed = bypassed,
            Some(EffectId::DriveSynth) => self.drive_synth.bypassed = bypassed,
            Some(EffectId::Modulation) => self.modulation.bypassed = bypassed,
            Some(EffectId::Delay) => self.delay.bypassed = bypassed,
            Some(EffectId::TapeDelay) => self.tape_delay.bypassed = bypassed,
            Some(EffectId::SpatialH9) => self.spatial_h9.bypassed = bypassed,
            Some(EffectId::Looper) => self.looper.bypassed = bypassed,
            Some(EffectId::ParametricEq) => self.parametric_eq.bypassed = bypassed,
            None => {}
        }
    }

    /// Clears any buffered audio/state for a single effect without affecting other effects.
    pub fn clear_effect(&mut self, effect_id: u8) {
        match EffectId::from_u8(effect_id) {
            Some(EffectId::PitchOctave) => self.pitch_octave.reset(),
            Some(EffectId::RingMod) => self.ring_mod.reset(),
            Some(EffectId::Reverb) => self.reverb.reset(),
            Some(EffectId::Granular) => self.granular.reset(),
            Some(EffectId::Compressor) => self.compressor.reset(),
            Some(EffectId::ToneEq) => self.tone_eq.reset(),
            Some(EffectId::DriveSynth) => self.drive_synth.reset(),
            Some(EffectId::Modulation) => self.modulation.reset(),
            Some(EffectId::Delay) => self.delay.reset(),
            Some(EffectId::TapeDelay) => self.tape_delay.reset(),
            Some(EffectId::SpatialH9) => self.spatial_h9.reset(),
            Some(EffectId::Looper) => self.looper.reset(),
            Some(EffectId::ParametricEq) => self.parametric_eq.reset(),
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
                        EffectId::Compressor => self.compressor.process(sig),
                        EffectId::ToneEq => self.tone_eq.process(sig),
                        EffectId::PitchOctave => self.pitch_octave.process(sig),
                        EffectId::DriveSynth => self.drive_synth.process(sig),
                        EffectId::RingMod => self.ring_mod.process(sig),
                        EffectId::Modulation => self.modulation.process(sig),
                        EffectId::Delay => self.delay.process(sig),
                        EffectId::TapeDelay => self.tape_delay.process(sig),
                        EffectId::Granular => self.granular.process(sig),
                        EffectId::Reverb => self.reverb.process(sig),
                        EffectId::SpatialH9 => self.spatial_h9.process(sig),
                        EffectId::Looper => self.looper.process(sig),
                        EffectId::ParametricEq => self.parametric_eq.process(sig),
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
pub extern "C" fn dsp_swap_chain_slots(a: u8, b: u8) {
    unsafe { with_engine(|e| { e.swap_chain_slots(a as usize, b as usize); }); }
}

#[no_mangle]
pub extern "C" fn dsp_set_chain_order_13(
    s0: u8, s1: u8, s2: u8, s3: u8, s4: u8, s5: u8, s6: u8,
    s7: u8, s8: u8, s9: u8, s10: u8, s11: u8, s12: u8,
) {
    unsafe {
        with_engine(|e| {
            e.set_chain_order_slice(&[s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12]);
        });
    }
}

#[no_mangle]
pub extern "C" fn dsp_set_effect_bypass(effect_id: u8, bypassed: i32) {
    unsafe { with_engine(|e| e.set_effect_bypass(effect_id, bypassed != 0)); }
}

#[no_mangle]
pub extern "C" fn dsp_clear_effect(effect_id: u8) {
    unsafe { with_engine(|e| e.clear_effect(effect_id)); }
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

// Compressor Params
#[no_mangle]
pub extern "C" fn dsp_comp_set_sustain(sustain: f32) {
    unsafe { with_engine(|e| e.compressor.set_sustain(sustain)); }
}
#[no_mangle]
pub extern "C" fn dsp_comp_set_attack_ms(ms: f32) {
    unsafe { with_engine(|e| e.compressor.set_attack_ms(ms)); }
}
#[no_mangle]
pub extern "C" fn dsp_comp_set_level_db(db: f32) {
    unsafe { with_engine(|e| e.compressor.set_level_db(db)); }
}
#[no_mangle]
pub extern "C" fn dsp_comp_set_blend(blend: f32) {
    unsafe { with_engine(|e| e.compressor.set_blend(blend)); }
}

// Tone EQ Params
#[no_mangle]
pub extern "C" fn dsp_eq_set_low_db(db: f32) {
    unsafe { with_engine(|e| e.tone_eq.set_low_db(db)); }
}
#[no_mangle]
pub extern "C" fn dsp_eq_set_mid_db(db: f32) {
    unsafe { with_engine(|e| e.tone_eq.set_mid_db(db)); }
}
#[no_mangle]
pub extern "C" fn dsp_eq_set_high_db(db: f32) {
    unsafe { with_engine(|e| e.tone_eq.set_high_db(db)); }
}
#[no_mangle]
pub extern "C" fn dsp_eq_set_voicing(voicing: u8) {
    unsafe { with_engine(|e| e.tone_eq.set_voicing(voicing)); }
}

// Drive / Synth Params
#[no_mangle]
pub extern "C" fn dsp_drive_set_mode(mode: u8) {
    unsafe { with_engine(|e| e.drive_synth.set_mode(mode)); }
}
#[no_mangle]
pub extern "C" fn dsp_drive_set_drive(drive: f32) {
    unsafe { with_engine(|e| e.drive_synth.set_drive(drive)); }
}
#[no_mangle]
pub extern "C" fn dsp_drive_set_tone_hz(hz: f32) {
    unsafe { with_engine(|e| e.drive_synth.set_tone_hz(hz)); }
}
#[no_mangle]
pub extern "C" fn dsp_drive_set_blend(blend: f32) {
    unsafe { with_engine(|e| e.drive_synth.set_blend(blend)); }
}

// Modulation Params
#[no_mangle]
pub extern "C" fn dsp_mod_set_mode(mode: u8) {
    unsafe { with_engine(|e| e.modulation.set_mode(mode)); }
}
#[no_mangle]
pub extern "C" fn dsp_mod_set_rate_hz(hz: f32) {
    unsafe { with_engine(|e| e.modulation.set_rate_hz(hz)); }
}
#[no_mangle]
pub extern "C" fn dsp_mod_set_depth(depth: f32) {
    unsafe { with_engine(|e| e.modulation.set_depth(depth)); }
}
#[no_mangle]
pub extern "C" fn dsp_mod_set_feedback(fb: f32) {
    unsafe { with_engine(|e| e.modulation.set_feedback(fb)); }
}
#[no_mangle]
pub extern "C" fn dsp_mod_set_blend(blend: f32) {
    unsafe { with_engine(|e| e.modulation.set_blend(blend)); }
}

// Delay Params
#[no_mangle]
pub extern "C" fn dsp_delay_set_time_ms(ms: f32) {
    unsafe { with_engine(|e| e.delay.set_time_ms(ms)); }
}
#[no_mangle]
pub extern "C" fn dsp_delay_set_feedback(fb: f32) {
    unsafe { with_engine(|e| e.delay.set_feedback(fb)); }
}
#[no_mangle]
pub extern "C" fn dsp_delay_set_tone_hz(hz: f32) {
    unsafe { with_engine(|e| e.delay.set_tone_hz(hz)); }
}
#[no_mangle]
pub extern "C" fn dsp_delay_set_blend(blend: f32) {
    unsafe { with_engine(|e| e.delay.set_blend(blend)); }
}
#[no_mangle]
pub extern "C" fn dsp_delay_set_trails(trails: i32) {
    unsafe { with_engine(|e| e.delay.trails = trails != 0); }
}

// Tape Delay Params
#[no_mangle]
pub extern "C" fn dsp_tape_set_head_mode(mode: u8) {
    unsafe { with_engine(|e| e.tape_delay.set_head_mode(mode)); }
}
#[no_mangle]
pub extern "C" fn dsp_tape_set_time_ms(ms: f32) {
    unsafe { with_engine(|e| e.tape_delay.set_time_ms(ms)); }
}
#[no_mangle]
pub extern "C" fn dsp_tape_set_repeats(repeats: f32) {
    unsafe { with_engine(|e| e.tape_delay.set_repeats(repeats)); }
}
#[no_mangle]
pub extern "C" fn dsp_tape_set_wow_flutter(amount: f32) {
    unsafe { with_engine(|e| e.tape_delay.set_wow_flutter(amount)); }
}
#[no_mangle]
pub extern "C" fn dsp_tape_set_tape_age(age: f32) {
    unsafe { with_engine(|e| e.tape_delay.set_tape_age(age)); }
}
#[no_mangle]
pub extern "C" fn dsp_tape_set_blend(blend: f32) {
    unsafe { with_engine(|e| e.tape_delay.set_blend(blend)); }
}
#[no_mangle]
pub extern "C" fn dsp_tape_set_trails(trails: i32) {
    unsafe { with_engine(|e| e.tape_delay.trails = trails != 0); }
}

// Spatial H9 Params
#[no_mangle]
pub extern "C" fn dsp_h9_set_mode(mode: u8) {
    unsafe { with_engine(|e| e.spatial_h9.set_mode(mode)); }
}
#[no_mangle]
pub extern "C" fn dsp_h9_set_size(size: f32) {
    unsafe { with_engine(|e| e.spatial_h9.set_size(size)); }
}
#[no_mangle]
pub extern "C" fn dsp_h9_set_decay(decay: f32) {
    unsafe { with_engine(|e| e.spatial_h9.set_decay(decay)); }
}
#[no_mangle]
pub extern "C" fn dsp_h9_set_pitch_amount(amount: f32) {
    unsafe { with_engine(|e| e.spatial_h9.set_pitch_amount(amount)); }
}
#[no_mangle]
pub extern "C" fn dsp_h9_set_mod_depth(depth: f32) {
    unsafe { with_engine(|e| e.spatial_h9.set_mod_depth(depth)); }
}
#[no_mangle]
pub extern "C" fn dsp_h9_set_tone_hz(hz: f32) {
    unsafe { with_engine(|e| e.spatial_h9.set_tone_hz(hz)); }
}
#[no_mangle]
pub extern "C" fn dsp_h9_set_blend(blend: f32) {
    unsafe { with_engine(|e| e.spatial_h9.set_blend(blend)); }
}
#[no_mangle]
pub extern "C" fn dsp_h9_set_trails(trails: i32) {
    unsafe { with_engine(|e| e.spatial_h9.trails = trails != 0); }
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

// Deep Parametric EQ Params
#[no_mangle]
pub extern "C" fn dsp_peq_set_band_freq(band: u8, hz: f32) {
    unsafe { with_engine(|e| e.parametric_eq.set_band_freq(band as usize, hz)); }
}
#[no_mangle]
pub extern "C" fn dsp_peq_set_band_gain(band: u8, db: f32) {
    unsafe { with_engine(|e| e.parametric_eq.set_band_gain(band as usize, db)); }
}
#[no_mangle]
pub extern "C" fn dsp_peq_set_band_q(band: u8, q: f32) {
    unsafe { with_engine(|e| e.parametric_eq.set_band_q(band as usize, q)); }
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
    fn full_thirteen_effect_chain_is_finite_and_stable() {
        let mut engine = DspEngine::new(48_000.0);
        engine.set_gate_enabled(false);
        for id in 0..13 {
            engine.set_effect_bypass(id, false);
        }
        let mut input = [0.0_f32; 128];
        let mut output = [0.0_f32; 128];
        for b in 0..60 {
            for i in 0..128 {
                let t = (b * 128 + i) as f32 / 48_000.0;
                input[i] = 0.3 * (2.0 * PI * 116.54 * t).sin();
            }
            engine.process_block(&input, &mut output);
            assert!(output.iter().all(|s| s.is_finite() && s.abs() <= 0.95));
        }
    }

    #[test]
    fn chain_reordering_validates_unique_slots() {
        let mut engine = DspEngine::new(48_000.0);
        assert!(engine.set_chain_order_slice(&[12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]));
        assert!(!engine.set_chain_order_slice(&[0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]));
        assert!(engine.swap_chain_slots(0, 1));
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
            for other in 0..13 {
                engine.set_effect_bypass(other, true);
            }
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

            // Clear effect buffer: after flushing safety limiter lookahead (~2ms), output must be silence
            engine.clear_effect(id);
            engine.process_block(&silence, &mut output);
            engine.process_block(&silence, &mut output);
            let after_clear = output.iter().fold(0.0_f32, |acc, &s| acc.max(s.abs()));
            assert!(after_clear < 1e-6, "Effect {} did not clear buffer: {}", id, after_clear);
        }
    }
}
