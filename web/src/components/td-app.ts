import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement } from 'lit/decorators.js';
import { AppTab, linToDbText, linToPct, rigStore } from '../state/rig-store';
import { consoleStyles } from './shared-styles';
import './td-chain-view';
import './td-io-view';
import './td-perform-view';

/**
 * Root Trombone DSP Console shell.
 * Ultra-dense single-row command bar combining brand, engine status,
 * live IN/OUT telemetry meters, safety actions, and En Reve tabs.
 */
@customElement('td-app')
export class TdApp extends LitElement {
  static override styles = [
    consoleStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 100dvh;
        background: var(--en-color-canvas, #070a0f);
        color: var(--en-color-text, #edf2f7);
        padding:
          env(safe-area-inset-top)
          env(safe-area-inset-right)
          env(safe-area-inset-bottom)
          env(safe-area-inset-left);
      }

      /* Single-row compact command bar */
      .command-bar {
        display: grid;
        grid-template-columns: auto minmax(200px, 1fr) auto auto;
        align-items: center;
        gap: 12px;
        padding: 6px 12px;
        background: var(--en-color-surface, #0d121a);
        border-bottom: 1px solid var(--en-color-line, #1f2a3b);
      }

      @media (max-width: 1080px) {
        .command-bar {
          grid-template-columns: minmax(0, 1fr) auto;
          gap: 8px;
        }
        .meters-block {
          grid-column: 1 / -1;
          order: 3;
        }
        .safety-block {
          grid-column: 1 / -1;
          order: 4;
          justify-content: stretch;
        }
        .safety-block en-button-group {
          width: 100%;
        }
      }

      .brand {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }

      .brand-mark {
        width: 22px;
        height: 22px;
        border-radius: 5px;
        flex-shrink: 0;
      }

      .brand-text {
        display: flex;
        flex-direction: column;
        min-width: 0;
      }

      .brand-title {
        margin: 0;
        font-size: 0.86rem;
        font-weight: 700;
        letter-spacing: 0.07em;
        text-transform: uppercase;
        line-height: 1.1;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .brand-sub {
        font-family: var(--font-mono);
        font-size: 0.62rem;
        letter-spacing: 0.04em;
        color: var(--en-color-text-muted, #8b9bb4);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .meters-block {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
        align-items: center;
        gap: 10px;
        min-width: 0;
      }

      @media (max-width: 640px) {
        .meters-block {
          grid-template-columns: minmax(0, 1fr);
          gap: 4px;
        }
      }

      .meter-line {
        display: grid;
        grid-template-columns: 24px minmax(0, 1fr) 52px;
        align-items: center;
        gap: 6px;
        font-family: var(--font-mono);
        font-size: 0.66rem;
        font-variant-numeric: tabular-nums;
      }

      .meter-name {
        font-weight: 700;
        color: var(--en-color-text-muted, #8b9bb4);
      }

      .meter-db {
        text-align: right;
        color: var(--en-color-text, #edf2f7);
        white-space: nowrap;
      }

      .meter-in {
        --en-progress-color: var(--en-color-success-text, #34d399);
        --en-progress-size: 6px;
      }

      .meter-out {
        --en-progress-color: var(--en-color-action, #f5a623);
        --en-progress-size: 6px;
      }

      .meter-in.hot,
      .meter-out.hot {
        --en-progress-color: var(--en-color-danger-text, #f87171);
      }

      .led-cluster {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        flex-wrap: wrap;
      }

      .led-pair {
        display: flex;
        align-items: center;
        gap: 4px;
      }

      .status-mobile {
        display: none;
      }

      .engine-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        justify-content: flex-end;
        flex-shrink: 0;
      }

      @media (max-width: 640px) {
        .status-desktop {
          display: none;
        }
        .status-mobile {
          display: inline-flex;
        }
      }

      .safety-block {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        flex-shrink: 0;
      }

      .safety-block en-button-group {
        flex-shrink: 0;
      }

      .alert-wrap {
        padding: 0;
        border-bottom: 1px solid var(--en-color-line, #1f2a3b);
      }

      en-alert {
        display: block;
        --en-alert-background: #1a150b;
        --en-alert-border-color: #3a2e16;
        --en-alert-color: #fde68a;
      }

      en-alert::part(base) {
        border-radius: 0;
        border: 0;
        padding: 6px 12px;
        font-size: 0.76rem;
      }

      /* Edge-to-edge console tabs */
      en-tabs {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-height: 0;
      }

      en-tabs::part(tab-list) {
        padding: 0 12px;
        background: var(--en-color-surface, #0d121a);
        border-bottom: 1px solid var(--en-color-line, #1f2a3b);
        gap: 4px;
      }

      en-tabs::part(panels) {
        padding: 0;
        flex: 1;
        min-height: 0;
      }

      en-tab {
        --en-control-min-size: 36px;
      }

      en-tab-panel {
        padding: 0;
      }

      en-toast-region {
        position: fixed;
        right: 12px;
        bottom: max(12px, env(safe-area-inset-bottom));
        z-index: 50;
      }
    `,
  ];

  private readonly shell = new SignalController(this, () => ({
    running: rigStore.engineRunning.get(),
    ready: rigStore.engineReady.get(),
    status: rigStore.engineStatus.get(),
    tab: rigStore.activeTab.get(),
    bypassAll: rigStore.isBypassAll.get(),
    panicMute: rigStore.isPanicMute.get(),
    alertOpen: rigStore.safetyAlertOpen.get(),
    toasts: rigStore.toasts.get(),
    effectCount: rigStore.activeRig.chainOrder.length,
  }));

  private readonly meterState = new SignalController(this, () => rigStore.meters.get());

  override disconnectedCallback(): void {
    rigStore.dispose();
    super.disconnectedCallback();
  }

  private onTabChange(e: CustomEvent<{ proposed: string }>): void {
    if (e.target !== e.currentTarget) return;
    const next = e.detail.proposed as AppTab;
    if (next === 'perform' || next === 'chain' || next === 'io') {
      rigStore.activeTab.set(next);
    }
  }

  override render() {
    const s = this.shell.snapshot;
    const m = this.meterState.snapshot;
    const inPct = linToPct(m.inputPeak);
    const outPct = linToPct(m.outputPeak);

    return html`
      <header class="command-bar">
        <div class="brand">
          <img class="brand-mark" src="/favicon.svg" alt="" width="22" height="22" />
          <div class="brand-text">
            <h1 class="brand-title">Trombone DSP</h1>
            <span class="brand-sub">WASM · ${s.effectCount}-FX Console</span>
          </div>
        </div>

        <div class="meters-block" aria-label="Audio telemetry">
          <div class="meter-line">
            <span class="meter-name">IN</span>
            <en-progress-bar
              class="meter-in ${inPct > 92 ? 'hot' : ''}"
              label="Input peak level"
              max="100"
              .value=${inPct}
            ></en-progress-bar>
            <span class="meter-db">${linToDbText(m.inputPeak)}</span>
          </div>
          <div class="meter-line">
            <span class="meter-name">OUT</span>
            <en-progress-bar
              class="meter-out ${outPct > 92 ? 'hot' : ''}"
              label="Output peak level"
              max="100"
              .value=${outPct}
            ></en-progress-bar>
            <span class="meter-db">${linToDbText(m.outputPeak)}</span>
          </div>
          <div class="led-cluster">
            <div class="led-pair">
              <en-badge size="small" variant=${m.gateOpen ? 'success' : 'neutral'} class="mono">GATE</en-badge>
              <en-badge size="small" variant=${m.clipped ? 'danger' : 'neutral'} class="mono">CLIP</en-badge>
            </div>
            <en-badge size="small" variant=${s.ready ? 'success' : s.status.startsWith('Error:') ? 'danger' : 'neutral'} class="mono status-mobile">
              ${s.status}
            </en-badge>
          </div>
        </div>

        <div class="safety-block">
          <en-button-group size="small" joined label="Global signal controls">
            <en-toggle-button
              size="inherit"
              variant=${s.bypassAll ? 'primary' : 'secondary'}
              ?disabled=${!s.running}
              .pressed=${s.bypassAll}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                if (e.detail.proposed !== s.bypassAll) rigStore.toggleBypassAll();
              }}
            >Bypass</en-toggle-button>
            <en-button
              size="inherit"
              variant="secondary"
              ?disabled=${!s.running}
              @click=${() => rigStore.killWet()}
            >Kill Wet</en-button>
            <en-toggle-button
              size="inherit"
              variant=${s.panicMute ? 'danger' : 'secondary'}
              ?disabled=${!s.running}
              .pressed=${s.panicMute}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                if (e.detail.proposed !== s.panicMute) rigStore.togglePanicMute();
              }}
            >${s.panicMute ? 'MUTED' : 'Mute'}</en-toggle-button>
          </en-button-group>
        </div>

        <div class="engine-actions">
          <en-badge size="small" variant=${s.ready ? 'success' : s.status.startsWith('Error:') ? 'danger' : 'neutral'} class="mono status-desktop">
            ${s.status}
          </en-badge>
          <en-button
            size="small"
            variant=${s.running ? 'danger' : 'primary'}
            @click=${() => void rigStore.toggleEngine()}
          >${s.running ? 'Stop' : 'Start'}</en-button>
        </div>
      </header>

      ${s.alertOpen
        ? html`
            <div class="alert-wrap">
              <en-alert
                variant="warning"
                dismissible
                open
                dismiss-label="Dismiss safety notice"
                @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                  if (e.target !== e.currentTarget) return;
                  if (!e.detail.proposed) rigStore.safetyAlertOpen.set(false);
                }}
              >
                <en-icon slot="icon" name="warning"></en-icon>
                Wired headphones recommended — output boots muted at <strong>-60 dB</strong>. Start the engine, then raise Output Monitor Level in <strong>I/O &amp; Remote</strong>.
              </en-alert>
            </div>
          `
        : nothing}

      <en-tabs
        label="Console views"
        size="small"
        .value=${s.tab}
        @en-change=${this.onTabChange}
      >
        <en-tab
          slot="tab"
          id="tab-perform"
          value="perform"
          role="tab"
          aria-controls="panel-perform"
          aria-selected=${String(s.tab === 'perform')}
          tabindex=${s.tab === 'perform' ? '0' : '-1'}
        >Perform</en-tab>
        <en-tab
          slot="tab"
          id="tab-chain"
          value="chain"
          role="tab"
          aria-controls="panel-chain"
          aria-selected=${String(s.tab === 'chain')}
          tabindex=${s.tab === 'chain' ? '0' : '-1'}
        >Chain &amp; Edit</en-tab>
        <en-tab
          slot="tab"
          id="tab-io"
          value="io"
          role="tab"
          aria-controls="panel-io"
          aria-selected=${String(s.tab === 'io')}
          tabindex=${s.tab === 'io' ? '0' : '-1'}
        >I/O &amp; Remote</en-tab>

        <en-tab-panel
          slot="panel"
          id="panel-perform"
          value="perform"
          role="tabpanel"
          aria-labelledby="tab-perform"
          ?hidden=${s.tab !== 'perform'}
        >
          <td-perform-view></td-perform-view>
        </en-tab-panel>
        <en-tab-panel
          slot="panel"
          id="panel-chain"
          value="chain"
          role="tabpanel"
          aria-labelledby="tab-chain"
          ?hidden=${s.tab !== 'chain'}
        >
          <td-chain-view></td-chain-view>
        </en-tab-panel>
        <en-tab-panel
          slot="panel"
          id="panel-io"
          value="io"
          role="tabpanel"
          aria-labelledby="tab-io"
          ?hidden=${s.tab !== 'io'}
        >
          <td-io-view></td-io-view>
        </en-tab-panel>
      </en-tabs>

      <en-toast-region label="Console notifications" placement="bottom-end" max="3">
        ${s.toasts.map(
          (t) => html`
            <en-toast
              size="small"
              variant=${t.variant}
              duration="2400"
              open
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                if (!e.detail.proposed) rigStore.dismissToast(t.id);
              }}
            >${t.message}</en-toast>
          `
        )}
      </en-toast-region>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-app': TdApp;
  }
}
