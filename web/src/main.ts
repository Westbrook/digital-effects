import './style.css';
import { DspEngineClient, AudioDiagnostics, MeterSnapshot, InputSourceMode } from './audio/engine-client';

const engine = new DspEngineClient();

const app = document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML = `
  <div class="shell">
    <header>
      <div>
        <h1>Trombone DSP — Phase 0 Latency &amp; Signal Bench</h1>
        <p class="subtitle">Rust WASM AudioWorklet &bull; macOS CoreAudio Verification</p>
      </div>
      <div id="status-pill" class="status-pill">Engine Stopped</div>
    </header>

    <div class="safety-banner">
      <strong>Headphone Safety:</strong> Use <strong>wired headphones</strong> (never laptop speakers or Bluetooth) when testing live mic input. Output monitor boots at <strong>-60 dB (muted)</strong>—raise Output Level after starting.
    </div>

    <div class="card">
      <h2>Engine &amp; Safety Controls</h2>
      <div class="action-row">
        <button id="btn-start" class="primary">Start Audio Engine</button>
        <button id="btn-bypass" disabled>Bypass DSP</button>
        <button id="btn-probe-delay" disabled>220ms Slapback Probe</button>
        <button id="btn-panic" class="danger" disabled>Panic Mute</button>
      </div>

      <div class="action-row">
        <button id="src-mic" class="active" disabled>Live Mic</button>
        <button id="src-synth" disabled>Brass Synth Loop</button>
        <label class="file-label">
          <span id="file-label-text">Load Dry .WAV / .MP3</span>
          <input id="file-input" type="file" accept="audio/*" />
        </label>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <h2>Meters &amp; Signal Guard</h2>
        <div class="meter-row">
          <div class="meter-label"><span>Input (Post-Trim)</span><span id="in-db">-inf dB</span></div>
          <div class="meter-track"><div id="in-meter" class="meter-fill"></div></div>
        </div>
        <div class="meter-row">
          <div class="meter-label"><span>Output (Post-Limiter -0.5 dBFS)</span><span id="out-db">-inf dB</span></div>
          <div class="meter-track"><div id="out-meter" class="meter-fill"></div></div>
        </div>
        <div class="led-strip">
          <div id="led-gate" class="led"><span class="led-dot"></span><span>Noise Gate Open</span></div>
          <div id="led-clip" class="led clip"><span class="led-dot"></span><span>Input Clip</span></div>
        </div>
      </div>

      <div class="card">
        <h2>Input Conditioning</h2>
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
    </div>

    <div class="card">
      <h2>macOS Browser &amp; Latency Diagnostics</h2>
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
  </div>
`;

const statusPill = document.getElementById('status-pill')!;
const btnStart = document.getElementById('btn-start') as HTMLButtonElement;
const btnBypass = document.getElementById('btn-bypass') as HTMLButtonElement;
const btnProbeDelay = document.getElementById('btn-probe-delay') as HTMLButtonElement;
const btnPanic = document.getElementById('btn-panic') as HTMLButtonElement;
const btnLoopback = document.getElementById('btn-loopback') as HTMLButtonElement;

const srcMic = document.getElementById('src-mic') as HTMLButtonElement;
const srcSynth = document.getElementById('src-synth') as HTMLButtonElement;
const fileInput = document.getElementById('file-input') as HTMLInputElement;
const fileLabelText = document.getElementById('file-label-text')!;

let isBypass = false;
let isPanic = false;
let isProbeDelay = false;

function linToDbText(lin: number): string {
  if (lin <= 0.0001) return '-inf dB';
  return `${(20 * Math.log10(lin)).toFixed(1)} dB`;
}

function linToPct(lin: number): number {
  const db = 20 * Math.log10(Math.max(lin, 1e-4));
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
}

engine.onStatus = (msg) => {
  statusPill.textContent = msg;
  statusPill.classList.add('ready');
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
  if (!res) {
    el.textContent = 'No loopback pulse detected (bring mic near headphones/speaker)';
  } else {
    el.textContent = `${res.latencyMs.toFixed(2)} ms (${res.samples} samples)`;
  }
};

btnStart.addEventListener('click', async () => {
  try {
    await engine.start();
    btnStart.textContent = 'Audio Running';
    btnStart.disabled = true;
    [btnBypass, btnProbeDelay, btnPanic, btnLoopback, srcMic, srcSynth].forEach((b) => {
      b.disabled = false;
    });
  } catch (err) {
    statusPill.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
  }
});

btnBypass.addEventListener('click', () => {
  isBypass = !isBypass;
  btnBypass.classList.toggle('active', isBypass);
  engine.setParam('bypass', isBypass);
});

btnProbeDelay.addEventListener('click', () => {
  isProbeDelay = !isProbeDelay;
  btnProbeDelay.classList.toggle('active', isProbeDelay);
  engine.setParam('probeDelayEnabled', isProbeDelay);
});

btnPanic.addEventListener('click', () => {
  isPanic = !isPanic;
  btnPanic.classList.toggle('active', isPanic);
  btnPanic.textContent = isPanic ? 'MUTED (Click to Unmute)' : 'Panic Mute';
  engine.setParam('panicMute', isPanic);
});

btnLoopback.addEventListener('click', () => {
  document.getElementById('diag-measured')!.textContent = 'Listening for pulse...';
  engine.triggerLoopbackProbe();
});

async function selectSource(mode: InputSourceMode) {
  srcMic.classList.toggle('active', mode === 'mic');
  srcSynth.classList.toggle('active', mode === 'synth');
  await engine.setInputSource(mode);
}

srcMic.addEventListener('click', () => void selectSource('mic'));
srcSynth.addEventListener('click', () => void selectSource('synth'));

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  const label = await engine.loadAudioFile(file);
  fileLabelText.textContent = `Looping: ${label}`;
  await selectSource('file');
});

const bindSlider = (
  id: string,
  valId: string,
  param: string,
  unit: string,
  decimals = 1
) => {
  const el = document.getElementById(id) as HTMLInputElement;
  const valEl = document.getElementById(valId)!;
  el.addEventListener('input', () => {
    const v = parseFloat(el.value);
    valEl.textContent = `${v.toFixed(decimals)} ${unit}`;
    engine.setParam(param, v);
  });
};

bindSlider('ctrl-trim', 'val-trim', 'inputTrimDb', 'dB', 1);
bindSlider('ctrl-hpf', 'val-hpf', 'hpfHz', 'Hz', 0);
bindSlider('ctrl-gate', 'val-gate', 'gateThresholdDb', 'dB', 0);
bindSlider('ctrl-out', 'val-out', 'outputGainDb', 'dB', 1);
