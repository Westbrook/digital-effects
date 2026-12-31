import rawSchema from './dsp-schema.json';
import { EffectIdNum, RigPreset } from './presets';

export interface SchemaParam {
  name: string;
  id: number;
  label: string;
  min: number;
  max: number;
  default: number;
  kind: 'float' | 'choice' | 'bool';
  step?: number;
  unit?: string;
  choices?: string[];
}

export interface SchemaEffect {
  id: number;
  key: string;
  label: string;
  category: string;
  params: SchemaParam[];
}

export interface DspSchema {
  version: number;
  maxBlockSize: number;
  engine: {
    id: number;
    params: SchemaParam[];
  };
  effects: SchemaEffect[];
}

export const DSP_SCHEMA = rawSchema as DspSchema;

const EFFECT_BY_ID = new Map<number, SchemaEffect>(
  DSP_SCHEMA.effects.map((fx) => [fx.id, fx])
);

export function getEffectSchema(id: number): SchemaEffect | undefined {
  return EFFECT_BY_ID.get(id);
}

export function getParamStep(p: SchemaParam): number {
  if (typeof p.step === 'number' && p.step > 0) return p.step;
  const span = p.max - p.min;
  if (span <= 2) return 0.01;
  if (span <= 24) return 0.5;
  if (span <= 200) return 1;
  return Math.round(span / 100);
}

export function formatSchemaValue(p: SchemaParam, value: number): string {
  const step = getParamStep(p);
  switch (p.unit) {
    case '%':
      return `${Math.round(value * 100)}%`;
    case 'st':
      return `${value > 0 ? '+' : ''}${value.toFixed(1)} st`;
    case 'ms':
      return `${Math.round(value)} ms`;
    case 'Hz':
      return step < 1 ? `${value.toFixed(2)} Hz` : `${Math.round(value)} Hz`;
    case 'dB':
      return step < 1 ? `${value.toFixed(1)} dB` : `${Math.round(value)} dB`;
    case 'Q':
      return value.toFixed(2);
    case 'bit':
      return `${value.toFixed(step < 1 ? 1 : 0)} bit`;
    case 'x':
      return `${value.toFixed(step < 1 ? 1 : 0)}x`;
    default:
      return step < 0.1 ? value.toFixed(2) : step < 1 ? value.toFixed(1) : `${Math.round(value)}`;
  }
}

type RigAccessor = {
  get: (r: RigPreset) => number | boolean;
  set: (r: RigPreset, v: number | boolean) => void;
};

/** Bridges Rust schema wire names onto the typed `RigPreset` object. */
const RIG_ACCESSORS: Record<string, RigAccessor> = {
  // 0: Pitch / Octave
  pitchSemitones: { get: (r) => r.pitch.semitones, set: (r, v) => { r.pitch.semitones = Number(v); } },
  pitchBlend: { get: (r) => r.pitch.blend, set: (r, v) => { r.pitch.blend = Number(v); } },
  pitchToneHz: { get: (r) => r.pitch.toneHz, set: (r, v) => { r.pitch.toneHz = Number(v); } },

  // 1: Ring Mod
  ringFreqHz: { get: (r) => r.ring.freqHz, set: (r, v) => { r.ring.freqHz = Number(v); } },
  ringWaveform: { get: (r) => r.ring.waveform, set: (r, v) => { r.ring.waveform = Number(v) >= 1 ? 1 : 0; } },
  ringEnvMod: { get: (r) => r.ring.envMod, set: (r, v) => { r.ring.envMod = Number(v); } },
  ringBlend: { get: (r) => r.ring.blend, set: (r, v) => { r.ring.blend = Number(v); } },

  // 2: Reverb
  reverbDecay: { get: (r) => r.reverb.decay, set: (r, v) => { r.reverb.decay = Number(v); } },
  reverbDamping: { get: (r) => r.reverb.damping, set: (r, v) => { r.reverb.damping = Number(v); } },
  reverbPreDelayMs: { get: (r) => r.reverb.preDelayMs, set: (r, v) => { r.reverb.preDelayMs = Number(v); } },
  reverbModDepth: { get: (r) => r.reverb.modDepth, set: (r, v) => { r.reverb.modDepth = Number(v); } },
  reverbBlend: { get: (r) => r.reverb.blend, set: (r, v) => { r.reverb.blend = Number(v); } },
  reverbTrails: { get: (r) => r.reverb.trails, set: (r, v) => { r.reverb.trails = Boolean(v); } },

  // 3: Granular
  granularMode: { get: (r) => r.granular.mode, set: (r, v) => { r.granular.mode = Number(v); } },
  granularBlend: { get: (r) => r.granular.blend, set: (r, v) => { r.granular.blend = Number(v); } },
  granularFeedback: { get: (r) => r.granular.feedback, set: (r, v) => { r.granular.feedback = Number(v); } },
  granularDelayPitch: { get: (r) => r.granular.delayPitch, set: (r, v) => { r.granular.delayPitch = Number(v); } },
  granularParam: { get: (r) => r.granular.param, set: (r, v) => { r.granular.param = Number(v); } },
  granularChop: { get: (r) => r.granular.chop, set: (r, v) => { r.granular.chop = Number(v); } },
  granularFreeze: { get: (r) => r.granular.freeze, set: (r, v) => { r.granular.freeze = Boolean(v); } },
  granularTrails: { get: (r) => r.granular.trails, set: (r, v) => { r.granular.trails = Boolean(v); } },
  granularDelayScatter: { get: (r) => r.granular.delayScatter ?? 0, set: (r, v) => { r.granular.delayScatter = Number(v); } },
  granularPitchSpread: { get: (r) => r.granular.pitchSpread ?? 0, set: (r, v) => { r.granular.pitchSpread = Number(v); } },
  granularTriggerJitter: { get: (r) => r.granular.triggerJitter ?? 0, set: (r, v) => { r.granular.triggerJitter = Number(v); } },

  // 4: Compressor
  compSustain: { get: (r) => r.compressor.sustain, set: (r, v) => { r.compressor.sustain = Number(v); } },
  compAttackMs: { get: (r) => r.compressor.attackMs, set: (r, v) => { r.compressor.attackMs = Number(v); } },
  compLevelDb: { get: (r) => r.compressor.levelDb, set: (r, v) => { r.compressor.levelDb = Number(v); } },
  compBlend: { get: (r) => r.compressor.blend, set: (r, v) => { r.compressor.blend = Number(v); } },

  // 5: Tone EQ
  eqLowDb: { get: (r) => r.toneEq.lowDb, set: (r, v) => { r.toneEq.lowDb = Number(v); } },
  eqMidDb: { get: (r) => r.toneEq.midDb, set: (r, v) => { r.toneEq.midDb = Number(v); } },
  eqHighDb: { get: (r) => r.toneEq.highDb, set: (r, v) => { r.toneEq.highDb = Number(v); } },
  eqVoicing: { get: (r) => r.toneEq.voicing, set: (r, v) => { r.toneEq.voicing = Number(v); } },

  // 6: Drive / Synth
  driveMode: { get: (r) => r.driveSynth.mode, set: (r, v) => { r.driveSynth.mode = Number(v); } },
  driveAmount: { get: (r) => r.driveSynth.drive, set: (r, v) => { r.driveSynth.drive = Number(v); } },
  driveToneHz: { get: (r) => r.driveSynth.toneHz, set: (r, v) => { r.driveSynth.toneHz = Number(v); } },
  driveBlend: { get: (r) => r.driveSynth.blend, set: (r, v) => { r.driveSynth.blend = Number(v); } },

  // 7: Modulation
  modMode: { get: (r) => r.modulation.mode, set: (r, v) => { r.modulation.mode = Number(v); } },
  modRateHz: { get: (r) => r.modulation.rateHz, set: (r, v) => { r.modulation.rateHz = Number(v); } },
  modDepth: { get: (r) => r.modulation.depth, set: (r, v) => { r.modulation.depth = Number(v); } },
  modFeedback: { get: (r) => r.modulation.feedback, set: (r, v) => { r.modulation.feedback = Number(v); } },
  modBlend: { get: (r) => r.modulation.blend, set: (r, v) => { r.modulation.blend = Number(v); } },

  // 8: Delay
  delayTimeMs: { get: (r) => r.delay.timeMs, set: (r, v) => { r.delay.timeMs = Number(v); } },
  delayFeedback: { get: (r) => r.delay.feedback, set: (r, v) => { r.delay.feedback = Number(v); } },
  delayToneHz: { get: (r) => r.delay.toneHz, set: (r, v) => { r.delay.toneHz = Number(v); } },
  delayBlend: { get: (r) => r.delay.blend, set: (r, v) => { r.delay.blend = Number(v); } },
  delayTrails: { get: (r) => r.delay.trails, set: (r, v) => { r.delay.trails = Boolean(v); } },

  // 9: Tape Delay
  tapeHeadMode: { get: (r) => r.tapeDelay.headMode, set: (r, v) => { r.tapeDelay.headMode = Number(v); } },
  tapeTimeMs: { get: (r) => r.tapeDelay.timeMs, set: (r, v) => { r.tapeDelay.timeMs = Number(v); } },
  tapeRepeats: { get: (r) => r.tapeDelay.repeats, set: (r, v) => { r.tapeDelay.repeats = Number(v); } },
  tapeWowFlutter: { get: (r) => r.tapeDelay.wowFlutter, set: (r, v) => { r.tapeDelay.wowFlutter = Number(v); } },
  tapeAge: { get: (r) => r.tapeDelay.tapeAge, set: (r, v) => { r.tapeDelay.tapeAge = Number(v); } },
  tapeBlend: { get: (r) => r.tapeDelay.blend, set: (r, v) => { r.tapeDelay.blend = Number(v); } },
  tapeTrails: { get: (r) => r.tapeDelay.trails, set: (r, v) => { r.tapeDelay.trails = Boolean(v); } },

  // 10: Spatial H9
  h9Mode: { get: (r) => r.spatialH9.mode, set: (r, v) => { r.spatialH9.mode = Number(v); } },
  h9Size: { get: (r) => r.spatialH9.size, set: (r, v) => { r.spatialH9.size = Number(v); } },
  h9Decay: { get: (r) => r.spatialH9.decay, set: (r, v) => { r.spatialH9.decay = Number(v); } },
  h9PitchAmount: { get: (r) => r.spatialH9.pitchAmount, set: (r, v) => { r.spatialH9.pitchAmount = Number(v); } },
  h9ModDepth: { get: (r) => r.spatialH9.modDepth, set: (r, v) => { r.spatialH9.modDepth = Number(v); } },
  h9ToneHz: { get: (r) => r.spatialH9.toneHz, set: (r, v) => { r.spatialH9.toneHz = Number(v); } },
  h9Blend: { get: (r) => r.spatialH9.blend, set: (r, v) => { r.spatialH9.blend = Number(v); } },
  h9Trails: { get: (r) => r.spatialH9.trails, set: (r, v) => { r.spatialH9.trails = Boolean(v); } },

  // 13: Envelope Filter / Auto-Wah
  envFilterMode: { get: (r) => r.envFilter.mode, set: (r, v) => { r.envFilter.mode = Number(v); } },
  envFilterDir: { get: (r) => r.envFilter.dir, set: (r, v) => { r.envFilter.dir = Number(v); } },
  envFilterSens: { get: (r) => r.envFilter.sens, set: (r, v) => { r.envFilter.sens = Number(v); } },
  envFilterFreqHz: { get: (r) => r.envFilter.freqHz, set: (r, v) => { r.envFilter.freqHz = Number(v); } },
  envFilterRes: { get: (r) => r.envFilter.res, set: (r, v) => { r.envFilter.res = Number(v); } },
  envFilterDecayMs: { get: (r) => r.envFilter.decayMs, set: (r, v) => { r.envFilter.decayMs = Number(v); } },
  envFilterBlend: { get: (r) => r.envFilter.blend, set: (r, v) => { r.envFilter.blend = Number(v); } },

  // 14: Bitcrusher / Lo-Fi
  crushMode: { get: (r) => r.bitcrusher.mode, set: (r, v) => { r.bitcrusher.mode = Number(v); } },
  crushBits: { get: (r) => r.bitcrusher.bits, set: (r, v) => { r.bitcrusher.bits = Number(v); } },
  crushRate: { get: (r) => r.bitcrusher.rate, set: (r, v) => { r.bitcrusher.rate = Number(v); } },
  crushDrive: { get: (r) => r.bitcrusher.drive, set: (r, v) => { r.bitcrusher.drive = Number(v); } },
  crushToneHz: { get: (r) => r.bitcrusher.toneHz, set: (r, v) => { r.bitcrusher.toneHz = Number(v); } },
  crushBlend: { get: (r) => r.bitcrusher.blend, set: (r, v) => { r.bitcrusher.blend = Number(v); } },

  // 15: Auto-Swell / Slow Gear
  swellCurve: { get: (r) => r.swell.curve, set: (r, v) => { r.swell.curve = Number(v); } },
  swellAttackMs: { get: (r) => r.swell.attackMs, set: (r, v) => { r.swell.attackMs = Number(v); } },
  swellSens: { get: (r) => r.swell.sens, set: (r, v) => { r.swell.sens = Number(v); } },
  swellReleaseMs: { get: (r) => r.swell.releaseMs, set: (r, v) => { r.swell.releaseMs = Number(v); } },
  swellBlend: { get: (r) => r.swell.blend, set: (r, v) => { r.swell.blend = Number(v); } },
};

export function readRigParam(rig: RigPreset, name: string, fallback: number): number | boolean {
  const acc = RIG_ACCESSORS[name];
  return acc ? acc.get(rig) : fallback;
}

export function writeRigParam(rig: RigPreset, name: string, value: number | boolean): boolean {
  const acc = RIG_ACCESSORS[name];
  if (!acc) return false;
  acc.set(rig, value);
  return true;
}

export function getEffectCategory(id: EffectIdNum): string {
  return EFFECT_BY_ID.get(id)?.category ?? 'Effect';
}
