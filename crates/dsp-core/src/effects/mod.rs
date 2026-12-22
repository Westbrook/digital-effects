pub mod granular;
pub mod pitch_octave;
pub mod reverb;
pub mod ring_mod;

#[repr(u8)]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum EffectId {
    PitchOctave = 0,
    RingMod = 1,
    Reverb = 2,
    Granular = 3,
}

impl EffectId {
    pub fn from_u8(v: u8) -> Option<Self> {
        match v {
            0 => Some(Self::PitchOctave),
            1 => Some(Self::RingMod),
            2 => Some(Self::Reverb),
            3 => Some(Self::Granular),
            _ => None,
        }
    }
}
