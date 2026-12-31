//! Contract tests that every registered effect must satisfy. They iterate over `EFFECT_SPECS`, so
//! a newly registered effect is covered automatically.

use core::f32::consts::TAU;
use dsp_core::dsp::math::XorShift32;
use dsp_core::{
    DspEngine, Effect, EffectId, ParamKind, ParamSpec, EFFECT_SPECS, ENGINE_EFFECT_ID, ENGINE_PARAMS, NUM_EFFECTS,
};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

// ---------------------------------------------------------------------------------------------
// Allocation tracking (per thread, so parallel tests do not interfere)
// ---------------------------------------------------------------------------------------------

struct CountingAlloc;

thread_local! {
    static TRACKING: Cell<bool> = const { Cell::new(false) };
    static ALLOCS: Cell<usize> = const { Cell::new(0) };
}

unsafe impl GlobalAlloc for CountingAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        TRACKING.with(|t| {
            if t.get() {
                ALLOCS.with(|a| a.set(a.get() + 1));
            }
        });
        System.alloc(layout)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        TRACKING.with(|t| {
            if t.get() {
                ALLOCS.with(|a| a.set(a.get() + 1));
            }
        });
        System.realloc(ptr, layout, new_size)
    }
}

#[global_allocator]
static GLOBAL: CountingAlloc = CountingAlloc;

fn count_allocs<R>(f: impl FnOnce() -> R) -> (R, usize) {
    ALLOCS.with(|a| a.set(0));
    TRACKING.with(|t| t.set(true));
    let r = f();
    TRACKING.with(|t| t.set(false));
    (r, ALLOCS.with(|a| a.get()))
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const SAMPLE_RATES: [f32; 5] = [44_100.0, 48_000.0, 88_200.0, 96_000.0, 192_000.0];

fn brass(sr: f32, start: usize, n: usize, amp: f32) -> Vec<f32> {
    (0..n)
        .map(|i| {
            let t = (start + i) as f32 / sr;
            let mut s = 0.0;
            for h in 1..=6 {
                s += (TAU * 116.54 * h as f32 * t).sin() / h as f32;
            }
            amp * s
        })
        .collect()
}

fn engine_with(sr: f32, id: EffectId) -> DspEngine {
    let mut e = DspEngine::new(sr);
    e.set_gate_enabled(false);
    e.set_hpf_hz(20.0);
    e.set_effect_bypass(id as u8, false);
    e
}

fn run(e: &mut DspEngine, input: &[f32]) -> Vec<f32> {
    let mut out = vec![0.0_f32; input.len()];
    for (i, o) in input.chunks(128).zip(out.chunks_mut(128)) {
        e.process_block(i, o);
    }
    out
}

fn assert_sane(out: &[f32], what: &str) {
    for (i, v) in out.iter().enumerate() {
        assert!(v.is_finite(), "{what}: non-finite at {i}");
        assert!(v.abs() <= 0.95, "{what}: {v} exceeds the limiter ceiling at {i}");
    }
}

fn max_step(v: &[f32]) -> f32 {
    v.windows(2).map(|w| (w[1] - w[0]).abs()).fold(0.0, f32::max)
}

// ---------------------------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------------------------

fn all_params() -> Vec<(u8, &'static ParamSpec)> {
    let mut v: Vec<(u8, &ParamSpec)> = ENGINE_PARAMS.iter().map(|p| (ENGINE_EFFECT_ID, p)).collect();
    for e in EFFECT_SPECS.iter() {
        for p in e.params.iter() {
            v.push((e.id as u8, p));
        }
    }
    v
}

#[test]
fn schema_is_well_formed() {
    let mut names = std::collections::HashSet::new();
    for (fx, p) in all_params() {
        assert!(names.insert(p.name), "duplicate wire name {}", p.name);
        assert!(p.name.chars().all(|c| c.is_ascii_alphanumeric()), "bad name {}", p.name);
        assert!(p.min < p.max, "{}: min >= max", p.name);
        assert!(p.default >= p.min && p.default <= p.max, "{}: default outside range (fx {fx})", p.name);
        if p.kind != ParamKind::Float {
            assert!(p.min == 0.0 && p.max >= 1.0, "{}: discrete params start at 0", p.name);
        }
    }
    for e in EFFECT_SPECS.iter() {
        for (i, p) in e.params.iter().enumerate() {
            assert_eq!(p.id as usize, i, "{}: param ids must be dense and ordered ({})", e.key, p.name);
        }
    }
    for (i, p) in ENGINE_PARAMS.iter().enumerate() {
        assert_eq!(p.id as usize, i);
    }
    assert_eq!(EFFECT_SPECS.len(), NUM_EFFECTS);
}

/// The web client and saved presets address parameters by these names; renaming one silently
/// breaks every stored preset, so removal must be a conscious decision.
#[test]
fn legacy_wire_names_are_preserved() {
    let legacy = [
        "inputTrimDb", "outputGainDb", "hpfHz", "gateThresholdDb", "gateEnabled", "bypass", "panicMute",
        "pitchSemitones", "pitchBlend", "pitchToneHz", "ringFreqHz", "ringWaveform", "ringEnvMod", "ringBlend",
        "reverbDecay", "reverbDamping", "reverbPreDelayMs", "reverbModDepth", "reverbBlend", "reverbTrails",
        "granularMode", "granularBlend", "granularFeedback", "granularDelayPitch", "granularParam", "granularChop",
        "granularFreeze", "granularTrails", "granularDelayScatter", "granularPitchSpread", "granularTriggerJitter", "compSustain", "compAttackMs", "compLevelDb", "compBlend", "eqLowDb",
        "eqMidDb", "eqHighDb", "eqVoicing", "driveMode", "driveAmount", "driveToneHz", "driveBlend", "modMode",
        "modRateHz", "modDepth", "modFeedback", "modBlend", "delayTimeMs", "delayFeedback", "delayToneHz",
        "delayBlend", "delayTrails", "tapeHeadMode", "tapeTimeMs", "tapeRepeats", "tapeWowFlutter", "tapeAge",
        "tapeBlend", "tapeTrails", "h9Mode", "h9Size", "h9Decay", "h9PitchAmount", "h9ModDepth", "h9ToneHz",
        "h9Blend", "h9Trails", "looperSync", "looperDubFeedback", "looperMix", "looperTrack0Level",
        "looperTrack1Level", "looperTrack0Rev", "looperTrack1Rev", "looperTrack0Half", "looperTrack1Half",
        "peqBand0Freq", "peqBand0Gain", "peqBand0Q", "peqBand1Freq", "peqBand1Gain", "peqBand1Q", "peqBand2Freq",
        "peqBand2Gain", "peqBand2Q", "peqBand3Freq", "peqBand3Gain", "peqBand3Q",
    ];
    let present: std::collections::HashSet<&str> = all_params().iter().map(|(_, p)| p.name).collect();
    for n in legacy {
        assert!(present.contains(n), "wire name {n} disappeared from the schema");
    }
}

// ---------------------------------------------------------------------------------------------
// Robustness
// ---------------------------------------------------------------------------------------------

#[test]
fn every_param_survives_extreme_and_invalid_values() {
    let sr = 48_000.0;
    for spec in EFFECT_SPECS.iter() {
        for p in spec.params.iter() {
            let mid = 0.5 * (p.min + p.max);
            let span = p.max - p.min;
            let values = [
                p.min, p.max, p.default, mid, p.min - span, p.max + span, f32::NAN, f32::INFINITY,
                f32::NEG_INFINITY, p.max, p.min, p.default,
            ];
            let mut e = engine_with(sr, spec.id);
            let mut pos = 0;
            for v in values {
                e.set_param(spec.id as u8, p.id, v);
                let input = brass(sr, pos, 4_800, 0.4);
                pos += 4_800;
                let out = run(&mut e, &input);
                assert_sane(&out, &format!("{}.{} = {v}", spec.key, p.name));
            }
        }
    }
}

#[test]
fn every_effect_is_stable_at_every_sample_rate() {
    for &sr in SAMPLE_RATES.iter() {
        for spec in EFFECT_SPECS.iter() {
            let mut e = engine_with(sr, spec.id);
            // Hot settings: everything at max blend/feedback-like parameters.
            for p in spec.params.iter() {
                e.set_param(spec.id as u8, p.id, p.max);
            }
            let input = brass(sr, 0, (sr * 0.75) as usize, 0.5);
            assert_sane(&run(&mut e, &input), &format!("{} @ {sr}", spec.key));
            // And at defaults.
            let mut e = engine_with(sr, spec.id);
            assert_sane(&run(&mut e, &input), &format!("{} @ {sr} (defaults)", spec.key));
        }
    }
}

#[test]
fn full_chain_survives_noise_silence_and_tiny_signals() {
    let sr = 48_000.0;
    let mut e = DspEngine::new(sr);
    e.set_gate_enabled(false);
    for i in 0..NUM_EFFECTS {
        e.set_effect_bypass(i as u8, false);
    }
    let mut rng = XorShift32(99);
    let noise: Vec<f32> = (0..48_000).map(|_| rng.next_bipolar()).collect();
    assert_sane(&run(&mut e, &noise), "full-scale noise");
    assert_sane(&run(&mut e, &vec![0.0; 48_000]), "silence after noise");
    let tiny: Vec<f32> = (0..48_000).map(|i| 1.0e-30 * (i as f32 * 0.1).sin()).collect();
    assert_sane(&run(&mut e, &tiny), "denormal-range input");
    let dc = vec![0.9_f32; 24_000];
    assert_sane(&run(&mut e, &dc), "DC step");
}

#[test]
fn process_block_never_allocates() {
    for spec in EFFECT_SPECS.iter() {
        let sr = 48_000.0;
        let mut e = engine_with(sr, spec.id);
        let input = brass(sr, 0, 128, 0.4);
        let mut out = vec![0.0_f32; 128];
        // warm-up outside the tracked region
        e.process_block(&input, &mut out);
        let ((), allocs) = count_allocs(|| {
            let mut rng = XorShift32(5);
            for n in 0..400 {
                // Exercise parameter changes while processing, including mode switches.
                if n % 7 == 0 {
                    let p = &spec.params[(rng.next_u32() as usize) % spec.params.len()];
                    let v = p.min + (p.max - p.min) * rng.next_unit();
                    e.set_param(spec.id as u8, p.id, v);
                }
                if n % 97 == 0 {
                    e.set_effect_bypass(spec.id as u8, n % 194 == 0);
                }
                e.process_block(&input, &mut out);
            }
        });
        assert_eq!(allocs, 0, "{} allocated on the audio thread", spec.key);
    }
}

// ---------------------------------------------------------------------------------------------
// Behaviour
// ---------------------------------------------------------------------------------------------

#[test]
fn defaults_are_audible_but_not_hot() {
    // A short sanity check that enabling an effect with its default settings neither mutes the
    // signal nor blows its level out (±12 dB window around the dry level).
    let sr = 48_000.0;
    for spec in EFFECT_SPECS.iter() {
        if matches!(spec.id, EffectId::Looper) {
            continue; // an empty looper is transparent by design
        }
        let mut dry = DspEngine::new(sr);
        dry.set_gate_enabled(false);
        dry.set_hpf_hz(20.0);
        let mut wet = engine_with(sr, spec.id);
        let input = brass(sr, 0, 48_000, 0.2);
        let d = run(&mut dry, &input);
        let w = run(&mut wet, &input);
        let rms = |v: &[f32]| (v[24_000..].iter().map(|x| x * x).sum::<f32>() / (v.len() - 24_000) as f32).sqrt();
        let ratio_db = 20.0 * (rms(&w) / rms(&d)).log10();
        assert!(ratio_db > -12.0 && ratio_db < 12.0, "{}: default level change {ratio_db:.1} dB", spec.key);
    }
}

#[test]
fn bypass_toggling_is_click_free() {
    let sr = 48_000.0;
    for spec in EFFECT_SPECS.iter() {
        if matches!(spec.id, EffectId::Looper) {
            continue;
        }
        let input = brass(sr, 0, 96_000, 0.15);

        let mut steady_on = engine_with(sr, spec.id);
        let on = run(&mut steady_on, &input);
        let mut steady_off = DspEngine::new(sr);
        steady_off.set_gate_enabled(false);
        steady_off.set_hpf_hz(20.0);
        let off = run(&mut steady_off, &input);
        let reference = max_step(&on[24_000..]).max(max_step(&off[24_000..]));

        let mut e = engine_with(sr, spec.id);
        let mut out = vec![0.0_f32; input.len()];
        let mut worst = 0.0_f32;
        for (k, (i, o)) in input.chunks(2_400).zip(out.chunks_mut(2_400)).enumerate() {
            e.set_effect_bypass(spec.id as u8, k % 2 == 1);
            for (ii, oo) in i.chunks(128).zip(o.chunks_mut(128)) {
                e.process_block(ii, oo);
            }
            if k >= 10 {
                worst = worst.max(max_step(o));
            }
        }
        assert_sane(&out, spec.key);
        assert!(
            worst <= reference * 2.0 + 0.01,
            "{}: bypass toggle step {worst:.4} vs steady {reference:.4}",
            spec.key
        );
    }
}

fn is_trailing(id: EffectId) -> bool {
    matches!(
        id,
        EffectId::Delay | EffectId::TapeDelay | EffectId::Granular | EffectId::Reverb | EffectId::SpatialH9
    )
}

#[test]
fn trailing_effects_ring_out_after_bypass_and_clear_silences_them() {
    let sr = 48_000.0;
    for spec in EFFECT_SPECS.iter().filter(|s| is_trailing(s.id)) {
        let mut e = engine_with(sr, spec.id);
        // Make every trailing effect fully wet so the tail is unmistakable.
        for p in spec.params.iter() {
            if p.name.ends_with("Blend") {
                e.set_param(spec.id as u8, p.id, 1.0);
            }
        }
        run(&mut e, &brass(sr, 0, 24_000, 0.4));
        e.set_effect_bypass(spec.id as u8, true);
        let tail = run(&mut e, &vec![0.0; 24_000]);
        let energy: f32 = tail[2_000..].iter().map(|v| v * v).sum();
        assert!(energy > 1e-3, "{}: tail vanished on bypass ({energy})", spec.key);

        e.clear_effect(spec.id as u8);
        let after = run(&mut e, &vec![0.0; 4_800]);
        // The engine's look-ahead limiter still holds the last pre-clear samples; skip them.
        let skip = e.latency_samples() as usize + 8;
        let max = after[skip..].iter().fold(0.0_f32, |m, v| m.max(v.abs()));
        assert!(max < 1e-6, "{}: clear left {max}", spec.key);
    }
}

#[test]
fn bypassed_effects_become_idle_so_the_engine_can_skip_them() {
    let sr = 48_000.0;
    for spec in EFFECT_SPECS.iter() {
        let mut e = engine_with(sr, spec.id);
        run(&mut e, &brass(sr, 0, 12_000, 0.3));
        e.set_effect_bypass(spec.id as u8, true);
        // Longest default tail is a few seconds; 20 s of silence must be enough for everyone.
        run(&mut e, &vec![0.0; (sr * 20.0) as usize]);
        let mut fresh = DspEngine::new(sr);
        let idle = fresh.effect_mut(spec.id).is_idle();
        assert!(idle, "{} must start idle (bypassed)", spec.key);
        assert!(e.effect_mut(spec.id).is_idle(), "{} never went idle after its tail decayed", spec.key);
    }
}

#[test]
fn engine_params_are_applied() {
    let sr = 48_000.0;
    let mut e = DspEngine::new(sr);
    e.set_gate_enabled(false);
    let input = brass(sr, 0, 24_000, 0.1);
    let base = run(&mut e, &input);
    let rms = |v: &[f32]| (v[12_000..].iter().map(|x| x * x).sum::<f32>() / 12_000.0).sqrt();

    e.set_param(ENGINE_EFFECT_ID, 0, 12.0); // inputTrimDb
    let louder = run(&mut e, &input);
    assert!(rms(&louder) > rms(&base) * 3.0);

    e.set_param(ENGINE_EFFECT_ID, 6, 1.0); // panicMute
    let muted = run(&mut e, &input);
    assert!(muted.iter().all(|&v| v == 0.0));
}

#[test]
fn dyn_effect_trait_objects_work_for_every_registered_effect() {
    let mut e = DspEngine::new(48_000.0);
    for spec in EFFECT_SPECS.iter() {
        let fx: &mut dyn Effect = e.effect_mut(spec.id);
        let mut buf = vec![0.1_f32; 64];
        fx.set_bypassed(false);
        assert!(!fx.is_bypassed());
        fx.process_block(&mut buf);
        fx.reset();
        fx.set_bypassed(true);
        assert!(fx.is_bypassed());
    }
}
