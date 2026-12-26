import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { LitElement, css, html } from 'lit';
import { customElement } from 'lit/decorators.js';
import { EFFECT_NAMES, EFFECT_SHORT_NAMES, getRigEffectBypass, rigStore } from '../state/rig-store';
import { consoleStyles } from './shared-styles';
import './td-effect-panel';
import './td-piano-keys';
import './td-xy-pad';

/**
 * Dense Perform console layout:
 * - Full-width 9-preset strip (no orphan slots on desktop)
 * - Compact 13-effect dock showing the entire signal chain status at once
 * - Hairline-divided active effects rack (zero nested cards)
 * - Docked right Performance rail (Freeze + X/Y macro pad)
 */
@customElement('td-perform-view')
export class TdPerformView extends LitElement {
  static override styles = [
    consoleStyles,
    css`
      :host {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 296px;
        background: var(--en-color-line, #1f2a3b);
        gap: 1px;
        min-height: 0;
        align-items: stretch;
      }

      @media (max-width: 1080px) {
        :host {
          grid-template-columns: minmax(0, 1fr);
        }
      }

      .main-col {
        display: flex;
        flex-direction: column;
        background: var(--en-color-line, #1f2a3b);
        gap: 1px;
        min-width: 0;
      }

      .perf-rail {
        display: flex;
        flex-direction: column;
        background: var(--en-color-surface, #0d121a);
        min-width: 0;
      }

      .perf-sticky {
        position: sticky;
        top: 0;
        max-height: 100dvh;
        overflow-y: auto;
        overscroll-behavior: contain;
        display: flex;
        flex-direction: column;
      }

      .perf-body {
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      @media (max-width: 1080px) {
        .perf-sticky {
          position: static;
          max-height: none;
          overflow: visible;
        }
      }

      @media (max-width: 720px) {
        .perf-rail {
          order: -1;
        }
      }

      .band {
        background: var(--en-color-surface, #0d121a);
        min-width: 0;
      }

      /* 9 presets across one row on wide displays — zero wasted cells */
      .preset-strip {
        display: grid;
        grid-template-columns: repeat(9, minmax(0, 1fr));
        gap: 1px;
        background: var(--en-color-line, #1f2a3b);
      }

      @media (max-width: 1280px) {
        .preset-strip {
          grid-template-columns: repeat(3, minmax(0, 1fr));
        }
      }

      @media (max-width: 480px) {
        .preset-strip {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }

      .preset-btn {
        appearance: none;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        justify-content: center;
        gap: 2px;
        min-height: 44px;
        padding: 5px 7px;
        border: 0;
        background: var(--en-color-canvas, #070a0f);
        color: var(--en-color-text, #edf2f7);
        text-align: left;
        cursor: pointer;
        font-family: inherit;
        touch-action: manipulation;
        transition: background-color 120ms ease, color 120ms ease;
      }

      @media (hover: hover) {
        .preset-btn:hover {
          background: var(--en-color-surface-subtle, #111824);
        }
      }

      .preset-btn:focus-visible {
        outline: 2px solid var(--en-color-focus, #38bdf8);
        outline-offset: -2px;
      }

      /* Balanced full-fill selection (no unbalanced border or glow) */
      .preset-btn[aria-pressed='true'] {
        background: var(--en-color-selected, #142c3e);
        color: #f0f9ff;
      }

      .preset-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        width: 100%;
      }

      .preset-num {
        font-family: var(--font-mono);
        font-size: 0.56rem;
        color: var(--en-color-text-muted, #8b9bb4);
        opacity: 0.7;
        flex-shrink: 0;
      }

      .preset-btn[aria-pressed='true'] .preset-num {
        color: var(--en-color-focus, #38bdf8);
        opacity: 1;
      }

      .preset-tag {
        font-family: var(--font-mono);
        font-size: 0.56rem;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--en-color-text-muted, #8b9bb4);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 100%;
      }

      .preset-btn[aria-pressed='true'] .preset-tag {
        color: var(--en-color-focus, #38bdf8);
      }

      .preset-name {
        font-size: 0.69rem;
        font-weight: 600;
        line-height: 1.15;
        overflow-wrap: anywhere;
      }

      .bar-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        justify-content: flex-end;
      }

      /* Signal Dock: compact horizontal overview of all 13 effects */
      .dock-strip {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
        padding: 8px 12px;
        background: var(--en-color-surface, #0d121a);
      }

      .dock-chip {
        min-height: 28px;
      }

      /* Hairline-ruled active effects grid — zero nested bordered boxes */
      .rack-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
        gap: 1px;
        background: var(--en-color-line, #1f2a3b);
        flex: 1;
      }

      .rack-empty {
        grid-column: 1 / -1;
        padding: 28px 16px;
        text-align: center;
        font-size: 0.82rem;
        color: var(--en-color-text-muted, #8b9bb4);
        background: var(--en-color-canvas, #070a0f);
      }

      .perf-top-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        gap: 6px;
      }

      .freeze-btn {
        display: block;
        width: 100%;
        --en-control-min-size: 34px;
      }

      .freeze-btn::part(control) {
        width: 100%;
        justify-content: center;
      }

      .tempo-group {
        flex-shrink: 0;
      }

      .tempo-group en-button {
        --en-control-min-size: 34px;
        --en-button-inline-padding: 7px;
      }

      .tempo-tap {
        font-family: var(--font-mono);
        font-variant-numeric: tabular-nums;
      }
    `,
  ];

  private readonly state = new SignalController(this, () => ({
    presets: rigStore.presets.get(),
    activePresetIdx: rigStore.activePresetIdx.get(),
    rev: rigStore.rigRev.get(),
    showAll: rigStore.showAllInRack.get(),
    minimized: rigStore.minimizedEffects.get(),
    rackIds: rigStore.rackEffectIds.get(),
    activeIds: rigStore.activeEffectIds.get(),
    freeze: rigStore.freezeLocked.get(),
    dirty: rigStore.isRigDirty.get(),
    canUndo: rigStore.canUndo.get(),
    canRedo: rigStore.canRedo.get(),
    abSlot: rigStore.abSlot.get(),
    bpm: rigStore.tempoBpm.get(),
  }));

  override render() {
    const s = this.state.snapshot;
    const rig = rigStore.activeRig;
    const total = rig.chainOrder.length;
    const trailingIds = new Set([2, 3, 8, 9, 10]);

    return html`
      <div class="main-col">
        <!-- Preset Bank -->
        <section class="band" aria-label="Preset bank">
          <div class="section-bar">
            <h2 class="section-title">Presets (${s.presets.length})</h2>
            <div id="preset-actions" class="bar-actions">
              <en-button-group size="small" joined label="Edit history">
                <en-button
                  id="btn-undo"
                  size="inherit"
                  variant="secondary"
                  icon-only
                  ?disabled=${!s.canUndo}
                  @click=${() => rigStore.undo()}
                >
                  <en-icon slot="prefix" name="undo"></en-icon>
                  <span slot="label">Undo last edit</span>
                </en-button>
                <en-button
                  id="btn-redo"
                  size="inherit"
                  variant="secondary"
                  icon-only
                  ?disabled=${!s.canRedo}
                  @click=${() => rigStore.redo()}
                >
                  <en-icon slot="prefix" name="redo"></en-icon>
                  <span slot="label">Redo edit</span>
                </en-button>
              </en-button-group>

              <en-button-group size="small" joined label="Snapshot compare and save">
                <en-toggle-button
                  id="btn-ab"
                  size="inherit"
                  class=${s.abSlot === 'B' ? 'state-min' : 'state-off'}
                  variant="secondary"
                  aria-label=${`A/B snapshot compare, currently on ${s.abSlot}`}
                  .pressed=${s.abSlot === 'B'}
                  @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                    if (e.target !== e.currentTarget) return;
                    rigStore.toggleAbCompare();
                  }}
                >A/B · ${s.abSlot}</en-toggle-button>
                <en-button
                  id="btn-revert"
                  size="inherit"
                  variant="secondary"
                  ?disabled=${!s.dirty}
                  @click=${() => rigStore.revertPreset()}
                >Revert</en-button>
                <en-button
                  id="btn-save"
                  size="inherit"
                  variant=${s.dirty ? 'primary' : 'secondary'}
                  @click=${() => rigStore.saveActivePreset()}
                >${s.dirty ? 'Save *' : 'Save Active'}</en-button>
              </en-button-group>
            </div>
          </div>
          <div class="preset-strip">
            ${s.presets.map(
              (preset, idx) => html`
                <button
                  type="button"
                  class="preset-btn"
                  aria-pressed=${idx === s.activePresetIdx}
                  @click=${() => rigStore.selectPreset(idx)}
                >
                  <span class="preset-head">
                    <span class="preset-tag">${preset.tag}</span>
                    <span class="preset-num" aria-hidden="true">${idx + 1}</span>
                  </span>
                  <span class="preset-name">${preset.name}</span>
                </button>
              `
            )}
          </div>
        </section>

        <!-- Full Signal Chain Dock -->
        <section class="band" aria-label="Signal chain dock">
          <div class="section-bar">
            <h2 class="section-title">
              Signal Chain · ${s.activeIds.length}/${total} Active
            </h2>
            <en-toggle-button
              id="btn-show-all"
              size="small"
              variant="secondary"
              .pressed=${s.showAll}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                rigStore.showAllInRack.set(e.detail.proposed);
              }}
            >${s.showAll ? 'Active Only' : `Show All ${total}`}</en-toggle-button>
          </div>
          <div id="dock-strip" class="dock-strip">
            ${rig.chainOrder.map((id) => {
              const bypassed = getRigEffectBypass(rig, id);
              const isMin = s.minimized.has(id);
              const stateCls = !bypassed ? (isMin ? 'state-min' : 'state-on') : 'state-off';
              return html`
                <en-toggle-button
                  id=${`dock-fx-${id}`}
                  class="dock-chip ${stateCls}"
                  size="small"
                  variant="secondary"
                  .pressed=${!bypassed}
                  aria-label=${bypassed
                    ? `Enable ${EFFECT_NAMES[id]}`
                    : isMin
                      ? `Expand ${EFFECT_NAMES[id]}`
                      : `Bypass ${EFFECT_NAMES[id]}`}
                  @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                    if (e.target !== e.currentTarget) return;
                    if (!bypassed && isMin) {
                      e.preventDefault();
                      rigStore.activateAndExpand(id);
                    } else if (e.detail.proposed === bypassed) {
                      rigStore.toggleEffectBypass(id);
                    }
                  }}
                >${EFFECT_SHORT_NAMES[id]}</en-toggle-button>
              `;
            })}
          </div>
        </section>

        <!-- Hairline-divided Active Effects Rack -->
        <section class="band" aria-label="Active effects rack" style="flex:1;display:flex;flex-direction:column;">
          <div class="section-bar">
            <h2 class="section-title">Effects Rack</h2>
            <span class="mono muted" style="font-size:0.68rem;">${s.rackIds.length} visible · dbl-click slider to reset</span>
          </div>
          <div class="rack-grid">
            ${s.rackIds.length === 0
              ? html`<div class="rack-empty">
                  ${s.activeIds.length === 0
                    ? `All effects bypassed. Enable any module above or toggle "Show All ${total}".`
                    : 'All active effects are minimized. Select an active pill above to expand.'}
                </div>`
              : s.rackIds.map(
                  (id) => html`
                    <td-effect-panel
                      .effectId=${id}
                      layout="rack"
                      allowMinimize
                    ></td-effect-panel>
                  `
                )}
          </div>
        </section>
      </div>

      <!-- Docked Performance Rail -->
      <aside class="perf-rail" aria-label="Performance macros">
        <div class="perf-sticky">
          <div class="section-bar">
            <h2 class="section-title">Performance</h2>
            <en-badge size="small" variant=${s.freeze ? 'accent' : 'neutral'} class="mono">
              ${s.freeze ? 'LOCKED' : 'LIVE'}
            </en-badge>
          </div>
          <div class="perf-body">
            <div id="perf-top" class="perf-top-row">
              <en-toggle-button
                id="btn-freeze"
                class="freeze-btn ${s.freeze ? 'state-freeze' : 'state-off'}"
                size="small"
                variant="secondary"
                .pressed=${s.freeze}
                @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.detail.proposed !== s.freeze) rigStore.toggleFreeze();
                }}
              >${s.freeze ? 'FREEZE ON' : 'Freeze'}</en-toggle-button>
              <en-button-group class="tempo-group" size="small" joined label="Master tempo">
                <en-button
                  id="btn-bpm-down"
                  size="inherit"
                  variant="secondary"
                  aria-label="Decrease tempo by 5 BPM"
                  @click=${() => rigStore.setTempoBpm(s.bpm - 5)}
                >−</en-button>
                <en-button
                  id="btn-bpm-tap"
                  class="tempo-tap"
                  size="inherit"
                  variant="secondary"
                  aria-label=${`Tap master tempo, currently ${s.bpm} BPM`}
                  @click=${() => rigStore.tapMasterTempo()}
                >${s.bpm} BPM</en-button>
                <en-button
                  id="btn-bpm-up"
                  size="inherit"
                  variant="secondary"
                  aria-label="Increase tempo by 5 BPM"
                  @click=${() => rigStore.setTempoBpm(s.bpm + 5)}
                >+</en-button>
              </en-button-group>
            </div>
            <td-xy-pad></td-xy-pad>
            <td-piano-keys></td-piano-keys>
          </div>
        </div>
      </aside>

      <td-tooltip for="btn-undo" warmup-group="preset-actions" arrow>
        <span slot="content">Undo last parameter or routing edit (⌘Z)</span>
      </td-tooltip>
      <td-tooltip for="btn-redo" warmup-group="preset-actions" arrow>
        <span slot="content">Redo previously undone edit (⇧⌘Z)</span>
      </td-tooltip>
      <td-tooltip for="btn-ab" warmup-group="preset-actions" arrow>
        <span slot="content">Switch between Snapshot A and Snapshot B to compare live edits against the saved sound</span>
      </td-tooltip>
      <td-tooltip for="btn-revert" warmup-group="preset-actions" arrow>
        <span slot="content">Discard unsaved edits and restore the active preset</span>
      </td-tooltip>
      <td-tooltip for="btn-save" warmup-group="preset-actions" arrow>
        <span slot="content">Overwrite the active preset slot in browser storage with your current rig</span>
      </td-tooltip>
      <td-tooltip for="btn-show-all" arrow>
        <span slot="content">Toggle between showing only active effects or all ${total} modules in the rack</span>
      </td-tooltip>
      ${rig.chainOrder.map((id) => {
        const bypassed = getRigEffectBypass(rig, id);
        const isMin = s.minimized.has(id);
        const tip = bypassed
          ? `Enable ${EFFECT_NAMES[id]} in the signal chain`
          : isMin
            ? `Expand minimized ${EFFECT_NAMES[id]} panel in the rack`
            : trailingIds.has(id)
              ? `Bypass ${EFFECT_NAMES[id]} (new input stops; trails play out when Trails is ON)`
              : `Bypass ${EFFECT_NAMES[id]}`;
        return html`
          <td-tooltip for=${`dock-fx-${id}`} warmup-group="dock-strip" arrow>
            <span slot="content">${tip}</span>
          </td-tooltip>
        `;
      })}
      <td-tooltip for="btn-freeze" warmup-group="perf-top" arrow>
        <span slot="content">Lock the Granular buffer to sustain captured sound as a continuous drone (F)</span>
      </td-tooltip>
      <td-tooltip for="btn-bpm-down" warmup-group="perf-top" arrow>
        <span slot="content">Decrease master tempo by 5 BPM (updates all tempo-synced effects)</span>
      </td-tooltip>
      <td-tooltip for="btn-bpm-tap" warmup-group="perf-top" arrow>
        <span slot="content">Tap repeatedly to set master tempo for synced delays and modulation (T)</span>
      </td-tooltip>
      <td-tooltip for="btn-bpm-up" warmup-group="perf-top" arrow>
        <span slot="content">Increase master tempo by 5 BPM (updates all tempo-synced effects)</span>
      </td-tooltip>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-perform-view': TdPerformView;
  }
}
