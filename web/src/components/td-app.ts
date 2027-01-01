import type { CommandPaletteCommand } from '@en-reve/elements/command-palette.js';
import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement } from 'lit/decorators.js';
import type { EffectIdNum } from '../audio/presets';
import {
  AppTab,
  EFFECT_NAMES,
  getRigEffectBypass,
  linToDbText,
  linToPct,
  rigStore,
} from '../state/rig-store';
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
        position: sticky;
        inset-block-start: env(safe-area-inset-top, 0px);
        z-index: 40;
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
        align-items: center;
      }

      .alert-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px 12px;
        width: 100%;
      }

      .alert-msg {
        flex: 1 1 280px;
        min-width: 0;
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

      en-tab-panel::part(base) {
        padding: 0;
      }

      en-command-palette {
        --en-option-list-max-block-size: min(360px, 55dvh);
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
    paletteOpen: rigStore.paletteOpen.get(),
    toasts: rigStore.toasts.get(),
    outputGainDb: rigStore.conditioning.get().outputGainDb,
    rev: rigStore.rigRev.get(),
    presets: rigStore.presets.get(),
    showAll: rigStore.showAllInRack.get(),
    canUndo: rigStore.canUndo.get(),
    canRedo: rigStore.canRedo.get(),
    abSlot: rigStore.abSlot.get(),
    dirty: rigStore.isRigDirty.get(),
    effectCount: rigStore.activeRig.chainOrder.length,
    updateAvailable: rigStore.updateAvailable.get(),
    updateDismissed: rigStore.updateDismissed.get(),
    canInstallPwa: rigStore.canInstallPwa.get(),
  }));

  private readonly meterState = new SignalController(this, () => rigStore.meters.get());

  private readonly handleGlobalKeyDown = (e: KeyboardEvent): void => {
    const key = e.key.toLowerCase();
    const mod = e.metaKey || e.ctrlKey;

    if (mod && key === 'k') {
      e.preventDefault();
      rigStore.paletteOpen.set(!rigStore.paletteOpen.get());
      return;
    }

    if (rigStore.paletteOpen.get()) return;

    const path = e.composedPath();
    const inTextOrControl = path.some((node) => {
      if (!(node instanceof HTMLElement)) return false;
      const tag = node.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        tag === 'EN-SELECT' ||
        tag === 'EN-COMMAND-PALETTE' ||
        tag === 'TD-PIANO-KEYS'
      ) {
        return true;
      }
      return node.isContentEditable;
    });

    if (mod && key === 'z' && !inTextOrControl) {
      e.preventDefault();
      if (e.shiftKey) rigStore.redo();
      else rigStore.undo();
      return;
    }
    if (mod && key === 'y' && !inTextOrControl) {
      e.preventDefault();
      rigStore.redo();
      return;
    }

    if (mod || e.altKey || inTextOrControl) return;

    // Also skip single-key shortcuts if user is typing on a focused canvas/slider/button
    const topTarget = path[0];
    if (topTarget instanceof HTMLCanvasElement) return;

    if (key >= '1' && key <= '9') {
      const idx = Number(key) - 1;
      if (idx < rigStore.presets.get().length) {
        e.preventDefault();
        rigStore.selectPreset(idx);
      }
      return;
    }

    if (key === 'f') {
      e.preventDefault();
      rigStore.toggleFreeze();
    } else if (key === 't') {
      e.preventDefault();
      rigStore.tapMasterTempo();
    } else if (key === 'k' && rigStore.engineRunning.get()) {
      e.preventDefault();
      rigStore.killWet();
    } else if (key === 'b' && rigStore.engineRunning.get()) {
      e.preventDefault();
      rigStore.toggleBypassAll();
    } else if (key === 'm' && rigStore.engineRunning.get()) {
      e.preventDefault();
      rigStore.togglePanicMute();
    }
  };

  private cmdBarObserver?: ResizeObserver;

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('keydown', this.handleGlobalKeyDown);
  }

  protected override firstUpdated(): void {
    // Publish the sticky command bar's height so other sticky regions stack beneath it.
    const bar = this.renderRoot.querySelector<HTMLElement>('#cmd-bar');
    if (!bar) return;
    this.cmdBarObserver = new ResizeObserver(() => {
      document.documentElement.style.setProperty('--cmd-bar-height', `${bar.offsetHeight}px`);
    });
    this.cmdBarObserver.observe(bar);
  }

  override disconnectedCallback(): void {
    this.cmdBarObserver?.disconnect();
    document.documentElement.style.removeProperty('--cmd-bar-height');
    window.removeEventListener('keydown', this.handleGlobalKeyDown);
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

  private buildPaletteCommands(): readonly CommandPaletteCommand[] {
    const s = this.shell.snapshot;
    const rig = rigStore.activeRig;
    const commands: CommandPaletteCommand[] = [
      {
        action: 'engine:toggle',
        label: s.running ? 'Stop Audio Engine' : 'Start Audio Engine',
        keywords: ['audio', 'power', 'mic', 'start', 'stop'],
      },
      {
        action: 'monitor:unmute',
        label: 'Unmute Output Monitor (-12 dB Safe)',
        keywords: ['volume', 'gain', 'sound', 'hear', 'headphones', 'unmute'],
      },
      {
        action: 'monitor:mute',
        label: 'Mute Output Monitor (-60 dB)',
        keywords: ['silence', 'quiet', 'mute', 'safety'],
      },
      {
        action: 'perf:freeze',
        label: rig.granular.freeze ? 'Unlock Granular Freeze' : 'Lock Granular Freeze',
        keywords: ['hold', 'sustain', 'granular', 'drone'],
        shortcut: 'F',
      },
      {
        action: 'perf:tap',
        label: `Tap Master Tempo (${rigStore.tempoBpm.get()} BPM)`,
        keywords: ['bpm', 'clock', 'sync', 'delay', 'tempo'],
        shortcut: 'T',
      },
      {
        action: 'perf:automap',
        label: 'Auto-Map X/Y Pad to Active Effect',
        keywords: ['macro', 'xy', 'assign', 'pad'],
      },
      {
        action: 'signal:kill-wet',
        label: 'Kill All Wet Buffers (Keep Looper)',
        keywords: ['clear', 'panic', 'trails', 'tails', 'reverb', 'delay'],
        shortcut: 'K',
        disabled: !s.running,
      },
      {
        action: 'signal:bypass',
        label: s.bypassAll ? 'Disable Global Bypass' : 'Enable Global Bypass',
        keywords: ['dry', 'clean', 'bypass'],
        shortcut: 'B',
        disabled: !s.running,
      },
      {
        action: 'signal:panic-mute',
        label: s.panicMute ? 'Release Panic Mute' : 'Engage Panic Mute',
        keywords: ['silence', 'kill', 'mute'],
        shortcut: 'M',
        disabled: !s.running,
      },
      {
        action: 'rig:ab',
        label: `A/B Compare (Switch to Snapshot ${s.abSlot === 'A' ? 'B' : 'A'})`,
        keywords: ['compare', 'snapshot', 'ab', 'audition'],
      },
      {
        action: 'rig:undo',
        label: 'Undo Last Rig Edit',
        keywords: ['back', 'revert', 'history'],
        shortcut: '⌘Z',
        disabled: !s.canUndo,
      },
      {
        action: 'rig:redo',
        label: 'Redo Rig Edit',
        keywords: ['forward', 'history'],
        shortcut: '⇧⌘Z',
        disabled: !s.canRedo,
      },
      {
        action: 'rig:save',
        label: 'Save Edits to Active Preset',
        keywords: ['store', 'write', 'preset'],
      },
      {
        action: 'rig:revert',
        label: 'Revert Active Preset to Saved',
        keywords: ['discard', 'reset', 'preset'],
        disabled: !s.dirty,
      },
      {
        action: 'rack:show-all',
        label: s.showAll ? 'Effects Rack: Active Only' : `Effects Rack: Show All ${rig.chainOrder.length}`,
        keywords: ['filter', 'all', 'modules', 'rack'],
      },
      {
        action: 'tab:perform',
        label: 'View: Perform Console',
        keywords: ['presets', 'rack', 'xy', 'keys'],
      },
      {
        action: 'tab:chain',
        label: 'View: Chain & Edit Routing',
        keywords: ['order', 'reorder', 'inspector', 'routing'],
      },
      {
        action: 'tab:io',
        label: 'View: I/O, Conditioning & Remote',
        keywords: ['mic', 'input', 'monitor', 'latency', 'phone', 'file'],
      },
    ];

    s.presets.forEach((p, idx) => {
      commands.push({
        action: `preset:${idx}`,
        label: `Preset ${idx + 1}: ${p.name} (${p.tag})`,
        keywords: ['load', 'patch', p.tag.toLowerCase()],
        shortcut: String(idx + 1),
      });
    });

    rig.chainOrder.forEach((id) => {
      const bypassed = getRigEffectBypass(rig, id);
      const name = EFFECT_NAMES[id];
      commands.push({
        action: `fx-toggle:${id}`,
        label: `${bypassed ? 'Enable' : 'Bypass'} ${name}`,
        keywords: ['effect', 'stomp', bypassed ? 'on' : 'off'],
      });
      commands.push({
        action: `fx-inspect:${id}`,
        label: `Inspect ${name} (Chain & Edit)`,
        keywords: ['edit', 'open', 'effect'],
      });
    });

    return commands;
  }

  private onPaletteAction(e: CustomEvent<{ action: string }>): void {
    if (e.target !== e.currentTarget) return;
    const action = e.detail.action;
    rigStore.paletteOpen.set(false);

    if (action === 'engine:toggle') void rigStore.toggleEngine();
    else if (action === 'monitor:unmute') rigStore.unmuteMonitorSafe(-12);
    else if (action === 'monitor:mute') rigStore.setConditioning('outputGainDb', -60);
    else if (action === 'perf:freeze') rigStore.toggleFreeze();
    else if (action === 'perf:tap') rigStore.tapMasterTempo();
    else if (action === 'perf:automap') rigStore.autoMapXyToActiveEffect();
    else if (action === 'signal:kill-wet') rigStore.killWet();
    else if (action === 'signal:bypass') rigStore.toggleBypassAll();
    else if (action === 'signal:panic-mute') rigStore.togglePanicMute();
    else if (action === 'rig:ab') rigStore.toggleAbCompare();
    else if (action === 'rig:undo') rigStore.undo();
    else if (action === 'rig:redo') rigStore.redo();
    else if (action === 'rig:save') rigStore.saveActivePreset();
    else if (action === 'rig:revert') rigStore.revertPreset();
    else if (action === 'rack:show-all') rigStore.showAllInRack.set(!rigStore.showAllInRack.get());
    else if (action === 'tab:perform') rigStore.activeTab.set('perform');
    else if (action === 'tab:chain') rigStore.activeTab.set('chain');
    else if (action === 'tab:io') rigStore.activeTab.set('io');
    else if (action.startsWith('preset:')) {
      rigStore.selectPreset(Number(action.slice(7)));
    } else if (action.startsWith('fx-toggle:')) {
      rigStore.toggleEffectBypass(Number(action.slice(10)) as EffectIdNum);
    } else if (action.startsWith('fx-inspect:')) {
      const id = Number(action.slice(11)) as EffectIdNum;
      rigStore.selectedEffect.set(id);
      rigStore.activeTab.set('chain');
    }
  }

  override render() {
    const s = this.shell.snapshot;
    const m = this.meterState.snapshot;
    const inPct = linToPct(m.inputPeak);
    const outPct = linToPct(m.outputPeak);
    const monitorMuted = s.outputGainDb <= -50 || s.panicMute;

    return html`
      <header id="cmd-bar" class="command-bar">
        <div class="brand">
          <img class="brand-mark" src=${`${import.meta.env.BASE_URL}favicon.svg`} alt="" width="22" height="22" />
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
              id="btn-bypass"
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
              id="btn-kill-wet"
              size="inherit"
              variant="secondary"
              ?disabled=${!s.running}
              @click=${() => rigStore.killWet()}
            >Kill Wet</en-button>
            <en-toggle-button
              id="btn-mute"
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
          ${s.canInstallPwa
            ? html`
                <en-button
                  id="btn-install"
                  size="small"
                  variant="secondary"
                  aria-label="Install Trombone DSP app"
                  @click=${() => void rigStore.promptInstallPwa()}
                >Install</en-button>
              `
            : nothing}
          <en-button
            id="btn-palette"
            size="small"
            variant="secondary"
            aria-label="Open command palette (Command+K)"
            @click=${() => rigStore.paletteOpen.set(true)}
          >
            <en-icon slot="prefix" name="search"></en-icon>
            ⌘K
          </en-button>
          <en-button
            id="btn-engine"
            size="small"
            variant=${s.running ? 'danger' : 'primary'}
            @click=${() => void rigStore.toggleEngine()}
          >${s.running ? 'Stop' : 'Start'}</en-button>
        </div>
      </header>

      <en-tooltip for="btn-bypass" warmup-group="cmd-bar" arrow>
        <span slot="content">Bypass all ${s.effectCount} effects and pass dry input straight through (B)</span>
      </en-tooltip>
      <en-tooltip for="btn-kill-wet" warmup-group="cmd-bar" arrow>
        <span slot="content">Flush all delay, reverb, and granular tails to silence without stopping the Looper (K)</span>
      </en-tooltip>
      <en-tooltip for="btn-mute" warmup-group="cmd-bar" arrow>
        <span slot="content">Emergency panic mute — silences all audio output immediately (M)</span>
      </en-tooltip>
      ${s.canInstallPwa
        ? html`
            <en-tooltip for="btn-install" warmup-group="cmd-bar" arrow>
              <span slot="content">Install Trombone DSP as a standalone app for offline stage use</span>
            </en-tooltip>
          `
        : nothing}
      <en-tooltip for="btn-palette" warmup-group="cmd-bar" arrow>
        <span slot="content">Open Command Palette to search presets, effects, and actions (⌘K)</span>
      </en-tooltip>
      <en-tooltip for="btn-engine" warmup-group="cmd-bar" arrow>
        <span slot="content">${s.running ? 'Stop the WebAssembly DSP engine and release the microphone' : 'Start the WebAssembly DSP audio engine (requests microphone, or falls back to synth)'}</span>
      </en-tooltip>

      ${s.updateAvailable && !s.updateDismissed
        ? html`
            <div class="alert-wrap">
              <en-alert
                variant="info"
                dismissible
                open
                dismiss-label="Dismiss update notice"
                @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                  if (e.target !== e.currentTarget) return;
                  if (!e.detail.proposed) rigStore.dismissAppUpdate();
                }}
              >
                <div class="alert-row">
                  <span class="alert-msg">
                    A new version of <strong>Trombone DSP</strong> is available.
                  </span>
                  <en-button
                    id="btn-app-update"
                    size="small"
                    variant="primary"
                    @click=${() => rigStore.applyAppUpdate()}
                  >Update &amp; Reload</en-button>
                </div>
              </en-alert>
              <en-tooltip for="btn-app-update" arrow>
                <span slot="content">Activate the downloaded update and reload the app</span>
              </en-tooltip>
            </div>
          `
        : nothing}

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
                <div class="alert-row">
                  <span class="alert-msg">
                    Wired headphones recommended — output boots muted at <strong>-60 dB</strong>.
                  </span>
                  ${monitorMuted
                    ? html`
                        <en-button
                          id="btn-alert-unmute"
                          size="small"
                          variant="primary"
                          @click=${() => rigStore.unmuteMonitorSafe(-12)}
                        >Unmute (-12 dB)</en-button>
                      `
                    : nothing}
                </div>
              </en-alert>
              ${monitorMuted
                ? html`
                    <en-tooltip for="btn-alert-unmute" arrow>
                      <span slot="content">Raise output monitor from -60 dB to a safe -12 dB headphone level</span>
                    </en-tooltip>
                  `
                : nothing}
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

      <en-command-palette
        label="Command Palette"
        search-label="Jump to preset, effect, or action"
        placeholder="Type a preset, effect, or command..."
        empty-text="No matching console commands"
        .open=${s.paletteOpen}
        .commands=${this.buildPaletteCommands()}
        @en-action=${this.onPaletteAction}
        @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
          if (e.target !== e.currentTarget) return;
          rigStore.paletteOpen.set(e.detail.proposed);
        }}
      ></en-command-palette>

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
