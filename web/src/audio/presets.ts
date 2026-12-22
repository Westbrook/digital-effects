export type EffectIdNum = 0 | 1 | 2; // 0: PitchOctave, 1: RingMod, 2: Reverb

export interface MacroTarget {
  param: 'pitchSemitones' | 'pitchBlend' | 'ringFreqHz' | 'ringBlend' | 'reverbDecay' | 'reverbBlend';
  label: string;
  min: number;
  max: number;
}

export const MACRO_TARGETS: MacroTarget[] = [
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
  chainOrder: [EffectIdNum, EffectIdNum, EffectIdNum];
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
    id: 'clean-hall',
    name: 'Warm Hall',
    tag: 'Space',
    chainOrder: [0, 1, 2],
    pitch: { bypassed: true, semitones: -12, blend: 0.4, toneHz: 5500 },
    ring: { bypassed: true, freqHz: 110, waveform: 0, envMod: 0.2, blend: 0.35 },
    reverb: { bypassed: false, decay: 0.65, damping: 0.42, preDelayMs: 22, modDepth: 0.25, blend: 0.35, trails: true },
    macroX: 'reverbDecay',
    macroY: 'reverbBlend',
  },
  {
    id: 'sub-funk',
    name: 'Sub-Octave Funk',
    tag: 'Bass',
    chainOrder: [0, 1, 2],
    pitch: { bypassed: false, semitones: -12, blend: 0.55, toneHz: 2400 },
    ring: { bypassed: true, freqHz: 85, waveform: 0, envMod: 0.15, blend: 0.3 },
    reverb: { bypassed: false, decay: 0.35, damping: 0.55, preDelayMs: 10, modDepth: 0.1, blend: 0.18, trails: true },
    macroX: 'pitchBlend',
    macroY: 'reverbBlend',
  },
  {
    id: 'ring-swell',
    name: 'Bell Ring Swell',
    tag: 'Synth',
    chainOrder: [0, 1, 2],
    pitch: { bypassed: true, semitones: -12, blend: 0.4, toneHz: 5000 },
    ring: { bypassed: false, freqHz: 130, waveform: 0, envMod: 0.65, blend: 0.5 },
    reverb: { bypassed: false, decay: 0.72, damping: 0.35, preDelayMs: 25, modDepth: 0.35, blend: 0.4, trails: true },
    macroX: 'ringFreqHz',
    macroY: 'ringBlend',
  },
  {
    id: 'fifth-cathedral',
    name: '5th Cathedral',
    tag: 'Harmony',
    chainOrder: [0, 1, 2],
    pitch: { bypassed: false, semitones: 7, blend: 0.42, toneHz: 4200 },
    ring: { bypassed: true, freqHz: 95, waveform: 1, envMod: 0.1, blend: 0.25 },
    reverb: { bypassed: false, decay: 0.88, damping: 0.3, preDelayMs: 36, modDepth: 0.55, blend: 0.52, trails: true },
    macroX: 'pitchSemitones',
    macroY: 'reverbDecay',
  },
  {
    id: 'alien-brass',
    name: 'Alien Sub-Ring',
    tag: 'Experimental',
    chainOrder: [1, 0, 2],
    pitch: { bypassed: false, semitones: -24, blend: 0.48, toneHz: 3200 },
    ring: { bypassed: false, freqHz: 240, waveform: 1, envMod: 0.45, blend: 0.45 },
    reverb: { bypassed: false, decay: 0.76, damping: 0.4, preDelayMs: 20, modDepth: 0.4, blend: 0.38, trails: true },
    macroX: 'ringFreqHz',
    macroY: 'pitchSemitones',
  },
  {
    id: 'dry-ref',
    name: 'Dry Reference',
    tag: 'Bypassed',
    chainOrder: [0, 1, 2],
    pitch: { bypassed: true, semitones: -12, blend: 0.5, toneHz: 6000 },
    ring: { bypassed: true, freqHz: 110, waveform: 0, envMod: 0.25, blend: 0.5 },
    reverb: { bypassed: true, decay: 0.5, damping: 0.4, preDelayMs: 18, modDepth: 0.2, blend: 0.25, trails: false },
    macroX: 'reverbBlend',
    macroY: 'pitchBlend',
  },
];

const STORAGE_KEY = 'trombone-dsp-presets-v1';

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
