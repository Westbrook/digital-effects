//! Reusable DSP building blocks shared by every effect.
//!
//! Adding a new effect? Reach for these before hand-rolling filters or delay lines:
//!
//! | Need                                   | Use                                   |
//! |----------------------------------------|---------------------------------------|
//! | Fast sin/tanh/exp/log, soft clip       | [`math`]                              |
//! | Zipper-free parameters                 | [`smooth::Smoother`], [`smooth::SlewSmoother`] |
//! | EQ / filters with click-free ramping   | [`biquad::Biquad`] + [`biquad::Coeffs`] |
//! | Delay buffers (Hermite / allpass read) | [`delay_line::DelayLine`]             |
//! | LFOs, drift noise, click-free bypass   | [`modulation`]                        |
//! | Non-linear stages without aliasing     | [`oversample::Oversampler2x`]         |
//! | Pitch shifting / pitch tracking        | [`pitch_shift`]                       |
//! | Reverb tanks and diffusers             | [`reverb_blocks`]                     |

pub mod biquad;
pub mod delay_line;
pub mod math;
pub mod modulation;
pub mod oversample;
pub mod pitch_shift;
pub mod reverb_blocks;
pub mod smooth;

pub use biquad::{Biquad, Coeffs};
pub use delay_line::DelayLine;
pub use math::*;
pub use modulation::{BypassFader, Phasor, SmoothNoise};
pub use oversample::{IntDelay, Oversampler2x, OVERSAMPLE_LATENCY};
pub use smooth::{SlewSmoother, Smoother};
