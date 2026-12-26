import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement } from 'lit/decorators.js';
import { InputSourceMode } from '../audio/engine-client';
import { RemoteMode } from '../audio/remote-bridge';
import { rigStore } from '../state/rig-store';
import { consoleStyles } from './shared-styles';

/**
 * Dense I/O, Conditioning, Anti-Feedback Guard, Latency Diagnostics, and QR Phone Remote view.
 * Built with En Reve toggle-group, file-upload, switch, slider, button, badge, and qr-code.
 */
@customElement('td-io-view')
export class TdIoView extends LitElement {
  static override styles = [
    consoleStyles,
    css`
      :host {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 1px;
        background: var(--en-color-line, #1f2a3b);
      }

      @media (max-width: 900px) {
        :host {
          grid-template-columns: minmax(0, 1fr);
        }
      }

      .band {
        background: var(--en-color-surface, #0d121a);
        display: flex;
        flex-direction: column;
      }

      .band-body {
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .divider {
        border: 0;
        border-top: 1px solid var(--en-color-line, #1f2a3b);
        margin: 2px 0;
      }

      .subhead {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }

      .subhead-title {
        font-family: var(--font-mono);
        font-size: 0.68rem;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: var(--en-color-text-muted, #8b9bb4);
      }

      .notch-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        min-height: 24px;
      }

      .diag-table {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 1px;
        background: var(--en-color-line, #1f2a3b);
      }

      .diag-cell {
        padding: 8px 10px;
        background: var(--en-color-canvas, #070a0f);
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }

      .diag-cell.span-2 {
        grid-column: 1 / -1;
      }

      .diag-key {
        font-family: var(--font-mono);
        font-size: 0.62rem;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: var(--en-color-text-muted, #8b9bb4);
      }

      .diag-val {
        font-family: var(--font-mono);
        font-size: 0.78rem;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        color: var(--en-color-text, #edf2f7);
        overflow-wrap: anywhere;
      }

      .inline-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }

      .btn-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }

      .qr-layout {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        gap: 14px;
      }

      .qr-frame {
        flex-shrink: 0;
        padding: 8px;
        border-radius: 6px;
        background: #ffffff;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }

      /* Override En Reve theme tokens on the host so the internal SVG <rect> is pure white behind dark modules */
      en-qr-code {
        width: 148px;
        max-width: 100%;
        display: block;
        --en-color-surface: #ffffff;
        --en-color-text: #070a0f;
        --en-color-line: #ffffff;
        --en-color-text-muted: #334155;
      }

      en-qr-code::part(svg) {
        display: block;
        width: 148px;
        height: 148px;
        border: none;
      }

      en-qr-code::part(caption) {
        font-family: var(--font-mono);
        font-size: 0.64rem;
        color: #1f2a3b;
        text-align: center;
        margin-top: 2px;
      }

      .qr-details {
        flex: 1;
        min-width: 200px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .note {
        margin: 0;
        font-size: 0.78rem;
        line-height: 1.4;
        color: var(--en-color-text-muted, #8b9bb4);
      }

      code {
        font-family: var(--font-mono);
        font-size: 0.88em;
        color: var(--en-color-focus, #38bdf8);
      }

      en-file-upload {
        display: block;
        width: 100%;
      }
    `,
  ];

  private readonly state = new SignalController(this, () => ({
    running: rigStore.engineRunning.get(),
    source: rigStore.inputSource.get(),
    loadedFile: rigStore.loadedFileName.get(),
    cond: rigStore.conditioning.get(),
    diag: rigStore.diagnostics.get(),
    measured: rigStore.measuredLatency.get(),
    notches: rigStore.meters.get().notches ?? [],
    remoteMode: rigStore.remoteMode.get(),
    remoteSessionId: rigStore.remoteSessionId.get(),
    remoteStatus: rigStore.remoteStatus.get(),
    remoteUrl: rigStore.remoteLanUrl.get(),
  }));

  private onFileChange(e: CustomEvent<{ proposed: readonly File[] }>): void {
    if (e.target !== e.currentTarget) return;
    const file = e.detail.proposed[0];
    if (!file) return;
    void rigStore.loadAudioFile(file);
  }

  private async copyPairingUrl(url: string | null): Promise<void> {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      rigStore.notify('Pairing URL copied to clipboard', 'success');
    } catch {
      rigStore.notify('Copy failed — select URL manually', 'warning');
    }
  }

  override render() {
    const s = this.state.snapshot;
    const d = s.diag;
    const base = d?.baseLatencyMs != null ? `${d.baseLatencyMs.toFixed(1)} ms` : '?';
    const out = d?.outputLatencyMs != null ? `${d.outputLatencyMs.toFixed(1)} ms` : '?';
    const isConnected = s.remoteStatus === 'Connected';
    const isConnecting = s.remoteStatus === 'Connecting…';
    const remoteBadgeVariant = isConnected
      ? 'success'
      : isConnecting
        ? 'warning'
        : s.remoteStatus === 'Relay unavailable' || s.remoteStatus === 'Bridge error'
          ? 'danger'
          : 'neutral';

    return html`
      <!-- Input Source & Test Playback -->
      <section class="band" aria-label="Input source">
        <div class="section-bar">
          <h2 class="section-title">Input Source</h2>
          <en-badge size="small" variant=${s.running ? 'success' : 'neutral'} class="mono">
            ${s.running ? s.source.toUpperCase() : 'OFFLINE'}
          </en-badge>
        </div>
        <div class="band-body">
          <en-toggle-group
            size="small"
            joined
            label="Active signal source"
            ?disabled=${!s.running}
            .items=${[
              { value: 'mic', label: 'Live Mic' },
              { value: 'synth', label: 'Synth Loop' },
              { value: 'file', label: 'Audio File' },
              { value: 'keys', label: 'Keys' },
            ]}
            .value=${[s.source]}
            @en-change=${(e: CustomEvent<{ proposed: readonly string[] }>) => {
              if (e.target !== e.currentTarget) return;
              const next = e.detail.proposed[0] as InputSourceMode | undefined;
              if (next) void rigStore.selectInputSource(next);
            }}
          ></en-toggle-group>

          <en-file-upload
            size="small"
            label="Dry Test Loop (.WAV / .MP3)"
            choose-label="Choose audio file"
            drop-label=${s.loadedFile ? `Looping: ${s.loadedFile}` : 'Drop an audio file to loop through the DSP chain'}
            accept="audio/*"
            @en-change=${this.onFileChange}
          ></en-file-upload>
        </div>
      </section>

      <!-- Input Conditioning, Anti-Feedback & Monitor -->
      <section class="band" aria-label="Input conditioning and monitor">
        <div class="section-bar">
          <h2 class="section-title">Conditioning &amp; Monitor</h2>
          <en-switch
            size="small"
            label="Noise Gate"
            .checked=${s.cond.gateEnabled}
            @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
              if (e.target !== e.currentTarget) return;
              rigStore.setConditioning('gateEnabled', e.detail.proposed);
            }}
          ></en-switch>
        </div>
        <div class="band-body">
          <div id="cond-presets" class="inline-row">
            <en-button-group size="small" joined label="Input conditioning presets">
              <en-button
                id="cond-live"
                size="inherit"
                variant="secondary"
                @click=${() =>
                  rigStore.applyConditioningPreset('Trombone Live', {
                    inputTrimDb: 0,
                    hpfHz: 55,
                    gateThresholdDb: -52,
                    gateEnabled: true,
                  })}
              >Trombone Live</en-button>
              <en-button
                id="cond-soft"
                size="inherit"
                variant="secondary"
                @click=${() =>
                  rigStore.applyConditioningPreset('Soft Mic', {
                    inputTrimDb: 8,
                    hpfHz: 65,
                    gateThresholdDb: -60,
                    gateEnabled: true,
                  })}
              >Soft Mic (+8 dB)</en-button>
              <en-button
                id="cond-clean"
                size="inherit"
                variant="secondary"
                @click=${() =>
                  rigStore.applyConditioningPreset('Keys / Clean', {
                    inputTrimDb: 0,
                    hpfHz: 30,
                    gateEnabled: false,
                  })}
              >Keys / Clean</en-button>
            </en-button-group>
          </div>
          <en-slider
            size="small"
            label="Input Trim"
            min="-24" max="24" step="0.5" show-value
            .value=${s.cond.inputTrimDb}
            value-text=${`${s.cond.inputTrimDb.toFixed(1)} dB`}
            @dblclick=${() => rigStore.setConditioning('inputTrimDb', 0)}
            @en-change=${(e: CustomEvent<{ proposed: number }>) => {
              if (e.target !== e.currentTarget) return;
              rigStore.setConditioning('inputTrimDb', e.detail.proposed);
            }}
          ></en-slider>
          <en-slider
            size="small"
            label="High-Pass Filter (Sub-Cut)"
            min="20" max="160" step="1" show-value
            .value=${s.cond.hpfHz}
            value-text=${`${Math.round(s.cond.hpfHz)} Hz`}
            @dblclick=${() => rigStore.setConditioning('hpfHz', 50)}
            @en-change=${(e: CustomEvent<{ proposed: number }>) => {
              if (e.target !== e.currentTarget) return;
              rigStore.setConditioning('hpfHz', e.detail.proposed);
            }}
          ></en-slider>
          <en-slider
            size="small"
            label="Noise Gate Threshold"
            min="-80" max="-15" step="1" show-value
            ?disabled=${!s.cond.gateEnabled}
            .value=${s.cond.gateThresholdDb}
            value-text=${`${Math.round(s.cond.gateThresholdDb)} dB`}
            @dblclick=${() => rigStore.setConditioning('gateThresholdDb', -55)}
            @en-change=${(e: CustomEvent<{ proposed: number }>) => {
              if (e.target !== e.currentTarget) return;
              rigStore.setConditioning('gateThresholdDb', e.detail.proposed);
            }}
          ></en-slider>

          <hr class="divider" />

          <div class="subhead">
            <span class="subhead-title">Anti-Feedback Guard (4× Q18 Notch)</span>
            <en-switch
              size="small"
              label="Auto Notch"
              .checked=${s.cond.feedbackGuardEnabled}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                rigStore.setConditioning('feedbackGuardEnabled', e.detail.proposed);
              }}
            ></en-switch>
          </div>
          <en-slider
            size="small"
            label="Notch Sensitivity"
            min="0" max="1" step="0.01" show-value
            ?disabled=${!s.cond.feedbackGuardEnabled}
            .value=${s.cond.feedbackSensitivity}
            value-text=${`${Math.round(s.cond.feedbackSensitivity * 100)}%`}
            @dblclick=${() => rigStore.setConditioning('feedbackSensitivity', 0.5)}
            @en-change=${(e: CustomEvent<{ proposed: number }>) => {
              if (e.target !== e.currentTarget) return;
              rigStore.setConditioning('feedbackSensitivity', e.detail.proposed);
            }}
          ></en-slider>
          <div class="inline-row">
            <div class="notch-row" aria-live="polite">
              ${s.notches.length > 0
                ? s.notches.map(
                    (hz) => html`<en-badge size="small" variant="warning" class="mono">${hz} Hz</en-badge>`
                  )
                : html`<span class="note">${s.cond.feedbackGuardEnabled ? 'Listening for howling peaks…' : 'Off (enable for live stage amps)'}</span>`}
            </div>
            <en-button
              id="btn-clear-notches"
              size="small"
              variant="secondary"
              ?disabled=${s.notches.length === 0}
              @click=${() => rigStore.clearNotches()}
            >Clear Notches</en-button>
          </div>

          <hr class="divider" />

          <en-toggle-group
            size="small"
            joined
            allow-empty
            label="Monitor Level Quick Snap"
            .items=${[
              { value: '-60', label: 'Mute' },
              { value: '-18', label: '-18 dB' },
              { value: '-12', label: '-12 dB' },
              { value: '-6', label: '-6 dB' },
              { value: '0', label: '0 dB' },
            ]}
            .value=${[-60, -18, -12, -6, 0].includes(s.cond.outputGainDb) ? [String(s.cond.outputGainDb)] : []}
            @en-change=${(e: CustomEvent<{ proposed: readonly string[] }>) => {
              if (e.target !== e.currentTarget) return;
              const v = e.detail.proposed[0];
              if (v === undefined) return;
              const db = Number(v);
              if (db > -50) rigStore.unmuteMonitorSafe(db);
              else rigStore.setConditioning('outputGainDb', db);
            }}
          ></en-toggle-group>
          <en-slider
            size="small"
            label="Output Monitor Level"
            min="-60" max="6" step="0.5" show-value
            .value=${s.cond.outputGainDb}
            value-text=${`${s.cond.outputGainDb.toFixed(1)} dB`}
            @dblclick=${() => rigStore.unmuteMonitorSafe(-12)}
            @en-change=${(e: CustomEvent<{ proposed: number }>) => {
              if (e.target !== e.currentTarget) return;
              rigStore.setConditioning('outputGainDb', e.detail.proposed);
            }}
          ></en-slider>
        </div>
      </section>

      <!-- CoreAudio & Latency Diagnostics -->
      <section class="band" aria-label="Latency diagnostics">
        <div class="section-bar">
          <h2 class="section-title">CoreAudio &amp; Latency</h2>
          <en-button
            id="btn-loopback"
            size="small"
            variant="secondary"
            ?disabled=${!s.running}
            @click=${() => rigStore.triggerLoopbackProbe()}
          >Measure Loopback</en-button>
        </div>
        <div class="diag-table">
          <div class="diag-cell">
            <span class="diag-key">Sample Rate</span>
            <span class="diag-val">${d ? `${d.sampleRate} Hz` : '—'}</span>
          </div>
          <div class="diag-cell">
            <span class="diag-key">Est. Round-Trip</span>
            <span class="diag-val">${d?.estimatedRoundTripMs != null ? `~${d.estimatedRoundTripMs.toFixed(1)} ms` : 'Unavailable'}</span>
          </div>
          <div class="diag-cell">
            <span class="diag-key">Base / Output Latency</span>
            <span class="diag-val">${d ? `${base} / ${out}` : '—'}</span>
          </div>
          <div class="diag-cell">
            <span class="diag-key">Measured Loopback</span>
            <span class="diag-val">${s.measured}</span>
          </div>
          <div class="diag-cell span-2">
            <span class="diag-key">Echo Cancel / AGC / NS</span>
            <span class="diag-val">${d ? (d.echoCancellation === null ? 'No mic' : `AEC:${d.echoCancellation}  NS:${d.noiseSuppression}  AGC:${d.autoGainControl}`) : '—'}</span>
          </div>
          <div class="diag-cell span-2">
            <span class="diag-key">Active Mic Device</span>
            <span class="diag-val">${d?.micLabel ?? 'None'}</span>
          </div>
        </div>
      </section>

      <!-- Phone Remote & QR Code Pairing -->
      <section class="band" aria-label="Phone remote and QR pairing">
        <div class="section-bar">
          <h2 class="section-title">Phone Remote &amp; QR Pairing</h2>
          <en-badge size="small" variant=${remoteBadgeVariant} class="mono">${s.remoteStatus}</en-badge>
        </div>
        <div class="band-body">
          <en-toggle-group
            size="small"
            joined
            label="Pairing mode"
            .items=${[
              { value: 'cloud', label: 'GitHub Pages Live' },
              { value: 'lan', label: 'LAN Bridge' },
            ]}
            .value=${[s.remoteMode]}
            @en-change=${(e: CustomEvent<{ proposed: readonly string[] }>) => {
              if (e.target !== e.currentTarget) return;
              const next = e.detail.proposed[0] as RemoteMode | undefined;
              if (next) rigStore.setRemoteMode(next);
            }}
          ></en-toggle-group>

          <div class="qr-layout">
            ${s.remoteUrl
              ? html`
                  <div class="qr-frame">
                    <en-qr-code
                      value=${s.remoteUrl}
                      label="Scan with phone camera to open remote controller"
                      error-correction="M"
                      quiet-zone="2"
                    >
                      ${s.remoteMode === 'cloud' ? s.remoteSessionId : 'LAN REMOTE'}
                    </en-qr-code>
                  </div>
                `
              : nothing}
            <div class="qr-details">
              <p class="note">
                ${s.remoteMode === 'cloud'
                  ? html`Click <strong>Connect Relay</strong>, then scan the QR code on your phone to open a touch remote right on GitHub Pages (no local server required, uses an ephemeral <code>ntfy.sh</code> session relay).`
                  : html`Run <code>npm run remote</code> inside <code>web/</code> on your host computer, then click <strong>Connect Bridge</strong> to display the offline Wi-Fi QR code.`}
              </p>
              <div class="btn-row">
                ${isConnected || isConnecting
                  ? html`<en-button id="btn-remote-disc" size="small" variant="secondary" @click=${() => rigStore.disconnectRemote()}>Disconnect</en-button>`
                  : html`<en-button id="btn-remote" size="small" variant="primary" @click=${() => rigStore.connectRemote()}>
                      ${s.remoteMode === 'cloud' ? 'Connect Relay' : 'Connect Bridge'}
                    </en-button>`}
                <en-button
                  id="btn-remote-copy"
                  size="small"
                  variant="secondary"
                  ?disabled=${!s.remoteUrl}
                  @click=${() => void this.copyPairingUrl(s.remoteUrl)}
                >Copy URL</en-button>
                ${s.remoteMode === 'cloud'
                  ? html`<en-button
                      id="btn-remote-new"
                      size="small"
                      variant="secondary"
                      @click=${() => rigStore.regenerateRemoteSession()}
                    >New Code</en-button>`
                  : nothing}
              </div>
              <div class="diag-table">
                <div class="diag-cell span-2">
                  <span class="diag-key">Pairing URL</span>
                  <span class="diag-val">${s.remoteUrl ?? '—'}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <en-tooltip for="cond-live" warmup-group="cond-presets" arrow>
        <span slot="content">0 dB trim, 55 Hz sub-cut HPF, noise gate ON (-52 dB) for live trombone mics</span>
      </en-tooltip>
      <en-tooltip for="cond-soft" warmup-group="cond-presets" arrow>
        <span slot="content">+8 dB trim, 65 Hz HPF, gentle gate (-60 dB) for quiet or distant microphones</span>
      </en-tooltip>
      <en-tooltip for="cond-clean" warmup-group="cond-presets" arrow>
        <span slot="content">0 dB trim, 30 Hz HPF, noise gate OFF for built-in piano keys or dry audio files</span>
      </en-tooltip>
      <en-tooltip for="btn-clear-notches" arrow>
        <span slot="content">Remove all active auto-feedback notch filters and reset howling detection</span>
      </en-tooltip>
      <en-tooltip for="btn-loopback" arrow>
        <span slot="content">Emit a short test click to measure real hardware audio round-trip latency</span>
      </en-tooltip>
      ${isConnected || isConnecting
        ? html`<en-tooltip for="btn-remote-disc" arrow>
            <span slot="content">Close the active remote pairing session</span>
          </en-tooltip>`
        : html`<en-tooltip for="btn-remote" arrow>
            <span slot="content">${s.remoteMode === 'cloud' ? 'Start the HTTPS/WSS phone relay so scanned QR controls update this rig live' : 'Connect to the local Node WebSocket bridge on port 5174 for offline Wi-Fi control'}</span>
          </en-tooltip>`}
      <en-tooltip for="btn-remote-copy" arrow>
        <span slot="content">Copy the phone pairing URL to clipboard</span>
      </en-tooltip>
      ${s.remoteMode === 'cloud'
        ? html`<en-tooltip for="btn-remote-new" arrow>
            <span slot="content">Generate a fresh random session ID and QR code</span>
          </en-tooltip>`
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-io-view': TdIoView;
  }
}
