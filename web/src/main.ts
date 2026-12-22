import './style.css';
import {
  DspEngineClient,
  AudioDiagnostics,
  MeterSnapshot,
  InputSourceMode,
} from './audio/engine-client';
import {
  ChainOrder9,
  DRIVE_MODES,
  EQ_VOICINGS,
  EffectIdNum,
  GRANULAR_MODES,
  MACRO_TARGETS,
  MOD_MODES,
  MacroTarget,
  RigPreset,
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
let showAllStomps = false;
let lastTapTime = 0;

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
        <p class="subtitle">Rust WASM Core &bull; 9-Slot ME-50 + Particle 1 Rig</p>
      </div>
      <div class="topbar-actions">
        <span id="status-pill" class="status-pill">Engine Stopped</span>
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

    <nav class="nav-tabs">
      <button id="tab-perform" class="tab-btn active">Perform</button>
      <button id="tab-chain" class="tab-btn">Chain &amp; Edit</button>
      <button id="tab-io" class="tab-btn">I/O &amp; Remote</button>
    </nav>

    <!-- PERFORM MODE -->
    <section id="view-perform" class="perform-view">
      <div class="card">
        <div class="card-header">
          <h2>Preset Bank</h2>
          <button id="btn-save-preset" class="small">Save to Active Slot</button>
        </div>
        <div id="preset-grid" class="preset-grid"></div>
      </div>

      <div class="card" style="margin-top: 14px;">
        <div class="card-header">
          <h2>Live Effect Stomps</h2>
          <div class="chip-row">
            <button id="btn-toggle-stomps" class="small">Show All 9</button>
            <button id="btn-freeze-pad" class="small">Freeze Buffer: OFF</button>
          </div>
        </div>
        <div id="stomp-grid" class="stomp-grid"></div>
      </div>

      <div class="card" style="margin-top: 14px;">
        <h2>Performance Macro X/Y Pad</h2>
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
    </section>

    <!-- CHAIN & EDIT MODE -->
    <section id="view-chain" class="hidden">
      <div class="card">
        <h2>9-Slot Signal Chain (Tap to Edit, Arrows to Reorder)</h2>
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
    <section id="view-io" class="hidden">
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
}

function effectSummary(id: EffectIdNum): string {
  switch (id) {
    case 4: return `${Math.round(activeRig.compressor.sustain * 100)}% sustain`;
    case 5: return `${EQ_VOICINGS[activeRig.toneEq.voicing]}`;
    case 0: return `${activeRig.pitch.semitones >= 0 ? '+' : ''}${activeRig.pitch.semitones.toFixed(1)} st`;
    case 6: return `${DRIVE_MODES[activeRig.driveSynth.mode]}`;
    case 1: return `${Math.round(activeRig.ring.freqHz)} Hz`;
    case 7: return `${MOD_MODES[activeRig.modulation.mode]}`;
    case 8: return `${Math.round(activeRig.delay.timeMs)} ms`;
    case 3: return `${GRANULAR_MODES[activeRig.granular.mode]}`;
    case 2: return `${Math.round(activeRig.reverb.decay * 100)}% decay`;
  }
}

const CORE_STOMPS = new Set<EffectIdNum>([0, 1, 3, 2]);

function renderStomps(): void {
  const grid = document.getElementById('stomp-grid')!;
  const toggleBtn = document.getElementById('btn-toggle-stomps') as HTMLButtonElement;
  toggleBtn.textContent = showAllStomps ? 'Core & Active' : 'Show All 9';
  toggleBtn.classList.toggle('active', showAllStomps);

  const visibleIds = showAllStomps
    ? activeRig.chainOrder
    : activeRig.chainOrder.filter((id) => !isEffectBypassed(id) || CORE_STOMPS.has(id));

  grid.innerHTML = visibleIds
    .map((id) => {
      const bypassed = isEffectBypassed(id);
      return `
      <button class="stomp-btn ${!bypassed ? 'stomp-on' : ''}" data-stomp="${id}">
        <span>${EFFECT_NAMES[id]}</span>
        <span class="stomp-sub">${!bypassed ? 'ACTIVE' : 'BYPASSED'} &bull; ${effectSummary(id)}</span>
      </button>
    `;
    })
    .join('');

  grid.querySelectorAll<HTMLButtonElement>('[data-stomp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      toggleEffectBypass(Number(btn.dataset.stomp) as EffectIdNum);
    });
  });
}

function toggleEffectBypass(id: EffectIdNum): void {
  const next = !isEffectBypassed(id);
  setEffectBypassFlag(id, next);
  engine.setEffectBypass(id, next);
  renderStomps();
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
        <div class="chain-slot ${selectedEffect === id ? 'selected' : ''}" data-select="${id}">
          <div class="chain-slot-top">
            <span>${idx + 1}. ${EFFECT_NAMES[id]}</span>
            <button class="small ${!bypassed ? 'stomp-on' : ''}" data-slot-bypass="${id}">${!bypassed ? 'ON' : 'OFF'}</button>
          </div>
          <div class="chain-slot-actions">
            <button class="small" data-move-left="${idx}" ${idx === 0 ? 'disabled' : ''}>◀</button>
            <button class="small" data-move-right="${idx}" ${idx === maxIdx ? 'disabled' : ''}>▶</button>
          </div>
        </div>
      `;
    })
    .join('');

  strip.querySelectorAll<HTMLDivElement>('[data-select]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).tagName === 'BUTTON') return;
      selectedEffect = Number(el.dataset.select) as EffectIdNum;
      renderChain();
      renderEditor();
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
        const order = [...activeRig.chainOrder] as ChainOrder9;
        [order[idx - 1], order[idx]] = [order[idx], order[idx - 1]];
        activeRig.chainOrder = order;
        engine.setChainOrder(order);
        renderChain();
        renderStomps();
        pushRemoteState();
      }
    });
  });

  strip.querySelectorAll<HTMLButtonElement>('[data-move-right]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.moveRight);
      if (idx < maxIdx) {
        const order = [...activeRig.chainOrder] as ChainOrder9;
        [order[idx], order[idx + 1]] = [order[idx + 1], order[idx]];
        activeRig.chainOrder = order;
        engine.setChainOrder(order);
        renderChain();
        renderStomps();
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
  fmt: (v: number) => string
): void {
  (document.getElementById(id) as HTMLInputElement).addEventListener('input', (e) => {
    const v = parseFloat((e.target as HTMLInputElement).value);
    setter(v);
    document.getElementById(valId)!.textContent = fmt(v);
    engine.setParam(param, v);
    renderStomps();
  });
}

function renderEditor(): void {
  const title = document.getElementById('editor-title')!;
  const bypassBtn = document.getElementById('btn-editor-bypass') as HTMLButtonElement;
  const body = document.getElementById('editor-body')!;

  title.textContent = `Edit: ${EFFECT_NAMES[selectedEffect]}`;
  const bypassed = isEffectBypassed(selectedEffect);
  bypassBtn.textContent = bypassed ? 'Bypassed' : 'Active';
  bypassBtn.classList.toggle('stomp-on', !bypassed);

  if (selectedEffect === 0) {
    body.innerHTML = `
      <div class="chip-row" style="margin-bottom: 12px;">
        <button class="small ${activeRig.pitch.semitones === -24 ? 'active' : ''}" data-semi="-24">-2 Oct</button>
        <button class="small ${activeRig.pitch.semitones === -12 ? 'active' : ''}" data-semi="-12">-1 Oct</button>
        <button class="small ${activeRig.pitch.semitones === -7 ? 'active' : ''}" data-semi="-7">-5th</button>
        <button class="small ${activeRig.pitch.semitones === 7 ? 'active' : ''}" data-semi="7">+5th</button>
        <button class="small ${activeRig.pitch.semitones === 12 ? 'active' : ''}" data-semi="12">+1 Oct</button>
      </div>
      <div class="control-group"><div class="control-header"><span>Pitch Shift</span><span id="ed-semi-v" class="control-val">${activeRig.pitch.semitones.toFixed(1)} st</span></div><input id="ed-semi" type="range" min="-24" max="12" step="0.5" value="${activeRig.pitch.semitones}" /></div>
      <div class="control-group"><div class="control-header"><span>Wet / Dry Blend</span><span id="ed-pblend-v" class="control-val">${Math.round(activeRig.pitch.blend * 100)}%</span></div><input id="ed-pblend" type="range" min="0" max="1" step="0.01" value="${activeRig.pitch.blend}" /></div>
      <div class="control-group"><div class="control-header"><span>Voice Tone (LPF)</span><span id="ed-ptone-v" class="control-val">${Math.round(activeRig.pitch.toneHz)} Hz</span></div><input id="ed-ptone" type="range" min="800" max="12000" step="100" value="${activeRig.pitch.toneHz}" /></div>
    `;
    body.querySelectorAll<HTMLButtonElement>('[data-semi]').forEach((b) => {
      b.addEventListener('click', () => {
        const s = Number(b.dataset.semi);
        activeRig.pitch.semitones = s;
        engine.setParam('pitchSemitones', s);
        renderEditor();
        renderStomps();
        updateXyPuckAndReadout();
      });
    });
    bindRange('ed-semi', 'ed-semi-v', 'pitchSemitones', (v) => (activeRig.pitch.semitones = v), (v) => `${v.toFixed(1)} st`);
    bindRange('ed-pblend', 'ed-pblend-v', 'pitchBlend', (v) => (activeRig.pitch.blend = v), (v) => `${Math.round(v * 100)}%`);
    bindRange('ed-ptone', 'ed-ptone-v', 'pitchToneHz', (v) => (activeRig.pitch.toneHz = v), (v) => `${Math.round(v)} Hz`);
  } else if (selectedEffect === 1) {
    body.innerHTML = `
      <div class="chip-row" style="margin-bottom: 12px;">
        <button class="small ${activeRig.ring.waveform === 0 ? 'active' : ''}" id="ed-ring-sine">Sine Carrier</button>
        <button class="small ${activeRig.ring.waveform === 1 ? 'active' : ''}" id="ed-ring-tri">Triangle Carrier</button>
      </div>
      <div class="control-group"><div class="control-header"><span>Carrier Frequency</span><span id="ed-rfreq-v" class="control-val">${Math.round(activeRig.ring.freqHz)} Hz</span></div><input id="ed-rfreq" type="range" min="2" max="1000" step="1" value="${activeRig.ring.freqHz}" /></div>
      <div class="control-group"><div class="control-header"><span>Envelope Sweep</span><span id="ed-renv-v" class="control-val">${Math.round(activeRig.ring.envMod * 100)}%</span></div><input id="ed-renv" type="range" min="0" max="1" step="0.01" value="${activeRig.ring.envMod}" /></div>
      <div class="control-group"><div class="control-header"><span>Wet / Dry Blend</span><span id="ed-rblend-v" class="control-val">${Math.round(activeRig.ring.blend * 100)}%</span></div><input id="ed-rblend" type="range" min="0" max="1" step="0.01" value="${activeRig.ring.blend}" /></div>
    `;
    document.getElementById('ed-ring-sine')!.addEventListener('click', () => { activeRig.ring.waveform = 0; engine.setParam('ringWaveform', 0); renderEditor(); });
    document.getElementById('ed-ring-tri')!.addEventListener('click', () => { activeRig.ring.waveform = 1; engine.setParam('ringWaveform', 1); renderEditor(); });
    bindRange('ed-rfreq', 'ed-rfreq-v', 'ringFreqHz', (v) => (activeRig.ring.freqHz = v), (v) => `${Math.round(v)} Hz`);
    bindRange('ed-renv', 'ed-renv-v', 'ringEnvMod', (v) => (activeRig.ring.envMod = v), (v) => `${Math.round(v * 100)}%`);
    bindRange('ed-rblend', 'ed-rblend-v', 'ringBlend', (v) => (activeRig.ring.blend = v), (v) => `${Math.round(v * 100)}%`);
  } else if (selectedEffect === 2) {
    body.innerHTML = `
      <div class="chip-row" style="margin-bottom: 12px;"><button class="small ${activeRig.reverb.trails ? 'active' : ''}" id="ed-rev-trails">Trails: ${activeRig.reverb.trails ? 'ON' : 'OFF'}</button></div>
      <div class="control-group"><div class="control-header"><span>Decay</span><span id="ed-decay-v" class="control-val">${Math.round(activeRig.reverb.decay * 100)}%</span></div><input id="ed-decay" type="range" min="0.05" max="0.98" step="0.01" value="${activeRig.reverb.decay}" /></div>
      <div class="control-group"><div class="control-header"><span>HF Damping</span><span id="ed-damp-v" class="control-val">${Math.round(activeRig.reverb.damping * 100)}%</span></div><input id="ed-damp" type="range" min="0" max="1" step="0.01" value="${activeRig.reverb.damping}" /></div>
      <div class="control-group"><div class="control-header"><span>Pre-Delay</span><span id="ed-pre-v" class="control-val">${Math.round(activeRig.reverb.preDelayMs)} ms</span></div><input id="ed-pre" type="range" min="0" max="120" step="1" value="${activeRig.reverb.preDelayMs}" /></div>
      <div class="control-group"><div class="control-header"><span>Hall Modulation</span><span id="ed-mod-v" class="control-val">${Math.round(activeRig.reverb.modDepth * 100)}%</span></div><input id="ed-mod" type="range" min="0" max="1" step="0.01" value="${activeRig.reverb.modDepth}" /></div>
      <div class="control-group"><div class="control-header"><span>Wet / Dry Blend</span><span id="ed-revblend-v" class="control-val">${Math.round(activeRig.reverb.blend * 100)}%</span></div><input id="ed-revblend" type="range" min="0" max="1" step="0.01" value="${activeRig.reverb.blend}" /></div>
    `;
    document.getElementById('ed-rev-trails')!.addEventListener('click', () => { activeRig.reverb.trails = !activeRig.reverb.trails; engine.setParam('reverbTrails', activeRig.reverb.trails); renderEditor(); });
    bindRange('ed-decay', 'ed-decay-v', 'reverbDecay', (v) => (activeRig.reverb.decay = v), (v) => `${Math.round(v * 100)}%`);
    bindRange('ed-damp', 'ed-damp-v', 'reverbDamping', (v) => (activeRig.reverb.damping = v), (v) => `${Math.round(v * 100)}%`);
    bindRange('ed-pre', 'ed-pre-v', 'reverbPreDelayMs', (v) => (activeRig.reverb.preDelayMs = v), (v) => `${Math.round(v)} ms`);
    bindRange('ed-mod', 'ed-mod-v', 'reverbModDepth', (v) => (activeRig.reverb.modDepth = v), (v) => `${Math.round(v * 100)}%`);
    bindRange('ed-revblend', 'ed-revblend-v', 'reverbBlend', (v) => (activeRig.reverb.blend = v), (v) => `${Math.round(v * 100)}%`);
  } else if (selectedEffect === 3) {
    const modeChips = GRANULAR_MODES.map((l, i) => `<button class="small ${activeRig.granular.mode === i ? 'active' : ''}" data-gmode="${i}">${l}</button>`).join('');
    body.innerHTML = `
      <div class="chip-row" style="margin-bottom: 12px;">${modeChips}</div>
      <div class="chip-row" style="margin-bottom: 12px;">
        <button class="small ${activeRig.granular.freeze ? 'freeze-on' : ''}" id="ed-g-freeze">${activeRig.granular.freeze ? 'FREEZE: LOCKED' : 'Freeze Buffer: OFF'}</button>
        <button class="small ${activeRig.granular.trails ? 'active' : ''}" id="ed-g-trails">Trails: ${activeRig.granular.trails ? 'ON' : 'OFF'}</button>
      </div>
      <div class="control-group"><div class="control-header"><span>${activeRig.granular.mode >= 5 ? 'Pitch Shift' : 'Delay Time'}</span><span id="ed-gdp-v" class="control-val">${Math.round(activeRig.granular.delayPitch * 100)}%</span></div><input id="ed-gdp" type="range" min="0" max="1" step="0.01" value="${activeRig.granular.delayPitch}" /></div>
      <div class="control-group"><div class="control-header"><span>Mode Param</span><span id="ed-gparam-v" class="control-val">${Math.round(activeRig.granular.param * 100)}%</span></div><input id="ed-gparam" type="range" min="0" max="1" step="0.01" value="${activeRig.granular.param}" /></div>
      <div class="control-group"><div class="control-header"><span>Chop (Grain Size &le;50% | Auto-Freeze &gt;50%)</span><span id="ed-gchop-v" class="control-val">${Math.round(activeRig.granular.chop * 100)}%</span></div><input id="ed-gchop" type="range" min="0" max="1" step="0.01" value="${activeRig.granular.chop}" /></div>
      <div class="control-group"><div class="control-header"><span>Feedback</span><span id="ed-gfb-v" class="control-val">${Math.round(activeRig.granular.feedback * 100)}%</span></div><input id="ed-gfb" type="range" min="0" max="0.95" step="0.01" value="${activeRig.granular.feedback}" /></div>
      <div class="control-group"><div class="control-header"><span>Wet / Dry Blend</span><span id="ed-gblend-v" class="control-val">${Math.round(activeRig.granular.blend * 100)}%</span></div><input id="ed-gblend" type="range" min="0" max="1" step="0.01" value="${activeRig.granular.blend}" /></div>
    `;
    body.querySelectorAll<HTMLButtonElement>('[data-gmode]').forEach((b) => {
      b.addEventListener('click', () => { activeRig.granular.mode = Number(b.dataset.gmode); engine.setParam('granularMode', activeRig.granular.mode); renderEditor(); renderStomps(); });
    });
    document.getElementById('ed-g-freeze')!.addEventListener('click', () => { activeRig.granular.freeze = !activeRig.granular.freeze; engine.setParam('granularFreeze', activeRig.granular.freeze); renderFreezePad(); renderEditor(); pushRemoteState(); });
    document.getElementById('ed-g-trails')!.addEventListener('click', () => { activeRig.granular.trails = !activeRig.granular.trails; engine.setParam('granularTrails', activeRig.granular.trails); renderEditor(); });
    bindRange('ed-gdp', 'ed-gdp-v', 'granularDelayPitch', (v) => (activeRig.granular.delayPitch = v), (v) => `${Math.round(v * 100)}%`);
    bindRange('ed-gparam', 'ed-gparam-v', 'granularParam', (v) => (activeRig.granular.param = v), (v) => `${Math.round(v * 100)}%`);
    bindRange('ed-gchop', 'ed-gchop-v', 'granularChop', (v) => (activeRig.granular.chop = v), (v) => `${Math.round(v * 100)}%`);
    bindRange('ed-gfb', 'ed-gfb-v', 'granularFeedback', (v) => (activeRig.granular.feedback = v), (v) => `${Math.round(v * 100)}%`);
    bindRange('ed-gblend', 'ed-gblend-v', 'granularBlend', (v) => (activeRig.granular.blend = v), (v) => `${Math.round(v * 100)}%`);
  } else if (selectedEffect === 4) {
    body.innerHTML = `
      <div class="control-group"><div class="control-header"><span>Sustain</span><span id="ed-csus-v" class="control-val">${Math.round(activeRig.compressor.sustain * 100)}%</span></div><input id="ed-csus" type="range" min="0" max="1" step="0.01" value="${activeRig.compressor.sustain}" /></div>
      <div class="control-group"><div class="control-header"><span>Attack</span><span id="ed-catk-v" class="control-val">${Math.round(activeRig.compressor.attackMs)} ms</span></div><input id="ed-catk" type="range" min="2" max="50" step="1" value="${activeRig.compressor.attackMs}" /></div>
      <div class="control-group"><div class="control-header"><span>Makeup Level</span><span id="ed-clvl-v" class="control-val">${activeRig.compressor.levelDb.toFixed(1)} dB</span></div><input id="ed-clvl" type="range" min="-6" max="12" step="0.5" value="${activeRig.compressor.levelDb}" /></div>
      <div class="control-group"><div class="control-header"><span>Parallel Blend</span><span id="ed-cbl-v" class="control-val">${Math.round(activeRig.compressor.blend * 100)}%</span></div><input id="ed-cbl" type="range" min="0" max="1" step="0.01" value="${activeRig.compressor.blend}" /></div>
    `;
    bindRange('ed-csus', 'ed-csus-v', 'compSustain', (v) => (activeRig.compressor.sustain = v), (v) => `${Math.round(v * 100)}%`);
    bindRange('ed-catk', 'ed-catk-v', 'compAttackMs', (v) => (activeRig.compressor.attackMs = v), (v) => `${Math.round(v)} ms`);
    bindRange('ed-clvl', 'ed-clvl-v', 'compLevelDb', (v) => (activeRig.compressor.levelDb = v), (v) => `${v.toFixed(1)} dB`);
    bindRange('ed-cbl', 'ed-cbl-v', 'compBlend', (v) => (activeRig.compressor.blend = v), (v) => `${Math.round(v * 100)}%`);
  } else if (selectedEffect === 5) {
    const chips = EQ_VOICINGS.map((l, i) => `<button class="small ${activeRig.toneEq.voicing === i ? 'active' : ''}" data-eqv="${i}">${l}</button>`).join('');
    body.innerHTML = `
      <div class="chip-row" style="margin-bottom: 12px;">${chips}</div>
      <div class="control-group"><div class="control-header"><span>Low (130 Hz)</span><span id="ed-eql-v" class="control-val">${activeRig.toneEq.lowDb.toFixed(1)} dB</span></div><input id="ed-eql" type="range" min="-12" max="12" step="0.5" value="${activeRig.toneEq.lowDb}" /></div>
      <div class="control-group"><div class="control-header"><span>Mid (850 Hz)</span><span id="ed-eqm-v" class="control-val">${activeRig.toneEq.midDb.toFixed(1)} dB</span></div><input id="ed-eqm" type="range" min="-12" max="12" step="0.5" value="${activeRig.toneEq.midDb}" /></div>
      <div class="control-group"><div class="control-header"><span>High (3.5 kHz)</span><span id="ed-eqh-v" class="control-val">${activeRig.toneEq.highDb.toFixed(1)} dB</span></div><input id="ed-eqh" type="range" min="-12" max="12" step="0.5" value="${activeRig.toneEq.highDb}" /></div>
    `;
    body.querySelectorAll<HTMLButtonElement>('[data-eqv]').forEach((b) => {
      b.addEventListener('click', () => { activeRig.toneEq.voicing = Number(b.dataset.eqv); engine.setParam('eqVoicing', activeRig.toneEq.voicing); renderEditor(); renderStomps(); });
    });
    bindRange('ed-eql', 'ed-eql-v', 'eqLowDb', (v) => (activeRig.toneEq.lowDb = v), (v) => `${v.toFixed(1)} dB`);
    bindRange('ed-eqm', 'ed-eqm-v', 'eqMidDb', (v) => (activeRig.toneEq.midDb = v), (v) => `${v.toFixed(1)} dB`);
    bindRange('ed-eqh', 'ed-eqh-v', 'eqHighDb', (v) => (activeRig.toneEq.highDb = v), (v) => `${v.toFixed(1)} dB`);
  } else if (selectedEffect === 6) {
    const chips = DRIVE_MODES.map((l, i) => `<button class="small ${activeRig.driveSynth.mode === i ? 'active' : ''}" data-dmode="${i}">${l}</button>`).join('');
    body.innerHTML = `
      <div class="chip-row" style="margin-bottom: 12px;">${chips}</div>
      <div class="control-group"><div class="control-header"><span>Drive</span><span id="ed-dr-v" class="control-val">${Math.round(activeRig.driveSynth.drive * 100)}%</span></div><input id="ed-dr" type="range" min="0" max="1" step="0.01" value="${activeRig.driveSynth.drive}" /></div>
      <div class="control-group"><div class="control-header"><span>Tone (LPF)</span><span id="ed-drt-v" class="control-val">${Math.round(activeRig.driveSynth.toneHz)} Hz</span></div><input id="ed-drt" type="range" min="600" max="8000" step="50" value="${activeRig.driveSynth.toneHz}" /></div>
      <div class="control-group"><div class="control-header"><span>Clean / Wet Blend</span><span id="ed-drb-v" class="control-val">${Math.round(activeRig.driveSynth.blend * 100)}%</span></div><input id="ed-drb" type="range" min="0" max="1" step="0.01" value="${activeRig.driveSynth.blend}" /></div>
    `;
    body.querySelectorAll<HTMLButtonElement>('[data-dmode]').forEach((b) => {
      b.addEventListener('click', () => { activeRig.driveSynth.mode = Number(b.dataset.dmode); engine.setParam('driveMode', activeRig.driveSynth.mode); renderEditor(); renderStomps(); });
    });
    bindRange('ed-dr', 'ed-dr-v', 'driveAmount', (v) => (activeRig.driveSynth.drive = v), (v) => `${Math.round(v * 100)}%`);
    bindRange('ed-drt', 'ed-drt-v', 'driveToneHz', (v) => (activeRig.driveSynth.toneHz = v), (v) => `${Math.round(v)} Hz`);
    bindRange('ed-drb', 'ed-drb-v', 'driveBlend', (v) => (activeRig.driveSynth.blend = v), (v) => `${Math.round(v * 100)}%`);
  } else if (selectedEffect === 7) {
    const chips = MOD_MODES.map((l, i) => `<button class="small ${activeRig.modulation.mode === i ? 'active' : ''}" data-mmode="${i}">${l}</button>`).join('');
    body.innerHTML = `
      <div class="chip-row" style="margin-bottom: 12px;">${chips}</div>
      <div class="control-group"><div class="control-header"><span>LFO Rate</span><span id="ed-mr-v" class="control-val">${activeRig.modulation.rateHz.toFixed(2)} Hz</span></div><input id="ed-mr" type="range" min="0.1" max="8" step="0.05" value="${activeRig.modulation.rateHz}" /></div>
      <div class="control-group"><div class="control-header"><span>Depth</span><span id="ed-md-v" class="control-val">${Math.round(activeRig.modulation.depth * 100)}%</span></div><input id="ed-md" type="range" min="0" max="1" step="0.01" value="${activeRig.modulation.depth}" /></div>
      <div class="control-group"><div class="control-header"><span>Feedback / Resonance</span><span id="ed-mfb-v" class="control-val">${Math.round(activeRig.modulation.feedback * 100)}%</span></div><input id="ed-mfb" type="range" min="0" max="0.85" step="0.01" value="${activeRig.modulation.feedback}" /></div>
      <div class="control-group"><div class="control-header"><span>Wet / Dry Blend</span><span id="ed-mbl-v" class="control-val">${Math.round(activeRig.modulation.blend * 100)}%</span></div><input id="ed-mbl" type="range" min="0" max="1" step="0.01" value="${activeRig.modulation.blend}" /></div>
    `;
    body.querySelectorAll<HTMLButtonElement>('[data-mmode]').forEach((b) => {
      b.addEventListener('click', () => { activeRig.modulation.mode = Number(b.dataset.mmode); engine.setParam('modMode', activeRig.modulation.mode); renderEditor(); renderStomps(); });
    });
    bindRange('ed-mr', 'ed-mr-v', 'modRateHz', (v) => (activeRig.modulation.rateHz = v), (v) => `${v.toFixed(2)} Hz`);
    bindRange('ed-md', 'ed-md-v', 'modDepth', (v) => (activeRig.modulation.depth = v), (v) => `${Math.round(v * 100)}%`);
    bindRange('ed-mfb', 'ed-mfb-v', 'modFeedback', (v) => (activeRig.modulation.feedback = v), (v) => `${Math.round(v * 100)}%`);
    bindRange('ed-mbl', 'ed-mbl-v', 'modBlend', (v) => (activeRig.modulation.blend = v), (v) => `${Math.round(v * 100)}%`);
  } else if (selectedEffect === 8) {
    body.innerHTML = `
      <div class="chip-row" style="margin-bottom: 12px;">
        <button class="small primary" id="ed-delay-tap">Tap Tempo</button>
        <button class="small ${activeRig.delay.trails ? 'active' : ''}" id="ed-delay-trails">Trails: ${activeRig.delay.trails ? 'ON' : 'OFF'}</button>
      </div>
      <div class="control-group"><div class="control-header"><span>Delay Time</span><span id="ed-dt-v" class="control-val">${Math.round(activeRig.delay.timeMs)} ms</span></div><input id="ed-dt" type="range" min="40" max="1500" step="5" value="${activeRig.delay.timeMs}" /></div>
      <div class="control-group"><div class="control-header"><span>Feedback</span><span id="ed-dfb-v" class="control-val">${Math.round(activeRig.delay.feedback * 100)}%</span></div><input id="ed-dfb" type="range" min="0" max="0.92" step="0.01" value="${activeRig.delay.feedback}" /></div>
      <div class="control-group"><div class="control-header"><span>Analog Tone (LPF)</span><span id="ed-dtone-v" class="control-val">${Math.round(activeRig.delay.toneHz)} Hz</span></div><input id="ed-dtone" type="range" min="1000" max="12000" step="100" value="${activeRig.delay.toneHz}" /></div>
      <div class="control-group"><div class="control-header"><span>Wet / Dry Blend</span><span id="ed-dbl-v" class="control-val">${Math.round(activeRig.delay.blend * 100)}%</span></div><input id="ed-dbl" type="range" min="0" max="1" step="0.01" value="${activeRig.delay.blend}" /></div>
    `;
    document.getElementById('ed-delay-tap')!.addEventListener('click', () => {
      const now = performance.now();
      if (lastTapTime > 0 && now - lastTapTime < 1600) {
        const ms = Math.max(40, Math.min(1500, now - lastTapTime));
        activeRig.delay.timeMs = ms;
        engine.setParam('delayTimeMs', ms);
        renderEditor();
        renderStomps();
      }
      lastTapTime = now;
    });
    document.getElementById('ed-delay-trails')!.addEventListener('click', () => { activeRig.delay.trails = !activeRig.delay.trails; engine.setParam('delayTrails', activeRig.delay.trails); renderEditor(); });
    bindRange('ed-dt', 'ed-dt-v', 'delayTimeMs', (v) => (activeRig.delay.timeMs = v), (v) => `${Math.round(v)} ms`);
    bindRange('ed-dfb', 'ed-dfb-v', 'delayFeedback', (v) => (activeRig.delay.feedback = v), (v) => `${Math.round(v * 100)}%`);
    bindRange('ed-dtone', 'ed-dtone-v', 'delayToneHz', (v) => (activeRig.delay.toneHz = v), (v) => `${Math.round(v)} Hz`);
    bindRange('ed-dbl', 'ed-dbl-v', 'delayBlend', (v) => (activeRig.delay.blend = v), (v) => `${Math.round(v * 100)}%`);
  }
}

function renderAll(): void {
  renderPresets();
  renderFreezePad();
  renderStomps();
  renderXyControls();
  renderChain();
  renderEditor();
}

document.getElementById('btn-toggle-stomps')!.addEventListener('click', () => {
  showAllStomps = !showAllStomps;
  renderStomps();
});

document.getElementById('btn-freeze-pad')!.addEventListener('click', () => {
  activeRig.granular.freeze = !activeRig.granular.freeze;
  engine.setParam('granularFreeze', activeRig.granular.freeze);
  renderFreezePad();
  if (activeTab === 'chain' && selectedEffect === 3) renderEditor();
  pushRemoteState();
});

function switchTab(tab: 'perform' | 'chain' | 'io'): void {
  activeTab = tab;
  document.getElementById('view-perform')!.classList.toggle('hidden', tab !== 'perform');
  document.getElementById('view-chain')!.classList.toggle('hidden', tab !== 'chain');
  document.getElementById('view-io')!.classList.toggle('hidden', tab !== 'io');
  document.getElementById('tab-perform')!.classList.toggle('active', tab === 'perform');
  document.getElementById('tab-chain')!.classList.toggle('active', tab === 'chain');
  document.getElementById('tab-io')!.classList.toggle('active', tab === 'io');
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
  renderStomps();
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
  renderStomps();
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
