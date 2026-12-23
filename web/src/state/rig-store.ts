import { Signal } from 'signal-polyfill';
import {
  AudioDiagnostics,
  DspEngineClient,
  InputSourceMode,
  MeterSnapshot,
} from '../audio/engine-client';
import {
  ChainOrder13,
  EffectIdNum,
  MACRO_TARGETS,
  MacroTarget,
  RigPreset,
  loadPresets,
  savePresets,
} from '../audio/presets';
import { PhoneRemoteBridge, RemoteCommand } from '../audio/remote-bridge';

export const EFFECT_NAMES: Record<EffectIdNum, string> = {
  0: 'Pitch / Octave',
  1: 'Ring Mod',
  2: 'Reverb',
  3: 'Granular Freeze',
  4: 'Compressor',
  5: 'Tone EQ',
  6: 'Drive / Synth',
  7: 'Modulation',
  8: 'Delay',
  9: 'Tape Delay',
  10: 'Spatial H9',
  11: 'Looper',
  12: 'Parametric EQ',
};

export const EFFECT_SHORT_NAMES: Record<EffectIdNum, string> = {
  0: 'Pitch',
  1: 'Ring',
  2: 'Reverb',
  3: 'Granular',
  4: 'Comp',
  5: 'Tone EQ',
  6: 'Drive',
  7: 'Mod',
  8: 'Delay',
  9: 'Tape',
  10: 'H9 Space',
  11: 'Looper',
  12: 'Para EQ',
};

export type AppTab = 'perform' | 'chain' | 'io';

export interface ConditioningState {
  inputTrimDb: number;
  hpfHz: number;
  gateThresholdDb: number;
  gateEnabled: boolean;
  outputGainDb: number;
}

export interface ToastItem {
  id: number;
  message: string;
  variant: 'info' | 'success' | 'warning' | 'danger';
}

export function linToDbText(lin: number): string {
  if (lin <= 0.0001) return '-∞ dB';
  return `${(20 * Math.log10(lin)).toFixed(1)} dB`;
}

export function linToPct(lin: number): number {
  if (lin <= 0.0001) return 0;
  const db = 20 * Math.log10(lin);
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
}

export function getRigEffectBypass(rig: RigPreset, id: EffectIdNum): boolean {
  switch (id) {
    case 0: return rig.pitch.bypassed;
    case 1: return rig.ring.bypassed;
    case 2: return rig.reverb.bypassed;
    case 3: return rig.granular.bypassed;
    case 4: return rig.compressor.bypassed;
    case 5: return rig.toneEq.bypassed;
    case 6: return rig.driveSynth.bypassed;
    case 7: return rig.modulation.bypassed;
    case 8: return rig.delay.bypassed;
    case 9: return rig.tapeDelay.bypassed;
    case 10: return rig.spatialH9.bypassed;
    case 11: return rig.looper.bypassed;
    case 12: return rig.parametricEq.bypassed;
  }
}

function setRigEffectBypass(rig: RigPreset, id: EffectIdNum, val: boolean): void {
  switch (id) {
    case 0: rig.pitch.bypassed = val; break;
    case 1: rig.ring.bypassed = val; break;
    case 2: rig.reverb.bypassed = val; break;
    case 3: rig.granular.bypassed = val; break;
    case 4: rig.compressor.bypassed = val; break;
    case 5: rig.toneEq.bypassed = val; break;
    case 6: rig.driveSynth.bypassed = val; break;
    case 7: rig.modulation.bypassed = val; break;
    case 8: rig.delay.bypassed = val; break;
    case 9: rig.tapeDelay.bypassed = val; break;
    case 10: rig.spatialH9.bypassed = val; break;
    case 11: rig.looper.bypassed = val; break;
    case 12: rig.parametricEq.bypassed = val; break;
  }
}

export function getMacroValue(rig: RigPreset, param: MacroTarget['param']): number {
  switch (param) {
    case 'pitchSemitones': return rig.pitch.semitones;
    case 'pitchBlend': return rig.pitch.blend;
    case 'ringFreqHz': return rig.ring.freqHz;
    case 'ringBlend': return rig.ring.blend;
    case 'reverbDecay': return rig.reverb.decay;
    case 'reverbBlend': return rig.reverb.blend;
    case 'granularDelayPitch': return rig.granular.delayPitch;
    case 'granularParam': return rig.granular.param;
    case 'granularChop': return rig.granular.chop;
    case 'granularFeedback': return rig.granular.feedback;
    case 'granularBlend': return rig.granular.blend;
    case 'driveAmount': return rig.driveSynth.drive;
    case 'modRateHz': return rig.modulation.rateHz;
    case 'delayTimeMs': return rig.delay.timeMs;
    case 'delayFeedback': return rig.delay.feedback;
    case 'tapeTimeMs': return rig.tapeDelay.timeMs;
    case 'tapeRepeats': return rig.tapeDelay.repeats;
    case 'tapeWowFlutter': return rig.tapeDelay.wowFlutter;
    case 'tapeAge': return rig.tapeDelay.tapeAge;
    case 'tapeBlend': return rig.tapeDelay.blend;
    case 'h9Size': return rig.spatialH9.size;
    case 'h9Decay': return rig.spatialH9.decay;
    case 'h9PitchAmount': return rig.spatialH9.pitchAmount;
    case 'h9ModDepth': return rig.spatialH9.modDepth;
    case 'h9Blend': return rig.spatialH9.blend;
    case 'looperMix': return rig.looper.mix;
    case 'looperDubFeedback': return rig.looper.dubFeedback;
  }
}

function setMacroValueOnRig(rig: RigPreset, param: MacroTarget['param'], value: number): void {
  switch (param) {
    case 'pitchSemitones': rig.pitch.semitones = value; break;
    case 'pitchBlend': rig.pitch.blend = value; break;
    case 'ringFreqHz': rig.ring.freqHz = value; break;
    case 'ringBlend': rig.ring.blend = value; break;
    case 'reverbDecay': rig.reverb.decay = value; break;
    case 'reverbBlend': rig.reverb.blend = value; break;
    case 'granularDelayPitch': rig.granular.delayPitch = value; break;
    case 'granularParam': rig.granular.param = value; break;
    case 'granularChop': rig.granular.chop = value; break;
    case 'granularFeedback': rig.granular.feedback = value; break;
    case 'granularBlend': rig.granular.blend = value; break;
    case 'driveAmount': rig.driveSynth.drive = value; break;
    case 'modRateHz': rig.modulation.rateHz = value; break;
    case 'delayTimeMs': rig.delay.timeMs = value; break;
    case 'delayFeedback': rig.delay.feedback = value; break;
    case 'tapeTimeMs': rig.tapeDelay.timeMs = value; break;
    case 'tapeRepeats': rig.tapeDelay.repeats = value; break;
    case 'tapeWowFlutter': rig.tapeDelay.wowFlutter = value; break;
    case 'tapeAge': rig.tapeDelay.tapeAge = value; break;
    case 'tapeBlend': rig.tapeDelay.blend = value; break;
    case 'h9Size': rig.spatialH9.size = value; break;
    case 'h9Decay': rig.spatialH9.decay = value; break;
    case 'h9PitchAmount': rig.spatialH9.pitchAmount = value; break;
    case 'h9ModDepth': rig.spatialH9.modDepth = value; break;
    case 'h9Blend': rig.spatialH9.blend = value; break;
    case 'looperMix': rig.looper.mix = value; break;
    case 'looperDubFeedback': rig.looper.dubFeedback = value; break;
  }
}

/**
 * Application state store built on TC39 Signals (`signal-polyfill`).
 * All UI web components subscribe via En Reve's `SignalController`.
 */
export class RigStore {
  readonly engine = new DspEngineClient();
  readonly remote = new PhoneRemoteBridge();

  // Persisted presets
  readonly presets = new Signal.State<RigPreset[]>(loadPresets());
  readonly activePresetIdx = new Signal.State<number>(0);

  // Live editable rig state + monotonic revision for cheap coarse subscriptions
  readonly rigRev = new Signal.State<number>(0);
  private _activeRig: RigPreset;

  // UI navigation & rack state
  readonly activeTab = new Signal.State<AppTab>('perform');
  readonly showAllInRack = new Signal.State<boolean>(false);
  readonly minimizedEffects = new Signal.State<ReadonlySet<EffectIdNum>>(new Set());
  readonly selectedEffect = new Signal.State<EffectIdNum>(3);
  readonly peqSelectedBand = new Signal.State<number>(0);
  readonly safetyAlertOpen = new Signal.State<boolean>(true);
  readonly toasts = new Signal.State<readonly ToastItem[]>([]);

  // Engine & transport state
  readonly engineRunning = new Signal.State<boolean>(false);
  readonly engineStatus = new Signal.State<string>('Engine Stopped');
  readonly inputSource = new Signal.State<InputSourceMode>('mic');
  readonly loadedFileName = new Signal.State<string | null>(null);
  readonly isBypassAll = new Signal.State<boolean>(false);
  readonly isPanicMute = new Signal.State<boolean>(false);
  readonly conditioning = new Signal.State<ConditioningState>({
    inputTrimDb: 0,
    hpfHz: 50,
    gateThresholdDb: -55,
    gateEnabled: true,
    outputGainDb: -60,
  });

  // High-frequency telemetry (kept separate so meters update without re-rendering parameter racks)
  readonly meters = new Signal.State<MeterSnapshot>({
    inputPeak: 0,
    outputPeak: 0,
    inputRms: 0,
    outputRms: 0,
    clipped: false,
    gateOpen: false,
  });

  // Diagnostics & remote bridge
  readonly diagnostics = new Signal.State<AudioDiagnostics | null>(null);
  readonly measuredLatency = new Signal.State<string>('Not run');
  readonly remoteStatus = new Signal.State<string>('Disconnected');
  readonly remoteLanUrl = new Signal.State<string | null>(null);

  // Computed derived views
  readonly engineReady = new Signal.Computed(() => {
    const msg = this.engineStatus.get();
    return this.engineRunning.get() && !msg.startsWith('Error:');
  });

  readonly activeEffectIds = new Signal.Computed<EffectIdNum[]>(() => {
    this.rigRev.get();
    return this._activeRig.chainOrder.filter((id) => !getRigEffectBypass(this._activeRig, id));
  });

  readonly rackEffectIds = new Signal.Computed<EffectIdNum[]>(() => {
    this.rigRev.get();
    const min = this.minimizedEffects.get();
    const showAll = this.showAllInRack.get();
    const source = showAll ? this._activeRig.chainOrder : this.activeEffectIds.get();
    return source.filter((id) => !min.has(id));
  });

  readonly freezeLocked = new Signal.Computed<boolean>(() => {
    this.rigRev.get();
    return this._activeRig.granular.freeze;
  });

  private lastTapTime = 0;
  private nextToastId = 1;

  constructor() {
    this._activeRig = structuredClone(this.presets.get()[0]);

    this.engine.onStatus = (msg) => {
      this.engineStatus.set(msg);
    };

    this.engine.onMeters = (m) => {
      this.meters.set(m);
    };

    this.engine.onDiagnostics = (diag) => {
      this.diagnostics.set(diag);
    };

    this.engine.onLatencyResult = (res) => {
      this.measuredLatency.set(
        res ? `${res.latencyMs.toFixed(2)} ms (${res.samples} samples)` : 'No pulse detected'
      );
    };

    this.remote.onStatus = (status, lanUrl) => {
      this.remoteStatus.set(status);
      this.remoteLanUrl.set(lanUrl);
      if (status === 'Connected') {
        this.pushRemoteState();
        this.notify('Remote bridge connected', 'success');
      }
    };

    this.remote.onCommand = (cmd: RemoteCommand) => {
      if (cmd.action === 'selectPreset' && typeof cmd.idx === 'number') {
        this.selectPreset(cmd.idx);
      } else if (cmd.action === 'toggleStomp' && typeof cmd.id === 'number') {
        this.toggleEffectBypass(cmd.id);
      } else if (cmd.action === 'toggleFreeze') {
        this.toggleFreeze();
      } else if (cmd.action === 'killWet') {
        this.killWet();
      } else if (cmd.action === 'toggleBypassAll') {
        this.toggleBypassAll();
      } else if (cmd.action === 'togglePanicMute') {
        this.togglePanicMute();
      }
    };
  }

  get activeRig(): RigPreset {
    this.rigRev.get();
    return this._activeRig;
  }

  private bumpRig(): void {
    this.rigRev.set(this.rigRev.get() + 1);
  }

  notify(message: string, variant: ToastItem['variant'] = 'info'): void {
    const id = this.nextToastId++;
    this.toasts.set([...this.toasts.get().slice(-2), { id, message, variant }]);
  }

  dismissToast(id: number): void {
    this.toasts.set(this.toasts.get().filter((t) => t.id !== id));
  }

  pushRemoteState(): void {
    this.remote.sendState({
      type: 'state',
      activePresetIdx: this.activePresetIdx.get(),
      freeze: this._activeRig.granular.freeze,
      bypassAll: this.isBypassAll.get(),
      panicMute: this.isPanicMute.get(),
      presets: this.presets.get().map((p) => ({ name: p.name })),
      stomps: this._activeRig.chainOrder.map((id) => ({
        id,
        name: EFFECT_NAMES[id],
        bypassed: getRigEffectBypass(this._activeRig, id),
      })),
    });
  }

  async toggleEngine(): Promise<void> {
    if (this.engineRunning.get()) {
      await this.engine.stop();
      this.engineRunning.set(false);
      this.isBypassAll.set(false);
      this.isPanicMute.set(false);
      this.safetyAlertOpen.set(true);
      return;
    }

    try {
      const mode = await this.engine.start(true);
      this.engineRunning.set(true);
      this.inputSource.set(mode);
      this.safetyAlertOpen.set(false);
      this.syncAllParamsToEngine();
      this.notify(
        mode === 'synth' ? 'Mic unavailable — Brass Synth Loop active' : 'DSP Engine started',
        mode === 'synth' ? 'warning' : 'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.engineStatus.set(`Error: ${msg}`);
      this.notify(`Engine error: ${msg}`, 'danger');
    }
  }

  private syncAllParamsToEngine(): void {
    this.engine.applyPreset(this._activeRig);
    const c = this.conditioning.get();
    this.engine.setParam('inputTrimDb', c.inputTrimDb);
    this.engine.setParam('hpfHz', c.hpfHz);
    this.engine.setParam('gateThresholdDb', c.gateThresholdDb);
    this.engine.setParam('gateEnabled', c.gateEnabled);
    this.engine.setParam('outputGainDb', c.outputGainDb);
  }

  toggleBypassAll(): void {
    const next = !this.isBypassAll.get();
    this.isBypassAll.set(next);
    this.engine.setParam('bypass', next);
    this.pushRemoteState();
  }

  killWet(): void {
    this.engine.panicKillWet();
    this._activeRig.granular.freeze = false;
    this.bumpRig();
    this.pushRemoteState();
    this.notify('All wet buffers cleared', 'info');
  }

  togglePanicMute(): void {
    const next = !this.isPanicMute.get();
    this.isPanicMute.set(next);
    this.engine.setParam('panicMute', next);
    this.pushRemoteState();
  }

  async selectInputSource(mode: InputSourceMode): Promise<void> {
    if (!this.engineRunning.get()) return;
    this.inputSource.set(mode);
    await this.engine.setInputSource(mode);
  }

  async loadAudioFile(file: File): Promise<void> {
    const wasRunning = this.engineRunning.get();
    const label = await this.engine.loadAudioFile(file);
    if (!wasRunning) {
      this.engineRunning.set(true);
      this.safetyAlertOpen.set(false);
      this.syncAllParamsToEngine();
    }
    this.loadedFileName.set(label);
    await this.selectInputSource('file');
    this.notify(`Looping ${label}`, 'success');
  }

  setConditioning<K extends keyof ConditioningState>(key: K, value: ConditioningState[K]): void {
    this.conditioning.set({ ...this.conditioning.get(), [key]: value });
    this.engine.setParam(key, value);
  }

  triggerLoopbackProbe(): void {
    this.measuredLatency.set('Listening for pulse...');
    this.engine.triggerLoopbackProbe();
  }

  connectRemote(): void {
    void this.remote.connect(5174);
  }

  selectPreset(idx: number): void {
    const list = this.presets.get();
    if (idx < 0 || idx >= list.length) return;
    this.activePresetIdx.set(idx);
    this._activeRig = structuredClone(list[idx]);
    this.engine.applyPreset(this._activeRig);
    this.bumpRig();
    this.pushRemoteState();
  }

  saveActivePreset(): void {
    const idx = this.activePresetIdx.get();
    const next = [...this.presets.get()];
    next[idx] = structuredClone(this._activeRig);
    this.presets.set(next);
    savePresets(next);
    this.notify(`Saved to "${next[idx].name}"`, 'success');
  }

  toggleEffectBypass(id: EffectIdNum): void {
    const next = !getRigEffectBypass(this._activeRig, id);
    setRigEffectBypass(this._activeRig, id, next);
    this.engine.setEffectBypass(id, next);
    this.bumpRig();
    this.pushRemoteState();
  }

  activateAndExpand(id: EffectIdNum): void {
    const min = new Set(this.minimizedEffects.get());
    min.delete(id);
    this.minimizedEffects.set(min);
    if (getRigEffectBypass(this._activeRig, id)) {
      this.toggleEffectBypass(id);
    }
  }

  toggleMinimize(id: EffectIdNum): void {
    const min = new Set(this.minimizedEffects.get());
    if (min.has(id)) min.delete(id);
    else min.add(id);
    this.minimizedEffects.set(min);
  }

  clearEffect(id: EffectIdNum): void {
    this.engine.clearEffect(id);
    if (id === 3) {
      this._activeRig.granular.freeze = false;
      this.bumpRig();
      this.pushRemoteState();
    }
    this.notify(`Cleared ${EFFECT_SHORT_NAMES[id]} buffer`, 'info');
  }

  toggleFreeze(): void {
    const next = !this._activeRig.granular.freeze;
    this._activeRig.granular.freeze = next;
    this.engine.setParam('granularFreeze', next);
    this.bumpRig();
    this.pushRemoteState();
  }

  moveChainSlot(idx: number, delta: -1 | 1): void {
    const target = idx + delta;
    const order = [...this._activeRig.chainOrder] as ChainOrder13;
    if (target < 0 || target >= order.length) return;
    [order[idx], order[target]] = [order[target], order[idx]];
    this._activeRig.chainOrder = order;
    this.engine.setChainOrder(order);
    this.bumpRig();
    this.pushRemoteState();
  }

  mutateRig(wireParam: string | null, mutate: (rig: RigPreset) => void, wireValue?: number | boolean): void {
    mutate(this._activeRig);
    if (wireParam && wireValue !== undefined) {
      this.engine.setParam(wireParam, wireValue);
    }
    this.bumpRig();
  }

  applyXyNormalized(normX: number, normY: number): void {
    const nx = Math.max(0, Math.min(1, normX));
    const ny = Math.max(0, Math.min(1, normY));
    const tx = MACRO_TARGETS.find((t) => t.param === this._activeRig.macroX)!;
    const ty = MACRO_TARGETS.find((t) => t.param === this._activeRig.macroY)!;
    const vx = tx.min + nx * (tx.max - tx.min);
    const vy = ty.min + ny * (ty.max - ty.min);
    setMacroValueOnRig(this._activeRig, tx.param, vx);
    setMacroValueOnRig(this._activeRig, ty.param, vy);
    this.engine.setParam(tx.param, vx);
    this.engine.setParam(ty.param, vy);
    this.bumpRig();
  }

  setMacroAxis(axis: 'x' | 'y', param: MacroTarget['param']): void {
    if (axis === 'x') this._activeRig.macroX = param;
    else this._activeRig.macroY = param;
    this.bumpRig();
  }

  tapDelayTempo(): void {
    const now = performance.now();
    if (this.lastTapTime > 0 && now - this.lastTapTime < 1600) {
      const ms = Math.max(40, Math.min(1500, Math.round(now - this.lastTapTime)));
      this._activeRig.delay.timeMs = ms;
      this.engine.setParam('delayTimeMs', ms);
      this.bumpRig();
    }
    this.lastTapTime = now;
  }

  looperAction(action: 'trigger' | 'stop' | 'clear' | 'undo' | 'stop-all' | 'clear-all', track = 0): void {
    this.engine.looperAction(action, track);
  }

  dispose(): void {
    this.remote.disconnect();
    void this.engine.stop();
  }
}

export const rigStore = new RigStore();
