import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { LitElement, css, html } from 'lit';
import { customElement, query } from 'lit/decorators.js';
import { rigStore } from '../state/rig-store';

/**
 * 4-band RBJ magnitude response plot for the Parametric EQ.
 * Uses `ResizeObserver` for sharp DPR canvas sizing and `SignalController`
 * for reactive redraws.
 */
@customElement('td-peq-graph')
export class TdPeqGraph extends LitElement {
  static override styles = css`
    :host {
      display: block;
      width: 100%;
      background: #05080c;
      border: 1px solid var(--en-color-line, #1f2a3b);
      border-radius: var(--en-radius-control, 5px);
      overflow: hidden;
    }

    canvas {
      display: block;
      width: 100%;
      height: 88px;
    }
  `;

  private readonly state = new SignalController(this, () => ({
    rev: rigStore.rigRev.get(),
    selectedBand: rigStore.peqSelectedBand.get(),
  }));

  @query('canvas')
  private canvasEl?: HTMLCanvasElement;

  private ro?: ResizeObserver;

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

  private draw(): void {
    const canvas = this.canvasEl;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(120, Math.round(rect.width || 400));
    const cssH = Math.max(60, Math.round(rect.height || 88));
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
      const y = Math.round(cssH / 2 - (db / 16) * (cssH / 2)) + 0.5;
      ctx.strokeStyle = db === 0 ? '#2b3a52' : '#151e2c';
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(cssW, y);
      ctx.stroke();
    }

    // Frequency guide ticks (100, 1k, 10k)
    for (const freq of [100, 1000, 10000]) {
      const nx = Math.log(freq / 25) / Math.log(16000 / 25);
      const x = Math.round(nx * (cssW - 1)) + 0.5;
      ctx.strokeStyle = '#151e2c';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, cssH);
      ctx.stroke();
    }

    const bands = rigStore.activeRig.parametricEq.bands;
    const selectedBand = this.state.snapshot.selectedBand;
    const sr = 48000;

    // Combined RBJ magnitude curve
    ctx.strokeStyle = '#f5a623';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let px = 0; px < cssW; px++) {
      const norm = px / (cssW - 1);
      const freq = 25 * Math.pow(16000 / 25, norm);
      const w0 = (2 * Math.PI * freq) / sr;
      const cosW = Math.cos(w0);
      const sinW = Math.sin(w0);
      let totalDb = 0;

      for (let b = 0; b < 4; b++) {
        const band = bands[b];
        const A = Math.pow(10, band.gainDb / 40);
        const wb = (2 * Math.PI * Math.min(band.freqHz, sr * 0.45)) / sr;
        const cosB = Math.cos(wb);
        const sinB = Math.sin(wb);
        const alpha = sinB / (2 * Math.max(0.35, band.q));
        let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
        if (b === 0) {
          const s = 2 * Math.sqrt(A) * alpha;
          b0 = A * (A + 1 - (A - 1) * cosB + s);
          b1 = 2 * A * (A - 1 - (A + 1) * cosB);
          b2 = A * (A + 1 - (A - 1) * cosB - s);
          a0 = A + 1 + (A - 1) * cosB + s;
          a1 = -2 * (A - 1 + (A + 1) * cosB);
          a2 = A + 1 + (A - 1) * cosB - s;
        } else if (b === 3) {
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
        totalDb += 10 * Math.log10(Math.max(1e-6, magSq));
      }
      const y = Math.max(3, Math.min(cssH - 3, cssH / 2 - (totalDb / 16) * (cssH / 2)));
      if (px === 0) ctx.moveTo(px, y);
      else ctx.lineTo(px, y);
    }
    ctx.stroke();

    // Band node markers
    bands.forEach((band, idx) => {
      const nx = Math.log(Math.max(25, Math.min(16000, band.freqHz)) / 25) / Math.log(16000 / 25);
      const cx = nx * (cssW - 1);
      const cy = Math.max(5, Math.min(cssH - 5, cssH / 2 - (band.gainDb / 16) * (cssH / 2)));
      ctx.fillStyle = idx === selectedBand ? '#38bdf8' : '#8b9bb4';
      ctx.beginPath();
      ctx.arc(cx, cy, idx === selectedBand ? 4.5 : 3, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  override render() {
    void this.state.snapshot;
    return html`<canvas role="img" aria-label="4-band parametric EQ frequency response curve"></canvas>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-peq-graph': TdPeqGraph;
  }
}
