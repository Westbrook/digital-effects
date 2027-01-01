import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { LitElement, css, html } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { rigStore } from '../state/rig-store';
import { consoleStyles } from './shared-styles';

interface PianoKeyDef {
  midi: number;
  note: string;
  label: string;
  isBlack: boolean;
  /** Index of the white key immediately beneath (0-based within the 2 octaves) */
  whiteIndex: number;
}

const WHITE_SEMITONES = [0, 2, 4, 5, 7, 9, 11] as const;
const WHITE_NAMES = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;
const BLACK_AFTER_WHITE: Record<number, { semi: number; name: string }> = {
  0: { semi: 1, name: 'C#' },
  1: { semi: 3, name: 'D#' },
  3: { semi: 6, name: 'F#' },
  4: { semi: 8, name: 'G#' },
  5: { semi: 10, name: 'A#' },
};

const MIN_OCTAVE_COUNT = 2;
const MAX_OCTAVE_COUNT = 4;
const MIN_WHITE_KEY_WIDTH = 30;
const TARGET_WHITE_KEY_WIDTH = 38;
const MAX_WHITE_KEY_WIDTH = 48;

/** Home-row QWERTY mapping relative to baseOctave (one octave + C above). */
const QWERTY_OFFSETS: Record<string, number> = {
  a: 0,
  w: 1,
  s: 2,
  e: 3,
  d: 4,
  f: 5,
  t: 6,
  g: 7,
  y: 8,
  h: 9,
  u: 10,
  j: 11,
  k: 12,
};

function buildKeys(baseOctave: number, octaveCount: number): PianoKeyDef[] {
  const keys: PianoKeyDef[] = [];
  let whiteIdx = 0;

  for (let oct = 0; oct < octaveCount; oct++) {
    const octave = baseOctave + oct;
    const octaveStartMidi = (octave + 1) * 12;

    for (let i = 0; i < WHITE_SEMITONES.length; i++) {
      const semi = WHITE_SEMITONES[i];
      const name = WHITE_NAMES[i];
      const midi = octaveStartMidi + semi;
      keys.push({
        midi,
        note: `${name}${octave}`,
        label: name === 'C' ? `C${octave}` : '',
        isBlack: false,
        whiteIndex: whiteIdx,
      });

      const black = BLACK_AFTER_WHITE[i];
      if (black) {
        keys.push({
          midi: octaveStartMidi + black.semi,
          note: `${black.name}${octave}`,
          label: '',
          isBlack: true,
          whiteIndex: whiteIdx,
        });
      }

      whiteIdx++;
    }
  }

  return keys;
}

/**
 * Compact 2-octave playable keyboard docked in the Performance rail.
 * Feeds a polyphonic brass-flavored synth directly into the WASM DSP chain
 * without requiring a microphone or uploaded audio file.
 */
@customElement('td-piano-keys')
export class TdPianoKeys extends LitElement {
  static override styles = [
    consoleStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding-top: 10px;
        border-top: 1px solid var(--en-color-line, #1f2a3b);
        min-width: 0;
        user-select: none;
        -webkit-user-select: none;
        -webkit-touch-callout: none;
      }

      .keys-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-width: 0;
      }

      .keys-meta {
        display: flex;
        align-items: baseline;
        gap: 6px;
        min-width: 0;
      }

      .keys-title {
        font-size: 0.68rem;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: var(--en-color-text-muted, #8b9bb4);
        margin: 0;
      }

      .keys-range {
        font-family: var(--font-mono);
        font-size: 0.64rem;
        font-variant-numeric: tabular-nums;
        color: var(--en-color-text, #edf2f7);
        white-space: nowrap;
      }

      .keys-controls {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
      }

      .hold-btn {
        --en-control-min-size: 24px;
        --en-button-inline-padding: 7px;
      }

      .oct-group {
        flex-shrink: 0;
      }

      .oct-group en-button {
        --en-control-min-size: 24px;
        --en-button-inline-padding: 7px;
      }

      .keys-scroll {
        overflow-x: auto;
        overflow-y: hidden;
        overscroll-behavior-x: contain;
        scrollbar-width: thin;
        scrollbar-color: var(--en-color-boundary, #31415a) transparent;
        border: 1px solid var(--en-color-line, #1f2a3b);
        border-radius: var(--en-radius-control, 5px);
        background: var(--surface-well, #05080c);
      }

      .keys-bed {
        position: relative;
        width: var(--td-key-bed-width, 420px);
        height: var(--td-key-bed-height, 86px);
        display: flex;
        user-select: none;
        -webkit-user-select: none;
      }

      .key {
        appearance: none;
        margin: 0;
        padding: 0;
        font-family: var(--font-mono);
        cursor: pointer;
        touch-action: pan-x;
        user-select: none;
        -webkit-user-select: none;
        -webkit-touch-callout: none;
        transition: background-color 60ms ease, color 60ms ease;
      }

      .key:focus-visible {
        outline: 2px solid var(--en-color-focus, #38bdf8);
        outline-offset: -2px;
        z-index: 4;
      }

      .key-white {
        position: relative;
        flex: 0 0 var(--td-white-key-width, 30px);
        height: 100%;
        display: flex;
        align-items: flex-end;
        justify-content: center;
        padding-bottom: 5px;
        background: #c8d2de;
        color: #16202e;
        border: 0;
        border-right: 1px solid #1f2a3b;
        font-size: 0.58rem;
        font-weight: 700;
        z-index: 1;
      }

      .key-white.is-last {
        border-right: 0;
      }

      @media (hover: hover) {
        .key-white:hover:not([aria-pressed='true']) {
          background: #dbe4ef;
        }
      }

      .key-white[aria-pressed='true'] {
        background: var(--en-color-action, #f5a623);
        color: #070a0f;
      }

      .key-black {
        position: absolute;
        top: 0;
        width: var(--td-black-key-width, 19px);
        height: 60%;
        background: #0b1119;
        color: #8b9bb4;
        border: 1px solid #263449;
        border-top: 0;
        border-radius: 0 0 3px 3px;
        z-index: 2;
      }

      @media (hover: hover) {
        .key-black:hover:not([aria-pressed='true']) {
          background: #172233;
        }
      }

      .key-black[aria-pressed='true'] {
        background: var(--en-color-focus, #38bdf8);
        border-color: #7dd3fc;
        color: #070a0f;
      }

      .keys-hint {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 0.65rem;
        color: var(--en-color-warning-text, #fbbf24);
        line-height: 1.25;
      }

      .keys-hint-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }

      .keys-hint-quiet {
        font-size: 0.62rem;
        color: var(--en-color-text-muted, #8b9bb4);
        line-height: 1.25;
      }

      .io-link {
        appearance: none;
        background: none;
        border: 0;
        padding: 2px 4px;
        border-radius: 3px;
        color: var(--en-color-link, #7dd3fc);
        font-family: inherit;
        font-size: 0.65rem;
        font-weight: 600;
        cursor: pointer;
        text-decoration: underline;
        text-underline-offset: 2px;
        white-space: nowrap;
        flex-shrink: 0;
      }

      .io-link.is-action {
        color: var(--en-color-action-text, #f5b947);
      }

      .io-link:focus-visible {
        outline: 2px solid var(--en-color-focus, #38bdf8);
        outline-offset: 1px;
      }
    `,
  ];

  @state() private baseOctave = 3;
  @state() private octaveCount = MIN_OCTAVE_COUNT;
  @state() private whiteKeyWidth = MIN_WHITE_KEY_WIDTH;
  @state() private holdMode = false;
  @state() private pressedMidis: ReadonlySet<number> = new Set();

  private readonly pointerNotes = new Map<number, number>();
  private readonly qwertyNotes = new Map<string, number>();
  private readonly latchedMidis = new Set<number>();
  private scrollObserver?: ResizeObserver;

  private readonly condState = new SignalController(this, () => ({
    outputGainDb: rigStore.conditioning.get().outputGainDb,
    panicMute: rigStore.isPanicMute.get(),
  }));

  private readonly handleWindowBlur = (): void => {
    if (!this.holdMode) this.releaseAll();
  };

  private readonly handleVisibilityChange = (): void => {
    if (document.hidden) this.releaseAll();
  };

  private readonly handlePreventEvent = (e: Event): void => {
    e.preventDefault();
  };

  private updateResponsiveLayout(width: number): void {
    if (width <= 0) return;
    const whitePerOct = WHITE_SEMITONES.length;
    const nextOctaves = Math.max(
      MIN_OCTAVE_COUNT,
      Math.min(MAX_OCTAVE_COUNT, Math.floor(width / (whitePerOct * TARGET_WHITE_KEY_WIDTH)))
    );
    const totalWhites = nextOctaves * whitePerOct;
    const fitWidth = width / totalWhites;
    const nextWhiteKeyWidth =
      fitWidth >= MIN_WHITE_KEY_WIDTH
        ? Math.min(MAX_WHITE_KEY_WIDTH, fitWidth)
        : MIN_WHITE_KEY_WIDTH;

    if (nextOctaves !== this.octaveCount) {
      this.octaveCount = nextOctaves;
      const maxBase = Math.max(1, 8 - nextOctaves);
      if (this.baseOctave > maxBase) {
        this.baseOctave = maxBase;
      }
    }
    if (Math.abs(nextWhiteKeyWidth - this.whiteKeyWidth) > 0.25) {
      this.whiteKeyWidth = nextWhiteKeyWidth;
    }
  }

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('blur', this.handleWindowBlur);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    this.addEventListener('contextmenu', this.handlePreventEvent);
    this.addEventListener('selectstart', this.handlePreventEvent);
  }

  protected override firstUpdated(): void {
    const scroll = this.renderRoot.querySelector<HTMLElement>('.keys-scroll');
    if (!scroll) return;
    this.scrollObserver = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? scroll.clientWidth;
      this.updateResponsiveLayout(width);
    });
    this.scrollObserver.observe(scroll);
  }

  override disconnectedCallback(): void {
    this.scrollObserver?.disconnect();
    window.removeEventListener('blur', this.handleWindowBlur);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.removeEventListener('contextmenu', this.handlePreventEvent);
    this.removeEventListener('selectstart', this.handlePreventEvent);
    this.releaseAll();
    super.disconnectedCallback();
  }

  private pressMidi(midi: number): void {
    if (this.pressedMidis.has(midi)) return;
    const next = new Set(this.pressedMidis);
    next.add(midi);
    this.pressedMidis = next;
    rigStore.noteOn(midi);
  }

  private releaseMidi(midi: number): void {
    if (!this.pressedMidis.has(midi)) return;
    if (this.latchedMidis.has(midi)) return;
    for (const m of this.pointerNotes.values()) {
      if (m === midi) return;
    }
    for (const m of this.qwertyNotes.values()) {
      if (m === midi) return;
    }
    const next = new Set(this.pressedMidis);
    next.delete(midi);
    this.pressedMidis = next;
    rigStore.noteOff(midi);
  }

  private releaseAll(): void {
    if (
      this.pointerNotes.size === 0 &&
      this.qwertyNotes.size === 0 &&
      this.latchedMidis.size === 0 &&
      this.pressedMidis.size === 0
    ) {
      return;
    }
    this.pointerNotes.clear();
    this.qwertyNotes.clear();
    this.latchedMidis.clear();
    this.pressedMidis = new Set();
    rigStore.allNotesOff();
  }

  private setHoldMode(next: boolean): void {
    this.holdMode = next;
    if (!next) {
      this.latchedMidis.clear();
      this.releaseAll();
    }
  }

  private toggleLatchedMidi(midi: number): void {
    if (this.latchedMidis.has(midi)) {
      this.latchedMidis.delete(midi);
      this.releaseMidi(midi);
    } else {
      this.latchedMidis.add(midi);
      this.pressMidi(midi);
    }
  }

  private shiftOctave(delta: -1 | 1): void {
    const maxBase = Math.max(1, 8 - this.octaveCount);
    const next = Math.max(1, Math.min(maxBase, this.baseOctave + delta));
    if (next === this.baseOctave) return;
    this.releaseAll();
    this.baseOctave = next;
  }

  private onPointerDown(midi: number, e: PointerEvent): void {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (this.holdMode) {
      this.toggleLatchedMidi(midi);
      return;
    }
    this.pointerNotes.set(e.pointerId, midi);
    this.pressMidi(midi);
  }

  private onPointerEnter(midi: number, e: PointerEvent): void {
    if (this.holdMode || e.pointerType !== 'mouse' || (e.buttons & 1) === 0) return;
    const prev = this.pointerNotes.get(e.pointerId);
    if (prev === midi) return;
    this.pointerNotes.set(e.pointerId, midi);
    if (prev !== undefined) this.releaseMidi(prev);
    this.pressMidi(midi);
  }

  private onPointerUp(e: PointerEvent): void {
    const midi = this.pointerNotes.get(e.pointerId);
    if (midi === undefined) return;
    this.pointerNotes.delete(e.pointerId);
    this.releaseMidi(midi);
  }

  private onBedKeyDown(e: KeyboardEvent): void {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const key = e.key.toLowerCase();
    const target = e.target as HTMLElement | null;

    if (key === ' ' || key === 'enter') {
      const midiAttr = target?.dataset?.midi;
      if (midiAttr !== undefined) {
        e.preventDefault();
        const midi = Number(midiAttr);
        if (this.holdMode) {
          this.toggleLatchedMidi(midi);
        } else {
          this.qwertyNotes.set(`__btn_${midi}`, midi);
          this.pressMidi(midi);
        }
      }
      return;
    }

    const offset = QWERTY_OFFSETS[key];
    if (offset !== undefined) {
      e.preventDefault();
      const midi = (this.baseOctave + 1) * 12 + offset;
      if (this.holdMode) {
        this.toggleLatchedMidi(midi);
      } else {
        this.qwertyNotes.set(key, midi);
        this.pressMidi(midi);
      }
    }
  }

  private onBedKeyUp(e: KeyboardEvent): void {
    const key = e.key.toLowerCase();
    const target = e.target as HTMLElement | null;

    if (key === ' ' || key === 'enter') {
      const midiAttr = target?.dataset?.midi;
      if (midiAttr !== undefined) {
        const midi = Number(midiAttr);
        this.qwertyNotes.delete(`__btn_${midi}`);
        this.releaseMidi(midi);
      }
      return;
    }

    const midi = this.qwertyNotes.get(key);
    if (midi !== undefined) {
      this.qwertyNotes.delete(key);
      this.releaseMidi(midi);
    }
  }

  override render() {
    const keys = buildKeys(this.baseOctave, this.octaveCount);
    const whiteKeys = keys.filter((k) => !k.isBlack);
    const blackKeys = keys.filter((k) => k.isBlack);
    const { outputGainDb, panicMute } = this.condState.snapshot;
    const monitorMuted = outputGainDb <= -50 || panicMute;
    const maxBase = Math.max(1, 8 - this.octaveCount);
    const topOctave = this.baseOctave + this.octaveCount - 1;
    const whiteW = this.whiteKeyWidth;
    const blackW = Math.round(whiteW * 0.63);
    const bedWidth = Math.round(whiteW * whiteKeys.length);
    const bedHeight = Math.round(Math.min(104, 86 + Math.max(0, whiteW - MIN_WHITE_KEY_WIDTH) * 1.1));
    const bedStyle = `--td-key-bed-width:${bedWidth}px;--td-key-bed-height:${bedHeight}px;--td-white-key-width:${whiteW.toFixed(2)}px;--td-black-key-width:${blackW}px;`;

    return html`
      <div class="keys-head">
        <div class="keys-meta">
          <h3 class="keys-title">Keys</h3>
          <span class="keys-range">C${this.baseOctave}–B${topOctave}</span>
        </div>
        <div id="keys-controls" class="keys-controls">
          <en-toggle-button
            id="btn-keys-hold"
            class="hold-btn ${this.holdMode ? 'state-freeze' : 'state-off'}"
            size="small"
            variant="secondary"
            aria-label="Hold drone notes hands-free"
            .pressed=${this.holdMode}
            @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
              if (e.target !== e.currentTarget) return;
              this.setHoldMode(e.detail.proposed);
            }}
          >Hold</en-toggle-button>
          <en-button-group class="oct-group" size="small" joined label="Keyboard octave">
            <en-button
              id="btn-oct-down"
              size="inherit"
              variant="secondary"
              aria-label="Octave down"
              ?disabled=${this.baseOctave <= 1}
              @click=${() => this.shiftOctave(-1)}
            >−</en-button>
            <en-button
              id="btn-oct-up"
              size="inherit"
              variant="secondary"
              aria-label="Octave up"
              ?disabled=${this.baseOctave >= maxBase}
              @click=${() => this.shiftOctave(1)}
            >+</en-button>
          </en-button-group>
        </div>
      </div>

      <en-tooltip for="btn-keys-hold" warmup-group="keys-controls" arrow>
        <span slot="content">Latch clicked notes on as a continuous drone or chord so both hands are free to tweak effects</span>
      </en-tooltip>
      <en-tooltip for="btn-oct-down" warmup-group="keys-controls" arrow>
        <span slot="content">Shift keyboard range down one octave</span>
      </en-tooltip>
      <en-tooltip for="btn-oct-up" warmup-group="keys-controls" arrow>
        <span slot="content">Shift keyboard range up one octave</span>
      </en-tooltip>

      <div class="keys-scroll" aria-label=${`Scrollable ${this.octaveCount}-octave keyboard`}>
        <div
          class="keys-bed"
          style=${bedStyle}
          role="group"
          aria-label="Synth input keyboard"
          @keydown=${this.onBedKeyDown}
          @keyup=${this.onBedKeyUp}
        >
          ${whiteKeys.map(
            (k, idx) => html`
              <button
                type="button"
                class=${idx === whiteKeys.length - 1 ? 'key key-white is-last' : 'key key-white'}
                data-midi=${k.midi}
                aria-label=${k.note}
                aria-pressed=${this.pressedMidis.has(k.midi)}
                @pointerdown=${(e: PointerEvent) => this.onPointerDown(k.midi, e)}
                @pointerenter=${(e: PointerEvent) => this.onPointerEnter(k.midi, e)}
                @pointerup=${this.onPointerUp}
                @pointerleave=${this.onPointerUp}
                @pointercancel=${this.onPointerUp}
                @blur=${() => {
                  this.qwertyNotes.delete(`__btn_${k.midi}`);
                  this.releaseMidi(k.midi);
                }}
              >${k.label}</button>
            `
          )}
          ${blackKeys.map((k) => {
            const leftPx = (k.whiteIndex + 1) * whiteW - blackW / 2;
            return html`
              <button
                type="button"
                class="key key-black"
                style=${`left:${leftPx.toFixed(2)}px`}
                data-midi=${k.midi}
                aria-label=${k.note}
                aria-pressed=${this.pressedMidis.has(k.midi)}
                @pointerdown=${(e: PointerEvent) => this.onPointerDown(k.midi, e)}
                @pointerenter=${(e: PointerEvent) => this.onPointerEnter(k.midi, e)}
                @pointerup=${this.onPointerUp}
                @pointerleave=${this.onPointerUp}
                @pointercancel=${this.onPointerUp}
                @blur=${() => {
                  this.qwertyNotes.delete(`__btn_${k.midi}`);
                  this.releaseMidi(k.midi);
                }}
              ></button>
            `;
          })}
        </div>
      </div>

      ${monitorMuted
        ? html`
            <div class="keys-hint">
              <span>${panicMute ? 'Panic muted' : `Muted (${outputGainDb.toFixed(0)} dB)`}</span>
              <span class="keys-hint-actions">
                <button
                  id="btn-keys-unmute"
                  type="button"
                  class="io-link is-action"
                  @click=${() => rigStore.unmuteMonitorSafe(-12)}
                >Unmute -12 dB</button>
                <button
                  id="btn-keys-io"
                  type="button"
                  class="io-link"
                  @click=${() => rigStore.activeTab.set('io')}
                >I/O</button>
              </span>
            </div>
            <en-tooltip for="btn-keys-unmute" arrow>
              <span slot="content">Raise output monitor to a safe -12 dB level so you can hear the keyboard</span>
            </en-tooltip>
            <en-tooltip for="btn-keys-io" arrow>
              <span slot="content">Open I/O &amp; Remote tab for input source and monitor level controls</span>
            </en-tooltip>
          `
        : html`<div class="keys-hint-quiet">${this.holdMode ? 'Hold active — tap keys to latch drone/chords' : `Scroll for 2nd oct · Hold latches drone · A–K plays`}</div>`}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-piano-keys': TdPianoKeys;
  }
}
