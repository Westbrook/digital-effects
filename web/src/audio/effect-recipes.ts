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

  // Reverb
  2: [
    {
      id: 'room',
      label: 'Room',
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
export const CHAIN_TEMPLATES: readonly { id: string; label: string; order: ChainOrder13 }[] = [
  {
    id: 'default',
    label: 'Standard Brass',
    order: [...DEFAULT_CHAIN_ORDER],
  },
  {
    id: 'ambient-preverb',
    label: 'Ambient Pre-Verb',
    // Reverb & H9 feed into Drive/Mod/Delay for shoegaze wash
    order: [4, 5, 12, 0, 2, 10, 6, 1, 7, 8, 9, 3, 11],
  },
  {
    id: 'synth-front',
    label: 'Synth Front-End',
    // Pitch + Drive + Ring upfront before EQ/Comp sculpting
    order: [0, 6, 1, 4, 5, 12, 7, 8, 9, 3, 2, 10, 11],
  },
  {
    id: 'post-looper',
    label: 'Post-Looper FX',
    // Capture clean horn loops, then mangle playback with Granular/Tape/H9
    order: [4, 5, 12, 0, 6, 11, 1, 7, 8, 9, 3, 2, 10],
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
  }
}

/** Human-readable unit formatting for X/Y macro target readouts. */
export function formatMacroValue(param: MacroTarget['param'], value: number): string {
  switch (param) {
    case 'pitchSemitones':
      return `${value >= 0 ? '+' : ''}${value.toFixed(1)} st`;
    case 'ringFreqHz':
      return `${Math.round(value)} Hz`;
    case 'modRateHz':
      return `${value.toFixed(2)} Hz`;
    case 'delayTimeMs':
    case 'tapeTimeMs':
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
  return 11;
}
