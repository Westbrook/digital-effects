//! Effect registry, the [`Effect`] trait, and parameter metadata.
//!
//! # Adding an effect (checklist)
//! 1. Create `effects/<name>.rs` implementing [`Effect`] and exporting `pub const PARAMS: &[ParamSpec]`.
//! 2. Add one line to the `register_effects!` invocation below.
//! 3. Add the field to `DspEngine` (and one arm in `DspEngine::effect_mut`) in `lib.rs`.
//! 4. `cargo run --example export_schema > web/src/audio/dsp-schema.json` (done by `build-wasm.sh`).
//!
//! The WASM ABI (`dsp_set_param`, `dsp_set_effect_bypass`, `dsp_clear_effect`, chain order) and
//! the AudioWorklet parameter table are generated from this registry, so nothing else in the
//! Rust/worklet plumbing needs to change.

pub mod bitcrusher;
pub mod compressor;
pub mod delay;
pub mod drive_synth;
pub mod env_filter;
pub mod granular;
pub mod looper;
pub mod modulation;
pub mod parametric_eq;
pub mod pitch_octave;
pub mod reverb;
pub mod ring_mod;
pub mod spatial_h9;
pub mod swell;
pub mod tape_delay;
pub mod tone_eq;

/// How the UI should interpret a parameter value.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum ParamKind {
    Float,
    /// Integer-valued enumeration (mode selectors, waveforms, voicings).
    Choice,
    Bool,
}

impl ParamKind {
    pub fn as_str(self) -> &'static str {
        match self {
            ParamKind::Float => "float",
            ParamKind::Choice => "choice",
            ParamKind::Bool => "bool",
        }
    }
}

/// Static description of one automatable parameter.
#[derive(Copy, Clone, Debug)]
pub struct ParamSpec {
    /// Wire name used by the web client (`setParam('pitchSemitones', …)`).
    pub name: &'static str,
    /// Index passed to [`Effect::set_param`].
    pub id: u8,
    pub min: f32,
    pub max: f32,
    pub default: f32,
    pub kind: ParamKind,
    /// Human-readable control label (falls back to `name` when empty).
    pub label: &'static str,
    /// Display unit (`"%"`, `"ms"`, `"Hz"`, `"dB"`, `"st"`, or `""`).
    pub unit: &'static str,
    /// Suggested slider step (`0.0` lets the UI derive a sensible step from range).
    pub step: f32,
    /// Option labels for [`ParamKind::Choice`].
    pub choices: &'static [&'static str],
}

impl ParamSpec {
    pub const fn float(name: &'static str, id: u8, min: f32, max: f32, default: f32) -> Self {
        Self { name, id, min, max, default, kind: ParamKind::Float, label: name, unit: "", step: 0.0, choices: &[] }
    }
    pub const fn choice(name: &'static str, id: u8, max: u8, default: u8) -> Self {
        Self {
            name,
            id,
            min: 0.0,
            max: max as f32,
            default: default as f32,
            kind: ParamKind::Choice,
            label: name,
            unit: "",
            step: 1.0,
            choices: &[],
        }
    }
    pub const fn boolean(name: &'static str, id: u8, default: bool) -> Self {
        Self {
            name,
            id,
            min: 0.0,
            max: 1.0,
            default: if default { 1.0 } else { 0.0 },
            kind: ParamKind::Bool,
            label: name,
            unit: "",
            step: 1.0,
            choices: &[],
        }
    }

    pub const fn ui(mut self, label: &'static str, unit: &'static str, step: f32) -> Self {
        self.label = label;
        self.unit = unit;
        self.step = step;
        self
    }

    pub const fn choices(mut self, label: &'static str, choices: &'static [&'static str]) -> Self {
        self.label = label;
        self.choices = choices;
        self
    }

    pub const fn label(mut self, label: &'static str) -> Self {
        self.label = label;
        self
    }
}

/// Every effect in the chain implements this trait. The engine only ever talks to effects
/// through it, so there is no per-effect `match` in the hot path.
pub trait Effect {
    /// Process `buf` in place. Must be allocation-free and must not panic.
    fn process_block(&mut self, buf: &mut [f32]);

    /// Wipe all internal audio state (delay lines, filters, loops…). Called by the per-effect
    /// Clear button and the panic button. Must leave the effect silent.
    fn reset(&mut self);

    /// Click-free bypass. Trailing effects stop *taking input* but keep ringing out.
    fn set_bypassed(&mut self, bypassed: bool);
    fn is_bypassed(&self) -> bool;

    /// Generic parameter entry point (ids come from the effect's `PARAMS`). Values are clamped
    /// by the effect; NaN/Inf must be ignored.
    fn set_param(&mut self, param: u8, value: f32);

    /// True when the effect is bypassed, has finished fading out and has nothing audible left to
    /// play, so the engine can skip it entirely. Required (no default) because the correct answer
    /// depends on the fade and the tail: use `BypassFader::is_dry()` for effects without tails and
    /// `BypassFader::is_idle()` for effects that ring out. Returning `is_bypassed()` here would
    /// skip the effect before its fade-out ran and click.
    fn is_idle(&self) -> bool;

    /// Called instead of `process_block` for the audio an idle effect is skipping, so effects
    /// that depend on recent input history (chorus/flanger delay lines, envelope trackers, pitch
    /// detectors) can stay warm and engage without a start-up transient. The buffer is the
    /// effect's would-be input and must not be modified. Defaults to doing nothing.
    fn observe_idle(&mut self, _input: &[f32]) {}
}

/// Static description of an effect, used to generate the web schema and the contract tests.
#[derive(Copy, Clone, Debug)]
pub struct EffectSpec {
    pub id: EffectId,
    pub key: &'static str,
    pub label: &'static str,
    pub category: &'static str,
    pub params: &'static [ParamSpec],
}

macro_rules! register_effects {
    ( $( $variant:ident = $num:literal => $module:ident, $key:literal, $label:literal, $cat:literal; )* ) => {
        /// Stable numeric identifiers (shared with the web client and saved presets).
        #[repr(u8)]
        #[derive(Copy, Clone, Debug, PartialEq, Eq)]
        pub enum EffectId {
            $( $variant = $num, )*
        }

        /// Number of effects in the chain (derived from the registry).
        pub const NUM_EFFECTS: usize = [$( $num ),*].len();

        impl EffectId {
            pub const ALL: [EffectId; NUM_EFFECTS] = [ $( EffectId::$variant, )* ];

            pub fn from_u8(v: u8) -> Option<Self> {
                match v {
                    $( $num => Some(EffectId::$variant), )*
                    _ => None,
                }
            }

            pub fn key(self) -> &'static str {
                match self { $( EffectId::$variant => $key, )* }
            }

            pub fn label(self) -> &'static str {
                match self { $( EffectId::$variant => $label, )* }
            }

            pub fn category(self) -> &'static str {
                match self { $( EffectId::$variant => $cat, )* }
            }
        }

        /// Schema for every registered effect, ordered by registration.
        pub const EFFECT_SPECS: [EffectSpec; NUM_EFFECTS] = [
            $( EffectSpec { id: EffectId::$variant, key: $key, label: $label, category: $cat, params: $module::PARAMS }, )*
        ];
    };
}

register_effects! {
    PitchOctave  = 0  => pitch_octave,  "pitch",      "Pitch / Octave",   "Pitch";
    RingMod      = 1  => ring_mod,      "ring",       "Ring Mod",         "Modulation";
    Reverb       = 2  => reverb,        "reverb",     "Reverb",           "Space";
    Granular     = 3  => granular,      "granular",   "Granular Freeze",  "Texture";
    Compressor   = 4  => compressor,    "compressor", "Compressor",       "Dynamics";
    ToneEq       = 5  => tone_eq,       "toneEq",     "Tone EQ",          "Filter";
    DriveSynth   = 6  => drive_synth,   "drive",      "Drive / Synth",    "Drive";
    Modulation   = 7  => modulation,    "modulation", "Modulation",       "Modulation";
    Delay        = 8  => delay,         "delay",      "Delay",            "Time";
    TapeDelay    = 9  => tape_delay,    "tape",       "Tape Delay",       "Time";
    SpatialH9    = 10 => spatial_h9,    "h9",         "Spatial H9",       "Space";
    Looper       = 11 => looper,        "looper",     "Looper",           "Loop";
    ParametricEq = 12 => parametric_eq, "peq",        "Parametric EQ",    "Filter";
    EnvFilter    = 13 => env_filter,    "envFilter",  "Envelope Filter",  "Filter";
    Bitcrusher   = 14 => bitcrusher,    "bitcrusher", "Bitcrusher",       "Texture";
    Swell        = 15 => swell,         "swell",      "Auto-Swell",       "Dynamics";
}
