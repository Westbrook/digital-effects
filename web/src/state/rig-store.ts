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
import {
  EFFECT_AUTO_MACROS,
  EffectRecipe,
  NoteSubdivision,
  resetSingleEffectOnRig,
  subdivisionToHz,
  subdivisionToMs,
} from '../audio/effect-recipes';
import {
  CloudRemoteBridge,
  PhoneRemoteBridge,
  RemoteCommand,
  RemoteMode,
  buildRemotePairingUrl,
  generateRemoteSessionId,
  getOrCreateRemoteSessionId,
  saveRemoteSessionId,
} from '../audio/remote-bridge';

export type TempoTarget = 'delay' | 'tape' | 'mod' | 'h9';
export type TempoSyncMap = Record<TempoTarget, NoteSubdivision | null>;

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
  13: 'Envelope Filter',
  14: 'Bitcrusher',
  15: 'Auto-Swell',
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
  13: 'Auto-Wah',
  14: 'Lo-Fi',
  15: 'Swell',
};

export type AppTab = 'perform' | 'chain' | 'io';

export interface ConditioningState {
  inputTrimDb: number;
  hpfHz: number;
  gateThresholdDb: number;
  gateEnabled: boolean;
  outputGainDb: number;
  feedbackGuardEnabled: boolean;
  feedbackSensitivity: number;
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
    case 13: return rig.envFilter.bypassed;
    case 14: return rig.bitcrusher.bypassed;
    case 15: return rig.swell.bypassed;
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
    case 13: rig.envFilter.bypassed = val; break;
    case 14: rig.bitcrusher.bypassed = val; break;
    case 15: rig.swell.bypassed = val; break;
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
    case 'granularDelayScatter': return rig.granular.delayScatter ?? 0;
    case 'granularPitchSpread': return rig.granular.pitchSpread ?? 0;
    case 'granularTriggerJitter': return rig.granular.triggerJitter ?? 0;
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
    case 'envFilterFreqHz': return rig.envFilter.freqHz;
    case 'envFilterRes': return rig.envFilter.res;
    case 'crushBits': return rig.bitcrusher.bits;
    case 'crushRate': return rig.bitcrusher.rate;
    case 'swellAttackMs': return rig.swell.attackMs;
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
    case 'granularDelayScatter': rig.granular.delayScatter = value; break;
    case 'granularPitchSpread': rig.granular.pitchSpread = value; break;
    case 'granularTriggerJitter': rig.granular.triggerJitter = value; break;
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
    case 'envFilterFreqHz': rig.envFilter.freqHz = value; break;
    case 'envFilterRes': rig.envFilter.res = value; break;
    case 'crushBits': rig.bitcrusher.bits = value; break;
    case 'crushRate': rig.bitcrusher.rate = value; break;
    case 'swellAttackMs': rig.swell.attackMs = value; break;
  }
}

export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/**
 * Application state store built on TC39 Signals (`signal-polyfill`).
 * All UI web components subscribe via En Reve's `SignalController`.
 */
export class RigStore {
  readonly engine = new DspEngineClient();
  readonly remote = new PhoneRemoteBridge();
  readonly cloudRemote = new CloudRemoteBridge();

  // Persisted presets
  readonly presets = new Signal.State<RigPreset[]>(loadPresets());
  readonly activePresetIdx = new Signal.State<number>(0);

  // Live editable rig state + monotonic revision for cheap coarse subscriptions
  readonly rigRev = new Signal.State<number>(0);
  private _activeRig: RigPreset;

  // UI navigation & rack state
  readonly activeTab = new Signal.State<AppTab>('perform');
  readonly showAllInRack = new Signal.State<boolean>(false);
  readonly focusedEffectId = new Signal.State<EffectIdNum | null>(null);
  readonly minimizedEffects = new Signal.State<ReadonlySet<EffectIdNum>>(new Set());
  readonly selectedEffect = new Signal.State<EffectIdNum>(3);
  readonly peqSelectedBand = new Signal.State<number>(0);
  readonly safetyAlertOpen = new Signal.State<boolean>(true);
  readonly paletteOpen = new Signal.State<boolean>(false);
  readonly toasts = new Signal.State<readonly ToastItem[]>([]);

  // PWA update & install prompt state
  readonly updateAvailable = new Signal.State<boolean>(false);
  readonly updateDismissed = new Signal.State<boolean>(false);
  readonly canInstallPwa = new Signal.State<boolean>(false);
  private waitingWorker: ServiceWorker | null = null;
  private installPromptEvent: BeforeInstallPromptEvent | null = null;

  // Master tempo & musical sync state
  readonly tempoBpm = new Signal.State<number>(120);
  readonly tempoSync = new Signal.State<TempoSyncMap>({
    delay: null,
    tape: null,
    mod: null,
    h9: null,
  });

  // A/B compare & undo/redo state
  readonly abSlot = new Signal.State<'A' | 'B'>('A');
  private _abAltRig: RigPreset;
  private readonly undoStack: RigPreset[] = [];
  private readonly redoStack: RigPreset[] = [];
  private readonly historyRev = new Signal.State<number>(0);
  private lastHistoryKey: string | null = null;
  private lastHistoryTime = 0;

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
    feedbackGuardEnabled: false,
    feedbackSensitivity: 0.5,
  });

  // High-frequency telemetry (kept separate so meters update without re-rendering parameter racks)
  readonly meters = new Signal.State<MeterSnapshot>({
    inputPeak: 0,
    outputPeak: 0,
    inputRms: 0,
    outputRms: 0,
    clipped: false,
    gateOpen: false,
    notches: [],
  });

  // Diagnostics & remote pairing
  readonly diagnostics = new Signal.State<AudioDiagnostics | null>(null);
  readonly measuredLatency = new Signal.State<string>('Not run');
  readonly remoteMode = new Signal.State<RemoteMode>('cloud');
  readonly remoteSessionId = new Signal.State<string>(getOrCreateRemoteSessionId());
  readonly remoteStatus = new Signal.State<string>('Disconnected');
  readonly remoteLanUrl = new Signal.State<string | null>(
    buildRemotePairingUrl(this.remoteSessionId.get())
  );

  // Computed derived views
  readonly engineReady = new Signal.Computed(() => {
    const msg = this.engineStatus.get();
    return this.engineRunning.get() && !msg.startsWith('Error:');
  });

  readonly activeEffectIds = new Signal.Computed<EffectIdNum[]>(() => {
    this.rigRev.get();
    return this._activeRig.chainOrder.filter((id) => !getRigEffectBypass(this._activeRig, id));
  });

  readonly rackSourceIds = new Signal.Computed<EffectIdNum[]>(() => {
    this.rigRev.get();
    const showAll = this.showAllInRack.get();
    return showAll ? this._activeRig.chainOrder : this.activeEffectIds.get();
  });

  readonly effectiveFocusId = new Signal.Computed<EffectIdNum | null>(() => {
    const focused = this.focusedEffectId.get();
    if (focused === null) return null;
    return this.rackSourceIds.get().includes(focused) ? focused : null;
  });

  readonly rackEffectIds = new Signal.Computed<EffectIdNum[]>(() => {
    const source = this.rackSourceIds.get();
    const focused = this.effectiveFocusId.get();
    if (focused !== null) {
      return [focused];
    }
    const min = this.minimizedEffects.get();
    return source.filter((id) => !min.has(id));
  });

  readonly freezeLocked = new Signal.Computed<boolean>(() => {
    this.rigRev.get();
    return this._activeRig.granular.freeze;
  });

  readonly isRigDirty = new Signal.Computed<boolean>(() => {
    this.rigRev.get();
    const saved = this.presets.get()[this.activePresetIdx.get()];
    if (!saved) return false;
    return JSON.stringify(this._activeRig) !== JSON.stringify(saved);
  });

  readonly canUndo = new Signal.Computed<boolean>(() => {
    this.historyRev.get();
    return this.undoStack.length > 0;
  });

  readonly canRedo = new Signal.Computed<boolean>(() => {
    this.historyRev.get();
    return this.redoStack.length > 0;
  });

  private lastTapTime = 0;
  private readonly tapIntervals: number[] = [];
  private nextToastId = 1;
  private readonly heldMidis = new Set<number>();

  constructor() {
    this._activeRig = structuredClone(this.presets.get()[0]);
    this._abAltRig = structuredClone(this._activeRig);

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

    const handleRemoteStatus = (status: string, url: string | null) => {
      this.remoteStatus.set(status);
      if (url !== null || this.remoteMode.get() === 'lan') {
        this.remoteLanUrl.set(url);
      }
      if (status === 'Connected') {
        this.pushRemoteState();
        this.notify(
          this.remoteMode.get() === 'cloud'
            ? 'QR phone relay connected'
            : 'LAN remote bridge connected',
          'success'
        );
      }
    };

    const handleRemoteCommand = (cmd: RemoteCommand) => {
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

    this.remote.onStatus = (status, lanUrl) => {
      if (this.remoteMode.get() === 'lan') handleRemoteStatus(status, lanUrl);
    };
    this.remote.onCommand = handleRemoteCommand;

    this.cloudRemote.onStatus = (status, pairUrl) => {
      if (this.remoteMode.get() === 'cloud') handleRemoteStatus(status, pairUrl);
    };
    this.cloudRemote.onCommand = handleRemoteCommand;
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
    const payload = {
      type: 'state' as const,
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
    };
    if (this.remoteMode.get() === 'cloud') {
      this.cloudRemote.sendState(payload);
    } else {
      this.remote.sendState(payload);
    }
  }

  async toggleEngine(): Promise<void> {
    if (this.engineRunning.get()) {
      this.heldMidis.clear();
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

  private async ensureEngineForKeys(): Promise<boolean> {
    if (this.engineRunning.get()) return true;
    try {
      const mode = await this.engine.start(false, 'keys');
      if (!this.engineRunning.get()) {
        this.engineRunning.set(true);
        this.inputSource.set(mode);
        this.syncAllParamsToEngine();
        if (this.conditioning.get().outputGainDb <= -50) {
          this.notify('Keys active — raise Output Monitor Level in I/O to hear audio', 'info');
        }
      }
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.engineStatus.set(`Error: ${msg}`);
      this.notify(`Engine error: ${msg}`, 'danger');
      return false;
    }
  }

  noteOn(midi: number): void {
    this.heldMidis.add(midi);
    if (this.engineRunning.get()) {
      this.engine.noteOn(midi);
      return;
    }
    void this.ensureEngineForKeys().then((ok) => {
      if (!ok) return;
      this.engine.noteOn(midi);
      // If user already released before WASM booted, play a brief audition blip.
      if (!this.heldMidis.has(midi)) {
        window.setTimeout(() => {
          if (!this.heldMidis.has(midi)) {
            this.engine.noteOff(midi);
          }
        }, 300);
      }
    });
  }

  noteOff(midi: number): void {
    this.heldMidis.delete(midi);
    this.engine.noteOff(midi);
  }

  allNotesOff(): void {
    this.heldMidis.clear();
    this.engine.allNotesOff();
  }

  private syncAllParamsToEngine(): void {
    this.engine.applyPreset(this._activeRig);
    const c = this.conditioning.get();
    this.engine.setParam('inputTrimDb', c.inputTrimDb);
    this.engine.setParam('hpfHz', c.hpfHz);
    this.engine.setParam('gateThresholdDb', c.gateThresholdDb);
    this.engine.setParam('gateEnabled', c.gateEnabled);
    this.engine.setParam('outputGainDb', c.outputGainDb);
    this.engine.setParam('feedbackGuardEnabled', c.feedbackGuardEnabled);
    this.engine.setParam('feedbackSensitivity', c.feedbackSensitivity);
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
    if (key === 'outputGainDb' && typeof value === 'number' && value > -50) {
      this.safetyAlertOpen.set(false);
    }
  }

  unmuteMonitorSafe(db = -12): void {
    if (this.isPanicMute.get()) {
      this.isPanicMute.set(false);
      this.engine.setParam('panicMute', false);
    }
    this.setConditioning('outputGainDb', db);
    this.safetyAlertOpen.set(false);
    this.pushRemoteState();
    this.notify(`Output monitor live at ${db.toFixed(0)} dB`, 'success');
  }

  applyConditioningPreset(name: string, patch: Partial<ConditioningState>): void {
    const next: ConditioningState = { ...this.conditioning.get(), ...patch };
    this.conditioning.set(next);
    this.engine.setParam('inputTrimDb', next.inputTrimDb);
    this.engine.setParam('hpfHz', next.hpfHz);
    this.engine.setParam('gateThresholdDb', next.gateThresholdDb);
    this.engine.setParam('gateEnabled', next.gateEnabled);
    this.engine.setParam('outputGainDb', next.outputGainDb);
    if (next.outputGainDb > -50) {
      this.safetyAlertOpen.set(false);
    }
    this.notify(`Applied ${name} input conditioning`, 'info');
  }

  clearNotches(): void {
    this.engine.clearNotches();
    const cur = this.meters.get();
    this.meters.set({ ...cur, notches: [] });
    this.notify('Cleared anti-feedback notches', 'info');
  }

  private recordHistory(coalesceKey?: string): void {
    const now = performance.now();
    if (coalesceKey && this.lastHistoryKey === coalesceKey && now - this.lastHistoryTime < 450) {
      this.lastHistoryTime = now;
      return;
    }
    this.undoStack.push(structuredClone(this._activeRig));
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.redoStack.length = 0;
    this.lastHistoryKey = coalesceKey ?? null;
    this.lastHistoryTime = now;
    this.historyRev.set(this.historyRev.get() + 1);
  }

  undo(): void {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(structuredClone(this._activeRig));
    this._activeRig = prev;
    this.lastHistoryKey = null;
    this.engine.applyPreset(this._activeRig);
    this.bumpRig();
    this.historyRev.set(this.historyRev.get() + 1);
    this.pushRemoteState();
    this.notify('Undid last change', 'info');
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(structuredClone(this._activeRig));
    this._activeRig = next;
    this.lastHistoryKey = null;
    this.engine.applyPreset(this._activeRig);
    this.bumpRig();
    this.historyRev.set(this.historyRev.get() + 1);
    this.pushRemoteState();
    this.notify('Redid change', 'info');
  }

  toggleAbCompare(): void {
    const swapped = this._abAltRig;
    this._abAltRig = structuredClone(this._activeRig);
    this._activeRig = structuredClone(swapped);
    const nextSlot = this.abSlot.get() === 'A' ? 'B' : 'A';
    this.abSlot.set(nextSlot);
    this.lastHistoryKey = null;
    this.engine.applyPreset(this._activeRig);
    this.bumpRig();
    this.pushRemoteState();
    this.notify(`Switched to Snapshot ${nextSlot}`, 'info');
  }

  copyToOtherAbSlot(): void {
    this._abAltRig = structuredClone(this._activeRig);
    const other = this.abSlot.get() === 'A' ? 'B' : 'A';
    this.notify(`Copied current rig to Snapshot ${other}`, 'info');
  }

  triggerLoopbackProbe(): void {
    this.measuredLatency.set('Listening for pulse...');
    this.engine.triggerLoopbackProbe();
  }

  setRemoteMode(mode: RemoteMode): void {
    if (this.remoteMode.get() === mode) return;
    this.disconnectRemote();
    this.remoteMode.set(mode);
    if (mode === 'cloud') {
      this.remoteLanUrl.set(buildRemotePairingUrl(this.remoteSessionId.get()));
    } else {
      this.remoteLanUrl.set(null);
    }
    this.remoteStatus.set('Disconnected');
  }

  connectRemote(): void {
    if (this.remoteMode.get() === 'cloud') {
      this.cloudRemote.connect(this.remoteSessionId.get());
    } else {
      void this.remote.connect(5174);
    }
  }

  disconnectRemote(): void {
    this.cloudRemote.disconnect();
    this.remote.disconnect();
    this.remoteStatus.set('Disconnected');
  }

  regenerateRemoteSession(): void {
    const wasConnected =
      this.remoteMode.get() === 'cloud' &&
      (this.remoteStatus.get() === 'Connected' || this.remoteStatus.get() === 'Connecting…');
    const nextId = generateRemoteSessionId();
    saveRemoteSessionId(nextId);
    this.remoteSessionId.set(nextId);
    const pairUrl = buildRemotePairingUrl(nextId);
    this.remoteLanUrl.set(pairUrl);
    if (wasConnected) {
      this.cloudRemote.connect(nextId);
    }
    this.notify('Generated new pairing QR code', 'info');
  }

  selectPreset(idx: number): void {
    const list = this.presets.get();
    if (idx < 0 || idx >= list.length) return;
    this.recordHistory();
    this.activePresetIdx.set(idx);
    this._activeRig = structuredClone(list[idx]);
    this._abAltRig = structuredClone(list[idx]);
    this.abSlot.set('A');
    this.focusedEffectId.set(null);
    this.tempoSync.set({ delay: null, tape: null, mod: null, h9: null });
    this.engine.applyPreset(this._activeRig);
    this.bumpRig();
    this.pushRemoteState();
  }

  revertPreset(): void {
    const saved = this.presets.get()[this.activePresetIdx.get()];
    if (!saved) return;
    this.recordHistory();
    this._activeRig = structuredClone(saved);
    this.focusedEffectId.set(null);
    this.tempoSync.set({ delay: null, tape: null, mod: null, h9: null });
    this.engine.applyPreset(this._activeRig);
    this.bumpRig();
    this.pushRemoteState();
    this.notify(`Reverted "${saved.name}"`, 'info');
  }

  saveActivePreset(): void {
    const idx = this.activePresetIdx.get();
    const next = [...this.presets.get()];
    next[idx] = structuredClone(this._activeRig);
    this.presets.set(next);
    savePresets(next);
    this._abAltRig = structuredClone(this._activeRig);
    this.bumpRig();
    this.notify(`Saved to "${next[idx].name}"`, 'success');
  }

  toggleEffectBypass(id: EffectIdNum): void {
    this.recordHistory();
    const next = !getRigEffectBypass(this._activeRig, id);
    setRigEffectBypass(this._activeRig, id, next);
    this.engine.setEffectBypass(id, next);
    this.bumpRig();
    this.pushRemoteState();
  }

  focusEffect(id: EffectIdNum | null): void {
    this.focusedEffectId.set(id);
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
    if (this.focusedEffectId.get() === id) {
      this.focusedEffectId.set(null);
    }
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

  resetEffect(id: EffectIdNum): void {
    this.recordHistory();
    resetSingleEffectOnRig(this._activeRig, id);
    if (id === 8) this.clearTempoSync('delay');
    else if (id === 9) this.clearTempoSync('tape');
    else if (id === 7) this.clearTempoSync('mod');
    else if (id === 10) this.clearTempoSync('h9');
    this.engine.applyPreset(this._activeRig);
    this.bumpRig();
    this.pushRemoteState();
    this.notify(`Reset ${EFFECT_SHORT_NAMES[id]}`, 'info');
  }

  applyEffectRecipe(id: EffectIdNum, recipe: EffectRecipe): void {
    this.recordHistory();
    recipe.apply(this._activeRig);
    if (id === 8) this.clearTempoSync('delay');
    else if (id === 9) this.clearTempoSync('tape');
    else if (id === 7) this.clearTempoSync('mod');
    else if (id === 10) this.clearTempoSync('h9');
    this.engine.applyPreset(this._activeRig);
    this.bumpRig();
    this.pushRemoteState();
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
    if (target < 0 || target >= this._activeRig.chainOrder.length) return;
    this.moveChainSlotTo(idx, target);
  }

  moveChainSlotTo(fromIdx: number, toIdx: number): void {
    const order = [...this._activeRig.chainOrder] as ChainOrder13;
    if (
      fromIdx === toIdx ||
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= order.length ||
      toIdx >= order.length
    ) {
      return;
    }
    this.recordHistory();
    const [moved] = order.splice(fromIdx, 1);
    order.splice(toIdx, 0, moved);
    this._activeRig.chainOrder = order as ChainOrder13;
    this.engine.setChainOrder(this._activeRig.chainOrder);
    this.bumpRig();
    this.pushRemoteState();
  }

  applyChainTemplate(order: ChainOrder13, label: string): void {
    this.recordHistory();
    this._activeRig.chainOrder = [...order] as ChainOrder13;
    this.engine.setChainOrder(this._activeRig.chainOrder);
    this.bumpRig();
    this.pushRemoteState();
    this.notify(`Chain set to ${label}`, 'info');
  }

  mutateRig(wireParam: string | null, mutate: (rig: RigPreset) => void, wireValue?: number | boolean): void {
    this.recordHistory(wireParam ?? 'rig-multi');
    mutate(this._activeRig);
    if (wireParam === 'delayTimeMs') this.clearTempoSync('delay');
    else if (wireParam === 'tapeTimeMs') this.clearTempoSync('tape');
    else if (wireParam === 'modRateHz') this.clearTempoSync('mod');
    else if (wireParam === 'h9Size') this.clearTempoSync('h9');
    if (wireParam && wireValue !== undefined) {
      this.engine.setParam(wireParam, wireValue);
    }
    this.bumpRig();
  }

  applyXyNormalized(normX: number, normY: number): void {
    this.recordHistory('xy-pad');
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
    this.recordHistory();
    if (axis === 'x') this._activeRig.macroX = param;
    else this._activeRig.macroY = param;
    this.bumpRig();
  }

  autoMapXyToActiveEffect(): void {
    const active = this.activeEffectIds.get();
    // Prefer expressive time/mod/pitch/drive effects over static comp/EQ
    const priority: EffectIdNum[] = [3, 13, 14, 15, 10, 9, 8, 2, 1, 7, 6, 0, 11];
    const picked = priority.find((id) => active.includes(id));
    const pair = picked !== undefined ? EFFECT_AUTO_MACROS[picked] : undefined;
    if (!pair) {
      this.notify('Enable an expressive effect to auto-map X/Y', 'info');
      return;
    }
    this.recordHistory();
    this._activeRig.macroX = pair[0];
    this._activeRig.macroY = pair[1];
    this.bumpRig();
    this.notify(`X/Y mapped to ${EFFECT_SHORT_NAMES[picked!]}`, 'success');
  }

  resetXyToPreset(): void {
    const saved = this.presets.get()[this.activePresetIdx.get()];
    if (!saved) return;
    const px = this._activeRig.macroX;
    const py = this._activeRig.macroY;
    const vx = getMacroValue(saved, px);
    const vy = getMacroValue(saved, py);
    this.recordHistory();
    setMacroValueOnRig(this._activeRig, px, vx);
    setMacroValueOnRig(this._activeRig, py, vy);
    this.engine.setParam(px, vx);
    this.engine.setParam(py, vy);
    this.bumpRig();
    this.notify('X/Y reset to preset values', 'info');
  }

  private clearTempoSync(target: TempoTarget): void {
    const cur = this.tempoSync.get();
    if (cur[target] === null) return;
    this.tempoSync.set({ ...cur, [target]: null });
  }

  private applySyncedTarget(target: TempoTarget, sub: NoteSubdivision, bpm: number): void {
    if (target === 'delay') {
      const ms = subdivisionToMs(bpm, sub, 40, 1500);
      this._activeRig.delay.timeMs = ms;
      this.engine.setParam('delayTimeMs', ms);
    } else if (target === 'tape') {
      const ms = subdivisionToMs(bpm, sub, 60, 1500);
      this._activeRig.tapeDelay.timeMs = ms;
      this.engine.setParam('tapeTimeMs', ms);
    } else if (target === 'mod') {
      const hz = subdivisionToHz(bpm, sub, 0.1, 8);
      this._activeRig.modulation.rateHz = hz;
      this.engine.setParam('modRateHz', hz);
    } else if (target === 'h9') {
      // spatial_h9 Dual Delay time: 60 + size * 1150 ms
      const ms = subdivisionToMs(bpm, sub, 60, 1210);
      const size = Math.max(0, Math.min(1, (ms - 60) / 1150));
      this._activeRig.spatialH9.size = size;
      this.engine.setParam('h9Size', size);
    }
  }

  applyTempoSubdivision(target: TempoTarget, sub: NoteSubdivision): void {
    this.recordHistory(`sync-${target}`);
    const bpm = this.tempoBpm.get();
    const cur = this.tempoSync.get();
    this.tempoSync.set({ ...cur, [target]: sub });
    this.applySyncedTarget(target, sub, bpm);
    this.bumpRig();
  }

  setTempoBpm(nextBpm: number): void {
    const bpm = Math.max(40, Math.min(240, Math.round(nextBpm)));
    this.tempoBpm.set(bpm);
    const sync = this.tempoSync.get();
    let touched = false;
    for (const key of ['delay', 'tape', 'mod', 'h9'] as const) {
      const sub = sync[key];
      if (sub) {
        this.applySyncedTarget(key, sub, bpm);
        touched = true;
      }
    }
    if (touched) this.bumpRig();
  }

  tapMasterTempo(lockTarget?: TempoTarget): void {
    const now = performance.now();
    if (this.lastTapTime > 0 && now - this.lastTapTime < 1600) {
      const interval = now - this.lastTapTime;
      this.tapIntervals.push(interval);
      if (this.tapIntervals.length > 4) this.tapIntervals.shift();
      const avgMs = this.tapIntervals.reduce((a, b) => a + b, 0) / this.tapIntervals.length;
      const bpm = Math.max(40, Math.min(240, Math.round(60000 / avgMs)));

      const cur = this.tempoSync.get();
      if (lockTarget && cur[lockTarget] === null) {
        this.tempoSync.set({ ...cur, [lockTarget]: '1/4' });
      }
      this.setTempoBpm(bpm);
    } else {
      this.tapIntervals.length = 0;
    }
    this.lastTapTime = now;
  }

  tapDelayTempo(): void {
    this.tapMasterTempo('delay');
  }

  looperAction(action: 'trigger' | 'stop' | 'clear' | 'undo' | 'stop-all' | 'clear-all', track = 0): void {
    this.engine.looperAction(action, track);
  }

  registerWaitingWorker(worker: ServiceWorker | null): void {
    this.waitingWorker = worker;
    if (worker) {
      this.updateAvailable.set(true);
      this.updateDismissed.set(false);
    }
  }

  applyAppUpdate(): void {
    if (this.waitingWorker) {
      this.waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    } else {
      window.location.reload();
    }
  }

  dismissAppUpdate(): void {
    this.updateDismissed.set(true);
  }

  setInstallPromptEvent(event: BeforeInstallPromptEvent | null): void {
    this.installPromptEvent = event;
    this.canInstallPwa.set(event !== null);
  }

  async promptInstallPwa(): Promise<void> {
    const ev = this.installPromptEvent;
    if (!ev) return;
    await ev.prompt();
    const choice = await ev.userChoice;
    this.installPromptEvent = null;
    this.canInstallPwa.set(false);
    if (choice.outcome === 'accepted') {
      this.notify('Trombone DSP installed as app', 'success');
    }
  }

  dispose(): void {
    this.heldMidis.clear();
    this.cloudRemote.disconnect();
    this.remote.disconnect();
    void this.engine.stop();
  }
}

export const rigStore = new RigStore();
