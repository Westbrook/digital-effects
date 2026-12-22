#!/usr/bin/env bash
# Scaffold a new DSP effect and register it.
#
#   ./scripts/new-effect.sh <snake_case_name> "<Label>" <wireKeyPrefix>
#   e.g. ./scripts/new-effect.sh bit_crusher "Bit Crusher" crush
#
# Creates crates/dsp-core/src/effects/<name>.rs from a tested template (Effect trait, PARAMS,
# click-free bypass, smoothing, tests), registers it in effects/mod.rs and wires the engine in lib.rs.
# Afterwards: fill in the DSP, run the gate, then add UI controls (see .agent/skills/author-dsp-effect).
set -euo pipefail

if [ "$#" -ne 3 ]; then
  echo "usage: $0 <snake_case_name> \"<Label>\" <wireKeyPrefix>" >&2
  exit 1
fi

NAME="$1"; LABEL="$2"; KEY="$3"
if ! [[ "$NAME" =~ ^[a-z][a-z0-9_]*$ ]]; then echo "name must be snake_case" >&2; exit 1; fi
if ! [[ "$KEY" =~ ^[a-z][A-Za-z0-9]*$ ]]; then echo "wire key prefix must be camelCase alphanumeric" >&2; exit 1; fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
SRC=crates/dsp-core/src

[ -e "$SRC/effects/$NAME.rs" ] && { echo "$SRC/effects/$NAME.rs already exists" >&2; exit 1; }
grep -q "pub mod $NAME;" "$SRC/effects/mod.rs" && { echo "$NAME is already registered" >&2; exit 1; }

python3 - "$NAME" "$LABEL" "$KEY" <<'PY'
import re, sys
name, label, key = sys.argv[1:4]
pascal = "".join(p.capitalize() for p in name.split("_"))
src = "crates/dsp-core/src"

# ---- next effect id -------------------------------------------------------------------------
mod_path = f"{src}/effects/mod.rs"
mod = open(mod_path).read()
ids = [int(m) for m in re.findall(r"=\s*(\d+)\s*=>", mod)]
next_id = max(ids) + 1

# ---- effect file ----------------------------------------------------------------------------
template = '''//! __LABEL__.
//!
//! TODO: describe the algorithm, what it is modelled on, and any deliberate departures.

use super::{Effect, ParamSpec};
use crate::dsp::math::flush_denormal;
use crate::dsp::{BypassFader, Smoother};

const P_AMOUNT: u8 = 0;
const P_BLEND: u8 = 1;

/// Wire names must be unique across the whole engine and are stored in presets: never rename.
pub const PARAMS: &[ParamSpec] = &[
    ParamSpec::float("__KEY__Amount", P_AMOUNT, 0.0, 1.0, 0.5),
    ParamSpec::float("__KEY__Blend", P_BLEND, 0.0, 1.0, 0.5),
];

pub struct __PASCAL__ {
    amount: Smoother,
    blend: Smoother,
    z: f32,
    // Non-trailing effects pass `0`. Effects with tails pass their longest buffer length so the
    // engine can skip them once the tail has fully decayed.
    bypass: BypassFader,
}

impl __PASCAL__ {
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.max(8_000.0);
        Self {
            amount: Smoother::new(0.5, 20.0, sr),
            blend: Smoother::new(0.5, 15.0, sr),
            z: 0.0,
            bypass: BypassFader::new(sr, 8.0, 0),
        }
    }

    pub fn set_amount(&mut self, v: f32) {
        self.amount.set_target(v.clamp(0.0, 1.0));
    }

    pub fn set_blend(&mut self, v: f32) {
        self.blend.set_target(v.clamp(0.0, 1.0));
    }
}

impl Effect for __PASCAL__ {
    fn process_block(&mut self, buf: &mut [f32]) {
        if self.is_idle() {
            return;
        }
        for s in buf.iter_mut() {
            let lvl = self.bypass.next_level();
            let x = *s;

            // TODO: the actual DSP. This placeholder is a one-pole low-pass.
            let a = 0.05 + 0.9 * self.amount.next();
            self.z = flush_denormal(self.z + a * (x - self.z));
            let wet = self.z;

            let blend = self.blend.next() * lvl; // lvl fades the whole effect in/out
            *s = x * (1.0 - blend) + wet * blend;
        }
    }

    fn reset(&mut self) {
        self.z = 0.0;
        self.bypass.mark_silent();
    }

    fn set_bypassed(&mut self, bypassed: bool) {
        self.bypass.set_bypassed(bypassed);
    }

    fn is_bypassed(&self) -> bool {
        self.bypass.is_bypassed()
    }

    /// Skippable once the bypass fade has finished. Effects with tails must use
    /// `self.bypass.is_idle()` instead and call `self.bypass.track_wet(wet)` per sample.
    fn is_idle(&self) -> bool {
        self.bypass.is_dry()
    }

    fn set_param(&mut self, param: u8, value: f32) {
        if !value.is_finite() {
            return;
        }
        match param {
            P_AMOUNT => self.set_amount(value),
            P_BLEND => self.set_blend(value),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bypassed_effect_is_transparent_and_idle() {
        let mut fx = __PASCAL__::new(48_000.0);
        assert!(fx.is_idle());
        let mut buf = vec![0.3_f32; 256];
        fx.process_block(&mut buf);
        assert!(buf.iter().all(|&v| v == 0.3));
    }

    #[test]
    fn enabled_effect_is_finite_for_hot_input() {
        let mut fx = __PASCAL__::new(48_000.0);
        fx.set_bypassed(false);
        let mut buf: Vec<f32> = (0..4_800).map(|n| 2.0 * (n as f32 * 0.3).sin()).collect();
        fx.process_block(&mut buf);
        assert!(buf.iter().all(|v| v.is_finite()));
    }
}
'''
body = (template.replace("__LABEL__", label).replace("__KEY__", key).replace("__PASCAL__", pascal))
open(f"{src}/effects/{name}.rs", "w").write(body)

# ---- registry -------------------------------------------------------------------------------
mod = mod.replace("pub mod looper;", f"pub mod looper;\npub mod {name};", 1) if False else mod
# keep `pub mod` list alphabetical-ish: insert before the first `pub mod` that sorts after `name`
mods = re.findall(r"^pub mod (\w+);$", mod, re.M)
after = next((m for m in sorted(mods) if m > name), None)
if after:
    mod = mod.replace(f"pub mod {after};", f"pub mod {name};\npub mod {after};", 1)
else:
    last = sorted(mods)[-1]
    mod = mod.replace(f"pub mod {last};", f"pub mod {last};\npub mod {name};", 1)
entry = f'    {pascal:<12} = {next_id:<2} => {name}, "{key}", "{label}";\n'
mod = re.sub(r"(register_effects! \{\n(?:.*\n)*?)(\}\n?)$", lambda m: m.group(1) + entry + m.group(2), mod.rstrip("\n") + "\n", count=1)
open(mod_path, "w").write(mod)

# ---- engine wiring --------------------------------------------------------------------------
lib_path = f"{src}/lib.rs"
lib = open(lib_path).read()
field = name
def rep(old, new):
    global lib
    if old not in lib:
        sys.exit(f"lib.rs anchor not found: {old!r} - wire the engine manually")
    lib = lib.replace(old, new, 1)

rep("    tape_delay::TapeDelay, tone_eq::ToneEq,\n};", f"    tape_delay::TapeDelay, tone_eq::ToneEq, {name}::{pascal},\n}};")
rep("    pub looper: Looper,\n", f"    pub looper: Looper,\n    pub {field}: {pascal},\n")
rep("            looper: Looper::new(sr),\n", f"            looper: Looper::new(sr),\n            {field}: {pascal}::new(sr),\n")
rep("            EffectId::ParametricEq => &mut self.parametric_eq,\n", f"            EffectId::ParametricEq => &mut self.parametric_eq,\n            EffectId::{pascal} => &mut self.{field},\n")
rep("            EffectId::Looper,\n        ];", f"            EffectId::Looper,\n            EffectId::{pascal},\n        ];")
open(lib_path, "w").write(lib)
print(f"Registered {pascal} as effect id {next_id} (key '{key}').")
PY

cargo fmt --version >/dev/null 2>&1 || true
echo
echo "Next steps:"
echo "  1. Implement the DSP in $SRC/effects/$NAME.rs and add your params to PARAMS."
echo "  2. cargo test && cargo run --release --example verify_dsp   (contract tests cover it automatically)"
echo "  3. ./scripts/build-wasm.sh   (regenerates web/src/audio/dsp-schema.json)"
echo "  4. Add UI controls in web/src/main.ts + presets (see .agent/skills/author-dsp-effect/SKILL.md)"
