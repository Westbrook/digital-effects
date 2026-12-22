pub mod compressor;
pub mod delay;
pub mod drive_synth;
pub mod granular;
pub mod looper;
pub mod modulation;
pub mod parametric_eq;
pub mod pitch_octave;
pub mod reverb;
pub mod ring_mod;
pub mod spatial_h9;
pub mod tape_delay;
pub mod tone_eq;

#[repr(u8)]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum EffectId {
    PitchOctave = 0,
    RingMod = 1,
    Reverb = 2,
    Granular = 3,
    Compressor = 4,
    ToneEq = 5,
    DriveSynth = 6,
    Modulation = 7,
    Delay = 8,
    TapeDelay = 9,
    SpatialH9 = 10,
    Looper = 11,
    ParametricEq = 12,
}

impl EffectId {
    pub fn from_u8(v: u8) -> Option<Self> {
        match v {
            0 => Some(Self::PitchOctave),
            1 => Some(Self::RingMod),
            2 => Some(Self::Reverb),
            3 => Some(Self::Granular),
            4 => Some(Self::Compressor),
            5 => Some(Self::ToneEq),
            6 => Some(Self::DriveSynth),
            7 => Some(Self::Modulation),
            8 => Some(Self::Delay),
            9 => Some(Self::TapeDelay),
            10 => Some(Self::SpatialH9),
            11 => Some(Self::Looper),
            12 => Some(Self::ParametricEq),
            _ => None,
        }
    }
}
