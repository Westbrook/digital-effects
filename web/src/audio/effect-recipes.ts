import { ChainOrder13, DEFAULT_CHAIN_ORDER, EffectIdNum, MacroTarget, RigPreset } from './presets';

export type NoteSubdivision = '1/2' | '1/4' | '1/8.' | '1/8' | '1/4T' | '1/16';

/** Quarter-note multiplier for delay time: ms = (60000 / bpm) * beats */
export const SUBDIVISION_BEATS: Record<NoteSubdivision, number> = {
  '1/2': 2.0,
  '1/4': 1.0,
  '1/8.': 0.75,
  '1/4T': 2 / 3,
  '1/8': 0.5,
  '1/16': 0.25,
};

export function subdivisionToMs(bpm: number, sub: NoteSubdivision, minMs: number, maxMs: number): number {
  const raw = (60000 / Math.max(40, Math.min(240, bpm))) * SUBDIVISION_BEATS[sub];
  return Math.max(minMs, Math.min(maxMs, Math.round(raw / 5) * 5));
}

export function subdivisionToHz(bpm: number, sub: NoteSubdivision, minHz = 0.1, maxHz = 8): number {
  const hz = (Math.max(40, Math.min(240, bpm)) / 60) / SUBDIVISION_BEATS[sub];
  return Math.max(minHz, Math.min(maxHz, Math.round(hz * 20) / 20));
}

export interface EffectRecipe {
  id: string;
  label: string;
  description: string;
  apply: (rig: RigPreset) => void;
}

/**
 * Curated 1-click trombone-calibrated starting points for multi-parameter effects.
 * Every recipe adjusts coordinated sliders in one click while leaving 100% of
 * underlying parameters live and editable.
 */
export const EFFECT_RECIPES: Partial<Record<EffectIdNum, readonly EffectRecipe[]>> = {
  // Compressor
  4: [
    {
      id: 'gentle',
      label: 'Gentle',
      description: 'Light leveling (28% sustain, 22 ms attack) that preserves brass dynamics',
      apply: (r) => {
        r.compressor.sustain = 0.28;
        r.compressor.attackMs = 22;
        r.compressor.levelDb = 1.0;
        r.compressor.blend = 0.65;
      },
    },
    {
      id: 'punch',
      label: 'Punch',
      description: 'Tight horn presence with medium attack (18 ms) and +3 dB makeup',
      apply: (r) => {
        r.compressor.sustain = 0.52;
        r.compressor.attackMs = 18;
        r.compressor.levelDb = 3.0;
        r.compressor.blend = 0.8;
      },
    },
    {
      id: 'squash',
      label: 'Squash',
      description: 'Heavy limiting (82% sustain, fast 5 ms attack) for synth-like evenness',
      apply: (r) => {
        r.compressor.sustain = 0.82;
        r.compressor.attackMs = 5;
        r.compressor.levelDb = 4.5;
        r.compressor.blend = 0.9;
      },
    },
    {
      id: 'parallel',
      label: 'Parallel',
      description: 'Heavy compression blended 42% wet underneath your natural dry attack',
      apply: (r) => {
        r.compressor.sustain = 0.78;
        r.compressor.attackMs = 6;
        r.compressor.levelDb = 5.0;
        r.compressor.blend = 0.42;
      },
    },
  ],

  // Parametric EQ (12 parameters in 1 click)
  12: [
    {
      id: 'flat',
      label: 'Flat',
      description: 'Reset all 4 parametric bands to 0 dB flat response',
      apply: (r) => {
        r.parametricEq.bands = [
          { freqHz: 110, gainDb: 0, q: 0.75 },
          { freqHz: 420, gainDb: 0, q: 1.4 },
          { freqHz: 1800, gainDb: 0, q: 1.4 },
          { freqHz: 4800, gainDb: 0, q: 0.75 },
        ];
      },
    },
    {
      id: 'warm-horn',
      label: 'Warm',
      description: 'Boost low warmth (+3 dB), dip boxiness, and tame harsh bell highs',
      apply: (r) => {
        r.parametricEq.bands = [
          { freqHz: 130, gainDb: 3.0, q: 0.75 },
          { freqHz: 480, gainDb: -1.5, q: 1.4 },
          { freqHz: 2100, gainDb: 1.5, q: 1.2 },
          { freqHz: 5500, gainDb: -2.5, q: 0.75 },
        ];
      },
    },
    {
      id: 'cut-mix',
      label: 'Cut Mix',
      description: 'Trim low mud and boost 1.9 kHz presence to cut through a loud band',
      apply: (r) => {
        r.parametricEq.bands = [
          { freqHz: 100, gainDb: -2.0, q: 0.8 },
          { freqHz: 360, gainDb: -3.0, q: 1.8 },
          { freqHz: 1900, gainDb: 4.0, q: 1.4 },
          { freqHz: 5200, gainDb: 2.0, q: 0.8 },
        ];
      },
    },
    {
      id: 'radio',
      label: 'Radio',
      description: 'Steep low and high cuts with mid-band hump for lo-fi megaphone tone',
      apply: (r) => {
        r.parametricEq.bands = [
          { freqHz: 260, gainDb: -11.0, q: 0.9 },
          { freqHz: 1100, gainDb: 5.5, q: 1.5 },
          { freqHz: 2400, gainDb: 3.0, q: 1.8 },
          { freqHz: 3800, gainDb: -10.5, q: 0.9 },
        ];
      },
    },
  ],

  // Drive / Synth
  6: [
    {
      id: 'edge',
      label: 'Edge',
      description: 'Subtle tube warmth (Warm OD, 28% drive) for subtle harmonic sheen',
      apply: (r) => {
        r.driveSynth.mode = 0;
        r.driveSynth.drive = 0.28;
        r.driveSynth.toneHz = 4200;
        r.driveSynth.blend = 0.45;
      },
    },
    {
      id: 'grit',
      label: 'Grit',
      description: 'Saturated brass overdrive (Warm OD, 62% drive) with warm 2.8 kHz roll-off',
      apply: (r) => {
        r.driveSynth.mode = 0;
        r.driveSynth.drive = 0.62;
        r.driveSynth.toneHz = 2800;
        r.driveSynth.blend = 0.68;
      },
    },
    {
      id: 'fuzz',
      label: 'Fuzz',
      description: 'Thick Brass Fuzz (72% drive) for aggressive solo sustain',
      apply: (r) => {
        r.driveSynth.mode = 1;
        r.driveSynth.drive = 0.72;
        r.driveSynth.toneHz = 2400;
        r.driveSynth.blend = 0.72;
      },
    },
    {
      id: 'synth-bass',
      label: 'Synth',
      description: 'Square-wave synth clipping filtered at 1.85 kHz for funk bass lines',
      apply: (r) => {
        r.driveSynth.mode = 2;
        r.driveSynth.drive = 0.58;
        r.driveSynth.toneHz = 1850;
        r.driveSynth.blend = 0.55;
      },
    },
  ],

  // Granular Freeze
  3: [
    {
      id: 'cloud',
      label: 'Cloud',
      description: 'Dense ambient delay grains (Delay + Density) for lush pad washes',
      apply: (r) => {
        r.granular.mode = 0;
        r.granular.delayPitch = 0.34;
        r.granular.param = 0.72;
        r.granular.chop = 0.4;
        r.granular.feedback = 0.55;
        r.granular.blend = 0.5;
      },
    },
    {
      id: 'reverse',
      label: 'Reverse',
      description: '88% reverse-playback grains for swelling backwards phrases',
      apply: (r) => {
        r.granular.mode = 2;
        r.granular.delayPitch = 0.24;
        r.granular.param = 0.88;
        r.granular.chop = 0.32;
        r.granular.feedback = 0.48;
        r.granular.blend = 0.55;
      },
    },
    {
      id: 'shimmer',
      label: 'Shimmer',
      description: 'Octave-up (+12 st) dense pitch grains for crystalline harmonic halos',
      apply: (r) => {
        r.granular.mode = 7;
        r.granular.delayPitch = 1.0;
        r.granular.param = 0.68;
        r.granular.chop = 0.42;
        r.granular.feedback = 0.44;
        r.granular.blend = 0.42;
      },
    },
    {
      id: 'stutter',
      label: 'Chop',
      description: 'Scattered short slices with envelope Auto-Freeze for rhythmic glitch stutters',
      apply: (r) => {
        r.granular.mode = 4;
        r.granular.delayPitch = 0.14;
        r.granular.param = 0.62;
        r.granular.chop = 0.72;
        r.granular.feedback = 0.58;
        r.granular.blend = 0.56;
      },
    },
  ],

  // Envelope Filter / Auto-Wah
  13: [
    {
      id: 'mutron',
      label: 'Mutron',
      description: 'Classic funk horn LP sweep with snappy attack and warm resonance (Q 4.2)',
      apply: (r) => {
        r.envFilter.mode = 0;
        r.envFilter.dir = 0;
        r.envFilter.sens = 0.72;
        r.envFilter.freqHz = 240;
        r.envFilter.res = 4.2;
        r.envFilter.decayMs = 145;
        r.envFilter.blend = 0.92;
      },
    },
    {
      id: 'quack',
      label: 'Vocal BP',
      description: 'Talking bandpass formant sweep for expressive mid-range horn quack',
      apply: (r) => {
        r.envFilter.mode = 1;
        r.envFilter.dir = 0;
        r.envFilter.sens = 0.78;
        r.envFilter.freqHz = 420;
        r.envFilter.res = 4.8;
        r.envFilter.decayMs = 165;
        r.envFilter.blend = 0.85;
      },
    },
    {
      id: 'sub-down',
      label: 'Drop Down',
      description: 'Reverse downward LP sweep — loud attacks plunge deep into dark synth bass',
      apply: (r) => {
        r.envFilter.mode = 0;
        r.envFilter.dir = 1;
        r.envFilter.sens = 0.75;
        r.envFilter.freqHz = 1850;
        r.envFilter.res = 3.6;
        r.envFilter.decayMs = 240;
        r.envFilter.blend = 0.9;
      },
    },
  ],

  // Bitcrusher / Lo-Fi
  14: [
    {
      id: 'lofi-12',
      label: '12-Bit',
      description: 'Subtle vintage sampler grit (12 bit, 3x downsample) that keeps warmth intact',
      apply: (r) => {
        r.bitcrusher.mode = 2;
        r.bitcrusher.bits = 12;
        r.bitcrusher.rate = 3;
        r.bitcrusher.drive = 0.22;
        r.bitcrusher.toneHz = 4600;
        r.bitcrusher.blend = 0.55;
      },
    },
    {
      id: 'arcade-8',
      label: '8-Bit',
      description: 'Crunchy chiptune brass (6 bit, 10x downsample) with rounded LPF top end',
      apply: (r) => {
        r.bitcrusher.mode = 0;
        r.bitcrusher.bits = 6;
        r.bitcrusher.rate = 10;
        r.bitcrusher.drive = 0.3;
        r.bitcrusher.toneHz = 5400;
        r.bitcrusher.blend = 0.68;
      },
    },
    {
      id: 'wavefold',
      label: 'Fold',
      description: 'West-coast wavefolded brass fuzz into gritty 7-bit quantization',
      apply: (r) => {
        r.bitcrusher.mode = 1;
        r.bitcrusher.bits = 7;
        r.bitcrusher.rate = 4.5;
        r.bitcrusher.drive = 0.58;
        r.bitcrusher.toneHz = 4200;
        r.bitcrusher.blend = 0.62;
      },
    },
  ],

  // Auto-Swell / Slow Gear
  15: [
    {
      id: 'bowed',
      label: 'Bowed',
      description: 'Silky S-Curve cello/French-horn swell (520 ms) that removes tongue attack',
      apply: (r) => {
        r.swell.curve = 2;
        r.swell.attackMs = 520;
        r.swell.sens = 0.68;
        r.swell.releaseMs = 280;
        r.swell.blend = 1.0;
      },
    },
    {
      id: 'fast-violin',
      label: 'Violin',
      description: 'Quick 180 ms bowed entrance for melodic lines and lyrical phrasing',
      apply: (r) => {
        r.swell.curve = 1;
        r.swell.attackMs = 180;
        r.swell.sens = 0.72;
        r.swell.releaseMs = 160;
        r.swell.blend = 1.0;
      },
    },
    {
      id: 'pad-bloom',
      label: 'Bloom',
      description: 'Long 1.25 s ambient pad swell designed to feed straight into Reverb or H9',
      apply: (r) => {
        r.swell.curve = 2;
        r.swell.attackMs = 1250;
        r.swell.sens = 0.74;
        r.swell.releaseMs = 450;
        r.swell.blend = 1.0;
      },
    },
  ],

  // Reverb
  2: [
    {
      id: 'room',
      label: 'Room',
      description: 'Short, intimate studio room (32% decay, 8 ms pre-delay) for dry realism',
      apply: (r) => {
        r.reverb.decay = 0.32;
        r.reverb.damping = 0.55;
        r.reverb.preDelayMs = 8;
        r.reverb.modDepth = 0.12;
        r.reverb.blend = 0.22;
      },
    },
    {
      id: 'plate',
      label: 'Plate',
      description: 'Bright, dense studio plate reverb (58% decay, low damping)',
      apply: (r) => {
        r.reverb.decay = 0.58;
        r.reverb.damping = 0.25;
        r.reverb.preDelayMs = 16;
        r.reverb.modDepth = 0.22;
        r.reverb.blend = 0.32;
      },
    },
    {
      id: 'hall',
      label: 'Hall',
      description: 'Balanced concert hall (72% decay, 28 ms pre-delay) for classic horn space',
      apply: (r) => {
        r.reverb.decay = 0.72;
        r.reverb.damping = 0.4;
        r.reverb.preDelayMs = 28;
        r.reverb.modDepth = 0.32;
        r.reverb.blend = 0.38;
      },
    },
    {
      id: 'cathedral',
      label: 'Cathedral',
      description: 'Huge modulated cavern (92% decay, 45 ms pre-delay) for ambient swells',
      apply: (r) => {
        r.reverb.decay = 0.92;
        r.reverb.damping = 0.3;
        r.reverb.preDelayMs = 45;
        r.reverb.modDepth = 0.55;
        r.reverb.blend = 0.52;
      },
    },
  ],

  // Spatial H9
  10: [
    {
      id: 'shimmer',
      label: 'Air Shimmer',
      description: 'Octave + fifth pitch-shifted reverb tank for ethereal ascending tails',
      apply: (r) => {
        r.spatialH9.mode = 0;
        r.spatialH9.size = 0.68;
        r.spatialH9.decay = 0.8;
        r.spatialH9.pitchAmount = 0.58;
        r.spatialH9.modDepth = 0.45;
        r.spatialH9.toneHz = 7200;
        r.spatialH9.blend = 0.44;
      },
    },
    {
      id: 'blackhole',
      label: 'Blackhole',
      description: 'Massive gravity-bloom reverb with sub-octave swell feedback',
      apply: (r) => {
        r.spatialH9.mode = 1;
        r.spatialH9.size = 0.82;
        r.spatialH9.decay = 0.9;
        r.spatialH9.pitchAmount = 0.65;
        r.spatialH9.modDepth = 0.55;
        r.spatialH9.toneHz = 5400;
        r.spatialH9.blend = 0.52;
      },
    },
    {
      id: 'pitch-echo',
      label: 'Pitch Echo',
      description: 'Dual cross-coupled pitch-shifted delays (octave & fifth) with tap modulation',
      apply: (r) => {
        r.spatialH9.mode = 2;
        r.spatialH9.size = 0.38;
        r.spatialH9.decay = 0.58;
        r.spatialH9.pitchAmount = 0.52;
        r.spatialH9.modDepth = 0.3;
        r.spatialH9.toneHz = 6200;
        r.spatialH9.blend = 0.45;
      },
    },
  ],
};

/** Musical Ring Mod carrier snaps centered on concert Bb (trombone home key) + tremolo. */
export const RING_FREQ_SNAPS = [
  { label: 'Trem 6', hz: 6 },
  { label: 'Bb1', hz: 58 },
  { label: 'Bb2', hz: 117 },
  { label: 'F3', hz: 175 },
  { label: 'Bb3', hz: 233 },
  { label: 'A4', hz: 440 },
] as const;

/** 1-click signal-chain routing topologies. */
export const CHAIN_TEMPLATES: readonly { id: string; label: string; description: string; order: ChainOrder13 }[] = [
  {
    id: 'default',
    label: 'Standard Brass',
    description: 'Dynamics, Swell & Auto-Wah → EQ → Pitch/Drive/Lo-Fi/Mod → Delays/Granular → Reverb/H9 → Looper',
    order: [...DEFAULT_CHAIN_ORDER],
  },
  {
    id: 'ambient-preverb',
    label: 'Ambient Pre-Verb',
    description: 'Places Swell, Reverb & H9 before Drive, Lo-Fi and Delays for dense shoegaze washes',
    order: [4, 15, 5, 12, 0, 2, 10, 13, 6, 14, 1, 7, 8, 9, 3, 11],
  },
  {
    id: 'synth-front',
    label: 'Synth Front-End',
    description: 'Routes Pitch, Drive, Bitcrusher, Ring Mod & Auto-Wah first for bold synth tracking',
    order: [0, 6, 14, 1, 13, 4, 15, 5, 12, 7, 8, 9, 3, 2, 10, 11],
  },
  {
    id: 'post-looper',
    label: 'Post-Looper FX',
    description: 'Captures clean horn loops early, then processes loop playback through Auto-Wah, Lo-Fi, Granular & H9',
    order: [4, 15, 5, 12, 0, 6, 11, 13, 14, 1, 7, 8, 9, 3, 2, 10],
  },
];

/** Best expressive X/Y macro pair per effect for 1-click Auto-Map. */
export const EFFECT_AUTO_MACROS: Partial<Record<EffectIdNum, [MacroTarget['param'], MacroTarget['param']]>> = {
  0: ['pitchSemitones', 'pitchBlend'],
  1: ['ringFreqHz', 'ringBlend'],
  2: ['reverbDecay', 'reverbBlend'],
  3: ['granularDelayPitch', 'granularFeedback'],
  6: ['driveAmount', 'reverbBlend'],
  7: ['modRateHz', 'delayFeedback'],
  8: ['delayTimeMs', 'delayFeedback'],
  9: ['tapeTimeMs', 'tapeRepeats'],
  10: ['h9Size', 'h9Decay'],
  11: ['looperMix', 'looperDubFeedback'],
  13: ['envFilterFreqHz', 'envFilterRes'],
  14: ['crushBits', 'crushRate'],
  15: ['swellAttackMs', 'reverbBlend'],
};

/** Neutral musical defaults used by per-effect Reset and slider double-click. */
export function resetSingleEffectOnRig(rig: RigPreset, id: EffectIdNum): void {
  switch (id) {
    case 0:
      rig.pitch = { ...rig.pitch, semitones: -12, blend: 0.45, toneHz: 4500 };
      break;
    case 1:
      rig.ring = { ...rig.ring, freqHz: 117, waveform: 0, envMod: 0.25, blend: 0.45 };
      break;
    case 2:
      rig.reverb = { ...rig.reverb, decay: 0.65, damping: 0.4, preDelayMs: 20, modDepth: 0.25, blend: 0.32, trails: true };
      break;
    case 3:
      rig.granular = {
        ...rig.granular,
        mode: 0,
        blend: 0.48,
        feedback: 0.5,
        delayPitch: 0.3,
        param: 0.5,
        chop: 0.35,
        freeze: false,
        trails: true,
      };
      break;
    case 4:
      rig.compressor = { ...rig.compressor, sustain: 0.4, attackMs: 14, levelDb: 2, blend: 0.7 };
      break;
    case 5:
      rig.toneEq = { ...rig.toneEq, lowDb: 0, midDb: 0, highDb: 0, voicing: 0 };
      break;
    case 6:
      rig.driveSynth = { ...rig.driveSynth, mode: 0, drive: 0.45, toneHz: 3200, blend: 0.55 };
      break;
    case 7:
      rig.modulation = { ...rig.modulation, mode: 0, rateHz: 1.2, depth: 0.55, feedback: 0.25, blend: 0.45 };
      break;
    case 8:
      rig.delay = { ...rig.delay, timeMs: 360, feedback: 0.42, toneHz: 4200, blend: 0.35, trails: true };
      break;
    case 9:
      rig.tapeDelay = {
        ...rig.tapeDelay,
        headMode: 1,
        timeMs: 380,
        repeats: 0.48,
        wowFlutter: 0.35,
        tapeAge: 0.4,
        blend: 0.42,
        trails: true,
      };
      break;
    case 10:
      rig.spatialH9 = {
        ...rig.spatialH9,
        mode: 0,
        size: 0.65,
        decay: 0.78,
        pitchAmount: 0.55,
        modDepth: 0.45,
        toneHz: 6800,
        blend: 0.45,
        trails: true,
      };
      break;
    case 11:
      rig.looper = {
        ...rig.looper,
        sync: true,
        dubFeedback: 0.95,
        mix: 1.0,
        track0Level: 0.95,
        track1Level: 0.95,
        track0Rev: false,
        track1Rev: false,
        track0Half: false,
        track1Half: false,
      };
      break;
    case 12:
      rig.parametricEq = {
        ...rig.parametricEq,
        bands: [
          { freqHz: 110, gainDb: 0, q: 0.75 },
          { freqHz: 420, gainDb: 0, q: 1.4 },
          { freqHz: 1800, gainDb: 0, q: 1.4 },
          { freqHz: 4800, gainDb: 0, q: 0.75 },
        ],
      };
      break;
    case 13:
      rig.envFilter = { ...rig.envFilter, mode: 0, dir: 0, sens: 0.62, freqHz: 280, res: 3.2, decayMs: 180, blend: 0.85 };
      break;
    case 14:
      rig.bitcrusher = { ...rig.bitcrusher, mode: 0, bits: 7, rate: 6, drive: 0.25, toneHz: 5200, blend: 0.55 };
      break;
    case 15:
      rig.swell = { ...rig.swell, curve: 2, attackMs: 420, sens: 0.62, releaseMs: 260, blend: 1.0 };
      break;
  }
}

/** Human-readable unit formatting for X/Y macro target readouts. */
export function formatMacroValue(param: MacroTarget['param'], value: number): string {
  switch (param) {
    case 'pitchSemitones':
      return `${value >= 0 ? '+' : ''}${value.toFixed(1)} st`;
    case 'ringFreqHz':
    case 'envFilterFreqHz':
      return `${Math.round(value)} Hz`;
    case 'envFilterRes':
      return value.toFixed(2);
    case 'crushBits':
      return `${value.toFixed(1)} bit`;
    case 'crushRate':
      return `${value.toFixed(1)}x`;
    case 'modRateHz':
      return `${value.toFixed(2)} Hz`;
    case 'delayTimeMs':
    case 'tapeTimeMs':
    case 'swellAttackMs':
      return `${Math.round(value)} ms`;
    default:
      return `${Math.round(value * 100)}%`;
  }
}

/** Map a macro parameter to its owning effect ID so the UI can flag bypassed targets. */
export function macroOwnerEffectId(param: MacroTarget['param']): EffectIdNum {
  if (param.startsWith('pitch')) return 0;
  if (param.startsWith('ring')) return 1;
  if (param.startsWith('reverb')) return 2;
  if (param.startsWith('granular')) return 3;
  if (param.startsWith('drive')) return 6;
  if (param.startsWith('mod')) return 7;
  if (param.startsWith('delay')) return 8;
  if (param.startsWith('tape')) return 9;
  if (param.startsWith('h9')) return 10;
  if (param.startsWith('envFilter')) return 13;
  if (param.startsWith('crush')) return 14;
  if (param.startsWith('swell')) return 15;
  return 11;
}
