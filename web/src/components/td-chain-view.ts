import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { LitElement, css, html } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { CHAIN_TEMPLATES } from '../audio/effect-recipes';
import { EFFECT_NAMES, getRigEffectBypass, rigStore } from '../state/rig-store';
import { consoleStyles } from './shared-styles';
import './td-effect-panel';

/**
 * Signal routing & full-width effect inspector view.
 * Flat hairline-divided matrix: zero nested cards, balanced selection fills,
 * drag-and-drop reordering, accessible arrow nudges, and 1-click routing templates.
 */
@customElement('td-chain-view')
export class TdChainView extends LitElement {
  static override styles = [
    consoleStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: 1px;
        background: var(--en-color-line, #1f2a3b);
      }

      .band {
        background: var(--en-color-surface, #0d121a);
      }

      .template-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        justify-content: flex-end;
      }

      .chain-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
        gap: 1px;
        background: var(--en-color-line, #1f2a3b);
      }

      .slot {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px 10px;
        background: var(--en-color-canvas, #070a0f);
        cursor: grab;
        transition: background-color 120ms ease, opacity 120ms ease;
      }

      .slot:active {
        cursor: grabbing;
      }

      /* Balanced full-fill selection */
      .slot[data-selected='true'] {
        background: var(--en-color-selected, #142c3e);
      }

      .slot[data-dragging='true'] {
        opacity: 0.45;
      }

      .slot[data-drop-target='true'] {
        background: #17344a;
        outline: 2px solid var(--en-color-focus, #38bdf8);
        outline-offset: -2px;
      }

      .slot-select {
        appearance: none;
        display: flex;
        align-items: center;
        width: 100%;
        min-height: 28px;
        padding: 2px 4px;
        border: 0;
        border-radius: var(--en-radius-control, 5px);
        background: transparent;
        color: var(--en-color-text, #edf2f7);
        text-align: left;
        cursor: pointer;
        font-family: inherit;
        touch-action: manipulation;
      }

      @media (hover: hover) {
        .slot-select:hover {
          background: rgba(255, 255, 255, 0.04);
        }
      }

      .slot-select:focus-visible {
        outline: 2px solid var(--en-color-focus, #38bdf8);
        outline-offset: 1px;
      }

      .slot-name {
        font-size: 0.76rem;
        font-weight: 700;
        color: var(--en-color-text, #edf2f7);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .slot-idx {
        font-family: var(--font-mono);
        font-size: 0.68rem;
        color: var(--en-color-text-muted, #8b9bb4);
        margin-right: 5px;
      }

      .slot-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
      }
    `,
  ];

  @state() private dragFromIdx: number | null = null;
  @state() private dragOverIdx: number | null = null;

  private readonly state = new SignalController(this, () => ({
    rev: rigStore.rigRev.get(),
    selected: rigStore.selectedEffect.get(),
  }));

  private onDragStart(idx: number, e: DragEvent): void {
    this.dragFromIdx = idx;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(idx));
    }
  }

  private onDragOver(idx: number, e: DragEvent): void {
    if (this.dragFromIdx === null || this.dragFromIdx === idx) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    this.dragOverIdx = idx;
  }

  private onDrop(idx: number, e: DragEvent): void {
    e.preventDefault();
    const from = this.dragFromIdx;
    this.dragFromIdx = null;
    this.dragOverIdx = null;
    if (from !== null && from !== idx) {
      rigStore.moveChainSlotTo(from, idx);
    }
  }

  private onDragEnd(): void {
    this.dragFromIdx = null;
    this.dragOverIdx = null;
  }

  override render() {
    const { selected } = this.state.snapshot;
    const rig = rigStore.activeRig;
    const maxIdx = rig.chainOrder.length - 1;

    return html`
      <section class="band" aria-label="Signal chain routing">
        <div class="section-bar">
          <h2 class="section-title">Signal Chain (${rig.chainOrder.length} Slots · Drag or Arrows)</h2>
          <div id="chain-templates" class="template-actions">
            <en-button-group size="small" joined label="Signal chain routing templates">
              ${CHAIN_TEMPLATES.map(
                (tpl) => html`
                  <en-button
                    id=${`tpl-${tpl.id}`}
                    size="inherit"
                    variant="secondary"
                    @click=${() => rigStore.applyChainTemplate(tpl.order, tpl.label)}
                  >${tpl.label}</en-button>
                `
              )}
            </en-button-group>
          </div>
        </div>
        <div id="chain-grid" class="chain-grid">
          ${rig.chainOrder.map((id, idx) => {
            const bypassed = getRigEffectBypass(rig, id);
            const isSelected = selected === id;
            const isDragging = this.dragFromIdx === idx;
            const isDropTarget = this.dragOverIdx === idx && this.dragFromIdx !== idx;
            return html`
              <div
                class="slot"
                draggable="true"
                data-selected=${String(isSelected)}
                data-dragging=${String(isDragging)}
                data-drop-target=${String(isDropTarget)}
                @dragstart=${(e: DragEvent) => this.onDragStart(idx, e)}
                @dragover=${(e: DragEvent) => this.onDragOver(idx, e)}
                @dragleave=${() => {
                  if (this.dragOverIdx === idx) this.dragOverIdx = null;
                }}
                @drop=${(e: DragEvent) => this.onDrop(idx, e)}
                @dragend=${() => this.onDragEnd()}
              >
                <button
                  type="button"
                  class="slot-select"
                  aria-pressed=${String(isSelected)}
                  aria-label=${`Edit slot ${idx + 1}: ${EFFECT_NAMES[id]}`}
                  @click=${() => rigStore.selectedEffect.set(id)}
                >
                  <span class="slot-name"><span class="slot-idx">${String(idx + 1).padStart(2, '0')}</span>${EFFECT_NAMES[id]}</span>
                </button>
                <div class="slot-actions">
                  <en-toggle-button
                    id=${`slot-pwr-${id}`}
                    size="small"
                    class=${bypassed ? 'state-off' : 'state-on'}
                    variant="secondary"
                    .pressed=${!bypassed}
                    aria-label=${`${bypassed ? 'Enable' : 'Bypass'} ${EFFECT_NAMES[id]}`}
                    @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.detail.proposed === bypassed) rigStore.toggleEffectBypass(id);
                    }}
                  >${bypassed ? 'OFF' : 'ON'}</en-toggle-button>

                  <en-button-group size="small" joined label=${`Reorder ${EFFECT_NAMES[id]}`}>
                    <en-button
                      id=${`slot-prev-${id}`}
                      size="inherit"
                      variant="secondary"
                      icon-only
                      ?disabled=${idx === 0}
                      @click=${() => rigStore.moveChainSlot(idx, -1)}
                    >
                      <en-icon slot="prefix" name="chevron-left"></en-icon>
                      <span slot="label">Move ${EFFECT_NAMES[id]} earlier</span>
                    </en-button>
                    <en-button
                      id=${`slot-next-${id}`}
                      size="inherit"
                      variant="secondary"
                      icon-only
                      ?disabled=${idx === maxIdx}
                      @click=${() => rigStore.moveChainSlot(idx, 1)}
                    >
                      <en-icon slot="prefix" name="chevron-right"></en-icon>
                      <span slot="label">Move ${EFFECT_NAMES[id]} later</span>
                    </en-button>
                  </en-button-group>
                </div>
              </div>
            `;
          })}
        </div>
      </section>

      <section class="band" aria-label="Effect inspector">
        <div class="section-bar">
          <h2 class="section-title">Inspector · ${EFFECT_NAMES[selected]}</h2>
        </div>
        <td-effect-panel .effectId=${selected} layout="editor"></td-effect-panel>
      </section>

      ${CHAIN_TEMPLATES.map(
        (tpl) => html`
          <td-tooltip for=${`tpl-${tpl.id}`} warmup-group="chain-templates" arrow>
            <span slot="content">${tpl.description}</span>
          </td-tooltip>
        `
      )}
      ${rig.chainOrder.map((id) => {
        const bypassed = getRigEffectBypass(rig, id);
        return html`
          <td-tooltip for=${`slot-pwr-${id}`} warmup-group="chain-grid" arrow>
            <span slot="content">${bypassed ? `Enable ${EFFECT_NAMES[id]}` : `Bypass ${EFFECT_NAMES[id]}`}</span>
          </td-tooltip>
          <td-tooltip for=${`slot-prev-${id}`} warmup-group="chain-grid" arrow>
            <span slot="content">Move ${EFFECT_NAMES[id]} earlier in the signal chain</span>
          </td-tooltip>
          <td-tooltip for=${`slot-next-${id}`} warmup-group="chain-grid" arrow>
            <span slot="content">Move ${EFFECT_NAMES[id]} later in the signal chain</span>
          </td-tooltip>
        `;
      })}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-chain-view': TdChainView;
  }
}
