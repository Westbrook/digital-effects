import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { LitElement, css, html } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { formatMacroValue, macroOwnerEffectId } from '../audio/effect-recipes';
import { MACRO_TARGETS, MacroTarget } from '../audio/presets';
import { getMacroValue, getRigEffectBypass, rigStore } from '../state/rig-store';
import { consoleStyles } from './shared-styles';

/**
 * Accessible X/Y macro performance pad Web Component.
 * Pointer-capture sweep, double-click preset reset, keyboard arrow control
 * (Shift = coarse), 1-click Auto-Map to active effect, and unit-formatted readouts.
 */
@customElement('td-xy-pad')
export class TdXyPad extends LitElement {
  static override styles = [
    consoleStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: 7px;
      }

      .pad {
        position: relative;
        width: 100%;
        aspect-ratio: 16 / 10;
        min-height: 152px;
        max-height: 196px;
        border-radius: var(--en-radius-control, 5px);
        background:
          radial-gradient(circle at center, transparent 22%, rgba(56, 189, 248, 0.08) 22.5%, transparent 23%),
          radial-gradient(circle at center, transparent 48%, rgba(56, 189, 248, 0.06) 48.5%, transparent 49%),
          linear-gradient(rgba(139, 155, 180, 0.07) 1px, transparent 1px),
          linear-gradient(90deg, rgba(139, 155, 180, 0.07) 1px, transparent 1px),
          #05080c;
        background-size: 100% 100%, 100% 100%, 24px 24px, 24px 24px, 100% 100%;
        border: 1px solid var(--en-color-boundary, #31415a);
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
        cursor: crosshair;
        overflow: hidden;
      }

      .pad:focus-visible {
        outline: 2px solid var(--en-color-focus, #38bdf8);
        outline-offset: 2px;
      }

      .axis-h,
      .axis-v {
        position: absolute;
        pointer-events: none;
        background: rgba(56, 189, 248, 0.25);
      }

      .axis-h {
        left: 0;
        right: 0;
        top: 50%;
        height: 1px;
      }

      .axis-v {
        top: 0;
        bottom: 0;
        left: 50%;
        width: 1px;
      }

      .puck {
        position: absolute;
        width: 20px;
        height: 20px;
        border-radius: 50%;
        background: var(--en-color-action, #f5a623);
        border: 2px solid #070a0f;
        transform: translate(-50%, -50%) scale(1);
        transform-origin: center;
        will-change: transform;
        pointer-events: none;
        transition: transform
          var(--en-dialog-exit-duration, var(--en-duration-overlay-exit, 150ms))
          var(--en-dialog-exit-ease, var(--en-ease-exit, cubic-bezier(0.2, 0, 0, 1)));
      }

      .puck.is-active {
        transform: translate(-50%, -50%) scale(2.6);
        transition: transform
          var(--en-dialog-enter-duration, var(--en-duration-overlay-enter, 250ms))
          var(--en-dialog-enter-ease, var(--en-ease-enter, cubic-bezier(0.2, 0, 0, 1)));
      }

      .cross-tag {
        position: absolute;
        font-family: var(--font-mono);
        font-size: 0.6rem;
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: var(--en-color-text-muted, #8b9bb4);
        pointer-events: none;
        padding: 2px 5px;
        background: rgba(7, 10, 15, 0.78);
      }

      .tag-x {
        right: 4px;
        bottom: 4px;
      }

      .tag-y {
        left: 4px;
        top: 4px;
      }

      .readout-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: stretch;
        gap: 6px;
      }

      .readout {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 1px;
        background: var(--en-color-line, #1f2a3b);
        border: 1px solid var(--en-color-line, #1f2a3b);
        border-radius: var(--en-radius-control, 5px);
        overflow: hidden;
      }

      .readout-cell {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 4px;
        padding: 4px 7px;
        background: #05080c;
        font-family: var(--font-mono);
        font-size: 0.68rem;
        font-variant-numeric: tabular-nums;
      }

      .readout-cell .k {
        color: var(--en-color-text-muted, #8b9bb4);
      }

      .readout-cell .v {
        color: var(--en-color-action-text, #f5b947);
        font-weight: 700;
        white-space: nowrap;
      }

      .readout-cell.is-off .v {
        color: var(--en-color-text-muted, #8b9bb4);
        text-decoration: line-through;
      }

      .automap-btn {
        --en-control-min-size: 28px;
        --en-button-inline-padding: 8px;
      }

      en-select {
        display: block;
        width: 100%;
        --en-field-gap: 2px;
      }
    `,
  ];

  private readonly state = new SignalController(this, () => {
    const rig = rigStore.activeRig;
    const tx = MACRO_TARGETS.find((t) => t.param === rig.macroX) ?? MACRO_TARGETS[0];
    const ty = MACRO_TARGETS.find((t) => t.param === rig.macroY) ?? MACRO_TARGETS[1];
    const vx = getMacroValue(rig, tx.param);
    const vy = getMacroValue(rig, ty.param);
    return {
      rig,
      macroX: tx.param,
      macroY: ty.param,
      vxText: formatMacroValue(tx.param, vx),
      vyText: formatMacroValue(ty.param, vy),
      xBypassed: getRigEffectBypass(rig, macroOwnerEffectId(tx.param)),
      yBypassed: getRigEffectBypass(rig, macroOwnerEffectId(ty.param)),
      normX: Math.max(0, Math.min(1, (vx - tx.min) / (tx.max - tx.min))),
      normY: Math.max(0, Math.min(1, (vy - ty.min) / (ty.max - ty.min))),
    };
  });

  @state()
  private activePointerId: number | null = null;

  private sweepFromPointer(el: HTMLElement, clientX: number, clientY: number): void {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    rigStore.applyXyNormalized((clientX - rect.left) / rect.width, 1 - (clientY - rect.top) / rect.height);
  }

  private onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (this.activePointerId !== null) return;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    this.activePointerId = e.pointerId;
    this.sweepFromPointer(el, e.clientX, e.clientY);
  };

  private onPointerMove = (e: PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    if (!el.hasPointerCapture(e.pointerId)) return;
    this.sweepFromPointer(el, e.clientX, e.clientY);
  };

  private onPointerEnd = (e: PointerEvent) => {
    if (this.activePointerId === e.pointerId) {
      this.activePointerId = null;
    }
  };

  private onKeyDown = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 0.04;
    let { normX, normY } = this.state.snapshot;
    if (e.key === 'ArrowLeft') normX -= step;
    else if (e.key === 'ArrowRight') normX += step;
    else if (e.key === 'ArrowUp') normY += step;
    else if (e.key === 'ArrowDown') normY -= step;
    else if (e.key === '0' || e.key === 'Backspace') {
      e.preventDefault();
      rigStore.resetXyToPreset();
      return;
    } else return;
    e.preventDefault();
    rigStore.applyXyNormalized(normX, normY);
  };

  private onSelectAxis(axis: 'x' | 'y', e: CustomEvent<{ proposed: string }>): void {
    if (e.target !== e.currentTarget) return;
    rigStore.setMacroAxis(axis, e.detail.proposed as MacroTarget['param']);
  }

  override render() {
    const s = this.state.snapshot;
    const active = this.activePointerId !== null;
    return html`
      <div
        class="pad"
        tabindex="0"
        role="application"
        aria-label="Macro X/Y pad. Drag or press arrow keys to sweep, double-click to reset to preset."
        @pointerdown=${this.onPointerDown}
        @pointermove=${this.onPointerMove}
        @pointerup=${this.onPointerEnd}
        @pointercancel=${this.onPointerEnd}
        @lostpointercapture=${this.onPointerEnd}
        @dblclick=${() => rigStore.resetXyToPreset()}
        @keydown=${this.onKeyDown}
      >
        <div class="axis-h"></div>
        <div class="axis-v"></div>
        <span class="cross-tag tag-y">Y</span>
        <span class="cross-tag tag-x">X</span>
        <div
          class=${active ? 'puck is-active' : 'puck'}
          style=${`left:${(s.normX * 100).toFixed(2)}%;top:${((1 - s.normY) * 100).toFixed(2)}%;`}
        ></div>
      </div>

      <div class="readout-row">
        <div class="readout" aria-live="off">
          <div class=${`readout-cell${s.xBypassed ? ' is-off' : ''}`} title=${s.xBypassed ? 'Target effect is bypassed' : ''}>
            <span class="k">X</span><span class="v">${s.vxText}</span>
          </div>
          <div class=${`readout-cell${s.yBypassed ? ' is-off' : ''}`} title=${s.yBypassed ? 'Target effect is bypassed' : ''}>
            <span class="k">Y</span><span class="v">${s.vyText}</span>
          </div>
        </div>
        <en-button
          id="btn-xy-auto"
          class="automap-btn"
          size="small"
          variant="secondary"
          aria-label="Auto-map X and Y axes to active effect"
          @click=${() => rigStore.autoMapXyToActiveEffect()}
        >Auto</en-button>
      </div>
      <en-tooltip for="btn-xy-auto" arrow>
        <span slot="content">Automatically assign X and Y axes to the primary active expressive effect</span>
      </en-tooltip>

      <en-select
        size="small"
        label="X Axis Target"
        .value=${s.macroX}
        @en-change=${(e: CustomEvent<{ proposed: string }>) => this.onSelectAxis('x', e)}
      >
        ${MACRO_TARGETS.map((t) => {
          const off = getRigEffectBypass(s.rig, macroOwnerEffectId(t.param));
          return html`<en-select-option value=${t.param}>${off ? `${t.label} (OFF)` : t.label}</en-select-option>`;
        })}
      </en-select>

      <en-select
        size="small"
        label="Y Axis Target"
        .value=${s.macroY}
        @en-change=${(e: CustomEvent<{ proposed: string }>) => this.onSelectAxis('y', e)}
      >
        ${MACRO_TARGETS.map((t) => {
          const off = getRigEffectBypass(s.rig, macroOwnerEffectId(t.param));
          return html`<en-select-option value=${t.param}>${off ? `${t.label} (OFF)` : t.label}</en-select-option>`;
        })}
      </en-select>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-xy-pad': TdXyPad;
  }
}
