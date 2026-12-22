//! Prints the parameter schema (engine + every registered effect) as JSON.
//!
//! `cargo run --example export_schema > web/src/audio/dsp-schema.json`
//! (done automatically by `scripts/build-wasm.sh`). The web client and the AudioWorklet use this
//! to map wire names such as `delayTimeMs` to `(effect_id, param_id)` for `dsp_set_param`, so a new
//! Rust effect shows up in the web layer without touching the worklet.

use dsp_core::{ParamSpec, ENGINE_EFFECT_ID, ENGINE_PARAMS, EFFECT_SPECS, MAX_BLOCK_SIZE};

fn num(v: f32) -> String {
    if v.fract() == 0.0 && v.abs() < 1.0e9 {
        format!("{:.0}", v)
    } else {
        format!("{}", v)
    }
}

fn params_json(params: &[ParamSpec], indent: &str) -> String {
    let rows: Vec<String> = params
        .iter()
        .map(|p| {
            format!(
                "{indent}  {{ \"name\": \"{}\", \"id\": {}, \"min\": {}, \"max\": {}, \"default\": {}, \"kind\": \"{}\" }}",
                p.name,
                p.id,
                num(p.min),
                num(p.max),
                num(p.default),
                p.kind.as_str()
            )
        })
        .collect();
    format!("[\n{}\n{indent}]", rows.join(",\n"))
}

fn main() {
    println!("{{");
    println!("  \"version\": 1,");
    println!("  \"maxBlockSize\": {},", MAX_BLOCK_SIZE);
    println!("  \"engine\": {{");
    println!("    \"id\": {},", ENGINE_EFFECT_ID);
    println!("    \"params\": {}", params_json(ENGINE_PARAMS, "    "));
    println!("  }},");
    println!("  \"effects\": [");
    for (i, e) in EFFECT_SPECS.iter().enumerate() {
        println!("    {{");
        println!("      \"id\": {},", e.id as u8);
        println!("      \"key\": \"{}\",", e.key);
        println!("      \"label\": \"{}\",", e.label);
        println!("      \"params\": {}", params_json(e.params, "      "));
        println!("    }}{}", if i + 1 < EFFECT_SPECS.len() { "," } else { "" });
    }
    println!("  ]");
    println!("}}");
}
