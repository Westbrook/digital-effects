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

fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            _ => out.push(c),
        }
    }
    out
}

fn params_json(params: &[ParamSpec], indent: &str) -> String {
    let rows: Vec<String> = params
        .iter()
        .map(|p| {
            let step_part = if p.step > 0.0 { format!(", \"step\": {}", num(p.step)) } else { String::new() };
            let unit_part = if !p.unit.is_empty() { format!(", \"unit\": \"{}\"", esc(p.unit)) } else { String::new() };
            let choices_part = if !p.choices.is_empty() {
                let items: Vec<String> = p.choices.iter().map(|c| format!("\"{}\"", esc(c))).collect();
                format!(", \"choices\": [{}]", items.join(", "))
            } else {
                String::new()
            };
            format!(
                "{indent}  {{ \"name\": \"{}\", \"id\": {}, \"label\": \"{}\", \"min\": {}, \"max\": {}, \"default\": {}, \"kind\": \"{}\"{}{}{} }}",
                esc(p.name),
                p.id,
                esc(p.label),
                num(p.min),
                num(p.max),
                num(p.default),
                p.kind.as_str(),
                step_part,
                unit_part,
                choices_part,
            )
        })
        .collect();
    format!("[\n{}\n{indent}]", rows.join(",\n"))
}

fn main() {
    println!("{{");
    println!("  \"version\": 2,");
    println!("  \"maxBlockSize\": {},", MAX_BLOCK_SIZE);
    println!("  \"engine\": {{");
    println!("    \"id\": {},", ENGINE_EFFECT_ID);
    println!("    \"params\": {}", params_json(ENGINE_PARAMS, "    "));
    println!("  }},");
    println!("  \"effects\": [");
    for (i, e) in EFFECT_SPECS.iter().enumerate() {
        println!("    {{");
        println!("      \"id\": {},", e.id as u8);
        println!("      \"key\": \"{}\",", esc(e.key));
        println!("      \"label\": \"{}\",", esc(e.label));
        println!("      \"category\": \"{}\",", esc(e.category));
        println!("      \"params\": {}", params_json(e.params, "      "));
        println!("    }}{}", if i + 1 < EFFECT_SPECS.len() { "," } else { "" });
    }
    println!("  ]");
    println!("}}");
}
