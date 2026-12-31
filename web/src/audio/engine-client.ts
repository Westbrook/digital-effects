import { ChainOrder13, EffectIdNum, RigPreset } from './presets';
import schema from './dsp-schema.json';

interface SchemaParam {
  name: string;
  id: number;
}

/** name -> [effectId, paramId] for the generic `dsp_set_param` entry point. */
function buildParamMap(): Record<string, [number, number]> {
  const map: Record<string, [number, number]> = {};
  const add = (effectId: number, params: SchemaParam[]) => {
    for (const p of params) map[p.name] = [effectId, p.id];
  };
  add(schema.engine.id, schema.engine.params);
  for (const fx of schema.effects) add(fx.id, fx.params);
  return map;
}

const PARAM_MAP = buildParamMap();
const EFFECT_COUNT = schema.effects.length;

export interface LooperTrackTelemetry {
  state: number;
  progress: number;
  lenSec: number;
}

export interface MeterSnapshot {
  inputPeak: number;
  outputPeak: number;
  inputRms: number;
  outputRms: number;
  clipped: boolean;
  gateOpen: boolean;
  notches?: number[];
  looperTracks?: [LooperTrackTelemetry, LooperTrackTelemetry];
}

export interface AudioDiagnostics {
  sampleRate: number;
  baseLatencyMs: number | null;
  outputLatencyMs: number | null;
  estimatedRoundTripMs: number | null;
  micLabel: string | null;
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
}

export type InputSourceMode = 'mic' | 'synth' | 'file' | 'keys';

interface BrassVoice {
  osc: OscillatorNode;
  filter: BiquadFilterNode;
  gain: GainNode;
  startedAt: number;
}

const MAX_KEY_VOICES = 8;

export class DspEngineClient {
  private ctx: AudioContext | null = null;
  private worklet: AudioWorkletNode | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private startPromise: Promise<InputSourceMode> | null = null;

  // Test audio sources
  private synthTimer: number | null = null;
  private synthGain: GainNode | null = null;
  private fileBuffer: AudioBuffer | null = null;
  private fileSource: AudioBufferSourceNode | null = null;

  // Playable polyphonic keyboard input bus
  private keysBus: GainNode | null = null;
  private readonly activeVoices = new Map<number, BrassVoice>();

  public onMeters?: (meters: MeterSnapshot) => void;
  public onDiagnostics?: (diag: AudioDiagnostics) => void;
  public onLatencyResult?: (result: { latencyMs: number; samples: number } | null) => void;
  public onStatus?: (status: string) => void;

  private activeSource: InputSourceMode = 'mic';
  private isPlayingTest = false;

  async start(connectMic = true, idleSource: InputSourceMode = 'file'): Promise<InputSourceMode> {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return this.activeSource;
    }
    if (this.startPromise) {
      return this.startPromise;
    }

    this.startPromise = (async () => {
      this.onStatus?.('Initializing AudioContext & WASM DSP...');

      const ctx = new AudioContext({ latencyHint: 'interactive' });
      this.ctx = ctx;

      const base = import.meta.env.BASE_URL;
      const wasmResp = await fetch(`${base}dsp_core.wasm`);
      if (!wasmResp.ok) {
        await ctx.close();
        this.ctx = null;
        throw new Error(`Failed to fetch dsp_core.wasm (${wasmResp.status})`);
      }
      const wasmBytes = await wasmResp.arrayBuffer();

      await ctx.audioWorklet.addModule(`${base}worklets/dsp-worklet.js`);

      const worklet = new AudioWorkletNode(ctx, 'trombone-dsp-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { wasmBytes, paramMap: PARAM_MAP },
      });

      worklet.port.onmessage = (event) => {
        const msg = event.data;
        if (!msg) return;
        if (msg.type === 'meters') {
          this.onMeters?.(msg as MeterSnapshot);
        } else if (msg.type === 'ready') {
          this.onStatus?.(`DSP Engine Ready @ ${msg.sampleRate} Hz`);
          this.emitDiagnostics();
        } else if (msg.type === 'latency-result') {
          this.onLatencyResult?.({ latencyMs: msg.latencyMs, samples: msg.samples });
        } else if (msg.type === 'latency-timeout') {
          this.onLatencyResult?.(null);
        } else if (msg.type === 'error') {
          this.onStatus?.(`Worklet error: ${msg.message}`);
        }
      };

      worklet.connect(ctx.destination);
      this.worklet = worklet;

      // Boot muted by default for headphone/mic safety until user enables monitoring or tests
      this.setParam('panicMute', false);
      this.setParam('outputGainDb', -60);

      if (connectMic) {
        try {
          await this.enableMic();
        } catch {
          this.activeSource = 'synth';
          this.startSynthLoop();
          this.onStatus?.('Mic unavailable — running Brass Synth Loop');
        }
      } else {
        this.activeSource = idleSource;
      }

      this.emitDiagnostics();
      return this.activeSource;
    })();

    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  async stop(): Promise<void> {
    this.allNotesOff();
    this.stopTestAudio();

    if (this.keysBus) {
      this.keysBus.disconnect();
      this.keysBus = null;
    }

    if (this.micSource) {
      this.micSource.disconnect();
      this.micSource = null;
    }

    if (this.micStream) {
      this.micStream.getTracks().forEach((track) => track.stop());
      this.micStream = null;
    }

    if (this.worklet) {
      this.worklet.port.onmessage = null;
      this.worklet.disconnect();
      this.worklet = null;
    }

    if (this.ctx) {
      await this.ctx.close();
      this.ctx = null;
    }

    this.onMeters?.({
      inputPeak: 0,
      outputPeak: 0,
      inputRms: 0,
      outputRms: 0,
      clipped: false,
      gateOpen: false,
    });
    this.onStatus?.('Engine Stopped');
  }

  async enableMic(): Promise<void> {
    if (!this.ctx || !this.worklet) return;
    this.stopTestAudio();
    this.activeSource = 'mic';

    if (!this.micStream) {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
        video: false,
      });
    }

    if (!this.micSource) {
      this.micSource = this.ctx.createMediaStreamSource(this.micStream);
    }

    this.micSource.disconnect();
    this.micSource.connect(this.worklet);
    this.emitDiagnostics();
  }

  async setInputSource(mode: InputSourceMode): Promise<void> {
    if (!this.ctx || !this.worklet) return;
    this.activeSource = mode;

    if (mode === 'mic') {
      await this.enableMic();
      return;
    }

    if (this.micSource) {
      this.micSource.disconnect();
    }

    if (mode === 'synth') {
      this.startSynthLoop();
    } else if (mode === 'file') {
      this.stopSynthLoop();
      if (this.fileBuffer) {
        this.startFileLoop();
      }
    } else if (mode === 'keys') {
      this.stopTestAudio();
      this.ensureKeysBus();
    }
  }

  async loadAudioFile(file: File): Promise<string> {
    if (!this.ctx) {
      await this.start(false);
    }
    const buf = await file.arrayBuffer();
    this.fileBuffer = await this.ctx!.decodeAudioData(buf);
    if (this.activeSource === 'file') {
      this.startFileLoop();
    }
    return `${file.name} (${this.fileBuffer.duration.toFixed(1)}s)`;
  }

  private startFileLoop(): void {
    if (!this.ctx || !this.worklet || !this.fileBuffer) return;
    this.stopFileLoop();
    const src = this.ctx.createBufferSource();
    src.buffer = this.fileBuffer;
    src.loop = true;
    src.connect(this.worklet);
    src.start();
    this.fileSource = src;
    this.isPlayingTest = true;
  }

  private stopFileLoop(): void {
    if (this.fileSource) {
      try {
        this.fileSource.stop();
      } catch {
        // ignore if already stopped
      }
      this.fileSource.disconnect();
      this.fileSource = null;
    }
  }

  private startSynthLoop(): void {
    if (!this.ctx || !this.worklet) return;
    this.stopSynthLoop();

    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    // Brass-like sawtooth + warm lowpass formant envelope
    osc.type = 'sawtooth';
    filter.type = 'lowpass';
    filter.frequency.value = 850;
    filter.Q.value = 1.4;
    gain.gain.value = 0;

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.worklet);
    osc.start();
    this.synthGain = gain;
    this.isPlayingTest = true;

    // Bb2 - D3 - F3 - Bb3 trombone arpeggio
    const notes = [116.54, 146.83, 174.61, 233.08];
    let step = 0;

    const triggerNote = () => {
      if (!this.ctx || !this.isPlayingTest || this.activeSource !== 'synth') return;
      const now = ctx.currentTime;
      const freq = notes[step % notes.length];
      step++;
      osc.frequency.setValueAtTime(freq, now);
      filter.frequency.setValueAtTime(320, now);
      filter.frequency.exponentialRampToValueAtTime(1400, now + 0.08);
      filter.frequency.exponentialRampToValueAtTime(650, now + 0.55);

      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.28, now + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
    };

    triggerNote();
    this.synthTimer = window.setInterval(triggerNote, 800);
    (gain as unknown as { _osc?: OscillatorNode })._osc = osc;
  }

  private stopSynthLoop(): void {
    if (this.synthTimer !== null) {
      clearInterval(this.synthTimer);
      this.synthTimer = null;
    }
    if (this.synthGain) {
      const osc = (this.synthGain as unknown as { _osc?: OscillatorNode })._osc;
      if (osc) {
        try {
          osc.stop();
        } catch {
          // ignore
        }
        osc.disconnect();
      }
      this.synthGain.disconnect();
      this.synthGain = null;
    }
  }

  stopTestAudio(): void {
    this.isPlayingTest = false;
    this.stopSynthLoop();
    this.stopFileLoop();
  }

  private ensureKeysBus(): GainNode | null {
    if (!this.ctx || !this.worklet) return null;
    if (!this.keysBus) {
      const bus = this.ctx.createGain();
      bus.gain.value = 1.0;
      bus.connect(this.worklet);
      this.keysBus = bus;
    }
    return this.keysBus;
  }

  noteOn(midi: number): void {
    if (!this.ctx || !this.worklet) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    const bus = this.ensureKeysBus();
    if (!bus) return;

    // Retrigger cleanly if already active
    if (this.activeVoices.has(midi)) {
      this.noteOff(midi);
    }

    // Steal oldest voice when hitting polyphony cap
    if (this.activeVoices.size >= MAX_KEY_VOICES) {
      let oldestMidi: number | null = null;
      let oldestTime = Infinity;
      for (const [m, v] of this.activeVoices) {
        if (v.startedAt < oldestTime) {
          oldestTime = v.startedAt;
          oldestMidi = m;
        }
      }
      if (oldestMidi !== null) this.noteOff(oldestMidi);
    }

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    // Warm sawtooth brass envelope suited for pitch/drive/reverb/delay processing
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, now);

    filter.type = 'lowpass';
    filter.Q.setValueAtTime(1.2, now);
    filter.frequency.setValueAtTime(Math.min(freq * 1.5, 420), now);
    filter.frequency.exponentialRampToValueAtTime(Math.min(Math.max(freq * 6, 900), 2400), now + 0.065);
    filter.frequency.exponentialRampToValueAtTime(Math.min(Math.max(freq * 3.2, 650), 1400), now + 0.28);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.02);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.11);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(bus);
    osc.start(now);

    this.activeVoices.set(midi, { osc, filter, gain, startedAt: now });
  }

  noteOff(midi: number): void {
    const voice = this.activeVoices.get(midi);
    if (!voice || !this.ctx) return;
    this.activeVoices.delete(midi);

    const now = this.ctx.currentTime;
    const { osc, filter, gain } = voice;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setTargetAtTime(0, now, 0.035);
    try {
      osc.stop(now + 0.25);
    } catch {
      // ignore if already stopped
    }
    osc.onended = () => {
      osc.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
  }

  allNotesOff(): void {
    for (const midi of [...this.activeVoices.keys()]) {
      this.noteOff(midi);
    }
  }

  setParam(name: string, value: number | boolean): void {
    this.worklet?.port.postMessage({ type: 'param', name, value });
  }

  setChainOrder(order: ChainOrder13): void {
    // Presets only know the effects that existed when they were saved; append any newer
    // effects (in id order) so the engine always receives a full permutation.
    const full: number[] = [...order];
    for (let id = 0; id < EFFECT_COUNT; id++) {
      if (!full.includes(id)) full.push(id);
    }
    this.worklet?.port.postMessage({ type: 'chain-order', order: full });
  }

  setEffectBypass(effectId: EffectIdNum, bypassed: boolean): void {
    this.worklet?.port.postMessage({ type: 'effect-bypass', effectId, bypassed });
  }

  clearEffect(effectId: EffectIdNum): void {
    this.worklet?.port.postMessage({ type: 'clear-effect', effectId });
  }

  clearNotches(): void {
    this.worklet?.port.postMessage({ type: 'clear-notches' });
  }

  looperAction(action: 'trigger' | 'stop' | 'clear' | 'undo' | 'stop-all' | 'clear-all', track = 0): void {
    this.worklet?.port.postMessage({ type: 'looper-action', action, track });
  }

  panicKillWet(): void {
    this.worklet?.port.postMessage({ type: 'kill-wet' });
  }

  applyPreset(preset: RigPreset): void {
    this.setChainOrder(preset.chainOrder);

    this.setEffectBypass(4, preset.compressor.bypassed);
    this.setParam('compSustain', preset.compressor.sustain);
    this.setParam('compAttackMs', preset.compressor.attackMs);
    this.setParam('compLevelDb', preset.compressor.levelDb);
    this.setParam('compBlend', preset.compressor.blend);

    this.setEffectBypass(5, preset.toneEq.bypassed);
    this.setParam('eqLowDb', preset.toneEq.lowDb);
    this.setParam('eqMidDb', preset.toneEq.midDb);
    this.setParam('eqHighDb', preset.toneEq.highDb);
    this.setParam('eqVoicing', preset.toneEq.voicing);

    this.setEffectBypass(12, preset.parametricEq.bypassed);
    preset.parametricEq.bands.forEach((b, idx) => {
      this.setParam(`peqBand${idx}Freq`, b.freqHz);
      this.setParam(`peqBand${idx}Gain`, b.gainDb);
      this.setParam(`peqBand${idx}Q`, b.q);
    });

    this.setEffectBypass(0, preset.pitch.bypassed);
    this.setParam('pitchSemitones', preset.pitch.semitones);
    this.setParam('pitchBlend', preset.pitch.blend);
    this.setParam('pitchToneHz', preset.pitch.toneHz);

    this.setEffectBypass(6, preset.driveSynth.bypassed);
    this.setParam('driveMode', preset.driveSynth.mode);
    this.setParam('driveAmount', preset.driveSynth.drive);
    this.setParam('driveToneHz', preset.driveSynth.toneHz);
    this.setParam('driveBlend', preset.driveSynth.blend);

    this.setEffectBypass(1, preset.ring.bypassed);
    this.setParam('ringFreqHz', preset.ring.freqHz);
    this.setParam('ringWaveform', preset.ring.waveform);
    this.setParam('ringEnvMod', preset.ring.envMod);
    this.setParam('ringBlend', preset.ring.blend);

    this.setEffectBypass(7, preset.modulation.bypassed);
    this.setParam('modMode', preset.modulation.mode);
    this.setParam('modRateHz', preset.modulation.rateHz);
    this.setParam('modDepth', preset.modulation.depth);
    this.setParam('modFeedback', preset.modulation.feedback);
    this.setParam('modBlend', preset.modulation.blend);

    this.setEffectBypass(8, preset.delay.bypassed);
    this.setParam('delayTimeMs', preset.delay.timeMs);
    this.setParam('delayFeedback', preset.delay.feedback);
    this.setParam('delayToneHz', preset.delay.toneHz);
    this.setParam('delayBlend', preset.delay.blend);
    this.setParam('delayTrails', preset.delay.trails);

    this.setEffectBypass(9, preset.tapeDelay.bypassed);
    this.setParam('tapeHeadMode', preset.tapeDelay.headMode);
    this.setParam('tapeTimeMs', preset.tapeDelay.timeMs);
    this.setParam('tapeRepeats', preset.tapeDelay.repeats);
    this.setParam('tapeWowFlutter', preset.tapeDelay.wowFlutter);
    this.setParam('tapeAge', preset.tapeDelay.tapeAge);
    this.setParam('tapeBlend', preset.tapeDelay.blend);
    this.setParam('tapeTrails', preset.tapeDelay.trails);

    this.setEffectBypass(3, preset.granular.bypassed);
    this.setParam('granularMode', preset.granular.mode);
    this.setParam('granularBlend', preset.granular.blend);
    this.setParam('granularFeedback', preset.granular.feedback);
    this.setParam('granularDelayPitch', preset.granular.delayPitch);
    this.setParam('granularParam', preset.granular.param);
    this.setParam('granularChop', preset.granular.chop);
    this.setParam('granularFreeze', preset.granular.freeze);
    this.setParam('granularTrails', preset.granular.trails);
    this.setParam('granularDelayScatter', preset.granular.delayScatter ?? 0);
    this.setParam('granularPitchSpread', preset.granular.pitchSpread ?? 0);
    this.setParam('granularTriggerJitter', preset.granular.triggerJitter ?? 0);

    this.setEffectBypass(2, preset.reverb.bypassed);
    this.setParam('reverbDecay', preset.reverb.decay);
    this.setParam('reverbDamping', preset.reverb.damping);
    this.setParam('reverbPreDelayMs', preset.reverb.preDelayMs);
    this.setParam('reverbModDepth', preset.reverb.modDepth);
    this.setParam('reverbBlend', preset.reverb.blend);
    this.setParam('reverbTrails', preset.reverb.trails);

    this.setEffectBypass(10, preset.spatialH9.bypassed);
    this.setParam('h9Mode', preset.spatialH9.mode);
    this.setParam('h9Size', preset.spatialH9.size);
    this.setParam('h9Decay', preset.spatialH9.decay);
    this.setParam('h9PitchAmount', preset.spatialH9.pitchAmount);
    this.setParam('h9ModDepth', preset.spatialH9.modDepth);
    this.setParam('h9ToneHz', preset.spatialH9.toneHz);
    this.setParam('h9Blend', preset.spatialH9.blend);
    this.setParam('h9Trails', preset.spatialH9.trails);

    this.setEffectBypass(11, preset.looper.bypassed);
    this.setParam('looperSync', preset.looper.sync);
    this.setParam('looperDubFeedback', preset.looper.dubFeedback);
    this.setParam('looperMix', preset.looper.mix);
    this.setParam('looperTrack0Level', preset.looper.track0Level);
    this.setParam('looperTrack1Level', preset.looper.track1Level);
    this.setParam('looperTrack0Rev', preset.looper.track0Rev);
    this.setParam('looperTrack1Rev', preset.looper.track1Rev);
    this.setParam('looperTrack0Half', preset.looper.track0Half);
    this.setParam('looperTrack1Half', preset.looper.track1Half);

    this.setEffectBypass(13, preset.envFilter.bypassed);
    this.setParam('envFilterMode', preset.envFilter.mode);
    this.setParam('envFilterDir', preset.envFilter.dir);
    this.setParam('envFilterSens', preset.envFilter.sens);
    this.setParam('envFilterFreqHz', preset.envFilter.freqHz);
    this.setParam('envFilterRes', preset.envFilter.res);
    this.setParam('envFilterDecayMs', preset.envFilter.decayMs);
    this.setParam('envFilterBlend', preset.envFilter.blend);

    this.setEffectBypass(14, preset.bitcrusher.bypassed);
    this.setParam('crushMode', preset.bitcrusher.mode);
    this.setParam('crushBits', preset.bitcrusher.bits);
    this.setParam('crushRate', preset.bitcrusher.rate);
    this.setParam('crushDrive', preset.bitcrusher.drive);
    this.setParam('crushToneHz', preset.bitcrusher.toneHz);
    this.setParam('crushBlend', preset.bitcrusher.blend);

    this.setEffectBypass(15, preset.swell.bypassed);
    this.setParam('swellCurve', preset.swell.curve);
    this.setParam('swellAttackMs', preset.swell.attackMs);
    this.setParam('swellSens', preset.swell.sens);
    this.setParam('swellReleaseMs', preset.swell.releaseMs);
    this.setParam('swellBlend', preset.swell.blend);
  }

  triggerLoopbackProbe(): void {
    this.worklet?.port.postMessage({ type: 'probe-latency' });
  }

  emitDiagnostics(): void {
    if (!this.ctx) return;
    const baseLatencyMs =
      typeof this.ctx.baseLatency === 'number' ? this.ctx.baseLatency * 1000 : null;
    const outputLatencyMs =
      typeof this.ctx.outputLatency === 'number' ? this.ctx.outputLatency * 1000 : null;
    const estimatedRoundTripMs =
      baseLatencyMs !== null || outputLatencyMs !== null
        ? (baseLatencyMs ?? 0) + (outputLatencyMs ?? 0) + (128 / this.ctx.sampleRate) * 1000
        : null;

    const track = this.micStream?.getAudioTracks()[0] ?? null;
    const settings = track?.getSettings();

    this.onDiagnostics?.({
      sampleRate: this.ctx.sampleRate,
      baseLatencyMs,
      outputLatencyMs,
      estimatedRoundTripMs,
      micLabel: track?.label ?? null,
      echoCancellation: settings?.echoCancellation ?? null,
      noiseSuppression: settings?.noiseSuppression ?? null,
      autoGainControl: settings?.autoGainControl ?? null,
    });
  }
}
