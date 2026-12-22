---
name: author-dsp-effect
description: Step-by-step protocol and real-time safety contract for adding new Rust DSP effects (Tape Delay, H9 Reverb, Looper, Parametric EQ) to dsp-core and exposing them in the Web/WASM AudioWorklet UI.
---

# Authoring a New DSP Effect in `dsp-core`

Follow this exact contract whenever adding a new audio effect so real-time audio stability, brass headroom, and UI integration stay consistent.

## 1. Real-Time Safety Rules (Non-Negotiable)
- **Zero heap allocations in `process()`:** Pre-allocate any large delay/looper buffers (`Box<[f32]>`) once inside `new(sample_rate: f32)`—never inside `process()`. Small buffers (`<= 4096` samples) may live inline, but keep stack usage of `new()` small.
- **No locks, no syscalls, no panics:** Never use `Mutex`, `println!`, `unwrap()` on user inputs, or dynamic `Vec::push` in `process()`.
- **Denormal & NaN protection:** Wrap IIR/feedback state updates in `crate::conditioning::flush_denormal(...)`. Clamp all parameter setters to safe ranges.
- **Sample-rate independence:** Compute filter coefficients, LFO rates, and delay lengths from `sample_rate` (support 44.1 kHz, 48 kHz, and 96 kHz).
- **Always-listening / Trails support:** If time-based (delay/reverb/granular/looper), support `pub bypassed: bool`, `pub trails: bool`, and `pub fn reset(&mut self)` (called by `DspEngine::panic_kill_wet()`).

## 2. Implementation Checklist
1. Create `crates/dsp-core/src/effects/<effect_name>.rs` with `new(sample_rate: f32)`, `reset(&mut self)`, `process(&mut self, x: f32) -> f32`, and parameter setters.
2. Register the module and new `EffectId` variant in `crates/dsp-core/src/effects/mod.rs`.
3. Add the field to `DspEngine` in `crates/dsp-core/src/lib.rs`, increment `NUM_EFFECTS`, wire it in `panic_kill_wet()`, `set_effect_bypass()`, `process_block()`, and export `#[no_mangle] pub extern "C" fn dsp_<effect>_set_<param>(...)` FFI functions.
4. Route the new `EffectId` and parameters in:
   - `web/public/worklets/dsp-worklet.js`
   - `web/src/audio/presets.ts`
   - `web/src/audio/engine-client.ts`
   - `web/src/main.ts` (stomp pad, chain slot, and editor controls)

## 3. Verification Gate (Required Before Committing)
Run the Rust unit tests, offline WAV verification & CPU budget benchmark, and WASM + Web builds:

```bash
cargo test
cargo run --release --example verify_dsp
./scripts/build-wasm.sh
cd web && npm run build
```

**Pass criteria:**
- Every effect processes a 128-sample block in well under `300 us` (real-time budget @ 48 kHz is `2667 us`).
- Peak output stays `<= 0.95` (`-0.5 dBFS` safety limiter ceiling) with zero `NaN`/`Inf`.
- `panic_kill_wet()` clears wet/feedback buffers cleanly.
