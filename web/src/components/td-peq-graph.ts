import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { query } from 'lit/decorators.js';
import { rigStore } from '../state/rig-store';

const MIN_FREQ = 25;
const MAX_FREQ = 16000;
const PARAM_MIN_FREQ = 30;
const PARAM_MAX_FREQ = 14000;
const PARAM_MIN_GAIN = -15;
const PARAM_MAX_GAIN = 15;
const TONE_MIN_GAIN = -12;
const TONE_MAX_GAIN = 12;
const PLOT_MAX_DB = 16;
const SR = 48000;

const PARAM_LABELS = ['Low Shelf', 'Low-Mid', 'High-Mid', 'High Shelf'] as const;
const TONE_BANDS = [
  { key: 'low', label: 'Low', freqHz: 130, q: Math.SQRT1_2, wire: 'eqLowDb' },
  { key: 'mid', label: 'Mid', freqHz: 850, q: 0.9, wire: 'eqMidDb' },
  { key: 'high', label: 'High', freqHz: 3500, q: Math.SQRT1_2, wire: 'eqHighDb' },
] as const;

const VOICING_OFFSETS: readonly [number, number, number][] = [
  [0, 0, 0], // Flat
  [3.5, -1.5, -3.0], // Warm Horn
  [-1.5, 2.5, 4.0], // Presence
  [-4.0, -3.0, 2.0], // Sub-Scoop
];

function freqToNorm(freq: number): number {
  return Math.log(Math.max(MIN_FREQ, Math.min(MAX_FREQ, freq)) / MIN_FREQ) / Math.log(MAX_FREQ / MIN_FREQ);
}

function normToFreq(norm: number): number {
  const n = Math.max(0, Math.min(1, norm));
  return MIN_FREQ * Math.pow(MAX_FREQ / MIN_FREQ, n);
}

function dbToY(db: number, h: number): number {
  return h / 2 - (db / PLOT_MAX_DB) * (h / 2);
}

function yToDb(y: number, h: number): number {
  return ((h / 2 - y) / (h / 2)) * PLOT_MAX_DB;
}

function roundStep(v: number, step: number): number {
  return Math.round(v / step) * step;
}

function biquadMagDb(
  type: 'lowshelf' | 'highshelf' | 'peaking',
  freqHz: number,
  q: number,
  gainDb: number,
  cosW: number,
  sinW: number
): number {
  if (Math.abs(gainDb) < 0.001) return 0;
  const A = Math.pow(10, gainDb / 40);
  const wb = (2 * Math.PI * Math.min(freqHz, SR * 0.45)) / SR;
  const cosB = Math.cos(wb);
  const sinB = Math.sin(wb);
  const alpha = sinB / (2 * Math.max(0.35, q));
  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;

  if (type === 'lowshelf') {
    const s = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 - (A - 1) * cosB + s);
    b1 = 2 * A * (A - 1 - (A + 1) * cosB);
    b2 = A * (A + 1 - (A - 1) * cosB - s);
    a0 = A + 1 + (A - 1) * cosB + s;
    a1 = -2 * (A - 1 + (A + 1) * cosB);
    a2 = A + 1 + (A - 1) * cosB - s;
  } else if (type === 'highshelf') {
    const s = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 + (A - 1) * cosB + s);
    b1 = -2 * A * (A - 1 + (A + 1) * cosB);
    b2 = A * (A + 1 + (A - 1) * cosB - s);
    a0 = A + 1 - (A - 1) * cosB + s;
    a1 = 2 * (A - 1 - (A + 1) * cosB);
    a2 = A + 1 - (A - 1) * cosB - s;
  } else {
    b0 = 1 + alpha * A;
    b1 = -2 * cosB;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosB;
    a2 = 1 - alpha / A;
  }

  const cos2W = cosW * cosW - sinW * sinW;
  const sin2W = 2 * sinW * cosW;
  const nr = b0 + b1 * cosW + b2 * cos2W;
  const ni = -b1 * sinW - b2 * sin2W;
  const dr = a0 + a1 * cosW + a2 * cos2W;
  const di = -a1 * sinW - a2 * sin2W;
  const magSq = (nr * nr + ni * ni) / Math.max(1e-12, dr * dr + di * di);
  return 10 * Math.log10(Math.max(1e-6, magSq));
}

function fmtHz(hz: number): string {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)}k` : `${Math.round(hz)}`;
}

/**
 * Interactive EQ magnitude response chart supporting both:
 * - `mode="parametric"` (4-band draggable frequency + gain + scroll Q)
 * - `mode="tone"` (3-band fixed-freq draggable gain with voicing offsets)
 */
@customElement('td-peq-graph')
export class TdPeqGraph extends LitElement {
  static override styles = css`
    :host {
      display: block;
      position: relative;
      width: 100%;
      background: #05080c;
      border: 1px solid var(--en-color-line, #1f2a3b);
      border-radius: var(--en-radius-control, 5px);
      overflow: hidden;
    }

    canvas {
      display: block;
      width: 100%;
      height: 112px;
      touch-action: none;
      cursor: crosshair;
      user-select: none;
      -webkit-user-select: none;
    }

    canvas[data-hover='true'] {
      cursor: grab;
    }

    canvas[data-dragging='true'] {
      cursor: grabbing;
    }

    canvas:focus-visible {
      outline: 2px solid var(--en-color-focus, #38bdf8);
      outline-offset: -2px;
    }

    .hud {
      position: absolute;
      top: 4px;
      right: 6px;
      padding: 1px 5px;
      border-radius: 3px;
      background: rgba(5, 8, 12, 0.84);
      font-family: ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, Consolas, monospace;
      font-size: 0.62rem;
      font-variant-numeric: tabular-nums;
      color: var(--en-color-text-muted, #8b9bb4);
      pointer-events: none;
      transition: color 120ms ease;
    }

    .hud[data-active='true'] {
      color: var(--en-color-action-text, #f5b947);
    }
  `;

  @property({ type: String })
  mode: 'parametric' | 'tone' = 'parametric';

  @state()
  private hoverBand: number | null = null;

  @state()
  private dragBand: number | null = null;

  @state()
  private toneSelectedBand = 1;

  private readonly rigState = new SignalController(this, () => ({
    rev: rigStore.rigRev.get(),
    peqBand: rigStore.peqSelectedBand.get(),
  }));

  @query('canvas')
  private canvasEl?: HTMLCanvasElement;

  private ro?: ResizeObserver;
  private cssW = 400;
  private cssH = 112;

  override connectedCallback(): void {
    super.connectedCallback();
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(this);
  }

  override disconnectedCallback(): void {
    this.ro?.disconnect();
    this.ro = undefined;
    super.disconnectedCallback();
  }

  override updated(): void {
    this.draw();
  }

  private get selectedBand(): number {
    return this.mode === 'tone' ? this.toneSelectedBand : this.rigState.snapshot.peqBand;
  }

  private setSelectedBand(idx: number): void {
    if (this.mode === 'tone') {
      this.toneSelectedBand = idx;
    } else {
      rigStore.peqSelectedBand.set(idx);
    }
  }

  private getNodes(): { freqHz: number; gainDb: number; x: number; y: number }[] {
    const rig = rigStore.activeRig;
    const w = this.cssW;
    const h = this.cssH;

    if (this.mode === 'tone') {
      const off = VOICING_OFFSETS[rig.toneEq.voicing] ?? VOICING_OFFSETS[0];
      const gains = [rig.toneEq.lowDb, rig.toneEq.midDb, rig.toneEq.highDb];
      return TONE_BANDS.map((band, i) => {
        const eff = Math.max(-15, Math.min(15, gains[i] + off[i]));
        return {
          freqHz: band.freqHz,
          gainDb: eff,
          x: freqToNorm(band.freqHz) * (w - 1),
          y: Math.max(6, Math.min(h - 6, dbToY(eff, h))),
        };
      });
    }

    return rig.parametricEq.bands.map((band) => ({
      freqHz: band.freqHz,
      gainDb: band.gainDb,
      x: freqToNorm(band.freqHz) * (w - 1),
      y: Math.max(6, Math.min(h - 6, dbToY(band.gainDb, h))),
    }));
  }

  private findClosestNode(px: number, py: number, maxDist = 22): number | null {
    const nodes = this.getNodes();
    let best: number | null = null;
    let bestDist = maxDist;
    for (let i = 0; i < nodes.length; i++) {
      const d = Math.hypot(nodes[i].x - px, nodes[i].y - py);
      if (d <= bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  }

  private findClosestNodeByX(px: number): number {
    const nodes = this.getNodes();
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      const d = Math.abs(nodes[i].x - px);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  }

  private localCoords(e: PointerEvent): [number, number] {
    const canvas = this.canvasEl!;
    const rect = canvas.getBoundingClientRect();
    return [
      Math.max(0, Math.min(rect.width, e.clientX - rect.left)),
      Math.max(0, Math.min(rect.height, e.clientY - rect.top)),
    ];
  }

  private applyNodePosition(bandIdx: number, px: number, py: number): void {
    const rawDb = yToDb(py, this.cssH);

    if (this.mode === 'tone') {
      const rig = rigStore.activeRig;
      const off = VOICING_OFFSETS[rig.toneEq.voicing] ?? VOICING_OFFSETS[0];
      const userDb = Math.max(
        TONE_MIN_GAIN,
        Math.min(TONE_MAX_GAIN, roundStep(rawDb - off[bandIdx], 0.5))
      );
      const wire = TONE_BANDS[bandIdx].wire;
      rigStore.mutateRig(
        wire,
        (r) => {
          if (bandIdx === 0) r.toneEq.lowDb = userDb;
          else if (bandIdx === 1) r.toneEq.midDb = userDb;
          else r.toneEq.highDb = userDb;
        },
        userDb
      );
      return;
    }

    const freq = Math.max(
      PARAM_MIN_FREQ,
      Math.min(PARAM_MAX_FREQ, roundStep(normToFreq(px / Math.max(1, this.cssW - 1)), 10))
    );
    const gain = Math.max(PARAM_MIN_GAIN, Math.min(PARAM_MAX_GAIN, roundStep(rawDb, 0.5)));

    rigStore.engine.setParam(`peqBand${bandIdx}Freq`, freq);
    rigStore.engine.setParam(`peqBand${bandIdx}Gain`, gain);
    rigStore.mutateRig(null, (r) => {
      r.parametricEq.bands[bandIdx].freqHz = freq;
      r.parametricEq.bands[bandIdx].gainDb = gain;
    });
  }

  private onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || !this.canvasEl) return;
    const [px, py] = this.localCoords(e);
    const hit = this.findClosestNode(px, py, 24) ?? this.findClosestNodeByX(px);
    this.setSelectedBand(hit);
    this.dragBand = hit;
    this.hoverBand = hit;
    this.canvasEl.setPointerCapture(e.pointerId);
    this.canvasEl.focus({ preventScroll: true });
    this.applyNodePosition(hit, px, py);
  };

  private onPointerMove = (e: PointerEvent) => {
    if (!this.canvasEl) return;
    const [px, py] = this.localCoords(e);
    if (this.dragBand !== null && this.canvasEl.hasPointerCapture(e.pointerId)) {
      this.applyNodePosition(this.dragBand, px, py);
    } else {
      this.hoverBand = this.findClosestNode(px, py, 20);
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    if (this.canvasEl?.hasPointerCapture(e.pointerId)) {
      this.canvasEl.releasePointerCapture(e.pointerId);
    }
    this.dragBand = null;
  };

  private onPointerLeave = () => {
    if (this.dragBand === null) this.hoverBand = null;
  };

  private onDoubleClick = (e: MouseEvent) => {
    if (!this.canvasEl) return;
    const rect = this.canvasEl.getBoundingClientRect();
    const hit = this.findClosestNode(e.clientX - rect.left, e.clientY - rect.top, 24);
    if (hit === null) return;
    this.setSelectedBand(hit);
    if (this.mode === 'tone') {
      const wire = TONE_BANDS[hit].wire;
      rigStore.mutateRig(
        wire,
        (r) => {
          if (hit === 0) r.toneEq.lowDb = 0;
          else if (hit === 1) r.toneEq.midDb = 0;
          else r.toneEq.highDb = 0;
        },
        0
      );
    } else {
      rigStore.mutateRig(`peqBand${hit}Gain`, (r) => {
        r.parametricEq.bands[hit].gainDb = 0;
      }, 0);
    }
  };

  private onWheel = (e: WheelEvent) => {
    if (this.mode !== 'parametric') return;
    // Require focus (or a modifier key) so casually scrolling down the rack never edits Q.
    const focused = this.shadowRoot?.activeElement === this.canvasEl;
    if (!focused && !e.shiftKey && !e.altKey) return;
    e.preventDefault();
    const idx = this.hoverBand ?? this.selectedBand;
    this.setSelectedBand(idx);
    const band = rigStore.activeRig.parametricEq.bands[idx];
    const delta = e.deltaY < 0 ? 0.15 : -0.15;
    const nextQ = Math.max(0.35, Math.min(8, roundStep(band.q + delta, 0.05)));
    rigStore.mutateRig(`peqBand${idx}Q`, (r) => {
      r.parametricEq.bands[idx].q = nextQ;
    }, nextQ);
  };

  private onKeyDown = (e: KeyboardEvent) => {
    const maxBand = this.mode === 'tone' ? 3 : 4;
    if (e.key >= '1' && e.key <= String(maxBand)) {
      e.preventDefault();
      this.setSelectedBand(Number(e.key) - 1);
      return;
    }

    const idx = this.selectedBand;
    const gainStep = e.shiftKey ? 2.0 : 0.5;
    if (e.key === '0' || e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      if (this.mode === 'tone') {
        const wire = TONE_BANDS[idx].wire;
        rigStore.mutateRig(
          wire,
          (r) => {
            if (idx === 0) r.toneEq.lowDb = 0;
            else if (idx === 1) r.toneEq.midDb = 0;
            else r.toneEq.highDb = 0;
          },
          0
        );
      } else {
        rigStore.mutateRig(`peqBand${idx}Gain`, (r) => {
          r.parametricEq.bands[idx].gainDb = 0;
        }, 0);
      }
      return;
    }

    if (this.mode === 'tone') {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const rig = rigStore.activeRig;
      const cur = idx === 0 ? rig.toneEq.lowDb : idx === 1 ? rig.toneEq.midDb : rig.toneEq.highDb;
      const next = Math.max(
        TONE_MIN_GAIN,
        Math.min(TONE_MAX_GAIN, roundStep(cur + (e.key === 'ArrowUp' ? gainStep : -gainStep), 0.5))
      );
      rigStore.mutateRig(
        TONE_BANDS[idx].wire,
        (r) => {
          if (idx === 0) r.toneEq.lowDb = next;
          else if (idx === 1) r.toneEq.midDb = next;
          else r.toneEq.highDb = next;
        },
        next
      );
      return;
    }

    const band = rigStore.activeRig.parametricEq.bands[idx];
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const nextGain = Math.max(
        PARAM_MIN_GAIN,
        Math.min(PARAM_MAX_GAIN, roundStep(band.gainDb + (e.key === 'ArrowUp' ? gainStep : -gainStep), 0.5))
      );
      rigStore.mutateRig(`peqBand${idx}Gain`, (r) => {
        r.parametricEq.bands[idx].gainDb = nextGain;
      }, nextGain);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const factor = e.shiftKey ? 0.12 : 0.04;
      const norm = freqToNorm(band.freqHz) + (e.key === 'ArrowRight' ? factor : -factor);
      const nextFreq = Math.max(
        PARAM_MIN_FREQ,
        Math.min(PARAM_MAX_FREQ, roundStep(normToFreq(norm), 10))
      );
      rigStore.mutateRig(`peqBand${idx}Freq`, (r) => {
        r.parametricEq.bands[idx].freqHz = nextFreq;
      }, nextFreq);
    }
  };

  private draw(): void {
    const canvas = this.canvasEl;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(120, Math.round(rect.width || 400));
    const cssH = Math.max(60, Math.round(rect.height || 112));
    this.cssW = cssW;
    this.cssH = cssH;

    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    // Calibrated dB gridlines (-12, -6, 0, +6, +12 dB)
    ctx.lineWidth = 1;
    for (const db of [-12, -6, 0, 6, 12]) {
      const y = Math.round(dbToY(db, cssH)) + 0.5;
      ctx.strokeStyle = db === 0 ? '#2b3a52' : '#151e2c';
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(cssW, y);
      ctx.stroke();
    }

    // Frequency guide ticks (100, 1k, 10k)
    ctx.font = '9px ui-monospace, SF Mono, Menlo, monospace';
    ctx.fillStyle = '#5c6e87';
    for (const freq of [100, 1000, 10000]) {
      const x = Math.round(freqToNorm(freq) * (cssW - 1)) + 0.5;
      ctx.strokeStyle = '#151e2c';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, cssH);
      ctx.stroke();
      ctx.fillText(fmtHz(freq), freq >= 10000 ? x - 20 : x + 3, cssH - 4);
    }

    const rig = rigStore.activeRig;
    const midY = dbToY(0, cssH);
    const pts: [number, number][] = [];

    for (let px = 0; px < cssW; px++) {
      const freq = normToFreq(px / Math.max(1, cssW - 1));
      const w0 = (2 * Math.PI * freq) / SR;
      const cosW = Math.cos(w0);
      const sinW = Math.sin(w0);
      let totalDb = 0;

      if (this.mode === 'tone') {
        const off = VOICING_OFFSETS[rig.toneEq.voicing] ?? VOICING_OFFSETS[0];
        const gains = [rig.toneEq.lowDb, rig.toneEq.midDb, rig.toneEq.highDb];
        totalDb += biquadMagDb('lowshelf', TONE_BANDS[0].freqHz, TONE_BANDS[0].q, Math.max(-15, Math.min(15, gains[0] + off[0])), cosW, sinW);
        totalDb += biquadMagDb('peaking', TONE_BANDS[1].freqHz, TONE_BANDS[1].q, Math.max(-15, Math.min(15, gains[1] + off[1])), cosW, sinW);
        totalDb += biquadMagDb('highshelf', TONE_BANDS[2].freqHz, TONE_BANDS[2].q, Math.max(-15, Math.min(15, gains[2] + off[2])), cosW, sinW);
      } else {
        for (let b = 0; b < 4; b++) {
          const band = rig.parametricEq.bands[b];
          const type = b === 0 ? 'lowshelf' : b === 3 ? 'highshelf' : 'peaking';
          totalDb += biquadMagDb(type, band.freqHz, band.q, band.gainDb, cosW, sinW);
        }
      }

      const y = Math.max(3, Math.min(cssH - 3, dbToY(totalDb, cssH)));
      pts.push([px, y]);
    }

    // Translucent fill relative to 0 dB axis
    ctx.beginPath();
    ctx.moveTo(0, midY);
    for (const [px, y] of pts) ctx.lineTo(px, y);
    ctx.lineTo(cssW - 1, midY);
    ctx.closePath();
    ctx.fillStyle = 'rgba(245, 166, 35, 0.14)';
    ctx.fill();

    // Combined RBJ magnitude curve
    ctx.strokeStyle = '#f5a623';
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach(([px, y], i) => {
      if (i === 0) ctx.moveTo(px, y);
      else ctx.lineTo(px, y);
    });
    ctx.stroke();

    // Draggable band nodes
    const nodes = this.getNodes();
    const sel = this.selectedBand;
    nodes.forEach((node, idx) => {
      const isActive = idx === sel || idx === this.dragBand;
      const isHover = idx === this.hoverBand;
      if (isActive || isHover) {
        ctx.fillStyle = isActive ? 'rgba(56, 189, 248, 0.22)' : 'rgba(139, 155, 180, 0.22)';
        ctx.beginPath();
        ctx.arc(node.x, node.y, isActive ? 11 : 9, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = isActive ? '#38bdf8' : '#94a3b8';
      ctx.strokeStyle = '#070a0f';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(node.x, node.y, isActive ? 5.5 : 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });
  }

  private hudText(): string {
    const rig = rigStore.activeRig;
    const idx = this.dragBand ?? this.hoverBand ?? this.selectedBand;
    if (this.mode === 'tone') {
      const band = TONE_BANDS[idx] ?? TONE_BANDS[0];
      const val = idx === 0 ? rig.toneEq.lowDb : idx === 1 ? rig.toneEq.midDb : rig.toneEq.highDb;
      return `${band.label} ${fmtHz(band.freqHz)} Hz · ${val >= 0 ? '+' : ''}${val.toFixed(1)} dB`;
    }
    const band = rig.parametricEq.bands[idx] ?? rig.parametricEq.bands[0];
    return `${PARAM_LABELS[idx]} · ${Math.round(band.freqHz)} Hz · ${band.gainDb >= 0 ? '+' : ''}${band.gainDb.toFixed(1)} dB · Q ${band.q.toFixed(2)}`;
  }

  override render() {
    void this.rigState.snapshot;
    const active = this.dragBand !== null || this.hoverBand !== null;
    const ariaLabel =
      this.mode === 'tone'
        ? 'Interactive 3-band Tone EQ response curve. Drag nodes vertically to adjust gain, double-click to reset, or use keys 1-3 and Up/Down arrows.'
        : 'Interactive 4-band Parametric EQ response curve. Drag nodes to adjust frequency and gain, scroll to adjust Q, double-click to reset gain, or use keys 1-4 and arrow keys.';

    return html`
      <canvas
        tabindex="0"
        role="application"
        aria-label=${ariaLabel}
        data-hover=${String(this.hoverBand !== null)}
        data-dragging=${String(this.dragBand !== null)}
        @pointerdown=${this.onPointerDown}
        @pointermove=${this.onPointerMove}
        @pointerup=${this.onPointerUp}
        @pointercancel=${this.onPointerUp}
        @pointerleave=${this.onPointerLeave}
        @dblclick=${this.onDoubleClick}
        @wheel=${this.onWheel}
        @keydown=${this.onKeyDown}
      ></canvas>
      <div class="hud" data-active=${String(active)}>${this.hudText()}</div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-peq-graph': TdPeqGraph;
  }
}
