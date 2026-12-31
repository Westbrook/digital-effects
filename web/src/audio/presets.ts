export type EffectIdNum = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15;

export const GRANULAR_MODES = [
  'Delay + Density',
  'Delay + LFO',
  'Delay + Reverse',
  'Delay + Rnd Pitch',
  'Delay + Random',
  'Pitch + Detune',
  'Pitch + LFO',
  'Pitch + Density',
] as const;

export const EQ_VOICINGS = ['Flat', 'Warm Horn', 'Presence', 'Sub-Scoop'] as const;
export const DRIVE_MODES = ['Warm OD', 'Brass Fuzz', 'Square Synth'] as const;
export const MOD_MODES = ['Chorus', 'Flanger', 'Phaser', 'Tremolo'] as const;
export const TAPE_HEAD_MODES = ['Fixed', 'Multi-Head', 'Sound-on-Sound'] as const;
export const H9_MODES = ['Shimmer', 'Blackhole', 'Dual Pitch Delay'] as const;

export interface MacroTarget {
  param:
    | 'pitchSemitones'
    | 'pitchBlend'
    | 'ringFreqHz'
    | 'ringBlend'
    | 'reverbDecay'
    | 'reverbBlend'
    | 'granularDelayPitch'
    | 'granularParam'
    | 'granularChop'
    | 'granularDelayScatter'
    | 'granularPitchSpread'
    | 'granularTriggerJitter'
    | 'granularFeedback'
    | 'granularBlend'
    | 'driveAmount'
    | 'modRateHz'
    | 'delayTimeMs'
    | 'delayFeedback'
    | 'tapeTimeMs'
    | 'tapeRepeats'
    | 'tapeWowFlutter'
    | 'tapeAge'
    | 'tapeBlend'
    | 'h9Size'
    | 'h9Decay'
    | 'h9PitchAmount'
    | 'h9ModDepth'
    | 'h9Blend'
    | 'looperMix'
    | 'looperDubFeedback'
    | 'envFilterFreqHz'
    | 'envFilterRes'
    | 'crushBits'
    | 'crushRate'
    | 'swellAttackMs';
  label: string;
  min: number;
  max: number;
}

export const MACRO_TARGETS: MacroTarget[] = [
  { param: 'granularDelayPitch', label: 'Granular Delay / Pitch', min: 0, max: 1 },
  { param: 'granularParam', label: 'Granular Mode Param', min: 0, max: 1 },
  { param: 'granularChop', label: 'Granular Chop / Auto-Freeze', min: 0, max: 1 },
  { param: 'granularDelayScatter', label: 'Granular Delay Scatter (±)', min: 0, max: 1 },
  { param: 'granularPitchSpread', label: 'Granular Pitch Spread (±)', min: 0, max: 1 },
  { param: 'granularTriggerJitter', label: 'Granular Trigger Jitter', min: 0, max: 1 },
  { param: 'granularFeedback', label: 'Granular Feedback', min: 0, max: 0.92 },
  { param: 'granularBlend', label: 'Granular Blend', min: 0, max: 1 },
  { param: 'pitchSemitones', label: 'Pitch Semitones', min: -24, max: 12 },
  { param: 'pitchBlend', label: 'Pitch Blend', min: 0, max: 1 },
  { param: 'ringFreqHz', label: 'Ring Mod Freq (Hz)', min: 15, max: 800 },
  { param: 'ringBlend', label: 'Ring Mod Blend', min: 0, max: 1 },
  { param: 'driveAmount', label: 'Drive / Fuzz Amount', min: 0, max: 1 },
  { param: 'envFilterFreqHz', label: 'Env Filter Cutoff (Hz)', min: 80, max: 2500 },
  { param: 'envFilterRes', label: 'Env Filter Resonance (Q)', min: 0.6, max: 8.0 },
  { param: 'crushBits', label: 'Bitcrusher Depth (bit)', min: 2, max: 16 },
  { param: 'crushRate', label: 'Bitcrusher Downsample (x)', min: 1, max: 32 },
  { param: 'swellAttackMs', label: 'Auto-Swell Attack (ms)', min: 20, max: 2500 },
  { param: 'modRateHz', label: 'Modulation Rate (Hz)', min: 0.1, max: 8.0 },
  { param: 'delayTimeMs', label: 'Delay Time (ms)', min: 40, max: 1500 },
  { param: 'delayFeedback', label: 'Delay Feedback', min: 0, max: 0.92 },
  { param: 'tapeTimeMs', label: 'Tape Delay Time (ms)', min: 60, max: 1500 },
  { param: 'tapeRepeats', label: 'Tape Repeats', min: 0, max: 0.95 },
  { param: 'tapeWowFlutter', label: 'Tape Wow & Flutter', min: 0, max: 1 },
  { param: 'tapeAge', label: 'Tape Age', min: 0, max: 1 },
  { param: 'tapeBlend', label: 'Tape Blend', min: 0, max: 1 },
  { param: 'h9Size', label: 'H9 Space Size', min: 0, max: 1 },
  { param: 'h9Decay', label: 'H9 Space Decay', min: 0.05, max: 0.99 },
  { param: 'h9PitchAmount', label: 'H9 Shimmer / Pitch', min: 0, max: 1 },
  { param: 'h9ModDepth', label: 'H9 Orbital Mod', min: 0, max: 1 },
  { param: 'h9Blend', label: 'H9 Blend', min: 0, max: 1 },
  { param: 'looperMix', label: 'Looper Mix', min: 0, max: 1.5 },
  { param: 'looperDubFeedback', label: 'Looper Dub Retention', min: 0.3, max: 1 },
  { param: 'reverbDecay', label: 'Reverb Decay', min: 0.1, max: 0.96 },
  { param: 'reverbBlend', label: 'Reverb Blend', min: 0, max: 0.9 },
];

export type ChainOrder13 = EffectIdNum[];

export const DEFAULT_CHAIN_ORDER: ChainOrder13 = [4, 15, 13, 5, 12, 0, 6, 14, 1, 7, 8, 9, 3, 2, 10, 11];

export interface ParametricBandConfig {
  freqHz: number;
  gainDb: number;
  q: number;
}

export interface RigPreset {
  id: string;
  name: string;
  tag: string;
  chainOrder: ChainOrder13;
  compressor: { bypassed: boolean; sustain: number; attackMs: number; levelDb: number; blend: number };
  toneEq: { bypassed: boolean; lowDb: number; midDb: number; highDb: number; voicing: number };
  parametricEq: {
    bypassed: boolean;
    bands: [ParametricBandConfig, ParametricBandConfig, ParametricBandConfig, ParametricBandConfig];
  };
  pitch: { bypassed: boolean; semitones: number; blend: number; toneHz: number };
  driveSynth: { bypassed: boolean; mode: number; drive: number; toneHz: number; blend: number };
  ring: { bypassed: boolean; freqHz: number; waveform: 0 | 1; envMod: number; blend: number };
  modulation: { bypassed: boolean; mode: number; rateHz: number; depth: number; feedback: number; blend: number };
  delay: { bypassed: boolean; timeMs: number; feedback: number; toneHz: number; blend: number; trails: boolean };
  tapeDelay: {
    bypassed: boolean;
    headMode: number;
    timeMs: number;
    repeats: number;
    wowFlutter: number;
    tapeAge: number;
    blend: number;
    trails: boolean;
  };
  granular: {
    bypassed: boolean;
    mode: number;
    blend: number;
    feedback: number;
    delayPitch: number;
    param: number;
    chop: number;
    freeze: boolean;
    trails: boolean;
    delayScatter?: number;
    pitchSpread?: number;
    triggerJitter?: number;
  };
  reverb: {
    bypassed: boolean;
    decay: number;
    damping: number;
    preDelayMs: number;
    modDepth: number;
    blend: number;
    trails: boolean;
  };
  spatialH9: {
    bypassed: boolean;
    mode: number;
    size: number;
    decay: number;
    pitchAmount: number;
    modDepth: number;
    toneHz: number;
    blend: number;
    trails: boolean;
  };
  looper: {
    bypassed: boolean;
    sync: boolean;
    dubFeedback: number;
    mix: number;
    track0Level: number;
    track1Level: number;
    track0Rev: boolean;
    track1Rev: boolean;
    track0Half: boolean;
    track1Half: boolean;
  };
  envFilter: {
    bypassed: boolean;
    mode: number;
    dir: number;
    sens: number;
    freqHz: number;
    res: number;
    decayMs: number;
    blend: number;
  };
  bitcrusher: {
    bypassed: boolean;
    mode: number;
    bits: number;
    rate: number;
    drive: number;
    toneHz: number;
    blend: number;
  };
  swell: {
    bypassed: boolean;
    curve: number;
    attackMs: number;
    sens: number;
    releaseMs: number;
    blend: number;
  };
  macroX: MacroTarget['param'];
  macroY: MacroTarget['param'];
}

const baseBlocks = () => ({
  compressor: { bypassed: false, sustain: 0.4, attackMs: 14, levelDb: 2, blend: 0.7 },
  toneEq: { bypassed: true, lowDb: 0, midDb: 0, highDb: 0, voicing: 1 },
  parametricEq: {
    bypassed: true,
    bands: [
      { freqHz: 110, gainDb: 0, q: 0.75 },
      { freqHz: 420, gainDb: 0, q: 1.4 },
      { freqHz: 1800, gainDb: 0, q: 1.4 },
      { freqHz: 4800, gainDb: 0, q: 0.75 },
    ] as [ParametricBandConfig, ParametricBandConfig, ParametricBandConfig, ParametricBandConfig],
  },
  pitch: { bypassed: true, semitones: -12, blend: 0.45, toneHz: 4500 },
  driveSynth: { bypassed: true, mode: 0, drive: 0.45, toneHz: 3200, blend: 0.55 },
  ring: { bypassed: true, freqHz: 110, waveform: 0 as 0 | 1, envMod: 0.25, blend: 0.45 },
  modulation: { bypassed: true, mode: 0, rateHz: 1.2, depth: 0.55, feedback: 0.25, blend: 0.45 },
  delay: { bypassed: true, timeMs: 360, feedback: 0.42, toneHz: 4200, blend: 0.35, trails: true },
  tapeDelay: {
    bypassed: true,
    headMode: 1,
    timeMs: 380,
    repeats: 0.48,
    wowFlutter: 0.35,
    tapeAge: 0.4,
    blend: 0.42,
    trails: true,
  },
  granular: {
    bypassed: true,
    mode: 0,
    blend: 0.48,
    feedback: 0.5,
    delayPitch: 0.3,
    param: 0.5,
    chop: 0.35,
    freeze: false,
    trails: true,
  },
  reverb: { bypassed: false, decay: 0.65, damping: 0.4, preDelayMs: 20, modDepth: 0.25, blend: 0.32, trails: true },
  spatialH9: {
    bypassed: true,
    mode: 0,
    size: 0.65,
    decay: 0.78,
    pitchAmount: 0.55,
    modDepth: 0.45,
    toneHz: 6800,
    blend: 0.45,
    trails: true,
  },
  looper: {
    bypassed: true,
    sync: true,
    dubFeedback: 0.95,
    mix: 1.0,
    track0Level: 0.95,
    track1Level: 0.95,
    track0Rev: false,
    track1Rev: false,
    track0Half: false,
    track1Half: false,
  },
  envFilter: {
    bypassed: true,
    mode: 0,
    dir: 0,
    sens: 0.62,
    freqHz: 280,
    res: 3.2,
    decayMs: 180,
    blend: 0.85,
  },
  bitcrusher: {
    bypassed: true,
    mode: 0,
    bits: 7,
    rate: 6,
    drive: 0.25,
    toneHz: 5200,
    blend: 0.55,
  },
  swell: {
    bypassed: true,
    curve: 2,
    attackMs: 420,
    sens: 0.62,
    releaseMs: 260,
    blend: 1.0,
  },
});

export const DEFAULT_PRESETS: RigPreset[] = [
  {
    ...baseBlocks(),
    id: 'particle-cloud',
    name: 'Particle Cloud',
    tag: 'Granular',
    chainOrder: [...DEFAULT_CHAIN_ORDER],
    granular: {
      bypassed: false,
      mode: 3,
      blend: 0.48,
      feedback: 0.55,
      delayPitch: 0.28,
      param: 0.52,
      chop: 0.35,
      freeze: false,
      trails: true,
    },
    macroX: 'granularDelayPitch',
    macroY: 'granularFeedback',
  },
  {
    ...baseBlocks(),
    id: 'reverse-glitch',
    name: 'Reverse Glitch',
    tag: 'Particle',
    chainOrder: [...DEFAULT_CHAIN_ORDER],
    pitch: { bypassed: false, semitones: -12, blend: 0.35, toneHz: 3200 },
    granular: {
      bypassed: false,
      mode: 2,
      blend: 0.55,
      feedback: 0.48,
      delayPitch: 0.22,
      param: 0.85,
      chop: 0.28,
      freeze: false,
      trails: true,
    },
    macroX: 'granularChop',
    macroY: 'granularParam',
  },
  {
    ...baseBlocks(),
    id: 'sub-synth-funk',
    name: 'Sub-Synth Funk',
    tag: 'ME-50',
    chainOrder: [...DEFAULT_CHAIN_ORDER],
    pitch: { bypassed: false, semitones: -12, blend: 0.55, toneHz: 2400 },
    driveSynth: { bypassed: false, mode: 2, drive: 0.55, toneHz: 2200, blend: 0.45 },
    reverb: { bypassed: false, decay: 0.35, damping: 0.55, preDelayMs: 10, modDepth: 0.1, blend: 0.18, trails: true },
    macroX: 'driveAmount',
    macroY: 'pitchBlend',
  },
  {
    ...baseBlocks(),
    id: 'ring-chorus-delay',
    name: 'Ring Chorus Space',
    tag: 'Mod+Delay',
    chainOrder: [...DEFAULT_CHAIN_ORDER],
    ring: { bypassed: false, freqHz: 130, waveform: 0, envMod: 0.6, blend: 0.45 },
    modulation: { bypassed: false, mode: 0, rateHz: 1.1, depth: 0.6, feedback: 0.25, blend: 0.48 },
    delay: { bypassed: false, timeMs: 420, feedback: 0.48, toneHz: 3600, blend: 0.38, trails: true },
    macroX: 'ringFreqHz',
    macroY: 'delayFeedback',
  },
  {
    ...baseBlocks(),
    id: 'fifth-cathedral',
    name: '5th Cathedral',
    tag: 'Harmony',
    chainOrder: [...DEFAULT_CHAIN_ORDER],
    toneEq: { bypassed: false, lowDb: 1, midDb: -1, highDb: 2, voicing: 1 },
    pitch: { bypassed: false, semitones: 7, blend: 0.42, toneHz: 4200 },
    granular: {
      bypassed: false,
      mode: 7,
      blend: 0.3,
      feedback: 0.42,
      delayPitch: 0.75,
      param: 0.6,
      chop: 0.4,
      freeze: false,
      trails: true,
    },
    reverb: { bypassed: false, decay: 0.88, damping: 0.3, preDelayMs: 36, modDepth: 0.55, blend: 0.52, trails: true },
    macroX: 'pitchSemitones',
    macroY: 'reverbDecay',
  },
  {
    ...baseBlocks(),
    id: 'el-cap-tape',
    name: 'El Cap Tape',
    tag: 'Tape Delay',
    chainOrder: [...DEFAULT_CHAIN_ORDER],
    toneEq: { bypassed: false, lowDb: 0.5, midDb: 0.5, highDb: 1.5, voicing: 1 },
    tapeDelay: {
      bypassed: false,
      headMode: 1,
      timeMs: 410,
      repeats: 0.52,
      wowFlutter: 0.42,
      tapeAge: 0.48,
      blend: 0.45,
      trails: true,
    },
    reverb: { bypassed: false, decay: 0.58, damping: 0.45, preDelayMs: 22, modDepth: 0.25, blend: 0.28, trails: true },
    macroX: 'tapeTimeMs',
    macroY: 'tapeRepeats',
  },
  {
    ...baseBlocks(),
    id: 'h9-blackhole',
    name: 'H9 Blackhole',
    tag: 'Spatial H9',
    chainOrder: [...DEFAULT_CHAIN_ORDER],
    reverb: { bypassed: true, decay: 0.5, damping: 0.4, preDelayMs: 20, modDepth: 0.2, blend: 0.25, trails: true },
    spatialH9: {
      bypassed: false,
      mode: 1,
      size: 0.78,
      decay: 0.88,
      pitchAmount: 0.62,
      modDepth: 0.55,
      toneHz: 5600,
      blend: 0.52,
      trails: true,
    },
    macroX: 'h9Size',
    macroY: 'h9Decay',
  },
  {
    ...baseBlocks(),
    id: 'rc500-brass-loop',
    name: 'RC-500 Brass Loop',
    tag: 'Looper+EQ',
    chainOrder: [...DEFAULT_CHAIN_ORDER],
    parametricEq: {
      bypassed: false,
      bands: [
        { freqHz: 110, gainDb: 1.5, q: 0.75 },
        { freqHz: 380, gainDb: -2.0, q: 1.6 },
        { freqHz: 1850, gainDb: 2.5, q: 1.4 },
        { freqHz: 5200, gainDb: 1.0, q: 0.8 },
      ],
    },
    looper: {
      bypassed: false,
      sync: true,
      dubFeedback: 0.95,
      mix: 1.0,
      track0Level: 0.95,
      track1Level: 0.95,
      track0Rev: false,
      track1Rev: false,
      track0Half: false,
      track1Half: false,
    },
    reverb: { bypassed: false, decay: 0.52, damping: 0.45, preDelayMs: 18, modDepth: 0.2, blend: 0.24, trails: true },
    macroX: 'looperMix',
    macroY: 'looperDubFeedback',
  },
  {
    ...baseBlocks(),
    id: 'dry-ref',
    name: 'Dry Reference',
    tag: 'Bypassed',
    chainOrder: [...DEFAULT_CHAIN_ORDER],
    compressor: { bypassed: true, sustain: 0.4, attackMs: 14, levelDb: 0, blend: 0.7 },
    reverb: { bypassed: true, decay: 0.5, damping: 0.4, preDelayMs: 18, modDepth: 0.2, blend: 0.25, trails: false },
    macroX: 'reverbBlend',
    macroY: 'granularBlend',
  },
  {
    ...baseBlocks(),
    id: 'mutron-funk',
    name: 'Mutron Funk',
    tag: 'Auto-Wah',
    chainOrder: [...DEFAULT_CHAIN_ORDER],
    envFilter: {
      bypassed: false,
      mode: 0,
      dir: 0,
      sens: 0.72,
      freqHz: 240,
      res: 4.2,
      decayMs: 145,
      blend: 0.92,
    },
    reverb: { bypassed: false, decay: 0.36, damping: 0.55, preDelayMs: 12, modDepth: 0.12, blend: 0.2, trails: true },
    macroX: 'envFilterFreqHz',
    macroY: 'envFilterRes',
  },
  {
    ...baseBlocks(),
    id: 'bowed-brass-pad',
    name: 'Bowed Brass Pad',
    tag: 'Swell+H9',
    chainOrder: [...DEFAULT_CHAIN_ORDER],
    swell: {
      bypassed: false,
      curve: 2,
      attackMs: 560,
      sens: 0.68,
      releaseMs: 320,
      blend: 1.0,
    },
    reverb: { bypassed: true, decay: 0.5, damping: 0.4, preDelayMs: 20, modDepth: 0.2, blend: 0.25, trails: true },
    spatialH9: {
      bypassed: false,
      mode: 0,
      size: 0.72,
      decay: 0.84,
      pitchAmount: 0.55,
      modDepth: 0.48,
      toneHz: 6000,
      blend: 0.48,
      trails: true,
    },
    macroX: 'swellAttackMs',
    macroY: 'h9Decay',
  },
];

const STORAGE_KEY = 'trombone-dsp-presets-v6';

function migratePreset(p: Partial<RigPreset>, fallback: RigPreset): RigPreset {
  const base = baseBlocks();
  const order: EffectIdNum[] = Array.isArray(p.chainOrder) ? [...p.chainOrder] : [...DEFAULT_CHAIN_ORDER];
  for (const id of DEFAULT_CHAIN_ORDER) {
    if (!order.includes(id)) order.push(id);
  }
  return {
    ...fallback,
    ...p,
    chainOrder: order,
    envFilter: { ...base.envFilter, ...(p.envFilter ?? {}) },
    bitcrusher: { ...base.bitcrusher, ...(p.bitcrusher ?? {}) },
    swell: { ...base.swell, ...(p.swell ?? {}) },
  };
}

export function loadPresets(): RigPreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_PRESETS);
    const parsed = JSON.parse(raw) as Partial<RigPreset>[];
    if (Array.isArray(parsed) && parsed.length > 0) {
      return DEFAULT_PRESETS.map((def, i) => (parsed[i] ? migratePreset(parsed[i], def) : structuredClone(def)));
    }
  } catch {
    // ignore corrupted storage
  }
  return structuredClone(DEFAULT_PRESETS);
}

export function savePresets(presets: RigPreset[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(presets));
  } catch {
    // ignore quota errors
  }
}
