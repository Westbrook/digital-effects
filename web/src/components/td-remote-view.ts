import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import {
  CloudRemoteClient,
  RemoteCommand,
  RemoteStatePayload,
} from '../audio/remote-bridge';
import { consoleStyles } from './shared-styles';

/**
 * Lightweight, touch-first mobile stage controller opened via `?remote=<sessionId>`.
 * Intentionally never boots the WASM audio engine or requests a microphone on the phone.
 */
@customElement('td-remote-view')
export class TdRemoteView extends LitElement {
  static override styles = [
    consoleStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 100dvh;
        background: var(--en-color-canvas, #070a0f);
        color: var(--en-color-text, #edf2f7);
        padding: 12px;
        gap: 12px;
        max-width: 600px;
        margin: 0 auto;
        box-sizing: border-box;
      }

      header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding-bottom: 10px;
        border-bottom: 1px solid var(--en-color-line, #1f2a3b);
      }

      .brand {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }

      h1 {
        margin: 0;
        font-size: 0.96rem;
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }

      .session {
        font-family: var(--font-mono);
        font-size: 0.72rem;
        color: var(--en-color-text-muted, #8b9bb4);
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .section {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .label {
        font-family: var(--font-mono);
        font-size: 0.68rem;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--en-color-text-muted, #8b9bb4);
      }

      .grid-2 {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
      }

      .pad-btn {
        min-height: 60px;
        font-size: 0.88rem;
        font-weight: 700;
        letter-spacing: 0.04em;
        border-radius: 6px;
        border: 1px solid var(--en-color-boundary, #31415a);
        background: var(--en-color-surface, #0d121a);
        color: var(--en-color-text, #edf2f7);
        cursor: pointer;
        padding: 10px 12px;
        display: flex;
        align-items: center;
        justify-content: center;
        text-align: center;
        touch-action: manipulation;
        user-select: none;
        -webkit-tap-highlight-color: transparent;
      }

      .pad-btn:active {
        transform: scale(0.98);
      }

      .pad-btn:focus-visible {
        outline: 2px solid var(--en-color-focus, #38bdf8);
        outline-offset: 2px;
      }

      .pad-btn.active {
        background: #143229;
        border-color: #34d399;
        color: #d1fae5;
      }

      .pad-btn.warn {
        background: #3b2a10;
        border-color: #f5a623;
        color: #fef3c7;
      }

      .pad-btn.freeze {
        background: #142c3e;
        border-color: #38bdf8;
        color: #e0f2fe;
      }

      .pad-btn.danger {
        background: #3d181e;
        border-color: #f43f5e;
        color: #ffe4e6;
      }

      .pad-btn.selected {
        background: #193149;
        border-color: #38bdf8;
        color: #f0f9ff;
      }

      .waiting {
        padding: 16px;
        background: var(--en-color-surface, #0d121a);
        border: 1px solid var(--en-color-line, #1f2a3b);
        border-radius: 6px;
        font-size: 0.84rem;
        color: var(--en-color-text-muted, #8b9bb4);
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .footer-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-top: 6px;
        border-top: 1px solid var(--en-color-line, #1f2a3b);
      }
    `,
  ];

  @property({ type: String })
  sessionId = '';

  @state()
  private status: 'connecting' | 'connected' | 'offline' = 'connecting';

  @state()
  private remoteState: RemoteStatePayload | null = null;

  private client: CloudRemoteClient | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.sessionId) {
      this.client = new CloudRemoteClient(this.sessionId);
      this.client.onStatus = (s) => {
        this.status = s;
      };
      this.client.onState = (st) => {
        this.remoteState = st;
      };
      this.client.connect();
    }
  }

  override disconnectedCallback(): void {
    this.client?.disconnect();
    this.client = null;
    super.disconnectedCallback();
  }

  private send(cmd: RemoteCommand): void {
    void this.client?.sendCommand(cmd);
  }

  private exitRemote(): void {
    const url = new URL(window.location.href);
    url.searchParams.delete('remote');
    window.location.href = url.toString();
  }

  override render() {
    const st = this.remoteState;
    const badgeVariant =
      this.status === 'connected' ? 'success' : this.status === 'connecting' ? 'warning' : 'danger';
    const badgeText =
      this.status === 'connected' ? 'LIVE' : this.status === 'connecting' ? 'CONNECTING' : 'OFFLINE';

    return html`
      <header>
        <div class="brand">
          <h1>Trombone DSP Remote</h1>
          <span class="session">${this.sessionId}</span>
        </div>
        <en-badge size="small" variant=${badgeVariant} class="mono">${badgeText}</en-badge>
      </header>

      <section class="section" aria-label="Global stage actions">
        <span class="label">Stage Actions</span>
        <div class="grid-2">
          <button
            class="pad-btn ${st?.freeze ? 'freeze' : ''}"
            @click=${() => this.send({ action: 'toggleFreeze' })}
          >
            ${st?.freeze ? 'FREEZE: ON' : 'FREEZE: OFF'}
          </button>
          <button
            class="pad-btn"
            @click=${() => this.send({ action: 'killWet' })}
          >
            KILL WET
          </button>
          <button
            class="pad-btn ${st?.bypassAll ? 'warn' : ''}"
            @click=${() => this.send({ action: 'toggleBypassAll' })}
          >
            ${st?.bypassAll ? 'BYPASS: ON' : 'BYPASS ALL'}
          </button>
          <button
            class="pad-btn ${st?.panicMute ? 'danger' : ''}"
            @click=${() => this.send({ action: 'togglePanicMute' })}
          >
            ${st?.panicMute ? 'MUTED' : 'PANIC MUTE'}
          </button>
        </div>
      </section>

      ${st
        ? html`
            <section class="section" aria-label="Presets">
              <span class="label">Presets</span>
              <div class="grid-2">
                ${st.presets.map(
                  (p, idx) => html`
                    <button
                      class="pad-btn ${idx === st.activePresetIdx ? 'selected' : ''}"
                      @click=${() => this.send({ action: 'selectPreset', idx })}
                    >
                      ${idx + 1}. ${p.name}
                    </button>
                  `
                )}
              </div>
            </section>

            <section class="section" aria-label="Effect stompboxes">
              <span class="label">Effects</span>
              <div class="grid-2">
                ${st.stomps.map(
                  (fx) => html`
                    <button
                      class="pad-btn ${fx.bypassed ? '' : 'active'}"
                      @click=${() => this.send({ action: 'toggleStomp', id: fx.id })}
                    >
                      ${fx.name} · ${fx.bypassed ? 'OFF' : 'ON'}
                    </button>
                  `
                )}
              </div>
            </section>
          `
        : html`
            <div class="waiting">
              <span>
                Waiting for the host DSP rig to sync state. Make sure the desktop app is open on the
                <strong>I/O &amp; Remote</strong> tab with QR Pairing connected.
              </span>
              <en-button size="small" variant="secondary" @click=${() => this.send({ action: 'hello' })}>
                Request Sync
              </en-button>
            </div>
          `}

      <div class="footer-row">
        <en-button size="small" variant="secondary" @click=${() => this.client?.connect()}>
          Reconnect
        </en-button>
        <en-button size="small" variant="secondary" @click=${this.exitRemote}>
          Open Full Rig
        </en-button>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-remote-view': TdRemoteView;
  }
}
