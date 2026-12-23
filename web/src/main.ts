import './style.css';
import {
  DspEngineClient,
  AudioDiagnostics,
  MeterSnapshot,
  InputSourceMode,
} from './audio/engine-client';
import {
  ChainOrder13,
  DRIVE_MODES,
  EQ_VOICINGS,
  EffectIdNum,
  GRANULAR_MODES,
  H9_MODES,
  MACRO_TARGETS,
  MOD_MODES,
  MacroTarget,
  ParametricBandConfig,
  RigPreset,
  TAPE_HEAD_MODES,
  loadPresets,
  savePresets,
} from './audio/presets';
import { PhoneRemoteBridge, RemoteCommand } from './audio/remote-bridge';

const EFFECT_NAMES: Record<EffectIdNum, string> = {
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

const engine = new DspEngineClient();
const remote = new PhoneRemoteBridge();
const presets: RigPreset[] = loadPresets();
let activePresetIdx = 0;
let activeRig: RigPreset = structuredClone(presets[0]);
let selectedEffect: EffectIdNum = 3;
let activeTab: 'perform' | 'chain' | 'io' = 'perform';

let engineRunning = false;
let isBypassAll = false;
let isPanicMute = false;
let showAllInRack = false;
let lastTapTime = 0;
const minimizedEffects = new Set<EffectIdNum>();

const conditioning = {
  inputTrimDb: 0,
  hpfHz: 50,
  gateThresholdDb: -55,
  outputGainDb: -60,
};

const app = document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML = `
  <div class="shell">
    <header class="topbar">
      <div class="brand">
        <h1>Trombone DSP</h1>
        <p class="subtitle">Rust WASM Core &bull; ${activeRig.chainOrder.length}-Effect Signal Console</p>
      </div>
      <div class="topbar-actions">
        <span id="status-pill" class="status-pill" role="status" aria-live="polite">Engine Stopped</span>
        <button id="btn-start" class="primary small">Start Engine</button>
      </div>
    </header>

    <div class="safety-banner" id="safety-banner">
      <strong>Wired Headphones Recommended:</strong> Output monitor boots at <strong>-60 dB (muted)</strong>. Start the engine, then raise Output Monitor Level in <strong>I/O &amp; Remote</strong>.
    </div>

    <div class="global-strip">
      <div class="meter-card">
        <div class="meter-row">
          <span class="meter-name">IN</span>
          <div class="meter-track"><div id="in-meter" class="meter-fill"></div></div>
          <span id="in-db" class="meter-db">-inf dB</span>
        </div>
        <div class="meter-row">
          <span class="meter-name">OUT</span>
          <div class="meter-track"><div id="out-meter" class="meter-fill"></div></div>
          <span id="out-db" class="meter-db">-inf dB</span>
        </div>
        <div class="led-row">
          <span id="led-gate" class="led-inline"><span class="led-dot"></span>Gate Open</span>
          <span id="led-clip" class="led-inline clip"><span class="led-dot"></span>Input Clip</span>
        </div>
      </div>
      <button id="btn-bypass-all" disabled>Bypass All</button>
      <button id="btn-kill-wet" class="danger" disabled>Kill Wet</button>
      <button id="btn-panic-mute" class="danger" disabled>Panic Mute</button>
    </div>

    <nav class="nav-tabs" role="tablist" aria-label="Console views">
      <button id="tab-perform" class="tab-btn active" role="tab" aria-selected="true" aria-controls="view-perform">Perform</button>
      <button id="tab-chain" class="tab-btn" role="tab" aria-selected="false" aria-controls="view-chain">Chain &amp; Edit</button>
      <button id="tab-io" class="tab-btn" role="tab" aria-selected="false" aria-controls="view-io">I/O &amp; Remote</button>
    </nav>

    <!-- PERFORM MODE -->
    <section id="view-perform" class="perform-layout" role="tabpanel" aria-labelledby="tab-perform">
      <div class="perform-left">
        <div class="card">
          <div class="card-header">
            <h2>Presets</h2>
            <button id="btn-save-preset" class="small">Save to Active Slot</button>
          </div>
          <div id="preset-grid" class="preset-grid"></div>
        </div>

        <div class="card">
          <h2>Effects Dock</h2>
          <div id="bypass-dock" class="bypass-dock"></div>
        </div>

        <div class="card">
          <div class="card-header">
            <h2>Effects Rack</h2>
            <button id="btn-show-all-rack" class="small" aria-pressed="false">Show All ${activeRig.chainOrder.length}</button>
          </div>
          <div id="active-rack" class="active-rack"></div>
        </div>
      </div>

      <div class="perform-right">
        <div class="card">
          <h2>Performance</h2>
          <button id="btn-freeze-pad" class="freeze-hero" aria-pressed="false">Freeze Buffer: OFF</button>
          <div class="xy-layout">
            <div
              id="xy-pad"
              class="xy-pad"
              tabindex="0"
              role="application"
              aria-label="Performance Macro X/Y Pad. Drag or use arrow keys to sweep."
            >
              <div class="xy-grid-line-h"></div>
              <div class="xy-grid-line-v"></div>
              <div id="xy-puck" class="xy-puck" style="left: 50%; top: 50%;"></div>
            </div>
            <div class="xy-controls">
              <label class="control-group">
                <span class="diag-key">X Axis Target</span>
                <select id="xy-select-x"></select>
              </label>
              <label class="control-group">
                <span class="diag-key">Y Axis Target</span>
                <select id="xy-select-y"></select>
              </label>
              <div id="xy-readout" class="xy-readout">Drag pad to sweep X &amp; Y</div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- CHAIN & EDIT MODE -->
    <section id="view-chain" class="hidden" role="tabpanel" aria-labelledby="tab-chain">
      <div class="card">
        <h2>Signal Chain (${activeRig.chainOrder.length} Slots)</h2>
        <div id="chain-strip" class="chain-strip"></div>
      </div>

      <div class="card" style="margin-top: 14px;">
        <div class="card-header">
          <h2 id="editor-title">Edit Effect</h2>
          <button id="btn-editor-bypass" class="small">Active</button>
        </div>
        <div id="editor-body"></div>
      </div>
    </section>

    <!-- I/O, LATENCY & PHONE REMOTE -->
    <section id="view-io" class="hidden" role="tabpanel" aria-labelledby="tab-io">
      <div class="card">
        <h2>Input Source</h2>
        <div class="action-row">
          <button id="src-mic" class="active" disabled>Live Mic</button>
          <button id="src-synth" disabled>Brass Synth Loop</button>
          <label class="file-label">
            <span id="file-label-text">Load Dry .WAV / .MP3</span>
            <input id="file-input" type="file" accept="audio/*" />
          </label>
        </div>
      </div>

      <div class="card" style="margin-top: 14px;">
        <h2>LAN Phone Remote Pairing</h2>
        <p class="subtitle" style="margin: 0;">Run <code>npm run remote</code> inside <code>web/</code> on your Mac, then open the LAN URL below on your phone (same Wi-Fi).</p>
        <div class="action-row">
          <button id="btn-remote-connect" class="small">Connect Remote Bridge</button>
          <div class="diag-item"><span class="diag-key">Bridge Status</span><span id="remote-status" class="diag-val">Disconnected</span></div>
          <div class="diag-item"><span class="diag-key">Phone URL</span><span id="remote-url" class="diag-val">—</span></div>
        </div>
      </div>

      <div class="card" style="margin-top: 14px;">
        <h2>Input Conditioning &amp; Monitor</h2>
        <div class="control-group">
          <div class="control-header"><span>Input Trim</span><span id="val-trim" class="control-val">0.0 dB</span></div>
          <input id="ctrl-trim" type="range" min="-24" max="24" step="0.5" value="0" />
        </div>
        <div class="control-group">
          <div class="control-header"><span>High-Pass Filter (Sub-Cut)</span><span id="val-hpf" class="control-val">50 Hz</span></div>
          <input id="ctrl-hpf" type="range" min="20" max="160" step="1" value="50" />
        </div>
        <div class="control-group">
          <div class="control-header"><span>Noise Gate Threshold</span><span id="val-gate" class="control-val">-55 dB</span></div>
          <input id="ctrl-gate" type="range" min="-80" max="-15" step="1" value="-55" />
        </div>
        <div class="control-group">
          <div class="control-header"><span>Output Monitor Level</span><span id="val-out" class="control-val">-60.0 dB</span></div>
          <input id="ctrl-out" type="range" min="-60" max="6" step="0.5" value="-60" />
        </div>
      </div>

      <div class="card" style="margin-top: 14px;">
        <h2>macOS CoreAudio &amp; Latency Diagnostics</h2>
        <div class="diag-grid">
          <div class="diag-item"><span class="diag-key">Sample Rate</span><span id="diag-sr" class="diag-val">—</span></div>
          <div class="diag-item"><span class="diag-key">Est. Round-Trip</span><span id="diag-rtt" class="diag-val">—</span></div>
          <div class="diag-item"><span class="diag-key">Base / Output Latency</span><span id="diag-lat" class="diag-val">—</span></div>
          <div class="diag-item"><span class="diag-key">Echo Cancel / AGC / NS</span><span id="diag-aec" class="diag-val">—</span></div>
          <div class="diag-item" style="grid-column: 1 / -1;"><span class="diag-key">Active Mic Device</span><span id="diag-mic" class="diag-val">—</span></div>
        </div>
        <div class="action-row">
          <button id="btn-loopback" disabled>Measure Acoustic Loopback Latency</button>
          <div class="diag-item"><span class="diag-key">Measured Loopback</span><span id="diag-measured" class="diag-val">Not run</span></div>
        </div>
      </div>
    </section>
  </div>
`;

const statusPill = document.getElementById('status-pill')!;
const btnStart = document.getElementById('btn-start') as HTMLButtonElement;
const btnBypassAll = document.getElementById('btn-bypass-all') as HTMLButtonElement;
const btnKillWet = document.getElementById('btn-kill-wet') as HTMLButtonElement;
const btnPanicMute = document.getElementById('btn-panic-mute') as HTMLButtonElement;
const btnLoopback = document.getElementById('btn-loopback') as HTMLButtonElement;
const srcMic = document.getElementById('src-mic') as HTMLButtonElement;
const srcSynth = document.getElementById('src-synth') as HTMLButtonElement;
const fileInput = document.getElementById('file-input') as HTMLInputElement;
const fileLabelText = document.getElementById('file-label-text')!;

function linToDbText(lin: number): string {
  if (lin <= 0.0001) return '-inf dB';
  return `${(20 * Math.log10(lin)).toFixed(1)} dB`;
}

function linToPct(lin: number): number {
  const db = 20 * Math.log10(Math.max(lin, 1e-4));
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
}

function isEffectBypassed(id: EffectIdNum): boolean {
  switch (id) {
    case 0: return activeRig.pitch.bypassed;
    case 1: return activeRig.ring.bypassed;
    case 2: return activeRig.reverb.bypassed;
    case 3: return activeRig.granular.bypassed;
    case 4: return activeRig.compressor.bypassed;
    case 5: return activeRig.toneEq.bypassed;
    case 6: return activeRig.driveSynth.bypassed;
    case 7: return activeRig.modulation.bypassed;
    case 8: return activeRig.delay.bypassed;
    case 9: return activeRig.tapeDelay.bypassed;
    case 10: return activeRig.spatialH9.bypassed;
    case 11: return activeRig.looper.bypassed;
    case 12: return activeRig.parametricEq.bypassed;
  }
}

function setEffectBypassFlag(id: EffectIdNum, val: boolean): void {
  switch (id) {
    case 0: activeRig.pitch.bypassed = val; break;
    case 1: activeRig.ring.bypassed = val; break;
    case 2: activeRig.reverb.bypassed = val; break;
    case 3: activeRig.granular.bypassed = val; break;
    case 4: activeRig.compressor.bypassed = val; break;
    case 5: activeRig.toneEq.bypassed = val; break;
    case 6: activeRig.driveSynth.bypassed = val; break;
    case 7: activeRig.modulation.bypassed = val; break;
    case 8: activeRig.delay.bypassed = val; break;
    case 9: activeRig.tapeDelay.bypassed = val; break;
    case 10: activeRig.spatialH9.bypassed = val; break;
    case 11: activeRig.looper.bypassed = val; break;
    case 12: activeRig.parametricEq.bypassed = val; break;
  }
}

function pushRemoteState(): void {
  remote.sendState({
    type: 'state',
    activePresetIdx,
    freeze: activeRig.granular.freeze,
    bypassAll: isBypassAll,
    panicMute: isPanicMute,
    presets: presets.map((p) => ({ name: p.name })),
    stomps: activeRig.chainOrder.map((id) => ({
      id,
      name: EFFECT_NAMES[id],
      bypassed: isEffectBypassed(id),
    })),
  });
}

function getMacroValue(param: MacroTarget['param']): number {
  switch (param) {
    case 'pitchSemitones': return activeRig.pitch.semitones;
    case 'pitchBlend': return activeRig.pitch.blend;
    case 'ringFreqHz': return activeRig.ring.freqHz;
    case 'ringBlend': return activeRig.ring.blend;
    case 'reverbDecay': return activeRig.reverb.decay;
    case 'reverbBlend': return activeRig.reverb.blend;
    case 'granularDelayPitch': return activeRig.granular.delayPitch;
    case 'granularParam': return activeRig.granular.param;
    case 'granularChop': return activeRig.granular.chop;
    case 'granularFeedback': return activeRig.granular.feedback;
    case 'granularBlend': return activeRig.granular.blend;
    case 'driveAmount': return activeRig.driveSynth.drive;
    case 'modRateHz': return activeRig.modulation.rateHz;
    case 'delayTimeMs': return activeRig.delay.timeMs;
    case 'delayFeedback': return activeRig.delay.feedback;
    case 'tapeTimeMs': return activeRig.tapeDelay.timeMs;
    case 'tapeRepeats': return activeRig.tapeDelay.repeats;
    case 'tapeWowFlutter': return activeRig.tapeDelay.wowFlutter;
    case 'tapeAge': return activeRig.tapeDelay.tapeAge;
    case 'tapeBlend': return activeRig.tapeDelay.blend;
    case 'h9Size': return activeRig.spatialH9.size;
    case 'h9Decay': return activeRig.spatialH9.decay;
    case 'h9PitchAmount': return activeRig.spatialH9.pitchAmount;
    case 'h9ModDepth': return activeRig.spatialH9.modDepth;
    case 'h9Blend': return activeRig.spatialH9.blend;
    case 'looperMix': return activeRig.looper.mix;
    case 'looperDubFeedback': return activeRig.looper.dubFeedback;
  }
}

function setMacroValue(param: MacroTarget['param'], value: number): void {
  switch (param) {
    case 'pitchSemitones': activeRig.pitch.semitones = value; break;
    case 'pitchBlend': activeRig.pitch.blend = value; break;
    case 'ringFreqHz': activeRig.ring.freqHz = value; break;
    case 'ringBlend': activeRig.ring.blend = value; break;
    case 'reverbDecay': activeRig.reverb.decay = value; break;
    case 'reverbBlend': activeRig.reverb.blend = value; break;
    case 'granularDelayPitch': activeRig.granular.delayPitch = value; break;
    case 'granularParam': activeRig.granular.param = value; break;
    case 'granularChop': activeRig.granular.chop = value; break;
    case 'granularFeedback': activeRig.granular.feedback = value; break;
    case 'granularBlend': activeRig.granular.blend = value; break;
    case 'driveAmount': activeRig.driveSynth.drive = value; break;
    case 'modRateHz': activeRig.modulation.rateHz = value; break;
    case 'delayTimeMs': activeRig.delay.timeMs = value; break;
    case 'delayFeedback': activeRig.delay.feedback = value; break;
    case 'tapeTimeMs': activeRig.tapeDelay.timeMs = value; break;
    case 'tapeRepeats': activeRig.tapeDelay.repeats = value; break;
    case 'tapeWowFlutter': activeRig.tapeDelay.wowFlutter = value; break;
    case 'tapeAge': activeRig.tapeDelay.tapeAge = value; break;
    case 'tapeBlend': activeRig.tapeDelay.blend = value; break;
    case 'h9Size': activeRig.spatialH9.size = value; break;
    case 'h9Decay': activeRig.spatialH9.decay = value; break;
    case 'h9PitchAmount': activeRig.spatialH9.pitchAmount = value; break;
    case 'h9ModDepth': activeRig.spatialH9.modDepth = value; break;
    case 'h9Blend': activeRig.spatialH9.blend = value; break;
    case 'looperMix': activeRig.looper.mix = value; break;
    case 'looperDubFeedback': activeRig.looper.dubFeedback = value; break;
  }
  engine.setParam(param, value);
}

function selectPresetByIdx(idx: number): void {
  if (idx < 0 || idx >= presets.length) return;
  activePresetIdx = idx;
  activeRig = structuredClone(presets[idx]);
  engine.applyPreset(activeRig);
  renderAll();
  pushRemoteState();
}

function renderPresets(): void {
  const grid = document.getElementById('preset-grid')!;
  grid.innerHTML = presets
    .map(
      (p, idx) => `
      <button class="preset-tile ${idx === activePresetIdx ? 'selected' : ''}" data-preset="${idx}">
        <span class="preset-tag">${p.tag}</span>
        <span>${p.name}</span>
      </button>
    `
    )
    .join('');

  grid.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => selectPresetByIdx(Number(btn.dataset.preset)));
  });
}

function renderFreezePad(): void {
  const btn = document.getElementById('btn-freeze-pad') as HTMLButtonElement;
  btn.textContent = activeRig.granular.freeze ? 'FREEZE: LOCKED' : 'Freeze Buffer: OFF';
  btn.classList.toggle('freeze-on', activeRig.granular.freeze);
  btn.setAttribute('aria-pressed', String(activeRig.granular.freeze));
}

function renderActiveRack(): void {
  const dock = document.getElementById('bypass-dock')!;
  const rack = document.getElementById('active-rack')!;
  const showAllBtn = document.getElementById('btn-show-all-rack') as HTMLButtonElement;
  const totalCount = activeRig.chainOrder.length;
  showAllBtn.textContent = showAllInRack ? 'Active Only' : `Show All ${totalCount}`;
  showAllBtn.classList.toggle('active', showAllInRack);
  showAllBtn.setAttribute('aria-pressed', String(showAllInRack));

  const bypassedIds = activeRig.chainOrder.filter((id) => isEffectBypassed(id));
  const activeIds = activeRig.chainOrder.filter((id) => !isEffectBypassed(id));
  const minimizedActiveIds = activeIds.filter((id) => minimizedEffects.has(id));
  const dockBypassedIds = showAllInRack ? [] : bypassedIds;

  const rackIds = showAllInRack
    ? activeRig.chainOrder.filter((id) => !minimizedEffects.has(id))
    : activeIds.filter((id) => !minimizedEffects.has(id));

  const dockPills = [
    ...minimizedActiveIds.map(
      (id) =>
        `<button class="bypass-pill active-min" data-expand="${id}" aria-label="Expand ${EFFECT_NAMES[id]} controls">ON &bull; ${EFFECT_NAMES[id]}</button>`
    ),
    ...dockBypassedIds.map(
      (id) =>
        `<button class="bypass-pill" data-activate="${id}" aria-label="Enable ${EFFECT_NAMES[id]}">+ ${EFFECT_NAMES[id]}</button>`
    ),
  ];

  dock.innerHTML =
    dockPills.length === 0
      ? `<span class="subtitle">${showAllInRack ? `All ${totalCount} effects shown below.` : `All ${totalCount} effects expanded below.`}</span>`
      : dockPills.join('');

  dock.querySelectorAll<HTMLButtonElement>('[data-expand]').forEach((btn) => {
    btn.addEventListener('click', () => {
      minimizedEffects.delete(Number(btn.dataset.expand) as EffectIdNum);
      renderActiveRack();
    });
  });

  dock.querySelectorAll<HTMLButtonElement>('[data-activate]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.activate) as EffectIdNum;
      minimizedEffects.delete(id);
      toggleEffectBypass(id);
    });
  });

  if (!showAllInRack && activeIds.length === 0) {
    rack.innerHTML =
      `<div class="rack-empty">All effects bypassed. Enable any pill above or select "Show All ${totalCount}".</div>`;
    return;
  }

  if (rackIds.length === 0) {
    rack.innerHTML =
      '<div class="rack-empty">All active effects are minimized in the dock above (still processing audio). Tap any green pill to expand its controls.</div>';
    return;
  }

  rack.innerHTML = rackIds
    .map((id) => {
      const bypassed = isEffectBypassed(id);
      return `
      <div class="rack-card ${bypassed ? 'bypassed' : ''}">
        <div class="rack-card-head">
          <span class="rack-card-title">${EFFECT_NAMES[id]}</span>
          <div class="rack-card-actions">
            ${!bypassed ? `<button class="small" data-rack-min="${id}" aria-label="Minimize ${EFFECT_NAMES[id]}">Min</button>` : ''}
            <button class="small ${!bypassed ? 'stomp-on' : ''}" data-rack-bypass="${id}" aria-label="${bypassed ? 'Enable' : 'Bypass'} ${EFFECT_NAMES[id]}">${bypassed ? 'OFF' : 'ON'}</button>
          </div>
        </div>
        ${renderEffectControlsHtml(id, `r${id}-`)}
      </div>
    `;
    })
    .join('');

  rack.querySelectorAll<HTMLButtonElement>('[data-rack-min]').forEach((btn) => {
    btn.addEventListener('click', () => {
      minimizedEffects.add(Number(btn.dataset.rackMin) as EffectIdNum);
      renderActiveRack();
    });
  });

  rack.querySelectorAll<HTMLButtonElement>('[data-rack-bypass]').forEach((btn) => {
    btn.addEventListener('click', () => {
      toggleEffectBypass(Number(btn.dataset.rackBypass) as EffectIdNum);
    });
  });

  rackIds.forEach((id) => {
    bindEffectControls(id, `r${id}-`, () => {
      if (activeTab === 'chain' && selectedEffect === id) renderEditor();
      updateXyPuckAndReadout();
    });
  });
}

function toggleEffectBypass(id: EffectIdNum): void {
  const next = !isEffectBypassed(id);
  setEffectBypassFlag(id, next);
  engine.setEffectBypass(id, next);
  renderActiveRack();
  renderChain();
  renderEditor();
  pushRemoteState();
}

function updateXyPuckAndReadout(): void {
  const tx = MACRO_TARGETS.find((t) => t.param === activeRig.macroX)!;
  const ty = MACRO_TARGETS.find((t) => t.param === activeRig.macroY)!;
  const vx = getMacroValue(tx.param);
  const vy = getMacroValue(ty.param);
  const normX = Math.max(0, Math.min(1, (vx - tx.min) / (tx.max - tx.min)));
  const normY = Math.max(0, Math.min(1, (vy - ty.min) / (ty.max - ty.min)));

  const puck = document.getElementById('xy-puck') as HTMLDivElement;
  puck.style.left = `${normX * 100}%`;
  puck.style.top = `${(1 - normY) * 100}%`;
  document.getElementById('xy-readout')!.textContent =
    `X: ${vx.toFixed(2)} | Y: ${vy.toFixed(2)}`;
}

function renderXyControls(): void {
  const selX = document.getElementById('xy-select-x') as HTMLSelectElement;
  const selY = document.getElementById('xy-select-y') as HTMLSelectElement;
  const optionsHtml = MACRO_TARGETS.map((t) => `<option value="${t.param}">${t.label}</option>`).join('');
  selX.innerHTML = optionsHtml;
  selY.innerHTML = optionsHtml;
  selX.value = activeRig.macroX;
  selY.value = activeRig.macroY;
  updateXyPuckAndReadout();
}

function renderChain(): void {
  const strip = document.getElementById('chain-strip')!;
  const maxIdx = activeRig.chainOrder.length - 1;
  strip.innerHTML = activeRig.chainOrder
    .map((id, idx) => {
      const bypassed = isEffectBypassed(id);
      return `
        <div class="chain-slot ${selectedEffect === id ? 'selected' : ''}" data-select="${id}" tabindex="0" role="button" aria-pressed="${selectedEffect === id}" aria-label="Edit slot ${idx + 1}: ${EFFECT_NAMES[id]}">
          <div class="chain-slot-top">
            <span>${idx + 1}. ${EFFECT_NAMES[id]}</span>
            <button class="small ${!bypassed ? 'stomp-on' : ''}" data-slot-bypass="${id}" aria-pressed="${!bypassed}" aria-label="${bypassed ? 'Enable' : 'Bypass'} ${EFFECT_NAMES[id]}">${!bypassed ? 'ON' : 'OFF'}</button>
          </div>
          <div class="chain-slot-actions">
            <button class="small" data-move-left="${idx}" aria-label="Move ${EFFECT_NAMES[id]} earlier" ${idx === 0 ? 'disabled' : ''}>◀</button>
            <button class="small" data-move-right="${idx}" aria-label="Move ${EFFECT_NAMES[id]} later" ${idx === maxIdx ? 'disabled' : ''}>▶</button>
          </div>
        </div>
      `;
    })
    .join('');

  strip.querySelectorAll<HTMLDivElement>('[data-select]').forEach((el) => {
    const select = () => {
      selectedEffect = Number(el.dataset.select) as EffectIdNum;
      renderChain();
      renderEditor();
    };
    el.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).tagName === 'BUTTON') return;
      select();
    });
    el.addEventListener('keydown', (e) => {
      if (e.target !== el) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        select();
      }
    });
  });

  strip.querySelectorAll<HTMLButtonElement>('[data-slot-bypass]').forEach((btn) => {
    btn.addEventListener('click', () => {
      toggleEffectBypass(Number(btn.dataset.slotBypass) as EffectIdNum);
    });
  });

  strip.querySelectorAll<HTMLButtonElement>('[data-move-left]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.moveLeft);
      if (idx > 0) {
        const order = [...activeRig.chainOrder] as ChainOrder13;
        [order[idx - 1], order[idx]] = [order[idx], order[idx - 1]];
        activeRig.chainOrder = order;
        engine.setChainOrder(order);
        renderChain();
        renderActiveRack();
        pushRemoteState();
      }
    });
  });

  strip.querySelectorAll<HTMLButtonElement>('[data-move-right]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.moveRight);
      if (idx < maxIdx) {
        const order = [...activeRig.chainOrder] as ChainOrder13;
        [order[idx], order[idx + 1]] = [order[idx + 1], order[idx]];
        activeRig.chainOrder = order;
        engine.setChainOrder(order);
        renderChain();
        renderActiveRack();
        pushRemoteState();
      }
    });
  });
}

function bindRange(
  id: string,
  valId: string,
  param: string,
  setter: (v: number) => void,
  fmt: (v: number) => string,
  onAfterChange?: () => void
): void {
  (document.getElementById(id) as HTMLInputElement).addEventListener('input', (e) => {
    const v = parseFloat((e.target as HTMLInputElement).value);
    setter(v);
    document.getElementById(valId)!.textContent = fmt(v);
    engine.setParam(param, v);
    onAfterChange?.();
  });
}

let peqSelectedBand = 0;

function drawParametricEqCurve(
  canvas: HTMLCanvasElement | null,
  bands: [ParametricBandConfig, ParametricBandConfig, ParametricBandConfig, ParametricBandConfig]
): void {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  // Subtle dB gridlines (-12, 0, +12 dB)
  ctx.strokeStyle = '#1f2937';
  ctx.lineWidth = 1;
  for (const db of [-12, -6, 0, 6, 12]) {
    const y = h / 2 - (db / 16) * (h / 2);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Approximate combined RBJ magnitude curve across 25 Hz .. 16 kHz (log scale)
  const sr = 48000;
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let px = 0; px < w; px++) {
    const norm = px / (w - 1);
    const freq = 25 * Math.pow(16000 / 25, norm);
    const w0 = (2 * Math.PI * freq) / sr;
    const cosW = Math.cos(w0);
    const sinW = Math.sin(w0);
    let totalDb = 0;

    for (let b = 0; b < 4; b++) {
      const band = bands[b];
      const A = Math.pow(10, band.gainDb / 40);
      const wb = (2 * Math.PI * Math.min(band.freqHz, sr * 0.45)) / sr;
      const cosB = Math.cos(wb);
      const sinB = Math.sin(wb);
      const alpha = sinB / (2 * Math.max(0.35, band.q));
      let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
      if (b === 0) {
        const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * (A + 1 - (A - 1) * cosB + s);
        b1 = 2 * A * (A - 1 - (A + 1) * cosB);
        b2 = A * (A + 1 - (A - 1) * cosB - s);
        a0 = A + 1 + (A - 1) * cosB + s;
        a1 = -2 * (A - 1 + (A + 1) * cosB);
        a2 = A + 1 + (A - 1) * cosB - s;
      } else if (b === 3) {
        const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * (A + 1 + (A - 1) * cosB + s);
        b1 = -2 * A * (A - 1 + (A + 1) * cosB);
        b2 = A * (A + 1 + (A - 1) * cosB - s);
        a0 = A + 1 - (A - 1) * cosB + s;
        a1 = 2 * (A - 1 - (A + 1) * cosB);
        a2 = A + 1 - (A - 1) * cosB - s;
      } else {
        b0 = 1 + alpha * A;
        b1 = -2 * cosB;
        b2 = 1 - alpha * A;
        a0 = 1 + alpha / A;
        a1 = -2 * cosB;
        a2 = 1 - alpha / A;
      }
      // Evaluate |H(e^jw)|^2
      const cos2W = cosW * cosW - sinW * sinW;
      const sin2W = 2 * sinW * cosW;
      const nr = b0 + b1 * cosW + b2 * cos2W;
      const ni = -b1 * sinW - b2 * sin2W;
      const dr = a0 + a1 * cosW + a2 * cos2W;
      const di = -a1 * sinW - a2 * sin2W;
      const magSq = (nr * nr + ni * ni) / Math.max(1e-12, dr * dr + di * di);
      totalDb += 10 * Math.log10(Math.max(1e-6, magSq));
    }
    const y = Math.max(3, Math.min(h - 3, h / 2 - (totalDb / 16) * (h / 2)));
    if (px === 0) ctx.moveTo(px, y);
    else ctx.lineTo(px, y);
  }
  ctx.stroke();

  // Draw band center markers
  bands.forEach((band, idx) => {
    const nx = Math.log(Math.max(25, Math.min(16000, band.freqHz)) / 25) / Math.log(16000 / 25);
    const cx = nx * (w - 1);
    const cy = Math.max(5, Math.min(h - 5, h / 2 - (band.gainDb / 16) * (h / 2)));
    ctx.fillStyle = idx === peqSelectedBand ? '#fbbf24' : '#94a3b8';
    ctx.beginPath();
    ctx.arc(cx, cy, idx === peqSelectedBand ? 4.5 : 3, 0, Math.PI * 2);
    ctx.fill();
  });
}

function renderEffectControlsHtml(id: EffectIdNum, p: string): string {
  if (id === 0) {
    return `
      <div class="chip-row">
        <button class="small ${activeRig.pitch.semitones === -24 ? 'active' : ''}" data-${p}semi="-24">-2o</button>
        <button class="small ${activeRig.pitch.semitones === -12 ? 'active' : ''}" data-${p}semi="-12">-1o</button>
        <button class="small ${activeRig.pitch.semitones === -7 ? 'active' : ''}" data-${p}semi="-7">-5th</button>
        <button class="small ${activeRig.pitch.semitones === 7 ? 'active' : ''}" data-${p}semi="7">+5th</button>
        <button class="small ${activeRig.pitch.semitones === 12 ? 'active' : ''}" data-${p}semi="12">+1o</button>
      </div>
      <div class="control-group"><div class="control-header"><span>Pitch Shift</span><span id="${p}semi-v" class="control-val">${activeRig.pitch.semitones.toFixed(1)} st</span></div><input id="${p}semi" type="range" min="-24" max="12" step="0.5" value="${activeRig.pitch.semitones}" /></div>
      <div class="control-group"><div class="control-header"><span>Wet / Dry Blend</span><span id="${p}pblend-v" class="control-val">${Math.round(activeRig.pitch.blend * 100)}%</span></div><input id="${p}pblend" type="range" min="0" max="1" step="0.01" value="${activeRig.pitch.blend}" /></div>
      <div class="control-group"><div class="control-header"><span>Voice Tone (LPF)</span><span id="${p}ptone-v" class="control-val">${Math.round(activeRig.pitch.toneHz)} Hz</span></div><input id="${p}ptone" type="range" min="800" max="12000" step="100" value="${activeRig.pitch.toneHz}" /></div>
    `;
  } else if (id === 1) {
    return `
      <div class="chip-row">
        <button class="small ${activeRig.ring.waveform === 0 ? 'active' : ''}" id="${p}ring-sine">Sine</button>
        <button class="small ${activeRig.ring.waveform === 1 ? 'active' : ''}" id="${p}ring-tri">Triangle</button>
      </div>
      <div class="control-group"><div class="control-header"><span>Carrier Freq</span><span id="${p}rfreq-v" class="control-val">${Math.round(activeRig.ring.freqHz)} Hz</span></div><input id="${p}rfreq" type="range" min="2" max="1000" step="1" value="${activeRig.ring.freqHz}" /></div>
      <div class="control-group"><div class="control-header"><span>Envelope Sweep</span><span id="${p}renv-v" class="control-val">${Math.round(activeRig.ring.envMod * 100)}%</span></div><input id="${p}renv" type="range" min="0" max="1" step="0.01" value="${activeRig.ring.envMod}" /></div>
      <div class="control-group"><div class="control-header"><span>Wet / Dry Blend</span><span id="${p}rblend-v" class="control-val">${Math.round(activeRig.ring.blend * 100)}%</span></div><input id="${p}rblend" type="range" min="0" max="1" step="0.01" value="${activeRig.ring.blend}" /></div>
    `;
  } else if (id === 2) {
    return `
      <div class="chip-row">
        <button class="small ${activeRig.reverb.trails ? 'active' : ''}" id="${p}rev-trails">Trails: ${activeRig.reverb.trails ? 'ON' : 'OFF'}</button>
        <button class="small" id="${p}rev-clear">Clear</button>
      </div>
      <div class="control-group"><div class="control-header"><span>Decay</span><span id="${p}decay-v" class="control-val">${Math.round(activeRig.reverb.decay * 100)}%</span></div><input id="${p}decay" type="range" min="0.05" max="0.98" step="0.01" value="${activeRig.reverb.decay}" /></div>
      <div class="control-group"><div class="control-header"><span>HF Damping</span><span id="${p}damp-v" class="control-val">${Math.round(activeRig.reverb.damping * 100)}%</span></div><input id="${p}damp" type="range" min="0" max="1" step="0.01" value="${activeRig.reverb.damping}" /></div>
      <div class="control-group"><div class="control-header"><span>Pre-Delay</span><span id="${p}pre-v" class="control-val">${Math.round(activeRig.reverb.preDelayMs)} ms</span></div><input id="${p}pre" type="range" min="0" max="120" step="1" value="${activeRig.reverb.preDelayMs}" /></div>
      <div class="control-group"><div class="control-header"><span>Hall Mod</span><span id="${p}mod-v" class="control-val">${Math.round(activeRig.reverb.modDepth * 100)}%</span></div><input id="${p}mod" type="range" min="0" max="1" step="0.01" value="${activeRig.reverb.modDepth}" /></div>
      <div class="control-group"><div class="control-header"><span>Wet / Dry Blend</span><span id="${p}revblend-v" class="control-val">${Math.round(activeRig.reverb.blend * 100)}%</span></div><input id="${p}revblend" type="range" min="0" max="1" step="0.01" value="${activeRig.reverb.blend}" /></div>
    `;
  } else if (id === 3) {
    const modeChips = GRANULAR_MODES.map((l, i) => `<button class="small ${activeRig.granular.mode === i ? 'active' : ''}" data-${p}gmode="${i}">${l}</button>`).join('');
    return `
      <div class="chip-row">${modeChips}</div>
      <div class="chip-row">
        <button class="small ${activeRig.granular.freeze ? 'freeze-on' : ''}" id="${p}g-freeze">${activeRig.granular.freeze ? 'FREEZE: LOCKED' : 'Freeze: OFF'}</button>
        <button class="small ${activeRig.granular.trails ? 'active' : ''}" id="${p}g-trails">Trails: ${activeRig.granular.trails ? 'ON' : 'OFF'}</button>
        <button class="small" id="${p}g-clear">Clear</button>
      </div>
      <div class="control-group"><div class="control-header"><span>${activeRig.granular.mode >= 5 ? 'Pitch Shift' : 'Delay Time'}</span><span id="${p}gdp-v" class="control-val">${Math.round(activeRig.granular.delayPitch * 100)}%</span></div><input id="${p}gdp" type="range" min="0" max="1" step="0.01" value="${activeRig.granular.delayPitch}" /></div>
      <div class="control-group"><div class="control-header"><span>Mode Param</span><span id="${p}gparam-v" class="control-val">${Math.round(activeRig.granular.param * 100)}%</span></div><input id="${p}gparam" type="range" min="0" max="1" step="0.01" value="${activeRig.granular.param}" /></div>
      <div class="control-group"><div class="control-header"><span>Chop / Auto-Freeze</span><span id="${p}gchop-v" class="control-val">${Math.round(activeRig.granular.chop * 100)}%</span></div><input id="${p}gchop" type="range" min="0" max="1" step="0.01" value="${activeRig.granular.chop}" /></div>
      <div class="control-group"><div class="control-header"><span>Feedback</span><span id="${p}gfb-v" class="control-val">${Math.round(activeRig.granular.feedback * 100)}%</span></div><input id="${p}gfb" type="range" min="0" max="0.95" step="0.01" value="${activeRig.granular.feedback}" /></div>
      <div class="control-group"><div class="control-header"><span>Wet / Dry Blend</span><span id="${p}gblend-v" class="control-val">${Math.round(activeRig.granular.blend * 100)}%</span></div><input id="${p}gblend" type="range" min="0" max="1" step="0.01" value="${activeRig.granular.blend}" /></div>
    `;
  } else if (id === 4) {
    return `
      <div class="control-group"><div class="control-header"><span>Sustain</span><span id="${p}csus-v" class="control-val">${Math.round(activeRig.compressor.sustain * 100)}%</span></div><input id="${p}csus" type="range" min="0" max="1" step="0.01" value="${activeRig.compressor.sustain}" /></div>
      <div class="control-group"><div class="control-header"><span>Attack</span><span id="${p}catk-v" class="control-val">${Math.round(activeRig.compressor.attackMs)} ms</span></div><input id="${p}catk" type="range" min="2" max="50" step="1" value="${activeRig.compressor.attackMs}" /></div>
      <div class="control-group"><div class="control-header"><span>Makeup Level</span><span id="${p}clvl-v" class="control-val">${activeRig.compressor.levelDb.toFixed(1)} dB</span></div><input id="${p}clvl" type="range" min="-6" max="12" step="0.5" value="${activeRig.compressor.levelDb}" /></div>
      <div class="control-group"><div class="control-header"><span>Parallel Blend</span><span id="${p}cbl-v" class="control-val">${Math.round(activeRig.compressor.blend * 100)}%</span></div><input id="${p}cbl" type="range" min="0" max="1" step="0.01" value="${activeRig.compressor.blend}" /></div>
    `;
  } else if (id === 5) {
    const chips = EQ_VOICINGS.map((l, i) => `<button class="small ${activeRig.toneEq.voicing === i ? 'active' : ''}" data-${p}eqv="${i}">${l}</button>`).join('');
    return `
      <div class="chip-row">${chips}</div>
      <div class="control-group"><div class="control-header"><span>Low (130 Hz)</span><span id="${p}eql-v" class="control-val">${activeRig.toneEq.lowDb.toFixed(1)} dB</span></div><input id="${p}eql" type="range" min="-12" max="12" step="0.5" value="${activeRig.toneEq.lowDb}" /></div>
      <div class="control-group"><div class="control-header"><span>Mid (850 Hz)</span><span id="${p}eqm-v" class="control-val">${activeRig.toneEq.midDb.toFixed(1)} dB</span></div><input id="${p}eqm" type="range" min="-12" max="12" step="0.5" value="${activeRig.toneEq.midDb}" /></div>
      <div class="control-group"><div class="control-header"><span>High (3.5 kHz)</span><span id="${p}eqh-v" class="control-val">${activeRig.toneEq.highDb.toFixed(1)} dB</span></div><input id="${p}eqh" type="range" min="-12" max="12" step="0.5" value="${activeRig.toneEq.highDb}" /></div>
    `;
  } else if (id === 6) {
    const chips = DRIVE_MODES.map((l, i) => `<button class="small ${activeRig.driveSynth.mode === i ? 'active' : ''}" data-${p}dmode="${i}">${l}</button>`).join('');
    return `
      <div class="chip-row">${chips}</div>
      <div class="control-group"><div class="control-header"><span>Drive</span><span id="${p}dr-v" class="control-val">${Math.round(activeRig.driveSynth.drive * 100)}%</span></div><input id="${p}dr" type="range" min="0" max="1" step="0.01" value="${activeRig.driveSynth.drive}" /></div>
      <div class="control-group"><div class="control-header"><span>Tone (LPF)</span><span id="${p}drt-v" class="control-val">${Math.round(activeRig.driveSynth.toneHz)} Hz</span></div><input id="${p}drt" type="range" min="600" max="8000" step="50" value="${activeRig.driveSynth.toneHz}" /></div>
      <div class="control-group"><div class="control-header"><span>Clean / Wet Blend</span><span id="${p}drb-v" class="control-val">${Math.round(activeRig.driveSynth.blend * 100)}%</span></div><input id="${p}drb" type="range" min="0" max="1" step="0.01" value="${activeRig.driveSynth.blend}" /></div>
    `;
  } else if (id === 7) {
    const chips = MOD_MODES.map((l, i) => `<button class="small ${activeRig.modulation.mode === i ? 'active' : ''}" data-${p}mmode="${i}">${l}</button>`).join('');
    return `
      <div class="chip-row">${chips}</div>
      <div class="control-group"><div class="control-header"><span>LFO Rate</span><span id="${p}mr-v" class="control-val">${activeRig.modulation.rateHz.toFixed(2)} Hz</span></div><input id="${p}mr" type="range" min="0.1" max="8" step="0.05" value="${activeRig.modulation.rateHz}" /></div>
      <div class="control-group"><div class="control-header"><span>Depth</span><span id="${p}md-v" class="control-val">${Math.round(activeRig.modulation.depth * 100)}%</span></div><input id="${p}md" type="range" min="0" max="1" step="0.01" value="${activeRig.modulation.depth}" /></div>
      <div class="control-group"><div class="control-header"><span>Feedback</span><span id="${p}mfb-v" class="control-val">${Math.round(activeRig.modulation.feedback * 100)}%</span></div><input id="${p}mfb" type="range" min="0" max="0.85" step="0.01" value="${activeRig.modulation.feedback}" /></div>
      <div class="control-group"><div class="control-header"><span>Wet / Dry Blend</span><span id="${p}mbl-v" class="control-val">${Math.round(activeRig.modulation.blend * 100)}%</span></div><input id="${p}mbl" type="range" min="0" max="1" step="0.01" value="${activeRig.modulation.blend}" /></div>
    `;
  } else if (id === 8) {
    return `
      <div class="chip-row">
        <button class="small primary" id="${p}delay-tap">Tap Tempo</button>
        <button class="small ${activeRig.delay.trails ? 'active' : ''}" id="${p}delay-trails">Trails: ${activeRig.delay.trails ? 'ON' : 'OFF'}</button>
        <button class="small" id="${p}delay-clear">Clear</button>
      </div>
      <div class="control-group"><div class="control-header"><span>Delay Time</span><span id="${p}dt-v" class="control-val">${Math.round(activeRig.delay.timeMs)} ms</span></div><input id="${p}dt" type="range" min="40" max="1500" step="5" value="${activeRig.delay.timeMs}" /></div>
      <div class="control-group"><div class="control-header"><span>Feedback</span><span id="${p}dfb-v" class="control-val">${Math.round(activeRig.delay.feedback * 100)}%</span></div><input id="${p}dfb" type="range" min="0" max="0.92" step="0.01" value="${activeRig.delay.feedback}" /></div>
      <div class="control-group"><div class="control-header"><span>Analog Tone</span><span id="${p}dtone-v" class="control-val">${Math.round(activeRig.delay.toneHz)} Hz</span></div><input id="${p}dtone" type="range" min="1000" max="12000" step="100" value="${activeRig.delay.toneHz}" /></div>
      <div class="control-group"><div class="control-header"><span>Wet / Dry Blend</span><span id="${p}dbl-v" class="control-val">${Math.round(activeRig.delay.blend * 100)}%</span></div><input id="${p}dbl" type="range" min="0" max="1" step="0.01" value="${activeRig.delay.blend}" /></div>
    `;
  } else if (id === 9) {
    const chips = TAPE_HEAD_MODES.map((l, i) => `<button class="small ${activeRig.tapeDelay.headMode === i ? 'active' : ''}" data-${p}tmode="${i}">${l}</button>`).join('');
    return `
      <div class="chip-row">${chips}</div>
      <div class="chip-row">
        <button class="small ${activeRig.tapeDelay.trails ? 'active' : ''}" id="${p}tape-trails">Trails: ${activeRig.tapeDelay.trails ? 'ON' : 'OFF'}</button>
        <button class="small" id="${p}tape-clear">Clear</button>
      </div>
      <div class="control-group"><div class="control-header"><span>Tape Time</span><span id="${p}ttime-v" class="control-val">${Math.round(activeRig.tapeDelay.timeMs)} ms</span></div><input id="${p}ttime" type="range" min="60" max="1500" step="5" value="${activeRig.tapeDelay.timeMs}" /></div>
      <div class="control-group"><div class="control-header"><span>Repeats</span><span id="${p}trep-v" class="control-val">${Math.round(activeRig.tapeDelay.repeats * 100)}%</span></div><input id="${p}trep" type="range" min="0" max="0.95" step="0.01" value="${activeRig.tapeDelay.repeats}" /></div>
      <div class="control-group"><div class="control-header"><span>Wow &amp; Flutter</span><span id="${p}twow-v" class="control-val">${Math.round(activeRig.tapeDelay.wowFlutter * 100)}%</span></div><input id="${p}twow" type="range" min="0" max="1" step="0.01" value="${activeRig.tapeDelay.wowFlutter}" /></div>
      <div class="control-group"><div class="control-header"><span>Tape Age</span><span id="${p}tage-v" class="control-val">${Math.round(activeRig.tapeDelay.tapeAge * 100)}%</span></div><input id="${p}tage" type="range" min="0" max="1" step="0.01" value="${activeRig.tapeDelay.tapeAge}" /></div>
      <div class="control-group"><div class="control-header"><span>Wet / Dry Blend</span><span id="${p}tblend-v" class="control-val">${Math.round(activeRig.tapeDelay.blend * 100)}%</span></div><input id="${p}tblend" type="range" min="0" max="1" step="0.01" value="${activeRig.tapeDelay.blend}" /></div>
    `;
  } else if (id === 10) {
    const chips = H9_MODES.map((l, i) => `<button class="small ${activeRig.spatialH9.mode === i ? 'active' : ''}" data-${p}h9mode="${i}">${l}</button>`).join('');
    return `
      <div class="chip-row">${chips}</div>
      <div class="chip-row">
        <button class="small ${activeRig.spatialH9.trails ? 'active' : ''}" id="${p}h9-trails">Trails: ${activeRig.spatialH9.trails ? 'ON' : 'OFF'}</button>
        <button class="small" id="${p}h9-clear">Clear</button>
      </div>
      <div class="control-group"><div class="control-header"><span>Space Size</span><span id="${p}h9sz-v" class="control-val">${Math.round(activeRig.spatialH9.size * 100)}%</span></div><input id="${p}h9sz" type="range" min="0" max="1" step="0.01" value="${activeRig.spatialH9.size}" /></div>
      <div class="control-group"><div class="control-header"><span>Decay / Gravity</span><span id="${p}h9dec-v" class="control-val">${Math.round(activeRig.spatialH9.decay * 100)}%</span></div><input id="${p}h9dec" type="range" min="0.05" max="0.99" step="0.01" value="${activeRig.spatialH9.decay}" /></div>
      <div class="control-group"><div class="control-header"><span>Shimmer / Pitch</span><span id="${p}h9pit-v" class="control-val">${Math.round(activeRig.spatialH9.pitchAmount * 100)}%</span></div><input id="${p}h9pit" type="range" min="0" max="1" step="0.01" value="${activeRig.spatialH9.pitchAmount}" /></div>
      <div class="control-group"><div class="control-header"><span>Orbital Mod</span><span id="${p}h9mod-v" class="control-val">${Math.round(activeRig.spatialH9.modDepth * 100)}%</span></div><input id="${p}h9mod" type="range" min="0" max="1" step="0.01" value="${activeRig.spatialH9.modDepth}" /></div>
      <div class="control-group"><div class="control-header"><span>Tone (LPF)</span><span id="${p}h9tone-v" class="control-val">${Math.round(activeRig.spatialH9.toneHz)} Hz</span></div><input id="${p}h9tone" type="range" min="1000" max="12000" step="100" value="${activeRig.spatialH9.toneHz}" /></div>
      <div class="control-group"><div class="control-header"><span>Wet / Dry Blend</span><span id="${p}h9bl-v" class="control-val">${Math.round(activeRig.spatialH9.blend * 100)}%</span></div><input id="${p}h9bl" type="range" min="0" max="1" step="0.01" value="${activeRig.spatialH9.blend}" /></div>
    `;
  } else if (id === 11) {
    return `
      <div class="chip-row">
        <button class="small ${activeRig.looper.sync ? 'active' : ''}" id="${p}lp-sync">Sync: ${activeRig.looper.sync ? 'ON' : 'FREE'}</button>
        <button class="small" id="${p}lp-stopall">Stop All</button>
        <button class="small" id="${p}lp-clearall">Clear All</button>
      </div>
      ${[0, 1].map((t) => {
        const lvl = t === 0 ? activeRig.looper.track0Level : activeRig.looper.track1Level;
        const rev = t === 0 ? activeRig.looper.track0Rev : activeRig.looper.track1Rev;
        const half = t === 0 ? activeRig.looper.track0Half : activeRig.looper.track1Half;
        return `
          <div class="looper-track">
            <div class="looper-track-head">
              <span>Track ${t + 1}</span>
              <span class="looper-state-badge" data-lp-badge="${t}">EMPTY</span>
            </div>
            <div class="looper-progress-track"><div class="looper-progress-fill" data-lp-prog="${t}"></div></div>
            <div class="chip-row">
              <button class="small primary" id="${p}lp-trig-${t}">Rec / Play / Dub</button>
              <button class="small" id="${p}lp-stop-${t}">Stop</button>
              <button class="small" id="${p}lp-undo-${t}">Undo</button>
              <button class="small" id="${p}lp-clr-${t}">Clear</button>
              <button class="small ${rev ? 'active' : ''}" id="${p}lp-rev-${t}">Rev</button>
              <button class="small ${half ? 'active' : ''}" id="${p}lp-half-${t}">0.5x</button>
            </div>
            <div class="control-group"><div class="control-header"><span>Track ${t + 1} Level</span><span id="${p}lp-lvl-${t}-v" class="control-val">${Math.round(lvl * 100)}%</span></div><input id="${p}lp-lvl-${t}" type="range" min="0" max="1.5" step="0.01" value="${lvl}" /></div>
          </div>
        `;
      }).join('')}
      <div class="control-group"><div class="control-header"><span>Overdub Retention</span><span id="${p}lp-dub-v" class="control-val">${Math.round(activeRig.looper.dubFeedback * 100)}%</span></div><input id="${p}lp-dub" type="range" min="0.3" max="1" step="0.01" value="${activeRig.looper.dubFeedback}" /></div>
      <div class="control-group"><div class="control-header"><span>Master Loop Mix</span><span id="${p}lp-mix-v" class="control-val">${Math.round(activeRig.looper.mix * 100)}%</span></div><input id="${p}lp-mix" type="range" min="0" max="1.5" step="0.01" value="${activeRig.looper.mix}" /></div>
    `;
  } else {
    const bIdx = peqSelectedBand;
    const band = activeRig.parametricEq.bands[bIdx];
    const bandLabels = ['Low Shelf', 'Low-Mid', 'High-Mid', 'High Shelf'];
    const bandChips = bandLabels.map((lbl, i) => `<button class="small ${bIdx === i ? 'active' : ''}" data-${p}peqb="${i}">${lbl}</button>`).join('');
    return `
      <canvas class="peq-canvas" id="${p}peq-canvas" width="440" height="112"></canvas>
      <div class="chip-row">${bandChips}</div>
      <div class="control-group"><div class="control-header"><span>${bandLabels[bIdx]} Freq</span><span id="${p}peqf-v" class="control-val">${Math.round(band.freqHz)} Hz</span></div><input id="${p}peqf" type="range" min="30" max="14000" step="10" value="${band.freqHz}" /></div>
      <div class="control-group"><div class="control-header"><span>${bandLabels[bIdx]} Gain</span><span id="${p}peqg-v" class="control-val">${band.gainDb.toFixed(1)} dB</span></div><input id="${p}peqg" type="range" min="-15" max="15" step="0.5" value="${band.gainDb}" /></div>
      <div class="control-group"><div class="control-header"><span>${bandLabels[bIdx]} Q</span><span id="${p}peqq-v" class="control-val">${band.q.toFixed(2)}</span></div><input id="${p}peqq" type="range" min="0.35" max="8" step="0.05" value="${band.q}" /></div>
    `;
  }
}

function bindEffectControls(id: EffectIdNum, p: string, onAfterChange: () => void): void {
  if (id === 0) {
    document.querySelectorAll<HTMLButtonElement>(`[data-${p}semi]`).forEach((b) => {
      b.addEventListener('click', () => {
        const s = Number(b.getAttribute(`data-${p}semi`));
        activeRig.pitch.semitones = s;
        engine.setParam('pitchSemitones', s);
        renderActiveRack();
        renderEditor();
        updateXyPuckAndReadout();
      });
    });
    bindRange(`${p}semi`, `${p}semi-v`, 'pitchSemitones', (v) => (activeRig.pitch.semitones = v), (v) => `${v.toFixed(1)} st`, onAfterChange);
    bindRange(`${p}pblend`, `${p}pblend-v`, 'pitchBlend', (v) => (activeRig.pitch.blend = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}ptone`, `${p}ptone-v`, 'pitchToneHz', (v) => (activeRig.pitch.toneHz = v), (v) => `${Math.round(v)} Hz`, onAfterChange);
  } else if (id === 1) {
    document.getElementById(`${p}ring-sine`)!.addEventListener('click', () => { activeRig.ring.waveform = 0; engine.setParam('ringWaveform', 0); renderActiveRack(); renderEditor(); });
    document.getElementById(`${p}ring-tri`)!.addEventListener('click', () => { activeRig.ring.waveform = 1; engine.setParam('ringWaveform', 1); renderActiveRack(); renderEditor(); });
    bindRange(`${p}rfreq`, `${p}rfreq-v`, 'ringFreqHz', (v) => (activeRig.ring.freqHz = v), (v) => `${Math.round(v)} Hz`, onAfterChange);
    bindRange(`${p}renv`, `${p}renv-v`, 'ringEnvMod', (v) => (activeRig.ring.envMod = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}rblend`, `${p}rblend-v`, 'ringBlend', (v) => (activeRig.ring.blend = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
  } else if (id === 2) {
    document.getElementById(`${p}rev-trails`)!.addEventListener('click', () => { activeRig.reverb.trails = !activeRig.reverb.trails; engine.setParam('reverbTrails', activeRig.reverb.trails); renderActiveRack(); renderEditor(); });
    document.getElementById(`${p}rev-clear`)!.addEventListener('click', () => { engine.clearEffect(2); });
    bindRange(`${p}decay`, `${p}decay-v`, 'reverbDecay', (v) => (activeRig.reverb.decay = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}damp`, `${p}damp-v`, 'reverbDamping', (v) => (activeRig.reverb.damping = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}pre`, `${p}pre-v`, 'reverbPreDelayMs', (v) => (activeRig.reverb.preDelayMs = v), (v) => `${Math.round(v)} ms`, onAfterChange);
    bindRange(`${p}mod`, `${p}mod-v`, 'reverbModDepth', (v) => (activeRig.reverb.modDepth = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}revblend`, `${p}revblend-v`, 'reverbBlend', (v) => (activeRig.reverb.blend = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
  } else if (id === 3) {
    document.querySelectorAll<HTMLButtonElement>(`[data-${p}gmode]`).forEach((b) => {
      b.addEventListener('click', () => { activeRig.granular.mode = Number(b.getAttribute(`data-${p}gmode`)); engine.setParam('granularMode', activeRig.granular.mode); renderActiveRack(); renderEditor(); });
    });
    document.getElementById(`${p}g-freeze`)!.addEventListener('click', () => { activeRig.granular.freeze = !activeRig.granular.freeze; engine.setParam('granularFreeze', activeRig.granular.freeze); renderFreezePad(); renderActiveRack(); renderEditor(); pushRemoteState(); });
    document.getElementById(`${p}g-trails`)!.addEventListener('click', () => { activeRig.granular.trails = !activeRig.granular.trails; engine.setParam('granularTrails', activeRig.granular.trails); renderActiveRack(); renderEditor(); });
    document.getElementById(`${p}g-clear`)!.addEventListener('click', () => { engine.clearEffect(3); activeRig.granular.freeze = false; renderFreezePad(); renderActiveRack(); renderEditor(); pushRemoteState(); });
    bindRange(`${p}gdp`, `${p}gdp-v`, 'granularDelayPitch', (v) => (activeRig.granular.delayPitch = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}gparam`, `${p}gparam-v`, 'granularParam', (v) => (activeRig.granular.param = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}gchop`, `${p}gchop-v`, 'granularChop', (v) => (activeRig.granular.chop = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}gfb`, `${p}gfb-v`, 'granularFeedback', (v) => (activeRig.granular.feedback = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}gblend`, `${p}gblend-v`, 'granularBlend', (v) => (activeRig.granular.blend = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
  } else if (id === 4) {
    bindRange(`${p}csus`, `${p}csus-v`, 'compSustain', (v) => (activeRig.compressor.sustain = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}catk`, `${p}catk-v`, 'compAttackMs', (v) => (activeRig.compressor.attackMs = v), (v) => `${Math.round(v)} ms`, onAfterChange);
    bindRange(`${p}clvl`, `${p}clvl-v`, 'compLevelDb', (v) => (activeRig.compressor.levelDb = v), (v) => `${v.toFixed(1)} dB`, onAfterChange);
    bindRange(`${p}cbl`, `${p}cbl-v`, 'compBlend', (v) => (activeRig.compressor.blend = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
  } else if (id === 5) {
    document.querySelectorAll<HTMLButtonElement>(`[data-${p}eqv]`).forEach((b) => {
      b.addEventListener('click', () => { activeRig.toneEq.voicing = Number(b.getAttribute(`data-${p}eqv`)); engine.setParam('eqVoicing', activeRig.toneEq.voicing); renderActiveRack(); renderEditor(); });
    });
    bindRange(`${p}eql`, `${p}eql-v`, 'eqLowDb', (v) => (activeRig.toneEq.lowDb = v), (v) => `${v.toFixed(1)} dB`, onAfterChange);
    bindRange(`${p}eqm`, `${p}eqm-v`, 'eqMidDb', (v) => (activeRig.toneEq.midDb = v), (v) => `${v.toFixed(1)} dB`, onAfterChange);
    bindRange(`${p}eqh`, `${p}eqh-v`, 'eqHighDb', (v) => (activeRig.toneEq.highDb = v), (v) => `${v.toFixed(1)} dB`, onAfterChange);
  } else if (id === 6) {
    document.querySelectorAll<HTMLButtonElement>(`[data-${p}dmode]`).forEach((b) => {
      b.addEventListener('click', () => { activeRig.driveSynth.mode = Number(b.getAttribute(`data-${p}dmode`)); engine.setParam('driveMode', activeRig.driveSynth.mode); renderActiveRack(); renderEditor(); });
    });
    bindRange(`${p}dr`, `${p}dr-v`, 'driveAmount', (v) => (activeRig.driveSynth.drive = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}drt`, `${p}drt-v`, 'driveToneHz', (v) => (activeRig.driveSynth.toneHz = v), (v) => `${Math.round(v)} Hz`, onAfterChange);
    bindRange(`${p}drb`, `${p}drb-v`, 'driveBlend', (v) => (activeRig.driveSynth.blend = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
  } else if (id === 7) {
    document.querySelectorAll<HTMLButtonElement>(`[data-${p}mmode]`).forEach((b) => {
      b.addEventListener('click', () => { activeRig.modulation.mode = Number(b.getAttribute(`data-${p}mmode`)); engine.setParam('modMode', activeRig.modulation.mode); renderActiveRack(); renderEditor(); });
    });
    bindRange(`${p}mr`, `${p}mr-v`, 'modRateHz', (v) => (activeRig.modulation.rateHz = v), (v) => `${v.toFixed(2)} Hz`, onAfterChange);
    bindRange(`${p}md`, `${p}md-v`, 'modDepth', (v) => (activeRig.modulation.depth = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}mfb`, `${p}mfb-v`, 'modFeedback', (v) => (activeRig.modulation.feedback = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}mbl`, `${p}mbl-v`, 'modBlend', (v) => (activeRig.modulation.blend = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
  } else if (id === 8) {
    document.getElementById(`${p}delay-tap`)!.addEventListener('click', () => {
      const now = performance.now();
      if (lastTapTime > 0 && now - lastTapTime < 1600) {
        const ms = Math.max(40, Math.min(1500, now - lastTapTime));
        activeRig.delay.timeMs = ms;
        engine.setParam('delayTimeMs', ms);
        renderActiveRack();
        renderEditor();
      }
      lastTapTime = now;
    });
    document.getElementById(`${p}delay-trails`)!.addEventListener('click', () => { activeRig.delay.trails = !activeRig.delay.trails; engine.setParam('delayTrails', activeRig.delay.trails); renderActiveRack(); renderEditor(); });
    document.getElementById(`${p}delay-clear`)!.addEventListener('click', () => { engine.clearEffect(8); });
    bindRange(`${p}dt`, `${p}dt-v`, 'delayTimeMs', (v) => (activeRig.delay.timeMs = v), (v) => `${Math.round(v)} ms`, onAfterChange);
    bindRange(`${p}dfb`, `${p}dfb-v`, 'delayFeedback', (v) => (activeRig.delay.feedback = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}dtone`, `${p}dtone-v`, 'delayToneHz', (v) => (activeRig.delay.toneHz = v), (v) => `${Math.round(v)} Hz`, onAfterChange);
    bindRange(`${p}dbl`, `${p}dbl-v`, 'delayBlend', (v) => (activeRig.delay.blend = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
  } else if (id === 9) {
    document.querySelectorAll<HTMLButtonElement>(`[data-${p}tmode]`).forEach((b) => {
      b.addEventListener('click', () => { activeRig.tapeDelay.headMode = Number(b.getAttribute(`data-${p}tmode`)); engine.setParam('tapeHeadMode', activeRig.tapeDelay.headMode); renderActiveRack(); renderEditor(); });
    });
    document.getElementById(`${p}tape-trails`)!.addEventListener('click', () => { activeRig.tapeDelay.trails = !activeRig.tapeDelay.trails; engine.setParam('tapeTrails', activeRig.tapeDelay.trails); renderActiveRack(); renderEditor(); });
    document.getElementById(`${p}tape-clear`)!.addEventListener('click', () => { engine.clearEffect(9); });
    bindRange(`${p}ttime`, `${p}ttime-v`, 'tapeTimeMs', (v) => (activeRig.tapeDelay.timeMs = v), (v) => `${Math.round(v)} ms`, onAfterChange);
    bindRange(`${p}trep`, `${p}trep-v`, 'tapeRepeats', (v) => (activeRig.tapeDelay.repeats = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}twow`, `${p}twow-v`, 'tapeWowFlutter', (v) => (activeRig.tapeDelay.wowFlutter = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}tage`, `${p}tage-v`, 'tapeAge', (v) => (activeRig.tapeDelay.tapeAge = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}tblend`, `${p}tblend-v`, 'tapeBlend', (v) => (activeRig.tapeDelay.blend = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
  } else if (id === 10) {
    document.querySelectorAll<HTMLButtonElement>(`[data-${p}h9mode]`).forEach((b) => {
      b.addEventListener('click', () => { activeRig.spatialH9.mode = Number(b.getAttribute(`data-${p}h9mode`)); engine.setParam('h9Mode', activeRig.spatialH9.mode); renderActiveRack(); renderEditor(); });
    });
    document.getElementById(`${p}h9-trails`)!.addEventListener('click', () => { activeRig.spatialH9.trails = !activeRig.spatialH9.trails; engine.setParam('h9Trails', activeRig.spatialH9.trails); renderActiveRack(); renderEditor(); });
    document.getElementById(`${p}h9-clear`)!.addEventListener('click', () => { engine.clearEffect(10); });
    bindRange(`${p}h9sz`, `${p}h9sz-v`, 'h9Size', (v) => (activeRig.spatialH9.size = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}h9dec`, `${p}h9dec-v`, 'h9Decay', (v) => (activeRig.spatialH9.decay = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}h9pit`, `${p}h9pit-v`, 'h9PitchAmount', (v) => (activeRig.spatialH9.pitchAmount = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}h9mod`, `${p}h9mod-v`, 'h9ModDepth', (v) => (activeRig.spatialH9.modDepth = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}h9tone`, `${p}h9tone-v`, 'h9ToneHz', (v) => (activeRig.spatialH9.toneHz = v), (v) => `${Math.round(v)} Hz`, onAfterChange);
    bindRange(`${p}h9bl`, `${p}h9bl-v`, 'h9Blend', (v) => (activeRig.spatialH9.blend = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
  } else if (id === 11) {
    document.getElementById(`${p}lp-sync`)!.addEventListener('click', () => {
      activeRig.looper.sync = !activeRig.looper.sync;
      engine.setParam('looperSync', activeRig.looper.sync);
      renderActiveRack();
      renderEditor();
    });
    document.getElementById(`${p}lp-stopall`)!.addEventListener('click', () => engine.looperAction('stop-all'));
    document.getElementById(`${p}lp-clearall`)!.addEventListener('click', () => engine.looperAction('clear-all'));
    [0, 1].forEach((t) => {
      document.getElementById(`${p}lp-trig-${t}`)!.addEventListener('click', () => engine.looperAction('trigger', t));
      document.getElementById(`${p}lp-stop-${t}`)!.addEventListener('click', () => engine.looperAction('stop', t));
      document.getElementById(`${p}lp-undo-${t}`)!.addEventListener('click', () => engine.looperAction('undo', t));
      document.getElementById(`${p}lp-clr-${t}`)!.addEventListener('click', () => engine.looperAction('clear', t));
      document.getElementById(`${p}lp-rev-${t}`)!.addEventListener('click', () => {
        if (t === 0) {
          activeRig.looper.track0Rev = !activeRig.looper.track0Rev;
          engine.setParam('looperTrack0Rev', activeRig.looper.track0Rev);
        } else {
          activeRig.looper.track1Rev = !activeRig.looper.track1Rev;
          engine.setParam('looperTrack1Rev', activeRig.looper.track1Rev);
        }
        renderActiveRack();
        renderEditor();
      });
      document.getElementById(`${p}lp-half-${t}`)!.addEventListener('click', () => {
        if (t === 0) {
          activeRig.looper.track0Half = !activeRig.looper.track0Half;
          engine.setParam('looperTrack0Half', activeRig.looper.track0Half);
        } else {
          activeRig.looper.track1Half = !activeRig.looper.track1Half;
          engine.setParam('looperTrack1Half', activeRig.looper.track1Half);
        }
        renderActiveRack();
        renderEditor();
      });
      bindRange(
        `${p}lp-lvl-${t}`,
        `${p}lp-lvl-${t}-v`,
        t === 0 ? 'looperTrack0Level' : 'looperTrack1Level',
        (v) => {
          if (t === 0) activeRig.looper.track0Level = v;
          else activeRig.looper.track1Level = v;
        },
        (v) => `${Math.round(v * 100)}%`,
        onAfterChange
      );
    });
    bindRange(`${p}lp-dub`, `${p}lp-dub-v`, 'looperDubFeedback', (v) => (activeRig.looper.dubFeedback = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
    bindRange(`${p}lp-mix`, `${p}lp-mix-v`, 'looperMix', (v) => (activeRig.looper.mix = v), (v) => `${Math.round(v * 100)}%`, onAfterChange);
  } else {
    const canvas = document.getElementById(`${p}peq-canvas`) as HTMLCanvasElement | null;
    const redraw = () => drawParametricEqCurve(canvas, activeRig.parametricEq.bands);
    redraw();
    document.querySelectorAll<HTMLButtonElement>(`[data-${p}peqb]`).forEach((b) => {
      b.addEventListener('click', () => {
        peqSelectedBand = Number(b.getAttribute(`data-${p}peqb`));
        renderActiveRack();
        renderEditor();
      });
    });
    const bIdx = peqSelectedBand;
    bindRange(`${p}peqf`, `${p}peqf-v`, `peqBand${bIdx}Freq`, (v) => { activeRig.parametricEq.bands[bIdx].freqHz = v; redraw(); }, (v) => `${Math.round(v)} Hz`, onAfterChange);
    bindRange(`${p}peqg`, `${p}peqg-v`, `peqBand${bIdx}Gain`, (v) => { activeRig.parametricEq.bands[bIdx].gainDb = v; redraw(); }, (v) => `${v.toFixed(1)} dB`, onAfterChange);
    bindRange(`${p}peqq`, `${p}peqq-v`, `peqBand${bIdx}Q`, (v) => { activeRig.parametricEq.bands[bIdx].q = v; redraw(); }, (v) => v.toFixed(2), onAfterChange);
  }
}

function renderEditor(): void {
  const title = document.getElementById('editor-title')!;
  const bypassBtn = document.getElementById('btn-editor-bypass') as HTMLButtonElement;
  const body = document.getElementById('editor-body')!;

  title.textContent = `Edit: ${EFFECT_NAMES[selectedEffect]}`;
  const bypassed = isEffectBypassed(selectedEffect);
  bypassBtn.textContent = bypassed ? 'Bypassed' : 'Active';
  bypassBtn.classList.toggle('stomp-on', !bypassed);

  body.innerHTML = renderEffectControlsHtml(selectedEffect, 'ed-');
  bindEffectControls(selectedEffect, 'ed-', () => {
    renderActiveRack();
    updateXyPuckAndReadout();
  });
}

function renderAll(): void {
  renderPresets();
  renderFreezePad();
  renderActiveRack();
  renderXyControls();
  renderChain();
  renderEditor();
}

document.getElementById('btn-show-all-rack')!.addEventListener('click', () => {
  showAllInRack = !showAllInRack;
  renderActiveRack();
});

document.getElementById('btn-freeze-pad')!.addEventListener('click', () => {
  activeRig.granular.freeze = !activeRig.granular.freeze;
  engine.setParam('granularFreeze', activeRig.granular.freeze);
  renderFreezePad();
  renderActiveRack();
  if (activeTab === 'chain' && selectedEffect === 3) renderEditor();
  pushRemoteState();
});

function switchTab(tab: 'perform' | 'chain' | 'io'): void {
  activeTab = tab;
  document.getElementById('view-perform')!.classList.toggle('hidden', tab !== 'perform');
  document.getElementById('view-chain')!.classList.toggle('hidden', tab !== 'chain');
  document.getElementById('view-io')!.classList.toggle('hidden', tab !== 'io');
  const tPerform = document.getElementById('tab-perform')!;
  const tChain = document.getElementById('tab-chain')!;
  const tIo = document.getElementById('tab-io')!;
  tPerform.classList.toggle('active', tab === 'perform');
  tChain.classList.toggle('active', tab === 'chain');
  tIo.classList.toggle('active', tab === 'io');
  tPerform.setAttribute('aria-selected', String(tab === 'perform'));
  tChain.setAttribute('aria-selected', String(tab === 'chain'));
  tIo.setAttribute('aria-selected', String(tab === 'io'));
}

document.getElementById('tab-perform')!.addEventListener('click', () => switchTab('perform'));
document.getElementById('tab-chain')!.addEventListener('click', () => switchTab('chain'));
document.getElementById('tab-io')!.addEventListener('click', () => switchTab('io'));

document.getElementById('btn-editor-bypass')!.addEventListener('click', () => toggleEffectBypass(selectedEffect));

document.getElementById('btn-save-preset')!.addEventListener('click', () => {
  presets[activePresetIdx] = structuredClone(activeRig);
  savePresets(presets);
  const btn = document.getElementById('btn-save-preset')!;
  btn.textContent = 'Saved!';
  setTimeout(() => { btn.textContent = 'Save to Active Slot'; }, 1100);
});

// XY Pad Pointer & Keyboard Handling
const xyPad = document.getElementById('xy-pad') as HTMLDivElement;

function applyXyNormalized(normX: number, normY: number): void {
  const nx = Math.max(0, Math.min(1, normX));
  const ny = Math.max(0, Math.min(1, normY));
  const tx = MACRO_TARGETS.find((t) => t.param === activeRig.macroX)!;
  const ty = MACRO_TARGETS.find((t) => t.param === activeRig.macroY)!;

  setMacroValue(tx.param, tx.min + nx * (tx.max - tx.min));
  setMacroValue(ty.param, ty.min + ny * (ty.max - ty.min));
  updateXyPuckAndReadout();
}

function handleXyPointer(clientX: number, clientY: number): void {
  const rect = xyPad.getBoundingClientRect();
  applyXyNormalized((clientX - rect.left) / rect.width, 1 - (clientY - rect.top) / rect.height);
}

xyPad.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  xyPad.setPointerCapture(e.pointerId);
  handleXyPointer(e.clientX, e.clientY);
});

xyPad.addEventListener('pointermove', (e) => {
  if (!xyPad.hasPointerCapture(e.pointerId)) return;
  handleXyPointer(e.clientX, e.clientY);
});

xyPad.addEventListener('lostpointercapture', () => {
  renderActiveRack();
  if (activeTab === 'chain') renderEditor();
});

xyPad.addEventListener('keydown', (e) => {
  const step = e.shiftKey ? 0.1 : 0.04;
  const tx = MACRO_TARGETS.find((t) => t.param === activeRig.macroX)!;
  const ty = MACRO_TARGETS.find((t) => t.param === activeRig.macroY)!;
  let normX = (getMacroValue(tx.param) - tx.min) / (tx.max - tx.min);
  let normY = (getMacroValue(ty.param) - ty.min) / (ty.max - ty.min);

  if (e.key === 'ArrowLeft') normX -= step;
  else if (e.key === 'ArrowRight') normX += step;
  else if (e.key === 'ArrowUp') normY += step;
  else if (e.key === 'ArrowDown') normY -= step;
  else return;

  e.preventDefault();
  applyXyNormalized(normX, normY);
  renderActiveRack();
});

document.getElementById('xy-select-x')!.addEventListener('change', (e) => {
  activeRig.macroX = (e.target as HTMLSelectElement).value as MacroTarget['param'];
  renderXyControls();
});
document.getElementById('xy-select-y')!.addEventListener('change', (e) => {
  activeRig.macroY = (e.target as HTMLSelectElement).value as MacroTarget['param'];
  renderXyControls();
});

// Remote Bridge Wiring
remote.onStatus = (status, lanUrl) => {
  document.getElementById('remote-status')!.textContent = status;
  document.getElementById('remote-url')!.textContent = lanUrl ?? '—';
  if (status === 'Connected') pushRemoteState();
};

remote.onCommand = (cmd: RemoteCommand) => {
  if (cmd.action === 'selectPreset' && typeof cmd.idx === 'number') {
    selectPresetByIdx(cmd.idx);
  } else if (cmd.action === 'toggleStomp' && typeof cmd.id === 'number') {
    toggleEffectBypass(cmd.id);
  } else if (cmd.action === 'toggleFreeze') {
    document.getElementById('btn-freeze-pad')!.click();
  } else if (cmd.action === 'killWet') {
    btnKillWet.click();
  } else if (cmd.action === 'toggleBypassAll') {
    btnBypassAll.click();
  } else if (cmd.action === 'togglePanicMute') {
    btnPanicMute.click();
  }
};

document.getElementById('btn-remote-connect')!.addEventListener('click', () => {
  void remote.connect(5174);
});

// Engine & Global Controls
engine.onStatus = (msg) => {
  statusPill.textContent = msg;
  statusPill.classList.toggle('ready', msg !== 'Engine Stopped' && !msg.startsWith('Error:'));
};

engine.onMeters = (m: MeterSnapshot) => {
  (document.getElementById('in-meter') as HTMLDivElement).style.transform = `scaleX(${linToPct(m.inputPeak) / 100})`;
  (document.getElementById('out-meter') as HTMLDivElement).style.transform = `scaleX(${linToPct(m.outputPeak) / 100})`;
  document.getElementById('in-db')!.textContent = linToDbText(m.inputPeak);
  document.getElementById('out-db')!.textContent = linToDbText(m.outputPeak);
  document.getElementById('led-gate')!.classList.toggle('on', m.gateOpen);
  document.getElementById('led-clip')!.classList.toggle('on', m.clipped);

  if (m.looperTracks) {
    const stateLabels = ['EMPTY', 'REC', 'PLAY', 'DUB', 'STOP'];
    const stateClasses = ['', 'rec', 'play', 'dub', ''];
    m.looperTracks.forEach((tr, idx) => {
      const label = stateLabels[tr.state] ?? 'EMPTY';
      const cls = stateClasses[tr.state] ?? '';
      const timeStr = tr.lenSec > 0.05 ? ` (${tr.lenSec.toFixed(1)}s)` : '';
      document.querySelectorAll<HTMLElement>(`[data-lp-badge="${idx}"]`).forEach((el) => {
        el.textContent = `${label}${timeStr}`;
        el.className = `looper-state-badge ${cls}`.trim();
      });
      document.querySelectorAll<HTMLElement>(`[data-lp-prog="${idx}"]`).forEach((el) => {
        el.style.transform = `scaleX(${Math.max(0, Math.min(1, tr.progress))})`;
      });
    });
  }
};

engine.onDiagnostics = (d: AudioDiagnostics) => {
  document.getElementById('diag-sr')!.textContent = `${d.sampleRate} Hz`;
  document.getElementById('diag-rtt')!.textContent =
    d.estimatedRoundTripMs !== null ? `~${d.estimatedRoundTripMs.toFixed(1)} ms` : 'Unavailable';
  const base = d.baseLatencyMs !== null ? `${d.baseLatencyMs.toFixed(1)} ms` : '?';
  const out = d.outputLatencyMs !== null ? `${d.outputLatencyMs.toFixed(1)} ms` : '?';
  document.getElementById('diag-lat')!.textContent = `${base} / ${out}`;
  document.getElementById('diag-aec')!.textContent =
    d.echoCancellation === null
      ? 'No mic'
      : `AEC:${d.echoCancellation} NS:${d.noiseSuppression} AGC:${d.autoGainControl}`;
  document.getElementById('diag-mic')!.textContent = d.micLabel ?? 'None';
};

engine.onLatencyResult = (res) => {
  const el = document.getElementById('diag-measured')!;
  el.textContent = res ? `${res.latencyMs.toFixed(2)} ms (${res.samples} samples)` : 'No pulse detected';
};

function syncEngineRunningUi(running: boolean, activeMode: InputSourceMode = 'mic'): void {
  engineRunning = running;
  btnStart.textContent = running ? 'Stop Engine' : 'Start Engine';
  btnStart.classList.toggle('primary', !running);
  btnStart.classList.toggle('danger', running);
  document.getElementById('safety-banner')!.classList.toggle('hidden', running);
  [btnBypassAll, btnKillWet, btnPanicMute, btnLoopback, srcMic, srcSynth].forEach((b) => {
    b.disabled = !running;
  });
  if (running) {
    engine.applyPreset(activeRig);
    engine.setParam('inputTrimDb', conditioning.inputTrimDb);
    engine.setParam('hpfHz', conditioning.hpfHz);
    engine.setParam('gateThresholdDb', conditioning.gateThresholdDb);
    engine.setParam('outputGainDb', conditioning.outputGainDb);
    srcMic.classList.toggle('active', activeMode === 'mic');
    srcSynth.classList.toggle('active', activeMode === 'synth');
  } else {
    isBypassAll = false;
    isPanicMute = false;
    btnBypassAll.classList.remove('active');
    btnPanicMute.classList.remove('active');
    btnPanicMute.textContent = 'Panic Mute';
  }
}

btnStart.addEventListener('click', async () => {
  if (engineRunning) {
    await engine.stop();
    syncEngineRunningUi(false);
    return;
  }
  try {
    const mode = await engine.start(true);
    syncEngineRunningUi(true, mode);
  } catch (err) {
    statusPill.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
    statusPill.classList.remove('ready');
  }
});

btnBypassAll.addEventListener('click', () => {
  isBypassAll = !isBypassAll;
  btnBypassAll.classList.toggle('active', isBypassAll);
  engine.setParam('bypass', isBypassAll);
  pushRemoteState();
});

btnKillWet.addEventListener('click', () => {
  engine.panicKillWet();
  activeRig.granular.freeze = false;
  renderFreezePad();
  if (activeTab === 'chain' && selectedEffect === 3) renderEditor();
  btnKillWet.classList.add('active');
  setTimeout(() => btnKillWet.classList.remove('active'), 250);
  pushRemoteState();
});

btnPanicMute.addEventListener('click', () => {
  isPanicMute = !isPanicMute;
  btnPanicMute.classList.toggle('active', isPanicMute);
  btnPanicMute.textContent = isPanicMute ? 'MUTED' : 'Panic Mute';
  engine.setParam('panicMute', isPanicMute);
  pushRemoteState();
});

btnLoopback.addEventListener('click', () => {
  document.getElementById('diag-measured')!.textContent = 'Listening for pulse...';
  engine.triggerLoopbackProbe();
});

async function selectSource(mode: InputSourceMode): Promise<void> {
  if (!engineRunning) return;
  srcMic.classList.toggle('active', mode === 'mic');
  srcSynth.classList.toggle('active', mode === 'synth');
  await engine.setInputSource(mode);
}

srcMic.addEventListener('click', () => void selectSource('mic'));
srcSynth.addEventListener('click', () => void selectSource('synth'));

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  const wasRunning = engineRunning;
  const label = await engine.loadAudioFile(file);
  if (!wasRunning) {
    syncEngineRunningUi(true, 'file');
  }
  fileLabelText.textContent = `Looping: ${label}`;
  await selectSource('file');
});

const bindCondSlider = (
  id: string,
  valId: string,
  key: keyof typeof conditioning,
  unit: string,
  decimals = 1
) => {
  const el = document.getElementById(id) as HTMLInputElement;
  const valEl = document.getElementById(valId)!;
  el.addEventListener('input', () => {
    const v = parseFloat(el.value);
    conditioning[key] = v;
    valEl.textContent = `${v.toFixed(decimals)} ${unit}`;
    engine.setParam(key, v);
  });
};

bindCondSlider('ctrl-trim', 'val-trim', 'inputTrimDb', 'dB', 1);
bindCondSlider('ctrl-hpf', 'val-hpf', 'hpfHz', 'Hz', 0);
bindCondSlider('ctrl-gate', 'val-gate', 'gateThresholdDb', 'dB', 0);
bindCondSlider('ctrl-out', 'val-out', 'outputGainDb', 'dB', 1);

renderAll();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Ignore registration failures (e.g., insecure HTTP LAN testing on iOS).
    });
  });
}
