import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { LitElement, css, html } from 'lit';
import { customElement } from 'lit/decorators.js';
import { MACRO_TARGETS, MacroTarget } from '../audio/presets';
import { getMacroValue, rigStore } from '../state/rig-store';
import { consoleStyles } from './shared-styles';

/**
 * Accessible X/Y macro performance pad Web Component.
 * Pointer-capture sweep, keyboard arrow control (Shift = coarse),
 * and En Reve `en-select` target pickers.
 */
@customElement('td-xy-pad')
export class TdXyPad extends LitElement {
  static override styles = [
    consoleStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .pad {
        position: relative;
        width: 100%;
        aspect-ratio: 4 / 3;
        min-height: 176px;
        max-height: 240px;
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
        width: 22px;
        height: 22px;
        border-radius: 50%;
        background: var(--en-color-action, #f5a623);
        border: 2px solid #070a0f;
        transform: translate(-50%, -50%);
        pointer-events: none;
      }

      .cross-tag {
        position: absolute;
        font-family: var(--font-mono);
        font-size: 0.62rem;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--en-color-text-muted, #8b9bb4);
        pointer-events: none;
        padding: 3px 5px;
        background: rgba(7, 10, 15, 0.72);
      }

      .tag-x {
        right: 4px;
        bottom: 4px;
      }

      .tag-y {
        left: 4px;
        top: 4px;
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
        padding: 5px 8px;
        background: #05080c;
        font-family: var(--font-mono);
        font-size: 0.72rem;
        font-variant-numeric: tabular-nums;
      }

      .readout-cell .k {
        color: var(--en-color-text-muted, #8b9bb4);
      }

      .readout-cell .v {
        color: var(--en-color-action-text, #f5b947);
        font-weight: 700;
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
      macroX: tx.param,
      macroY: ty.param,
      labelX: tx.label,
      labelY: ty.label,
      vx,
      vy,
      normX: Math.max(0, Math.min(1, (vx - tx.min) / (tx.max - tx.min))),
      normY: Math.max(0, Math.min(1, (vy - ty.min) / (ty.max - ty.min))),
    };
  });

  private sweepFromPointer(el: HTMLElement, clientX: number, clientY: number): void {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    rigStore.applyXyNormalized((clientX - rect.left) / rect.width, 1 - (clientY - rect.top) / rect.height);
  }

  private onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    this.sweepFromPointer(el, e.clientX, e.clientY);
  };

  private onPointerMove = (e: PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    if (!el.hasPointerCapture(e.pointerId)) return;
    this.sweepFromPointer(el, e.clientX, e.clientY);
  };

  private onKeyDown = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 0.04;
    let { normX, normY } = this.state.snapshot;
    if (e.key === 'ArrowLeft') normX -= step;
    else if (e.key === 'ArrowRight') normX += step;
    else if (e.key === 'ArrowUp') normY += step;
    else if (e.key === 'ArrowDown') normY -= step;
    else return;
    e.preventDefault();
    rigStore.applyXyNormalized(normX, normY);
  };

  private onSelectAxis(axis: 'x' | 'y', e: CustomEvent<{ proposed: string }>): void {
    if (e.target !== e.currentTarget) return;
    rigStore.setMacroAxis(axis, e.detail.proposed as MacroTarget['param']);
  }

  override render() {
    const s = this.state.snapshot;
    return html`
      <div
        class="pad"
        tabindex="0"
        role="application"
        aria-label="Macro X/Y pad. Drag or press arrow keys to sweep. Hold Shift for larger steps."
        @pointerdown=${this.onPointerDown}
        @pointermove=${this.onPointerMove}
        @keydown=${this.onKeyDown}
      >
        <div class="axis-h"></div>
        <div class="axis-v"></div>
        <span class="cross-tag tag-y">Y</span>
        <span class="cross-tag tag-x">X</span>
        <div class="puck" style=${`left:${(s.normX * 100).toFixed(2)}%;top:${((1 - s.normY) * 100).toFixed(2)}%;`}></div>
      </div>

      <div class="readout" aria-live="off">
        <div class="readout-cell"><span class="k">X</span><span class="v">${s.vx.toFixed(2)}</span></div>
        <div class="readout-cell"><span class="k">Y</span><span class="v">${s.vy.toFixed(2)}</span></div>
      </div>

      <en-select
        size="small"
        label="X Axis Target"
        .value=${s.macroX}
        @en-change=${(e: CustomEvent<{ proposed: string }>) => this.onSelectAxis('x', e)}
      >
        ${MACRO_TARGETS.map((t) => html`<en-select-option value=${t.param}>${t.label}</en-select-option>`)}
      </en-select>

      <en-select
        size="small"
        label="Y Axis Target"
        .value=${s.macroY}
        @en-change=${(e: CustomEvent<{ proposed: string }>) => this.onSelectAxis('y', e)}
      >
        ${MACRO_TARGETS.map((t) => html`<en-select-option value=${t.param}>${t.label}</en-select-option>`)}
      </en-select>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-xy-pad': TdXyPad;
  }
}
