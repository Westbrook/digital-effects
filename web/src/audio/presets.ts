export type EffectIdNum = 0 | 1 | 2 | 3; // 0: PitchOctave, 1: RingMod, 2: Reverb, 3: Granular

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
    | 'granularFeedback'
    | 'granularBlend';
  label: string;
  min: number;
  max: number;
}

export const MACRO_TARGETS: MacroTarget[] = [
  { param: 'granularDelayPitch', label: 'Granular Delay / Pitch', min: 0, max: 1 },
  { param: 'granularParam', label: 'Granular Mode Param', min: 0, max: 1 },
  { param: 'granularChop', label: 'Granular Chop / Auto-Freeze', min: 0, max: 1 },
  { param: 'granularFeedback', label: 'Granular Feedback', min: 0, max: 0.92 },
  { param: 'granularBlend', label: 'Granular Blend', min: 0, max: 1 },
  { param: 'pitchSemitones', label: 'Pitch Semitones', min: -24, max: 12 },
  { param: 'pitchBlend', label: 'Pitch Blend', min: 0, max: 1 },
  { param: 'ringFreqHz', label: 'Ring Mod Freq (Hz)', min: 15, max: 800 },
  { param: 'ringBlend', label: 'Ring Mod Blend', min: 0, max: 1 },
  { param: 'reverbDecay', label: 'Reverb Decay', min: 0.1, max: 0.96 },
  { param: 'reverbBlend', label: 'Reverb Blend', min: 0, max: 0.9 },
];

export interface RigPreset {
  id: string;
  name: string;
  tag: string;
  chainOrder: [EffectIdNum, EffectIdNum, EffectIdNum, EffectIdNum];
  pitch: {
    bypassed: boolean;
    semitones: number;
    blend: number;
    toneHz: number;
  };
  ring: {
    bypassed: boolean;
    freqHz: number;
    waveform: 0 | 1;
    envMod: number;
    blend: number;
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
  macroX: MacroTarget['param'];
  macroY: MacroTarget['param'];
}

export const DEFAULT_PRESETS: RigPreset[] = [
  {
    id: 'particle-cloud',
    name: 'Particle Cloud',
    tag: 'Granular',
    chainOrder: [0, 1, 3, 2],
    pitch: { bypassed: true, semitones: -12, blend: 0.4, toneHz: 5500 },
    ring: { bypassed: true, freqHz: 110, waveform: 0, envMod: 0.2, blend: 0.35 },
    granular: {
      bypassed: false,
      mode: 3, // Delay + Random Pitch
      blend: 0.48,
      feedback: 0.55,
      delayPitch: 0.28,
      param: 0.52,
      chop: 0.35,
      freeze: false,
      trails: true,
    },
    reverb: { bypassed: false, decay: 0.68, damping: 0.4, preDelayMs: 22, modDepth: 0.25, blend: 0.34, trails: true },
    macroX: 'granularDelayPitch',
    macroY: 'granularFeedback',
  },
  {
    id: 'reverse-glitch',
    name: 'Reverse Glitch',
    tag: 'Particle',
    chainOrder: [0, 1, 3, 2],
    pitch: { bypassed: false, semitones: -12, blend: 0.35, toneHz: 3200 },
    ring: { bypassed: true, freqHz: 95, waveform: 0, envMod: 0.2, blend: 0.3 },
    granular: {
      bypassed: false,
      mode: 2, // Delay + Reverse
      blend: 0.55,
      feedback: 0.48,
      delayPitch: 0.22,
      param: 0.85,
      chop: 0.28,
      freeze: false,
      trails: true,
    },
    reverb: { bypassed: false, decay: 0.55, damping: 0.45, preDelayMs: 16, modDepth: 0.2, blend: 0.28, trails: true },
    macroX: 'granularChop',
    macroY: 'granularParam',
  },
  {
    id: 'sub-funk',
    name: 'Sub-Octave Funk',
    tag: 'Bass',
    chainOrder: [0, 1, 3, 2],
    pitch: { bypassed: false, semitones: -12, blend: 0.55, toneHz: 2400 },
    ring: { bypassed: true, freqHz: 85, waveform: 0, envMod: 0.15, blend: 0.3 },
    granular: {
      bypassed: true,
      mode: 0,
      blend: 0.4,
      feedback: 0.35,
      delayPitch: 0.2,
      param: 0.5,
      chop: 0.3,
      freeze: false,
      trails: true,
    },
    reverb: { bypassed: false, decay: 0.35, damping: 0.55, preDelayMs: 10, modDepth: 0.1, blend: 0.18, trails: true },
    macroX: 'pitchBlend',
    macroY: 'reverbBlend',
  },
  {
    id: 'ring-swell',
    name: 'Bell Ring Swell',
    tag: 'Synth',
    chainOrder: [0, 1, 3, 2],
    pitch: { bypassed: true, semitones: -12, blend: 0.4, toneHz: 5000 },
    ring: { bypassed: false, freqHz: 130, waveform: 0, envMod: 0.65, blend: 0.5 },
    granular: {
      bypassed: true,
      mode: 1,
      blend: 0.45,
      feedback: 0.4,
      delayPitch: 0.3,
      param: 0.4,
      chop: 0.35,
      freeze: false,
      trails: true,
    },
    reverb: { bypassed: false, decay: 0.72, damping: 0.35, preDelayMs: 25, modDepth: 0.35, blend: 0.4, trails: true },
    macroX: 'ringFreqHz',
    macroY: 'ringBlend',
  },
  {
    id: 'fifth-cathedral',
    name: '5th Cathedral',
    tag: 'Harmony',
    chainOrder: [0, 3, 1, 2],
    pitch: { bypassed: false, semitones: 7, blend: 0.42, toneHz: 4200 },
    ring: { bypassed: true, freqHz: 95, waveform: 1, envMod: 0.1, blend: 0.25 },
    granular: {
      bypassed: false,
      mode: 7, // Pitch + Density
      blend: 0.32,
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
    id: 'dry-ref',
    name: 'Dry Reference',
    tag: 'Bypassed',
    chainOrder: [0, 1, 3, 2],
    pitch: { bypassed: true, semitones: -12, blend: 0.5, toneHz: 6000 },
    ring: { bypassed: true, freqHz: 110, waveform: 0, envMod: 0.25, blend: 0.5 },
    granular: {
      bypassed: true,
      mode: 0,
      blend: 0.5,
      feedback: 0.4,
      delayPitch: 0.35,
      param: 0.5,
      chop: 0.35,
      freeze: false,
      trails: false,
    },
    reverb: { bypassed: true, decay: 0.5, damping: 0.4, preDelayMs: 18, modDepth: 0.2, blend: 0.25, trails: false },
    macroX: 'reverbBlend',
    macroY: 'granularBlend',
  },
];

const STORAGE_KEY = 'trombone-dsp-presets-v2';

export function loadPresets(): RigPreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_PRESETS);
    const parsed = JSON.parse(raw) as RigPreset[];
    if (Array.isArray(parsed) && parsed.length === DEFAULT_PRESETS.length) {
      return parsed;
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
