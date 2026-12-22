//! `dsp-core`: Real-time safe Rust DSP engine for live trombone effects.
//! Designed to run identically inside a WebAssembly `AudioWorklet` and native `CoreAudio`/`cpal`.

pub mod conditioning;

use conditioning::{db_to_linear, flush_denormal, HighPassFilter, NoiseGate, SafetyLimiter};

pub const MAX_BLOCK_SIZE: usize = 1024;
const MAX_PROBE_DELAY_SAMPLES: usize = 48_000; // 1s @ 48 kHz

/// Phase 0 diagnostic engine: Input Conditioning + optional clean slapback probe + Output Safety Limiter.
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
    bypass: bool,
    panic_mute: bool,

    // Simple Phase 0 probe delay (verifies wet/dry buffer processing & audible latency)
    probe_delay_enabled: bool,
    probe_delay_buf: [f32; MAX_PROBE_DELAY_SAMPLES],
    probe_delay_write_idx: usize,
    probe_delay_samples: usize,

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
        let delay_samples = ((0.220 * sr) as usize).min(MAX_PROBE_DELAY_SAMPLES - 1);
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
            bypass: false,
            panic_mute: false,
            probe_delay_enabled: false,
            probe_delay_buf: [0.0; MAX_PROBE_DELAY_SAMPLES],
            probe_delay_write_idx: 0,
            probe_delay_samples: delay_samples,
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
        self.bypass = bypass;
    }

    pub fn set_panic_mute(&mut self, mute: bool) {
        self.panic_mute = mute;
        if mute {
            self.probe_delay_buf.fill(0.0);
        }
    }

    pub fn set_probe_delay_enabled(&mut self, enabled: bool) {
        if !enabled && self.probe_delay_enabled {
            self.probe_delay_buf.fill(0.0);
        }
        self.probe_delay_enabled = enabled;
    }

    pub fn reset(&mut self) {
        self.hpf.reset();
        self.gate.reset();
        self.limiter.reset();
        self.probe_delay_buf.fill(0.0);
        self.input_peak = 0.0;
        self.output_peak = 0.0;
        self.input_rms = 0.0;
        self.output_rms = 0.0;
        self.clipped = false;
    }

    /// Process a single mono audio block in-place from `input` into `output`.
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

        // Smooth parameter ramps per sample
        let smooth = 0.005;

        for i in 0..len {
            let raw = if input[i].is_finite() { input[i] } else { 0.0 };
            self.input_trim = flush_denormal(self.input_trim + (self.target_input_trim - self.input_trim) * smooth);
            self.output_gain = flush_denormal(self.output_gain + (self.target_output_gain - self.output_gain) * smooth);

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
            } else if self.bypass {
                self.limiter.process(trimmed * self.output_gain)
            } else {
                let hp = self.hpf.process(trimmed);
                let gated = if self.gate_enabled {
                    self.gate.process(hp)
                } else {
                    hp
                };

                let effected = if self.probe_delay_enabled {
                    let read_idx = (self.probe_delay_write_idx + MAX_PROBE_DELAY_SAMPLES - self.probe_delay_samples)
                        % MAX_PROBE_DELAY_SAMPLES;
                    let delayed = self.probe_delay_buf[read_idx];
                    self.probe_delay_buf[self.probe_delay_write_idx] = flush_denormal(gated + delayed * 0.25);
                    self.probe_delay_write_idx = (self.probe_delay_write_idx + 1) % MAX_PROBE_DELAY_SAMPLES;
                    gated + delayed * 0.45
                } else {
                    gated
                };

                self.limiter.process(effected * self.output_gain)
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
        self.gate_open = if self.gate_enabled { self.gate.is_open } else { true };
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
        if let Some(engine) = (*core::ptr::addr_of_mut!(ENGINE)).as_mut() {
            let input_slice = core::slice::from_raw_parts(core::ptr::addr_of!(INPUT_BUF) as *const f32, n);
            let output_slice = core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(OUTPUT_BUF) as *mut f32, n);
            engine.process_block(input_slice, output_slice);
        }
    }
}

#[no_mangle]
pub extern "C" fn dsp_set_input_trim_db(db: f32) {
    unsafe {
        if let Some(e) = (*core::ptr::addr_of_mut!(ENGINE)).as_mut() {
            e.set_input_trim_db(db);
        }
    }
}

#[no_mangle]
pub extern "C" fn dsp_set_output_gain_db(db: f32) {
    unsafe {
        if let Some(e) = (*core::ptr::addr_of_mut!(ENGINE)).as_mut() {
            e.set_output_gain_db(db);
        }
    }
}

#[no_mangle]
pub extern "C" fn dsp_set_hpf_hz(hz: f32) {
    unsafe {
        if let Some(e) = (*core::ptr::addr_of_mut!(ENGINE)).as_mut() {
            e.set_hpf_hz(hz);
        }
    }
}

#[no_mangle]
pub extern "C" fn dsp_set_gate_threshold_db(db: f32) {
    unsafe {
        if let Some(e) = (*core::ptr::addr_of_mut!(ENGINE)).as_mut() {
            e.set_gate_threshold_db(db);
        }
    }
}

#[no_mangle]
pub extern "C" fn dsp_set_gate_enabled(enabled: i32) {
    unsafe {
        if let Some(e) = (*core::ptr::addr_of_mut!(ENGINE)).as_mut() {
            e.set_gate_enabled(enabled != 0);
        }
    }
}

#[no_mangle]
pub extern "C" fn dsp_set_bypass(bypass: i32) {
    unsafe {
        if let Some(e) = (*core::ptr::addr_of_mut!(ENGINE)).as_mut() {
            e.set_bypass(bypass != 0);
        }
    }
}

#[no_mangle]
pub extern "C" fn dsp_set_panic_mute(mute: i32) {
    unsafe {
        if let Some(e) = (*core::ptr::addr_of_mut!(ENGINE)).as_mut() {
            e.set_panic_mute(mute != 0);
        }
    }
}

#[no_mangle]
pub extern "C" fn dsp_set_probe_delay_enabled(enabled: i32) {
    unsafe {
        if let Some(e) = (*core::ptr::addr_of_mut!(ENGINE)).as_mut() {
            e.set_probe_delay_enabled(enabled != 0);
        }
    }
}

#[no_mangle]
pub extern "C" fn dsp_get_input_peak() -> f32 {
    unsafe {
        (*core::ptr::addr_of!(ENGINE)).as_ref().map_or(0.0, |e| e.input_peak)
    }
}

#[no_mangle]
pub extern "C" fn dsp_get_output_peak() -> f32 {
    unsafe {
        (*core::ptr::addr_of!(ENGINE)).as_ref().map_or(0.0, |e| e.output_peak)
    }
}

#[no_mangle]
pub extern "C" fn dsp_get_input_rms() -> f32 {
    unsafe {
        (*core::ptr::addr_of!(ENGINE)).as_ref().map_or(0.0, |e| e.input_rms)
    }
}

#[no_mangle]
pub extern "C" fn dsp_get_output_rms() -> f32 {
    unsafe {
        (*core::ptr::addr_of!(ENGINE)).as_ref().map_or(0.0, |e| e.output_rms)
    }
}

#[no_mangle]
pub extern "C" fn dsp_get_clipped() -> i32 {
    unsafe {
        (*core::ptr::addr_of!(ENGINE))
            .as_ref()
            .map_or(0, |e| if e.clipped { 1 } else { 0 })
    }
}

#[no_mangle]
pub extern "C" fn dsp_get_gate_open() -> i32 {
    unsafe {
        (*core::ptr::addr_of!(ENGINE))
            .as_ref()
            .map_or(1, |e| if e.gate_open { 1 } else { 0 })
    }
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
        engine.set_input_trim_db(18.0); // +18 dB boost
        let mut input = [0.0_f32; 128];
        let mut output = [0.0_f32; 128];

        for b in 0..20 {
            for i in 0..128 {
                let t = ((b * 128 + i) as f32) / 48_000.0;
                input[i] = 0.8 * (2.0 * PI * 116.54 * t).sin(); // Bb2 trombone note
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
            // Measure RMS of last block
            (output.iter().map(|s| s * s).sum::<f32>() / 128.0).sqrt()
        };

        let rms_15hz = run_sine(15.0);
        let rms_116hz = run_sine(116.54);
        assert!(rms_15hz < rms_116hz * 0.2, "15Hz={}, 116Hz={}", rms_15hz, rms_116hz);
    }
}
