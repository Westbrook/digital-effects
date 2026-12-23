import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { LitElement, css, html } from 'lit';
import { customElement } from 'lit/decorators.js';
import { EFFECT_NAMES, getRigEffectBypass, rigStore } from '../state/rig-store';
import { consoleStyles } from './shared-styles';
import './td-effect-panel';

/**
 * Signal routing & full-width effect inspector view.
 * Flat hairline-divided matrix: zero nested cards, balanced selection fills.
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
        transition: background-color 120ms ease;
      }

      /* Balanced full-fill selection */
      .slot[data-selected='true'] {
        background: var(--en-color-selected, #142c3e);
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

  private readonly state = new SignalController(this, () => ({
    rev: rigStore.rigRev.get(),
    selected: rigStore.selectedEffect.get(),
  }));

  override render() {
    const { selected } = this.state.snapshot;
    const rig = rigStore.activeRig;
    const maxIdx = rig.chainOrder.length - 1;

    return html`
      <section class="band" aria-label="Signal chain routing">
        <div class="section-bar">
          <h2 class="section-title">Signal Chain (${rig.chainOrder.length} Slots)</h2>
          <span class="mono muted" style="font-size:0.68rem;">Select to edit · Arrows to reorder</span>
        </div>
        <div class="chain-grid">
          ${rig.chainOrder.map((id, idx) => {
            const bypassed = getRigEffectBypass(rig, id);
            const isSelected = selected === id;
            return html`
              <div class="slot" data-selected=${String(isSelected)}>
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
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-chain-view': TdChainView;
  }
}
