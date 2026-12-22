---
name: author-dsp-effect
description: Protocol and real-time safety contract for adding a Rust DSP effect to dsp-core (Effect trait, registry, generic parameter ABI, schema export, scaffold script, contract tests) and exposing it in the Web/WASM AudioWorklet UI.
---

# Authoring a New DSP Effect in `dsp-core`

Adding an effect is a registry entry plus one file. The engine, WASM ABI, worklet parameter routing, schema and the
cross-effect contract tests all pick it up automatically.

## 1. Fast path

```bash
./scripts/new-effect.sh <snake_name> "<Label>" <short_key>   # e.g. ./scripts/new-effect.sh phaser2 "Phaser 2" phaser2
```

This creates `crates/dsp-core/src/effects/<snake_name>.rs` (a compliant placeholder: `BypassFader`, smoothed params,
`PARAMS`, `is_idle`, tests), adds a `register_effects!` entry in `effects/mod.rs` and the field / default-chain / lookup
wiring in `lib.rs`. Then:

1. Replace the placeholder DSP and extend `PARAMS`.
2. `cargo test && cargo run --release --example verify_dsp` (the contract tests cover the new effect automatically).
3. `./scripts/build-wasm.sh` (rebuilds the WASM and regenerates `web/src/audio/dsp-schema.json`).
4. Add UI: `web/src/audio/presets.ts` (defaults) and `web/src/main.ts` (stomp pad, rack controls). The worklet and
   `engine-client.ts` need no changes: parameters are routed by name through the schema.

## 2. Architecture you plug into

- **`Effect` trait** (`effects/mod.rs`): `process_block(&mut self, buf)`, `reset()` (the per-effect Clear button),
  `set_bypassed` / `is_bypassed`, `set_param(id, value)`, `is_idle()` (required), optional `observe_idle(input)`.
- **`PARAMS: &[ParamSpec]`**: wire name, numeric id, min / max / default, kind. `ParamSpec::float | choice | boolean`.
  **Wire names are stored in presets and must never be renamed.** Names are unique across the whole engine.
- **Generic ABI**: JS calls `dsp_set_param(effectId, paramId, value)`; there are no per-parameter exports. Chain order
  is written to a staging buffer (`dsp_get_chain_buf_ptr`) and committed with `dsp_commit_chain_order(len)`; a
  non-permutation is rejected and the old order kept.
- **Primitives** (`crates/dsp-core/src/dsp/`): `math` (fast log/exp/sin/tan, `soft_clip`, Hermite, `XorShift32`,
  `flush_denormal`), `smooth` (`Smoother`, `SlewSmoother`), `biquad` (ramped coefficients), `delay_line` (`DelayLine`
  with linear / Hermite reads), `modulation` (`Phasor`, `SmoothNoise`, `BypassFader`), `oversample` (`Oversampler2x`,
  `IntDelay`), `pitch_shift` (`DualTapShifter`, `PeriodTracker`), `reverb_blocks` (`Allpass`, 8-line `Fdn`). Prefer these
  over re-implementing; see the table in `dsp/mod.rs`.

## 3. Real-time contract (enforced by `tests/effect_contract.rs`)

- **No allocation in `process_block`**: heap buffers (`Box<[f32]>` / `DelayLine`) are created in `new(sample_rate)`,
  sized from the sample rate (never hard-coded for 48 kHz). The audio worklet has a ~1 MB stack: no large inline arrays.
- **No locks, syscalls, panics, `unwrap` on user input.** Setters clamp; NaN / Inf must be ignored.
- **Denormal and NaN protection** on every feedback / IIR state (`flush_denormal`).
- **Sample-rate independence** (44.1 to 192 kHz): derive coefficients, LFO rates and delay lengths from the sample rate.
- **Smooth every audible parameter** (`Smoother`; `SlewSmoother` for delay times so knob turns glide instead of click).
  Mode / topology switches fade out, switch, then fade in.
- **Bypass**: own a `BypassFader`; multiply the wet contribution by `next_level()` so toggling never clicks.
  `is_idle()` must return `bypass.is_dry()` (no tail) or `bypass.is_idle()` (tail; call `track_wet(wet)` per sample and
  construct the fader with the longest tail length). Never return `is_bypassed()`: that skips the fade-out.
- **Trails**: delay-like effects keep ringing after bypass (input is gated by the fade level, the output is not) and
  `reset()` clears every buffer; with `trails == false` bypass flushes once the fade is dry.
- **History while idle**: effects that need recent input (chorus / flanger lines, envelope or pitch trackers) implement
  `observe_idle(input)` so they engage without a start-up transient.
- **Feedback loops must decay**: any loop that routes the effect's output back in needs a stability margin at every
  parameter extreme. Pitch shifters have DC / sub-bass as a fixed point, so high-pass the loop (see `spatial_h9.rs`).
- **Levels**: defaults must be audible and within about ±12 dB of the dry level; the output stage is a 1 ms look-ahead
  limiter at −0.5 dBFS (≈1 ms latency, `DspEngine::latency_samples()`).

## 4. Verification gate (required before committing)

```bash
cargo test && cargo run --release --example verify_dsp && ./scripts/build-wasm.sh && cd web && npm run build
```

- `cargo test` runs the unit tests and the registry-driven contract suite: schema, preserved wire names, parameter
  extremes / NaN / Inf, sample-rate sweep, noise / silence / denormal / DC through the chain, zero allocations, default
  levels, click-free bypass, trails and Clear, idle detection, engine params.
- `verify_dsp` benchmarks every registered effect (budget: under 12% of the real-time block) and the full chain at
  44.1 / 48 / 96 kHz (under 50%), and checks peak ≤ 0.95 with no NaN / Inf.
- To inspect the wire protocol: `cargo run --release --example export_schema`.
