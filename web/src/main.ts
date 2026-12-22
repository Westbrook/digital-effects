import './style.css';
import {
  DspEngineClient,
  AudioDiagnostics,
  MeterSnapshot,
  InputSourceMode,
} from './audio/engine-client';
import {
  EffectIdNum,
  GRANULAR_MODES,
  MACRO_TARGETS,
  MacroTarget,
  RigPreset,
  loadPresets,
  savePresets,
} from './audio/presets';

const EFFECT_NAMES: Record<EffectIdNum, string> = {
  0: 'Pitch / Octave',
  1: 'Ring Mod',
  2: 'Reverb',
  3: 'Granular Freeze',
};

const engine = new DspEngineClient();
const presets: RigPreset[] = loadPresets();
let activePresetIdx = 0;
let activeRig: RigPreset = structuredClone(presets[0]);
let selectedEffect: EffectIdNum = 0;
let activeTab: 'perform' | 'chain' | 'io' = 'perform';

let engineRunning = false;
let isBypassAll = false;
let isPanicMute = false;

// Conditioning state (persisted across preset switches)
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
        <p class="subtitle">Rust WASM Core &bull; Pitch / Ring Mod / Reverb</p>
      </div>
      <div class="topbar-actions">
        <span id="status-pill" class="status-pill">Engine Stopped</span>
        <button id="btn-start" class="primary small">Start Audio Engine</button>
      </div>
    </header>

    <div class="safety-banner" id="safety-banner">
      <strong>Wired Headphones Recommended:</strong> Output monitor boots at <strong>-60 dB (muted)</strong>. Start the engine, then raise Output Monitor Level in <strong>I/O &amp; Latency</strong>.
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
      <button id="tab-io" class="tab-btn">I/O &amp; Latency</button>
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
          <button id="btn-freeze-pad" class="small">Freeze Buffer: OFF</button>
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
        <h2>Signal Chain Order (Tap to Edit, Arrows to Reorder)</h2>
        <div id="chain-strip" class="chain-strip"></div>
      </div>

      <div class="card" style="margin-top: 14px;">
        <div class="card-header">
          <h2 id="editor-title">Edit: Pitch / Octave</h2>
          <button id="btn-editor-bypass" class="small">Active</button>
        </div>
        <div id="editor-body"></div>
      </div>
    </section>

    <!-- I/O & LATENCY MODE -->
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

function getMacroValue(param: MacroTarget['param']): number {
  switch (param) {
    case 'pitchSemitones':
      return activeRig.pitch.semitones;
    case 'pitchBlend':
      return activeRig.pitch.blend;
    case 'ringFreqHz':
      return activeRig.ring.freqHz;
    case 'ringBlend':
      return activeRig.ring.blend;
    case 'reverbDecay':
      return activeRig.reverb.decay;
    case 'reverbBlend':
      return activeRig.reverb.blend;
    case 'granularDelayPitch':
      return activeRig.granular.delayPitch;
    case 'granularParam':
      return activeRig.granular.param;
    case 'granularChop':
      return activeRig.granular.chop;
    case 'granularFeedback':
      return activeRig.granular.feedback;
    case 'granularBlend':
      return activeRig.granular.blend;
  }
}

function setMacroValue(param: MacroTarget['param'], value: number): void {
  switch (param) {
    case 'pitchSemitones':
      activeRig.pitch.semitones = value;
      break;
    case 'pitchBlend':
      activeRig.pitch.blend = value;
      break;
    case 'ringFreqHz':
      activeRig.ring.freqHz = value;
      break;
    case 'ringBlend':
      activeRig.ring.blend = value;
      break;
    case 'reverbDecay':
      activeRig.reverb.decay = value;
      break;
    case 'reverbBlend':
      activeRig.reverb.blend = value;
      break;
    case 'granularDelayPitch':
      activeRig.granular.delayPitch = value;
      break;
    case 'granularParam':
      activeRig.granular.param = value;
      break;
    case 'granularChop':
      activeRig.granular.chop = value;
      break;
    case 'granularFeedback':
      activeRig.granular.feedback = value;
      break;
    case 'granularBlend':
      activeRig.granular.blend = value;
      break;
  }
  engine.setParam(param, value);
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
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.preset);
      activePresetIdx = idx;
      activeRig = structuredClone(presets[idx]);
      engine.applyPreset(activeRig);
      renderAll();
    });
  });
}

function renderFreezePad(): void {
  const btn = document.getElementById('btn-freeze-pad') as HTMLButtonElement;
  btn.textContent = activeRig.granular.freeze ? 'FREEZE: LOCKED' : 'Freeze Buffer: OFF';
  btn.classList.toggle('freeze-on', activeRig.granular.freeze);
}

function renderStomps(): void {
  const grid = document.getElementById('stomp-grid')!;
  const items: { id: EffectIdNum; bypassed: boolean; sub: string }[] = [
    {
      id: 0,
      bypassed: activeRig.pitch.bypassed,
      sub: `${activeRig.pitch.semitones >= 0 ? '+' : ''}${activeRig.pitch.semitones.toFixed(1)} st · ${Math.round(activeRig.pitch.blend * 100)}%`,
    },
    {
      id: 1,
      bypassed: activeRig.ring.bypassed,
      sub: `${Math.round(activeRig.ring.freqHz)} Hz ${activeRig.ring.waveform === 0 ? 'Sine' : 'Tri'} · ${Math.round(activeRig.ring.blend * 100)}%`,
    },
    {
      id: 3,
      bypassed: activeRig.granular.bypassed,
      sub: `${GRANULAR_MODES[activeRig.granular.mode]} · ${Math.round(activeRig.granular.blend * 100)}%`,
    },
    {
      id: 2,
      bypassed: activeRig.reverb.bypassed,
      sub: `${Math.round(activeRig.reverb.decay * 100)}% decay · ${Math.round(activeRig.reverb.blend * 100)}%`,
    },
  ];

  grid.innerHTML = items
    .map(
      (it) => `
      <button class="stomp-btn ${!it.bypassed ? 'stomp-on' : ''}" data-stomp="${it.id}">
        <span>${EFFECT_NAMES[it.id]}</span>
        <span class="stomp-sub">${!it.bypassed ? 'ACTIVE' : 'BYPASSED'} &bull; ${it.sub}</span>
      </button>
    `
    )
    .join('');

  grid.querySelectorAll<HTMLButtonElement>('[data-stomp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.stomp) as EffectIdNum;
      toggleEffectBypass(id);
    });
  });
}

function toggleEffectBypass(id: EffectIdNum): void {
  let bypassed = false;
  if (id === 0) {
    activeRig.pitch.bypassed = !activeRig.pitch.bypassed;
    bypassed = activeRig.pitch.bypassed;
  } else if (id === 1) {
    activeRig.ring.bypassed = !activeRig.ring.bypassed;
    bypassed = activeRig.ring.bypassed;
  } else if (id === 3) {
    activeRig.granular.bypassed = !activeRig.granular.bypassed;
    bypassed = activeRig.granular.bypassed;
  } else {
    activeRig.reverb.bypassed = !activeRig.reverb.bypassed;
    bypassed = activeRig.reverb.bypassed;
  }
  engine.setEffectBypass(id, bypassed);
  renderStomps();
  renderChain();
  renderEditor();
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
  strip.innerHTML = activeRig.chainOrder
    .map((id, idx) => {
      const bypassed =
        id === 0
          ? activeRig.pitch.bypassed
          : id === 1
            ? activeRig.ring.bypassed
            : id === 3
              ? activeRig.granular.bypassed
              : activeRig.reverb.bypassed;
      return `
        <div class="chain-slot ${selectedEffect === id ? 'selected' : ''}" data-select="${id}">
          <div class="chain-slot-top">
            <span>${idx + 1}. ${EFFECT_NAMES[id]}</span>
            <button class="small ${!bypassed ? 'stomp-on' : ''}" data-slot-bypass="${id}">${!bypassed ? 'ON' : 'OFF'}</button>
          </div>
          <div class="chain-slot-actions">
            <button class="small" data-move-left="${idx}" ${idx === 0 ? 'disabled' : ''}>◀</button>
            <button class="small" data-move-right="${idx}" ${idx === 3 ? 'disabled' : ''}>▶</button>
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
        const order = [...activeRig.chainOrder] as [EffectIdNum, EffectIdNum, EffectIdNum, EffectIdNum];
        [order[idx - 1], order[idx]] = [order[idx], order[idx - 1]];
        activeRig.chainOrder = order;
        engine.setChainOrder(order);
        renderChain();
      }
    });
  });

  strip.querySelectorAll<HTMLButtonElement>('[data-move-right]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.moveRight);
      if (idx < 3) {
        const order = [...activeRig.chainOrder] as [EffectIdNum, EffectIdNum, EffectIdNum, EffectIdNum];
        [order[idx], order[idx + 1]] = [order[idx + 1], order[idx]];
        activeRig.chainOrder = order;
        engine.setChainOrder(order);
        renderChain();
      }
    });
  });
}

function renderEditor(): void {
  const title = document.getElementById('editor-title')!;
  const bypassBtn = document.getElementById('btn-editor-bypass') as HTMLButtonElement;
  const body = document.getElementById('editor-body')!;

  title.textContent = `Edit: ${EFFECT_NAMES[selectedEffect]}`;
  const isBypassed =
    selectedEffect === 0
      ? activeRig.pitch.bypassed
      : selectedEffect === 1
        ? activeRig.ring.bypassed
        : selectedEffect === 3
          ? activeRig.granular.bypassed
          : activeRig.reverb.bypassed;
  bypassBtn.textContent = isBypassed ? 'Bypassed' : 'Active';
  bypassBtn.classList.toggle('stomp-on', !isBypassed);

  if (selectedEffect === 0) {
    body.innerHTML = `
      <div class="chip-row" style="margin-bottom: 12px;">
        <button class="small ${activeRig.pitch.semitones === -24 ? 'active' : ''}" data-semi="-24">-2 Oct</button>
        <button class="small ${activeRig.pitch.semitones === -12 ? 'active' : ''}" data-semi="-12">-1 Oct</button>
        <button class="small ${activeRig.pitch.semitones === -7 ? 'active' : ''}" data-semi="-7">-5th</button>
        <button class="small ${activeRig.pitch.semitones === 7 ? 'active' : ''}" data-semi="7">+5th</button>
        <button class="small ${activeRig.pitch.semitones === 12 ? 'active' : ''}" data-semi="12">+1 Oct</button>
      </div>
      <div class="control-group">
        <div class="control-header"><span>Pitch Shift</span><span id="ed-semi-v" class="control-val">${activeRig.pitch.semitones.toFixed(1)} st</span></div>
        <input id="ed-semi" type="range" min="-24" max="12" step="0.5" value="${activeRig.pitch.semitones}" />
      </div>
      <div class="control-group">
        <div class="control-header"><span>Wet / Dry Blend</span><span id="ed-pblend-v" class="control-val">${Math.round(activeRig.pitch.blend * 100)}%</span></div>
        <input id="ed-pblend" type="range" min="0" max="1" step="0.01" value="${activeRig.pitch.blend}" />
      </div>
      <div class="control-group">
        <div class="control-header"><span>Voice Tone (LPF)</span><span id="ed-ptone-v" class="control-val">${Math.round(activeRig.pitch.toneHz)} Hz</span></div>
        <input id="ed-ptone" type="range" min="800" max="12000" step="100" value="${activeRig.pitch.toneHz}" />
      </div>
    `;
    body.querySelectorAll<HTMLButtonElement>('[data-semi]').forEach((b) => {
      b.addEventListener('click', () => {
        const s = Number(b.dataset.semi);
        activeRig.pitch.semitones = s;
        engine.setParam('pitchSemitones', s);
        renderEditor();
        renderStomps();
        renderXyControls();
      });
    });
    (document.getElementById('ed-semi') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.pitch.semitones = v;
      document.getElementById('ed-semi-v')!.textContent = `${v.toFixed(1)} st`;
      engine.setParam('pitchSemitones', v);
      renderStomps();
    });
    (document.getElementById('ed-pblend') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.pitch.blend = v;
      document.getElementById('ed-pblend-v')!.textContent = `${Math.round(v * 100)}%`;
      engine.setParam('pitchBlend', v);
      renderStomps();
    });
    (document.getElementById('ed-ptone') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.pitch.toneHz = v;
      document.getElementById('ed-ptone-v')!.textContent = `${Math.round(v)} Hz`;
      engine.setParam('pitchToneHz', v);
    });
  } else if (selectedEffect === 1) {
    body.innerHTML = `
      <div class="chip-row" style="margin-bottom: 12px;">
        <button class="small ${activeRig.ring.waveform === 0 ? 'active' : ''}" id="ed-ring-sine">Sine Carrier</button>
        <button class="small ${activeRig.ring.waveform === 1 ? 'active' : ''}" id="ed-ring-tri">Triangle Carrier</button>
      </div>
      <div class="control-group">
        <div class="control-header"><span>Carrier Frequency</span><span id="ed-rfreq-v" class="control-val">${Math.round(activeRig.ring.freqHz)} Hz</span></div>
        <input id="ed-rfreq" type="range" min="2" max="1000" step="1" value="${activeRig.ring.freqHz}" />
      </div>
      <div class="control-group">
        <div class="control-header"><span>Envelope Sweep Amount</span><span id="ed-renv-v" class="control-val">${Math.round(activeRig.ring.envMod * 100)}%</span></div>
        <input id="ed-renv" type="range" min="0" max="1" step="0.01" value="${activeRig.ring.envMod}" />
      </div>
      <div class="control-group">
        <div class="control-header"><span>Wet / Dry Blend</span><span id="ed-rblend-v" class="control-val">${Math.round(activeRig.ring.blend * 100)}%</span></div>
        <input id="ed-rblend" type="range" min="0" max="1" step="0.01" value="${activeRig.ring.blend}" />
      </div>
    `;
    document.getElementById('ed-ring-sine')!.addEventListener('click', () => {
      activeRig.ring.waveform = 0;
      engine.setParam('ringWaveform', 0);
      renderEditor();
      renderStomps();
    });
    document.getElementById('ed-ring-tri')!.addEventListener('click', () => {
      activeRig.ring.waveform = 1;
      engine.setParam('ringWaveform', 1);
      renderEditor();
      renderStomps();
    });
    (document.getElementById('ed-rfreq') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.ring.freqHz = v;
      document.getElementById('ed-rfreq-v')!.textContent = `${Math.round(v)} Hz`;
      engine.setParam('ringFreqHz', v);
      renderStomps();
    });
    (document.getElementById('ed-renv') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.ring.envMod = v;
      document.getElementById('ed-renv-v')!.textContent = `${Math.round(v * 100)}%`;
      engine.setParam('ringEnvMod', v);
    });
    (document.getElementById('ed-rblend') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.ring.blend = v;
      document.getElementById('ed-rblend-v')!.textContent = `${Math.round(v * 100)}%`;
      engine.setParam('ringBlend', v);
      renderStomps();
    });
  } else if (selectedEffect === 2) {
    body.innerHTML = `
      <div class="chip-row" style="margin-bottom: 12px;">
        <button class="small ${activeRig.reverb.trails ? 'active' : ''}" id="ed-rev-trails">Trails: ${activeRig.reverb.trails ? 'ON' : 'OFF'}</button>
      </div>
      <div class="control-group">
        <div class="control-header"><span>Decay</span><span id="ed-decay-v" class="control-val">${Math.round(activeRig.reverb.decay * 100)}%</span></div>
        <input id="ed-decay" type="range" min="0.05" max="0.98" step="0.01" value="${activeRig.reverb.decay}" />
      </div>
      <div class="control-group">
        <div class="control-header"><span>HF Damping</span><span id="ed-damp-v" class="control-val">${Math.round(activeRig.reverb.damping * 100)}%</span></div>
        <input id="ed-damp" type="range" min="0" max="1" step="0.01" value="${activeRig.reverb.damping}" />
      </div>
      <div class="control-group">
        <div class="control-header"><span>Pre-Delay</span><span id="ed-pre-v" class="control-val">${Math.round(activeRig.reverb.preDelayMs)} ms</span></div>
        <input id="ed-pre" type="range" min="0" max="120" step="1" value="${activeRig.reverb.preDelayMs}" />
      </div>
      <div class="control-group">
        <div class="control-header"><span>Hall Modulation</span><span id="ed-mod-v" class="control-val">${Math.round(activeRig.reverb.modDepth * 100)}%</span></div>
        <input id="ed-mod" type="range" min="0" max="1" step="0.01" value="${activeRig.reverb.modDepth}" />
      </div>
      <div class="control-group">
        <div class="control-header"><span>Wet / Dry Blend</span><span id="ed-revblend-v" class="control-val">${Math.round(activeRig.reverb.blend * 100)}%</span></div>
        <input id="ed-revblend" type="range" min="0" max="1" step="0.01" value="${activeRig.reverb.blend}" />
      </div>
    `;
    document.getElementById('ed-rev-trails')!.addEventListener('click', () => {
      activeRig.reverb.trails = !activeRig.reverb.trails;
      engine.setParam('reverbTrails', activeRig.reverb.trails);
      renderEditor();
    });
    (document.getElementById('ed-decay') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.reverb.decay = v;
      document.getElementById('ed-decay-v')!.textContent = `${Math.round(v * 100)}%`;
      engine.setParam('reverbDecay', v);
      renderStomps();
    });
    (document.getElementById('ed-damp') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.reverb.damping = v;
      document.getElementById('ed-damp-v')!.textContent = `${Math.round(v * 100)}%`;
      engine.setParam('reverbDamping', v);
    });
    (document.getElementById('ed-pre') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.reverb.preDelayMs = v;
      document.getElementById('ed-pre-v')!.textContent = `${Math.round(v)} ms`;
      engine.setParam('reverbPreDelayMs', v);
    });
    (document.getElementById('ed-mod') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.reverb.modDepth = v;
      document.getElementById('ed-mod-v')!.textContent = `${Math.round(v * 100)}%`;
      engine.setParam('reverbModDepth', v);
    });
    (document.getElementById('ed-revblend') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.reverb.blend = v;
      document.getElementById('ed-revblend-v')!.textContent = `${Math.round(v * 100)}%`;
      engine.setParam('reverbBlend', v);
      renderStomps();
    });
  } else if (selectedEffect === 3) {
    const modeChips = GRANULAR_MODES.map(
      (label, idx) =>
        `<button class="small ${activeRig.granular.mode === idx ? 'active' : ''}" data-gmode="${idx}">${label}</button>`
    ).join('');

    body.innerHTML = `
      <div class="chip-row" style="margin-bottom: 12px;">
        ${modeChips}
      </div>
      <div class="chip-row" style="margin-bottom: 12px;">
        <button class="small ${activeRig.granular.freeze ? 'freeze-on' : ''}" id="ed-g-freeze">${activeRig.granular.freeze ? 'FREEZE: LOCKED' : 'Freeze Buffer: OFF'}</button>
        <button class="small ${activeRig.granular.trails ? 'active' : ''}" id="ed-g-trails">Trails: ${activeRig.granular.trails ? 'ON' : 'OFF'}</button>
      </div>
      <div class="control-group">
        <div class="control-header"><span>${activeRig.granular.mode >= 5 ? 'Pitch Shift' : 'Delay Time'}</span><span id="ed-gdp-v" class="control-val">${Math.round(activeRig.granular.delayPitch * 100)}%</span></div>
        <input id="ed-gdp" type="range" min="0" max="1" step="0.01" value="${activeRig.granular.delayPitch}" />
      </div>
      <div class="control-group">
        <div class="control-header"><span>Mode Param (Density / LFO / Rev / Pitch)</span><span id="ed-gparam-v" class="control-val">${Math.round(activeRig.granular.param * 100)}%</span></div>
        <input id="ed-gparam" type="range" min="0" max="1" step="0.01" value="${activeRig.granular.param}" />
      </div>
      <div class="control-group">
        <div class="control-header"><span>Chop (Grain Size &le;50% | Auto-Freeze &gt;50%)</span><span id="ed-gchop-v" class="control-val">${Math.round(activeRig.granular.chop * 100)}%</span></div>
        <input id="ed-gchop" type="range" min="0" max="1" step="0.01" value="${activeRig.granular.chop}" />
      </div>
      <div class="control-group">
        <div class="control-header"><span>Feedback</span><span id="ed-gfb-v" class="control-val">${Math.round(activeRig.granular.feedback * 100)}%</span></div>
        <input id="ed-gfb" type="range" min="0" max="0.95" step="0.01" value="${activeRig.granular.feedback}" />
      </div>
      <div class="control-group">
        <div class="control-header"><span>Wet / Dry Blend</span><span id="ed-gblend-v" class="control-val">${Math.round(activeRig.granular.blend * 100)}%</span></div>
        <input id="ed-gblend" type="range" min="0" max="1" step="0.01" value="${activeRig.granular.blend}" />
      </div>
    `;

    body.querySelectorAll<HTMLButtonElement>('[data-gmode]').forEach((b) => {
      b.addEventListener('click', () => {
        const m = Number(b.dataset.gmode);
        activeRig.granular.mode = m;
        engine.setParam('granularMode', m);
        renderEditor();
        renderStomps();
      });
    });

    document.getElementById('ed-g-freeze')!.addEventListener('click', () => {
      activeRig.granular.freeze = !activeRig.granular.freeze;
      engine.setParam('granularFreeze', activeRig.granular.freeze);
      renderFreezePad();
      renderEditor();
    });

    document.getElementById('ed-g-trails')!.addEventListener('click', () => {
      activeRig.granular.trails = !activeRig.granular.trails;
      engine.setParam('granularTrails', activeRig.granular.trails);
      renderEditor();
    });

    (document.getElementById('ed-gdp') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.granular.delayPitch = v;
      document.getElementById('ed-gdp-v')!.textContent = `${Math.round(v * 100)}%`;
      engine.setParam('granularDelayPitch', v);
    });
    (document.getElementById('ed-gparam') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.granular.param = v;
      document.getElementById('ed-gparam-v')!.textContent = `${Math.round(v * 100)}%`;
      engine.setParam('granularParam', v);
    });
    (document.getElementById('ed-gchop') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.granular.chop = v;
      document.getElementById('ed-gchop-v')!.textContent = `${Math.round(v * 100)}%`;
      engine.setParam('granularChop', v);
    });
    (document.getElementById('ed-gfb') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.granular.feedback = v;
      document.getElementById('ed-gfb-v')!.textContent = `${Math.round(v * 100)}%`;
      engine.setParam('granularFeedback', v);
    });
    (document.getElementById('ed-gblend') as HTMLInputElement).addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      activeRig.granular.blend = v;
      document.getElementById('ed-gblend-v')!.textContent = `${Math.round(v * 100)}%`;
      engine.setParam('granularBlend', v);
      renderStomps();
    });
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

document.getElementById('btn-freeze-pad')!.addEventListener('click', () => {
  activeRig.granular.freeze = !activeRig.granular.freeze;
  engine.setParam('granularFreeze', activeRig.granular.freeze);
  renderFreezePad();
  if (activeTab === 'chain' && selectedEffect === 3) renderEditor();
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

document.getElementById('btn-editor-bypass')!.addEventListener('click', () => {
  toggleEffectBypass(selectedEffect);
});

document.getElementById('btn-save-preset')!.addEventListener('click', () => {
  presets[activePresetIdx] = structuredClone(activeRig);
  savePresets(presets);
  const btn = document.getElementById('btn-save-preset')!;
  btn.textContent = 'Saved!';
  setTimeout(() => {
    btn.textContent = 'Save to Active Slot';
  }, 1100);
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

// Engine & Global Controls
engine.onStatus = (msg) => {
  statusPill.textContent = msg;
  statusPill.classList.toggle('ready', msg !== 'Engine Stopped' && !msg.startsWith('Error:'));
};

engine.onMeters = (m: MeterSnapshot) => {
  (document.getElementById('in-meter') as HTMLDivElement).style.width = `${linToPct(m.inputPeak)}%`;
  (document.getElementById('out-meter') as HTMLDivElement).style.width = `${linToPct(m.outputPeak)}%`;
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
  el.textContent = res
    ? `${res.latencyMs.toFixed(2)} ms (${res.samples} samples)`
    : 'No pulse detected';
};

function syncEngineRunningUi(running: boolean, activeMode: InputSourceMode = 'mic'): void {
  engineRunning = running;
  btnStart.textContent = running ? 'Stop Audio Engine' : 'Start Audio Engine';
  btnStart.classList.toggle('primary', !running);
  btnStart.classList.toggle('danger', running);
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
});

btnKillWet.addEventListener('click', () => {
  engine.panicKillWet();
  activeRig.granular.freeze = false;
  renderFreezePad();
  if (activeTab === 'chain' && selectedEffect === 3) renderEditor();
  btnKillWet.classList.add('active');
  setTimeout(() => btnKillWet.classList.remove('active'), 250);
});

btnPanicMute.addEventListener('click', () => {
  isPanicMute = !isPanicMute;
  btnPanicMute.classList.toggle('active', isPanicMute);
  btnPanicMute.textContent = isPanicMute ? 'MUTED' : 'Panic Mute';
  engine.setParam('panicMute', isPanicMute);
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
