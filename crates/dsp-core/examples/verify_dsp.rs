//! Offline WAV Verification & CPU Budget Benchmark for `dsp-core`.
//! Run with: `cargo run --release --example verify_dsp [optional_dry_trombone.wav]`

use core::f32::consts::PI;
use dsp_core::{DspEngine, EFFECT_SPECS, NUM_EFFECTS};
use std::env;
use std::fs::File;
use std::io::{Read, Write};
use std::time::Instant;

const BLOCK_SIZE: usize = 128;
const SAMPLE_RATE: f32 = 48_000.0;
const REALTIME_BUDGET_US: f64 = (BLOCK_SIZE as f64 / SAMPLE_RATE as f64) * 1_000_000.0; // ~2666.7 us

fn read_wav_mono_f32(path: &str) -> Result<(u32, Vec<f32>), String> {
    let mut f = File::open(path).map_err(|e| format!("Failed to open {}: {}", path, e))?;
    let mut bytes = Vec::new();
    f.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("Not a valid RIFF WAVE file".into());
    }
    let mut pos = 12;
    let mut channels = 1_u16;
    let mut sr = 48_000_u32;
    let mut bits = 16_u16;
    let mut pcm_data: Option<&[u8]> = None;

    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let size = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let body_start = pos + 8;
        let body_end = (body_start + size).min(bytes.len());
        if id == b"fmt " && body_end - body_start >= 16 {
            channels = u16::from_le_bytes(bytes[body_start + 2..body_start + 4].try_into().unwrap());
            sr = u32::from_le_bytes(bytes[body_start + 4..body_start + 8].try_into().unwrap());
            bits = u16::from_le_bytes(bytes[body_start + 14..body_start + 16].try_into().unwrap());
        } else if id == b"data" {
            pcm_data = Some(&bytes[body_start..body_end]);
            break;
        }
        pos = body_start + size + (size & 1);
    }

    let data = pcm_data.ok_or_else(|| "Missing WAV data chunk".to_string())?;
    if bits != 16 {
        return Err(format!("Only 16-bit PCM WAV supported (got {}-bit)", bits));
    }

    let frame_bytes = (channels as usize) * 2;
    let mut out = Vec::with_capacity(data.len() / frame_bytes);
    for frame in data.chunks_exact(frame_bytes) {
        let mut sum = 0.0_f32;
        for ch in 0..(channels as usize) {
            let s = i16::from_le_bytes([frame[ch * 2], frame[ch * 2 + 1]]) as f32 / 32768.0;
            sum += s;
        }
        out.push(sum / (channels as f32));
    }
    Ok((sr, out))
}

fn write_wav_mono_16(path: &str, sr: u32, samples: &[f32]) -> Result<(), String> {
    let mut f = File::create(path).map_err(|e| e.to_string())?;
    let data_bytes = (samples.len() * 2) as u32;
    f.write_all(b"RIFF").unwrap();
    f.write_all(&(36 + data_bytes).to_le_bytes()).unwrap();
    f.write_all(b"WAVEfmt ").unwrap();
    f.write_all(&16_u32.to_le_bytes()).unwrap();
    f.write_all(&1_u16.to_le_bytes()).unwrap(); // PCM
    f.write_all(&1_u16.to_le_bytes()).unwrap(); // mono
    f.write_all(&sr.to_le_bytes()).unwrap();
    f.write_all(&(sr * 2).to_le_bytes()).unwrap();
    f.write_all(&2_u16.to_le_bytes()).unwrap();
    f.write_all(&16_u16.to_le_bytes()).unwrap();
    f.write_all(b"data").unwrap();
    f.write_all(&data_bytes.to_le_bytes()).unwrap();
    for &s in samples {
        let q = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
        f.write_all(&q.to_le_bytes()).unwrap();
    }
    Ok(())
}

fn synth_brass_test_signal(sr: f32, seconds: f32) -> Vec<f32> {
    let total = (sr * seconds) as usize;
    let mut out = Vec::with_capacity(total);
    let freqs = [116.54_f32, 146.83, 174.61, 233.08]; // Bb2, D3, F3, Bb3
    for i in 0..total {
        let t = i as f32 / sr;
        let note_idx = ((t / 0.5) as usize) % freqs.len();
        let f = freqs[note_idx];
        // Brass-like harmonic series (1..5 harmonics) with gentle attack/release
        let phase_t = t % 0.5;
        let env = (phase_t / 0.03).min(1.0) * ((0.5 - phase_t) / 0.05).min(1.0);
        let mut s = 0.0_f32;
        for h in 1..=5 {
            s += (2.0 * PI * f * (h as f32) * t).sin() / (h as f32);
        }
        out.push(s * 0.25 * env);
    }
    out
}

fn bench_effect(name: &str, engine: &mut DspEngine, samples: &[f32]) -> (f64, f32, f32) {
    let mut out_block = [0.0_f32; BLOCK_SIZE];
    let mut peak = 0.0_f32;
    let mut sq_sum = 0.0_f64;
    let mut total_samples = 0_usize;
    let mut busy = std::time::Duration::ZERO;

    // Two passes: the first warms caches/branch predictors and settles smoothers; time the second.
    for pass in 0..2 {
        for chunk in samples.chunks_exact(BLOCK_SIZE) {
            let t0 = Instant::now();
            engine.process_block(chunk, &mut out_block);
            let dt = t0.elapsed();
            if pass == 1 {
                busy += dt;
                total_samples += BLOCK_SIZE;
            }
            for &s in &out_block {
                assert!(s.is_finite(), "{}: non-finite sample detected!", name);
                peak = peak.max(s.abs());
                assert!(peak <= 0.95, "{}: exceeded safety limiter ceiling ({})", name, peak);
                if pass == 1 {
                    sq_sum += (s as f64) * (s as f64);
                }
            }
        }
    }
    let num_blocks = (total_samples / BLOCK_SIZE).max(1) as f64;
    let us_per_block = (busy.as_secs_f64() * 1_000_000.0) / num_blocks;
    let rms = (sq_sum / (total_samples.max(1) as f64)).sqrt() as f32;
    (us_per_block, peak, rms)
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let (sr, samples) = if args.len() > 1 {
        let path = &args[1];
        println!("Loading WAV fixture: {}", path);
        read_wav_mono_f32(path).expect("Failed to read WAV fixture")
    } else {
        println!("No WAV path passed; synthesizing 2.0s brass harmonic test phrase @ 48 kHz...");
        (SAMPLE_RATE as u32, synth_brass_test_signal(SAMPLE_RATE, 2.0))
    };

    println!(
        "Real-time 128-sample block deadline @ {} Hz: {:.1} us (target < 300 us/effect)\n",
        sr, REALTIME_BUDGET_US
    );
    println!("{:<22} | {:>12} | {:>9} | {:>9}", "Configuration", "us / block", "Peak", "RMS");
    println!("{:-<22}-+-{:-<12}-+-{:-<9}-+-{:-<9}", "", "", "", "");

    // Per-effect cost is read straight from the registry, so new effects are benchmarked
    // automatically. Each row enables exactly one effect; "all bypassed" is the engine floor.
    let mut worst_single = 0.0_f64;
    {
        let mut engine = DspEngine::new(sr as f32);
        engine.set_gate_enabled(false);
        let (us, peak, rms) = bench_effect("all bypassed", &mut engine, &samples);
        println!("{:<22} | {:>9.2} us | {:>9.4} | {:>9.4}", "(all bypassed)", us, peak, rms);
    }
    for spec in EFFECT_SPECS.iter() {
        let mut engine = DspEngine::new(sr as f32);
        engine.set_gate_enabled(false);
        engine.set_effect_bypass(spec.id as u8, false);
        let (us, peak, rms) = bench_effect(spec.label, &mut engine, &samples);
        println!("{:<22} | {:>9.2} us | {:>9.4} | {:>9.4}", spec.label, us, peak, rms);
        assert!(us < REALTIME_BUDGET_US * 0.12, "{} uses more than 12% of the real-time budget!", spec.label);
        worst_single = worst_single.max(us);
    }

    // Full chain with every effect enabled, at several sample rates.
    println!("{:-<22}-+-{:-<12}-+-{:-<9}-+-{:-<9}", "", "", "", "");
    let mut full_engine = DspEngine::new(sr as f32);
    for &rate in &[44_100_u32, 48_000, 96_000] {
        let sig = if rate == sr { samples.clone() } else { synth_brass_test_signal(rate as f32, 2.0) };
        let mut e = DspEngine::new(rate as f32);
        e.set_gate_enabled(false);
        for i in 0..NUM_EFFECTS {
            e.set_effect_bypass(i as u8, false);
        }
        let budget = (BLOCK_SIZE as f64 / rate as f64) * 1_000_000.0;
        let (us, peak, rms) = bench_effect("Full chain", &mut e, &sig);
        println!(
            "{:<22} | {:>9.2} us | {:>9.4} | {:>9.4}   ({:.1}% of {:.0} us budget)",
            format!("Full chain @ {} Hz", rate), us, peak, rms, 100.0 * us / budget, budget
        );
        assert!(us < budget * 0.5, "Full chain at {} Hz uses more than 50% of the budget!", rate);
    }
    println!("Engine latency (look-ahead limiter): {} samples", full_engine.latency_samples());
    full_engine.set_gate_enabled(false);
    for i in 0..NUM_EFFECTS {
        full_engine.set_effect_bypass(i as u8, false);
    }
    println!("Worst single effect: {:.2} us", worst_single);

    if args.len() > 2 {
        // Optional 2nd arg: write processed WAV out for listening inspection
        let mut processed = vec![0.0_f32; samples.len()];
        full_engine.reset();
        let mut out_blk = [0.0_f32; BLOCK_SIZE];
        for (i, chunk) in samples.chunks_exact(BLOCK_SIZE).enumerate() {
            full_engine.process_block(chunk, &mut out_blk);
            processed[i * BLOCK_SIZE..(i + 1) * BLOCK_SIZE].copy_from_slice(&out_blk);
        }
        write_wav_mono_16(&args[2], sr, &processed).expect("Failed to write output WAV");
        println!("\nWrote processed WAV to {}", &args[2]);
    }

    println!("\nALL DSP VERIFICATION & CPU BUDGET GATES PASSED.");
}
