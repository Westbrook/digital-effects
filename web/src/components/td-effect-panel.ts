import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { LitElement, TemplateResult, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import {
  EFFECT_RECIPES,
  EffectRecipe,
  NoteSubdivision,
  RING_FREQ_SNAPS,
} from '../audio/effect-recipes';
import {
  DRIVE_MODES,
  EQ_VOICINGS,
  EffectIdNum,
  GRANULAR_MODES,
  H9_MODES,
  MOD_MODES,
  RigPreset,
  TAPE_HEAD_MODES,
} from '../audio/presets';
import { EFFECT_NAMES, TempoTarget, getRigEffectBypass, rigStore } from '../state/rig-store';
import { consoleStyles } from './shared-styles';
import './td-peq-graph';

const LOOPER_STATE_LABELS = ['EMPTY', 'REC', 'PLAY', 'DUB', 'STOP'] as const;
const LOOPER_STATE_VARIANTS = ['neutral', 'danger', 'success', 'warning', 'neutral'] as const;
const PEQ_BAND_LABELS = ['Low Shelf', 'Low-Mid', 'High-Mid', 'High Shelf'] as const;

const GRANULAR_PARAM_META: readonly { label: string; fmt: (v: number) => string }[] = [
  { label: 'Grain Density', fmt: (v) => `${Math.round((0.25 + v * 0.7) * 100)}%` },
  { label: 'LFO Depth / Rate', fmt: (v) => `${(0.15 + v * 2.0).toFixed(2)} Hz` },
  { label: 'Reverse Prob', fmt: (v) => `${Math.round(v * 100)}%` },
  { label: 'Pitch Spread', fmt: (v) => `±${(v * 12).toFixed(1)} st` },
  { label: 'Time Scatter', fmt: (v) => `${Math.round(v * 100)}%` },
  { label: 'Detune Spread', fmt: (v) => `±${(v * 1.5).toFixed(2)} st` },
  { label: 'LFO Rate', fmt: (v) => `${(0.2 + v * 6.0).toFixed(1)} Hz` },
  { label: 'Grain Density', fmt: (v) => `${Math.round((0.2 + v * 0.75) * 100)}%` },
];

type SliderSpec = {
  label: string;
  wire: string;
  min: number;
  max: number;
  step: number;
  value: number;
  defaultValue: number;
  valueText: string;
  apply: (rig: RigPreset, v: number) => void;
};

/**
 * Renders any of the 13 DSP effects flat inside a hairline-ruled workspace cell
 * (or wide multi-column editor). Zero nested cards, zero unbalanced borders.
 */
@customElement('td-effect-panel')
export class TdEffectPanel extends LitElement {
  static override styles = [
    consoleStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px 12px;
        background: var(--en-color-surface, #0d121a);
        min-width: 0;
        height: 100%;
      }

      :host([bypassed]) {
        background: var(--en-color-canvas, #070a0f);
      }

      :host([bypassed]) .body {
        opacity: 0.65;
      }

      .head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-bottom: 7px;
        border-bottom: 1px solid var(--en-color-line, #1f2a3b);
        min-width: 0;
      }

      .title-wrap {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
      }

      .status-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        flex-shrink: 0;
        background: var(--en-color-boundary, #31415a);
      }

      :host(:not([bypassed])) .status-dot {
        background: var(--en-color-success-text, #34d399);
      }

      .title {
        font-size: 0.78rem;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: var(--en-color-text, #edf2f7);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .head-actions {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
      }

      .recipe-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
        min-width: 0;
      }

      .recipe-row en-button {
        --en-control-min-size: 26px;
        --en-button-inline-padding: 7px;
      }

      .recipe-row en-button::part(control) {
        font-size: 0.72rem;
      }

      .body {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
      }

      .controls-grid {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 6px 14px;
      }

      :host([layout='editor']) .controls-grid {
        grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
      }

      .action-strip {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
      }

      /* Looper flat rows (no nested bordered card boxes!) */
      .looper-track {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding-top: 8px;
        border-top: 1px solid var(--en-color-line, #1f2a3b);
      }

      .looper-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 0.74rem;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.05em;
      }

      .looper-bar {
        --en-progress-color: var(--en-color-action, #f5a623);
        --en-progress-size: 5px;
      }

      :host([layout='editor']) .looper-tracks {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
        gap: 16px;
      }

      :host([layout='editor']) .looper-track {
        border-top: none;
        padding-top: 0;
      }
    `,
  ];

  @property({ type: Number })
  effectId: EffectIdNum = 0;

  @property({ type: String, reflect: true })
  layout: 'rack' | 'editor' = 'rack';

  @property({ type: Boolean, reflect: true })
  bypassed = false;

  @property({ type: Boolean })
  allowMinimize = false;

  private readonly state = new SignalController(this, () => ({
    rev: rigStore.rigRev.get(),
    peqBand: rigStore.peqSelectedBand.get(),
    bpm: rigStore.tempoBpm.get(),
    tempoSync: rigStore.tempoSync.get(),
  }));

  private readonly looperMeters = new SignalController(this, () => {
    if (this.effectId !== 11) return null;
    return rigStore.meters.get().looperTracks ?? null;
  });

  private onSliderChange(spec: SliderSpec, e: CustomEvent<{ proposed: number }>): void {
    if (e.target !== e.currentTarget) return;
    const v = e.detail.proposed;
    if (!Number.isFinite(v)) return;
    rigStore.mutateRig(spec.wire, (rig) => spec.apply(rig, v), v);
  }

  private onSliderReset(spec: SliderSpec): void {
    rigStore.mutateRig(spec.wire, (rig) => spec.apply(rig, spec.defaultValue), spec.defaultValue);
  }

  private renderSliders(specs: SliderSpec[]): TemplateResult {
    return html`
      <div class="controls-grid">
        ${specs.map(
          (spec) => html`
            <en-slider
              size="small"
              label=${spec.label}
              min=${spec.min}
              max=${spec.max}
              step=${spec.step}
              show-value
              .value=${spec.value}
              value-text=${spec.valueText}
              @dblclick=${() => this.onSliderReset(spec)}
              @en-change=${(e: CustomEvent<{ proposed: number }>) => this.onSliderChange(spec, e)}
            ></en-slider>
          `
        )}
      </div>
    `;
  }

  private renderModeGroup(
    label: string,
    items: readonly string[],
    selectedIdx: number,
    onSelect: (idx: number) => void,
    joined = false
  ): TemplateResult {
    const toggleItems = items.map((text, idx) => ({ value: String(idx), label: text }));
    return html`
      <en-toggle-group
        size="small"
        label=${label}
        ?joined=${joined}
        .items=${toggleItems}
        .value=${[String(selectedIdx)]}
        @en-change=${(e: CustomEvent<{ proposed: readonly string[] }>) => {
          if (e.target !== e.currentTarget) return;
          const next = e.detail.proposed[0];
          if (next === undefined) return;
          onSelect(Number(next));
        }}
      ></en-toggle-group>
    `;
  }

  private renderRecipes(recipes?: readonly EffectRecipe[]): TemplateResult | typeof nothing {
    if (!recipes || recipes.length === 0) return nothing;
    return html`
      <div id="fx-recipes" class="recipe-row" role="group" aria-label=${`${EFFECT_NAMES[this.effectId]} quick presets`}>
        ${recipes.map(
          (rec) => html`
            <en-button
              id=${`rec-${rec.id}`}
              size="small"
              variant="secondary"
              @click=${() => rigStore.applyEffectRecipe(this.effectId, rec)}
            >${rec.label}</en-button>
          `
        )}
      </div>
      ${recipes.map(
        (rec) => html`
          <td-tooltip for=${`rec-${rec.id}`} warmup-group="fx-recipes" arrow>
            <span slot="content">${rec.description}</span>
          </td-tooltip>
        `
      )}
    `;
  }

  private renderTempoSync(
    target: TempoTarget,
    subs: readonly NoteSubdivision[]
  ): TemplateResult {
    const { bpm, tempoSync } = this.state.snapshot;
    const active = tempoSync[target];
    return html`
      <en-toggle-group
        size="small"
        joined
        allow-empty
        label=${`Tempo sync (${bpm} BPM)`}
        .items=${subs.map((s) => ({ value: s, label: s }))}
        .value=${active ? [active] : []}
        @en-change=${(e: CustomEvent<{ proposed: readonly string[] }>) => {
          if (e.target !== e.currentTarget) return;
          const next = e.detail.proposed[0] as NoteSubdivision | undefined;
          if (next) rigStore.applyTempoSubdivision(target, next);
        }}
      ></en-toggle-group>
    `;
  }

  private renderBody(rig: RigPreset): TemplateResult {
    switch (this.effectId) {
      case 0: {
        const intervals = ['-24', '-12', '-7', '0', '7', '12'];
        const labels = ['-2o', '-1o', '-5th', '0', '+5th', '+1o'];
        const cur = intervals.includes(String(rig.pitch.semitones)) ? [String(rig.pitch.semitones)] : [];
        return html`
          <en-toggle-group
            size="small"
            joined
            allow-empty
            label="Pitch interval presets"
            .items=${intervals.map((v, i) => ({ value: v, label: labels[i] }))}
            .value=${cur}
            @en-change=${(e: CustomEvent<{ proposed: readonly string[] }>) => {
              if (e.target !== e.currentTarget) return;
              const raw = e.detail.proposed[0];
              if (raw === undefined) return;
              const s = Number(raw);
              rigStore.mutateRig('pitchSemitones', (r) => { r.pitch.semitones = s; }, s);
            }}
          ></en-toggle-group>
          ${this.renderSliders([
            {
              label: 'Pitch Shift',
              wire: 'pitchSemitones',
              min: -24, max: 12, step: 0.5,
              value: rig.pitch.semitones,
              defaultValue: -12,
              valueText: `${rig.pitch.semitones > 0 ? '+' : ''}${rig.pitch.semitones.toFixed(1)} st`,
              apply: (r, v) => { r.pitch.semitones = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'pitchBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.pitch.blend,
              defaultValue: 0.45,
              valueText: `${Math.round(rig.pitch.blend * 100)}%`,
              apply: (r, v) => { r.pitch.blend = v; },
            },
            {
              label: 'Voice Tone (LPF)',
              wire: 'pitchToneHz',
              min: 800, max: 12000, step: 100,
              value: rig.pitch.toneHz,
              defaultValue: 4500,
              valueText: `${Math.round(rig.pitch.toneHz)} Hz`,
              apply: (r, v) => { r.pitch.toneHz = v; },
            },
          ])}
        `;
      }

      case 1: {
        const curSnap = RING_FREQ_SNAPS.find((s) => Math.abs(s.hz - rig.ring.freqHz) < 1);
        return html`
          ${this.renderModeGroup('Carrier waveform', ['Sine', 'Triangle'], rig.ring.waveform, (i) => {
            const w = i === 1 ? 1 : 0;
            rigStore.mutateRig('ringWaveform', (r) => { r.ring.waveform = w; }, w);
          }, true)}
          <en-toggle-group
            size="small"
            joined
            allow-empty
            label="Musical carrier tuning (Bb horn)"
            .items=${RING_FREQ_SNAPS.map((s) => ({ value: String(s.hz), label: s.label }))}
            .value=${curSnap ? [String(curSnap.hz)] : []}
            @en-change=${(e: CustomEvent<{ proposed: readonly string[] }>) => {
              if (e.target !== e.currentTarget) return;
              const raw = e.detail.proposed[0];
              if (raw === undefined) return;
              const hz = Number(raw);
              rigStore.mutateRig('ringFreqHz', (r) => { r.ring.freqHz = hz; }, hz);
            }}
          ></en-toggle-group>
          ${this.renderSliders([
            {
              label: 'Carrier Freq',
              wire: 'ringFreqHz',
              min: 2, max: 1000, step: 1,
              value: rig.ring.freqHz,
              defaultValue: 117,
              valueText: `${Math.round(rig.ring.freqHz)} Hz`,
              apply: (r, v) => { r.ring.freqHz = v; },
            },
            {
              label: 'Envelope Sweep',
              wire: 'ringEnvMod',
              min: 0, max: 1, step: 0.01,
              value: rig.ring.envMod,
              defaultValue: 0.25,
              valueText: `${Math.round(rig.ring.envMod * 100)}%`,
              apply: (r, v) => { r.ring.envMod = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'ringBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.ring.blend,
              defaultValue: 0.45,
              valueText: `${Math.round(rig.ring.blend * 100)}%`,
              apply: (r, v) => { r.ring.blend = v; },
            },
          ])}
        `;
      }

      case 2:
        return html`
          ${this.renderRecipes(EFFECT_RECIPES[2])}
          <div id="fx-actions" class="action-strip">
            <en-toggle-button
              id="btn-trails"
              size="small"
              variant="secondary"
              .pressed=${rig.reverb.trails}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                rigStore.mutateRig('reverbTrails', (r) => { r.reverb.trails = e.detail.proposed; }, e.detail.proposed);
              }}
            >Trails: ${rig.reverb.trails ? 'ON' : 'OFF'}</en-toggle-button>
            <en-button id="btn-clear" size="small" variant="secondary" @click=${() => rigStore.clearEffect(2)}>Clear</en-button>
          </div>
          <td-tooltip for="btn-trails" warmup-group="fx-actions" arrow>
            <span slot="content">When ON, bypassing stops new input while existing reverb tails decay naturally instead of cutting off</span>
          </td-tooltip>
          <td-tooltip for="btn-clear" warmup-group="fx-actions" arrow>
            <span slot="content">Immediately flush buffered reverb tails to silence</span>
          </td-tooltip>
          ${this.renderSliders([
            {
              label: 'Decay',
              wire: 'reverbDecay',
              min: 0.05, max: 0.98, step: 0.01,
              value: rig.reverb.decay,
              defaultValue: 0.65,
              valueText: `${Math.round(rig.reverb.decay * 100)}%`,
              apply: (r, v) => { r.reverb.decay = v; },
            },
            {
              label: 'HF Damping',
              wire: 'reverbDamping',
              min: 0, max: 1, step: 0.01,
              value: rig.reverb.damping,
              defaultValue: 0.4,
              valueText: `${Math.round(rig.reverb.damping * 100)}%`,
              apply: (r, v) => { r.reverb.damping = v; },
            },
            {
              label: 'Pre-Delay',
              wire: 'reverbPreDelayMs',
              min: 0, max: 120, step: 1,
              value: rig.reverb.preDelayMs,
              defaultValue: 20,
              valueText: `${Math.round(rig.reverb.preDelayMs)} ms`,
              apply: (r, v) => { r.reverb.preDelayMs = v; },
            },
            {
              label: 'Hall Mod',
              wire: 'reverbModDepth',
              min: 0, max: 1, step: 0.01,
              value: rig.reverb.modDepth,
              defaultValue: 0.25,
              valueText: `${Math.round(rig.reverb.modDepth * 100)}%`,
              apply: (r, v) => { r.reverb.modDepth = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'reverbBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.reverb.blend,
              defaultValue: 0.32,
              valueText: `${Math.round(rig.reverb.blend * 100)}%`,
              apply: (r, v) => { r.reverb.blend = v; },
            },
          ])}
        `;

      case 3: {
        const isPitchMode = rig.granular.mode >= 5;
        const paramMeta = GRANULAR_PARAM_META[rig.granular.mode] ?? GRANULAR_PARAM_META[0];
        const delayOrPitchText = isPitchMode
          ? `${(rig.granular.delayPitch * 2 - 1) * 12 >= 0 ? '+' : ''}${((rig.granular.delayPitch * 2 - 1) * 12).toFixed(1)} st`
          : `${Math.round(20 + rig.granular.delayPitch * 2180)} ms`;
        const chopText =
          rig.granular.chop <= 0.5
            ? `${Math.round(35 + rig.granular.chop * 2 * 325)} ms`
            : `Auto ${Math.round((rig.granular.chop - 0.5) * 200)}%`;

        return html`
          ${this.renderRecipes(EFFECT_RECIPES[3])}
          ${this.renderModeGroup('Granular mode', GRANULAR_MODES, rig.granular.mode, (i) => {
            rigStore.mutateRig('granularMode', (r) => { r.granular.mode = i; }, i);
          })}
          <div id="fx-actions" class="action-strip">
            <en-toggle-button
              id="btn-fx-freeze"
              size="small"
              class=${rig.granular.freeze ? 'state-freeze' : 'state-off'}
              variant="secondary"
              .pressed=${rig.granular.freeze}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                if (e.detail.proposed !== rig.granular.freeze) rigStore.toggleFreeze();
              }}
            >${rig.granular.freeze ? 'FREEZE: LOCKED' : 'Freeze'}</en-toggle-button>
            <en-toggle-button
              id="btn-trails"
              size="small"
              variant="secondary"
              .pressed=${rig.granular.trails}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                rigStore.mutateRig('granularTrails', (r) => { r.granular.trails = e.detail.proposed; }, e.detail.proposed);
              }}
            >Trails: ${rig.granular.trails ? 'ON' : 'OFF'}</en-toggle-button>
            <en-button id="btn-clear" size="small" variant="secondary" @click=${() => rigStore.clearEffect(3)}>Clear</en-button>
          </div>
          <td-tooltip for="btn-fx-freeze" warmup-group="fx-actions" arrow>
            <span slot="content">Lock the Granular buffer to sustain captured sound indefinitely as a drone (F)</span>
          </td-tooltip>
          <td-tooltip for="btn-trails" warmup-group="fx-actions" arrow>
            <span slot="content">When ON, bypassing stops new input while active grains decay naturally; when OFF, silently buffers for Freeze</span>
          </td-tooltip>
          <td-tooltip for="btn-clear" warmup-group="fx-actions" arrow>
            <span slot="content">Flush the granular ring buffer and unlock Freeze immediately</span>
          </td-tooltip>
          ${this.renderSliders([
            {
              label: isPitchMode ? (rig.granular.mode === 6 ? 'Pitch Sweep' : 'Pitch Shift') : 'Delay Time',
              wire: 'granularDelayPitch',
              min: 0, max: 1, step: 0.01,
              value: rig.granular.delayPitch,
              defaultValue: 0.3,
              valueText: delayOrPitchText,
              apply: (r, v) => { r.granular.delayPitch = v; },
            },
            {
              label: paramMeta.label,
              wire: 'granularParam',
              min: 0, max: 1, step: 0.01,
              value: rig.granular.param,
              defaultValue: 0.5,
              valueText: paramMeta.fmt(rig.granular.param),
              apply: (r, v) => { r.granular.param = v; },
            },
            {
              label: rig.granular.chop > 0.5 ? 'Auto-Freeze Threshold' : 'Grain Size',
              wire: 'granularChop',
              min: 0, max: 1, step: 0.01,
              value: rig.granular.chop,
              defaultValue: 0.35,
              valueText: chopText,
              apply: (r, v) => { r.granular.chop = v; },
            },
            {
              label: 'Feedback',
              wire: 'granularFeedback',
              min: 0, max: 0.95, step: 0.01,
              value: rig.granular.feedback,
              defaultValue: 0.5,
              valueText: `${Math.round(rig.granular.feedback * 100)}%`,
              apply: (r, v) => { r.granular.feedback = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'granularBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.granular.blend,
              defaultValue: 0.48,
              valueText: `${Math.round(rig.granular.blend * 100)}%`,
              apply: (r, v) => { r.granular.blend = v; },
            },
          ])}
        `;
      }

      case 4:
        return html`
          ${this.renderRecipes(EFFECT_RECIPES[4])}
          ${this.renderSliders([
            {
              label: 'Sustain',
              wire: 'compSustain',
              min: 0, max: 1, step: 0.01,
              value: rig.compressor.sustain,
              defaultValue: 0.4,
              valueText: `${Math.round(rig.compressor.sustain * 100)}%`,
              apply: (r, v) => { r.compressor.sustain = v; },
            },
            {
              label: 'Attack',
              wire: 'compAttackMs',
              min: 2, max: 50, step: 1,
              value: rig.compressor.attackMs,
              defaultValue: 14,
              valueText: `${Math.round(rig.compressor.attackMs)} ms`,
              apply: (r, v) => { r.compressor.attackMs = v; },
            },
            {
              label: 'Makeup Level',
              wire: 'compLevelDb',
              min: -6, max: 12, step: 0.5,
              value: rig.compressor.levelDb,
              defaultValue: 2,
              valueText: `${rig.compressor.levelDb.toFixed(1)} dB`,
              apply: (r, v) => { r.compressor.levelDb = v; },
            },
            {
              label: 'Parallel Blend',
              wire: 'compBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.compressor.blend,
              defaultValue: 0.7,
              valueText: `${Math.round(rig.compressor.blend * 100)}%`,
              apply: (r, v) => { r.compressor.blend = v; },
            },
          ])}
        `;

      case 5:
        return html`
          <td-peq-graph mode="tone"></td-peq-graph>
          ${this.renderModeGroup('EQ voicing', EQ_VOICINGS, rig.toneEq.voicing, (i) => {
            rigStore.mutateRig('eqVoicing', (r) => { r.toneEq.voicing = i; }, i);
          })}
          ${this.renderSliders([
            {
              label: 'Low (130 Hz)',
              wire: 'eqLowDb',
              min: -12, max: 12, step: 0.5,
              value: rig.toneEq.lowDb,
              defaultValue: 0,
              valueText: `${rig.toneEq.lowDb.toFixed(1)} dB`,
              apply: (r, v) => { r.toneEq.lowDb = v; },
            },
            {
              label: 'Mid (850 Hz)',
              wire: 'eqMidDb',
              min: -12, max: 12, step: 0.5,
              value: rig.toneEq.midDb,
              defaultValue: 0,
              valueText: `${rig.toneEq.midDb.toFixed(1)} dB`,
              apply: (r, v) => { r.toneEq.midDb = v; },
            },
            {
              label: 'High (3.5 kHz)',
              wire: 'eqHighDb',
              min: -12, max: 12, step: 0.5,
              value: rig.toneEq.highDb,
              defaultValue: 0,
              valueText: `${rig.toneEq.highDb.toFixed(1)} dB`,
              apply: (r, v) => { r.toneEq.highDb = v; },
            },
          ])}
        `;

      case 6:
        return html`
          ${this.renderRecipes(EFFECT_RECIPES[6])}
          ${this.renderModeGroup('Drive mode', DRIVE_MODES, rig.driveSynth.mode, (i) => {
            rigStore.mutateRig('driveMode', (r) => { r.driveSynth.mode = i; }, i);
          }, true)}
          ${this.renderSliders([
            {
              label: 'Drive',
              wire: 'driveAmount',
              min: 0, max: 1, step: 0.01,
              value: rig.driveSynth.drive,
              defaultValue: 0.45,
              valueText: `${Math.round(rig.driveSynth.drive * 100)}%`,
              apply: (r, v) => { r.driveSynth.drive = v; },
            },
            {
              label: 'Tone (LPF)',
              wire: 'driveToneHz',
              min: 600, max: 8000, step: 50,
              value: rig.driveSynth.toneHz,
              defaultValue: 3200,
              valueText: `${Math.round(rig.driveSynth.toneHz)} Hz`,
              apply: (r, v) => { r.driveSynth.toneHz = v; },
            },
            {
              label: 'Clean / Wet Blend',
              wire: 'driveBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.driveSynth.blend,
              defaultValue: 0.55,
              valueText: `${Math.round(rig.driveSynth.blend * 100)}%`,
              apply: (r, v) => { r.driveSynth.blend = v; },
            },
          ])}
        `;

      case 7:
        return html`
          ${this.renderModeGroup('Modulation mode', MOD_MODES, rig.modulation.mode, (i) => {
            rigStore.mutateRig('modMode', (r) => { r.modulation.mode = i; }, i);
          }, true)}
          ${this.renderTempoSync('mod', ['1/2', '1/4', '1/8', '1/16'])}
          ${this.renderSliders([
            {
              label: 'LFO Rate',
              wire: 'modRateHz',
              min: 0.1, max: 8, step: 0.05,
              value: rig.modulation.rateHz,
              defaultValue: 1.2,
              valueText: `${rig.modulation.rateHz.toFixed(2)} Hz`,
              apply: (r, v) => { r.modulation.rateHz = v; },
            },
            {
              label: 'Depth',
              wire: 'modDepth',
              min: 0, max: 1, step: 0.01,
              value: rig.modulation.depth,
              defaultValue: 0.55,
              valueText: `${Math.round(rig.modulation.depth * 100)}%`,
              apply: (r, v) => { r.modulation.depth = v; },
            },
            {
              label: 'Feedback',
              wire: 'modFeedback',
              min: 0, max: 0.85, step: 0.01,
              value: rig.modulation.feedback,
              defaultValue: 0.25,
              valueText: `${Math.round(rig.modulation.feedback * 100)}%`,
              apply: (r, v) => { r.modulation.feedback = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'modBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.modulation.blend,
              defaultValue: 0.45,
              valueText: `${Math.round(rig.modulation.blend * 100)}%`,
              apply: (r, v) => { r.modulation.blend = v; },
            },
          ])}
        `;

      case 8:
        return html`
          ${this.renderTempoSync('delay', ['1/4', '1/8.', '1/8', '1/4T', '1/16'])}
          <div id="fx-actions" class="action-strip">
            <en-button id="btn-tap" size="small" variant="primary" @click=${() => rigStore.tapMasterTempo('delay')}>Tap</en-button>
            <en-toggle-button
              id="btn-trails"
              size="small"
              variant="secondary"
              .pressed=${rig.delay.trails}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                rigStore.mutateRig('delayTrails', (r) => { r.delay.trails = e.detail.proposed; }, e.detail.proposed);
              }}
            >Trails: ${rig.delay.trails ? 'ON' : 'OFF'}</en-toggle-button>
            <en-button id="btn-clear" size="small" variant="secondary" @click=${() => rigStore.clearEffect(8)}>Clear</en-button>
          </div>
          <td-tooltip for="btn-tap" warmup-group="fx-actions" arrow>
            <span slot="content">Tap rhythmically to set master tempo and lock delay time to quarter notes (T)</span>
          </td-tooltip>
          <td-tooltip for="btn-trails" warmup-group="fx-actions" arrow>
            <span slot="content">When ON, bypassing stops new input while existing echoes keep repeating until they decay</span>
          </td-tooltip>
          <td-tooltip for="btn-clear" warmup-group="fx-actions" arrow>
            <span slot="content">Immediately flush buffered delay repeats to silence</span>
          </td-tooltip>
          ${this.renderSliders([
            {
              label: 'Delay Time',
              wire: 'delayTimeMs',
              min: 40, max: 1500, step: 5,
              value: rig.delay.timeMs,
              defaultValue: 360,
              valueText: `${Math.round(rig.delay.timeMs)} ms`,
              apply: (r, v) => { r.delay.timeMs = v; },
            },
            {
              label: 'Feedback',
              wire: 'delayFeedback',
              min: 0, max: 0.92, step: 0.01,
              value: rig.delay.feedback,
              defaultValue: 0.42,
              valueText: `${Math.round(rig.delay.feedback * 100)}%`,
              apply: (r, v) => { r.delay.feedback = v; },
            },
            {
              label: 'Analog Tone',
              wire: 'delayToneHz',
              min: 1000, max: 12000, step: 100,
              value: rig.delay.toneHz,
              defaultValue: 4200,
              valueText: `${Math.round(rig.delay.toneHz)} Hz`,
              apply: (r, v) => { r.delay.toneHz = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'delayBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.delay.blend,
              defaultValue: 0.35,
              valueText: `${Math.round(rig.delay.blend * 100)}%`,
              apply: (r, v) => { r.delay.blend = v; },
            },
          ])}
        `;

      case 9:
        return html`
          ${this.renderModeGroup('Tape head mode', TAPE_HEAD_MODES, rig.tapeDelay.headMode, (i) => {
            rigStore.mutateRig('tapeHeadMode', (r) => { r.tapeDelay.headMode = i; }, i);
          }, true)}
          ${this.renderTempoSync('tape', ['1/4', '1/8.', '1/8', '1/4T'])}
          <div id="fx-actions" class="action-strip">
            <en-button id="btn-tap" size="small" variant="primary" @click=${() => rigStore.tapMasterTempo('tape')}>Tap</en-button>
            <en-toggle-button
              id="btn-trails"
              size="small"
              variant="secondary"
              .pressed=${rig.tapeDelay.trails}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                rigStore.mutateRig('tapeTrails', (r) => { r.tapeDelay.trails = e.detail.proposed; }, e.detail.proposed);
              }}
            >Trails: ${rig.tapeDelay.trails ? 'ON' : 'OFF'}</en-toggle-button>
            <en-button id="btn-clear" size="small" variant="secondary" @click=${() => rigStore.clearEffect(9)}>Clear</en-button>
          </div>
          <td-tooltip for="btn-tap" warmup-group="fx-actions" arrow>
            <span slot="content">Tap rhythmically to set master tempo and lock tape time to quarter notes (T)</span>
          </td-tooltip>
          <td-tooltip for="btn-trails" warmup-group="fx-actions" arrow>
            <span slot="content">When ON, bypassing stops new input while existing tape repeats keep decaying naturally</span>
          </td-tooltip>
          <td-tooltip for="btn-clear" warmup-group="fx-actions" arrow>
            <span slot="content">Immediately erase buffered tape delay repeats</span>
          </td-tooltip>
          ${this.renderSliders([
            {
              label: 'Tape Time',
              wire: 'tapeTimeMs',
              min: 60, max: 1500, step: 5,
              value: rig.tapeDelay.timeMs,
              defaultValue: 380,
              valueText: `${Math.round(rig.tapeDelay.timeMs)} ms`,
              apply: (r, v) => { r.tapeDelay.timeMs = v; },
            },
            {
              label: 'Repeats',
              wire: 'tapeRepeats',
              min: 0, max: 0.95, step: 0.01,
              value: rig.tapeDelay.repeats,
              defaultValue: 0.48,
              valueText: `${Math.round(rig.tapeDelay.repeats * 100)}%`,
              apply: (r, v) => { r.tapeDelay.repeats = v; },
            },
            {
              label: 'Wow & Flutter',
              wire: 'tapeWowFlutter',
              min: 0, max: 1, step: 0.01,
              value: rig.tapeDelay.wowFlutter,
              defaultValue: 0.35,
              valueText: `${Math.round(rig.tapeDelay.wowFlutter * 100)}%`,
              apply: (r, v) => { r.tapeDelay.wowFlutter = v; },
            },
            {
              label: 'Tape Age',
              wire: 'tapeAge',
              min: 0, max: 1, step: 0.01,
              value: rig.tapeDelay.tapeAge,
              defaultValue: 0.4,
              valueText: `${Math.round(rig.tapeDelay.tapeAge * 100)}%`,
              apply: (r, v) => { r.tapeDelay.tapeAge = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'tapeBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.tapeDelay.blend,
              defaultValue: 0.42,
              valueText: `${Math.round(rig.tapeDelay.blend * 100)}%`,
              apply: (r, v) => { r.tapeDelay.blend = v; },
            },
          ])}
        `;

      case 10: {
        const mode = rig.spatialH9.mode;
        const isDualDelay = mode === 2;
        const sizeLabel = isDualDelay ? 'Delay Time' : mode === 1 ? 'Gravity Size' : 'Space Size';
        const sizeText = isDualDelay
          ? `${Math.round(60 + rig.spatialH9.size * 1150)} ms`
          : `${Math.round(rig.spatialH9.size * 100)}%`;
        const decayLabel = isDualDelay ? 'Cross Feedback' : mode === 1 ? 'Decay / Gravity' : 'Decay';
        const pitchLabel = isDualDelay ? 'Pitch Feedback' : mode === 1 ? 'Sub / Swell' : 'Shimmer (+1o/+5th)';

        return html`
          ${this.renderRecipes(EFFECT_RECIPES[10])}
          ${this.renderModeGroup('H9 algorithm', H9_MODES, mode, (i) => {
            rigStore.mutateRig('h9Mode', (r) => { r.spatialH9.mode = i; }, i);
          }, true)}
          ${isDualDelay ? this.renderTempoSync('h9', ['1/4', '1/8.', '1/8']) : nothing}
          <div id="fx-actions" class="action-strip">
            <en-toggle-button
              id="btn-trails"
              size="small"
              variant="secondary"
              .pressed=${rig.spatialH9.trails}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                rigStore.mutateRig('h9Trails', (r) => { r.spatialH9.trails = e.detail.proposed; }, e.detail.proposed);
              }}
            >Trails: ${rig.spatialH9.trails ? 'ON' : 'OFF'}</en-toggle-button>
            <en-button id="btn-clear" size="small" variant="secondary" @click=${() => rigStore.clearEffect(10)}>Clear</en-button>
          </div>
          <td-tooltip for="btn-trails" warmup-group="fx-actions" arrow>
            <span slot="content">When ON, bypassing stops new input while existing Spatial H9 tails bloom and decay naturally</span>
          </td-tooltip>
          <td-tooltip for="btn-clear" warmup-group="fx-actions" arrow>
            <span slot="content">Immediately flush Spatial H9 reverb and delay buffers to silence</span>
          </td-tooltip>
          ${this.renderSliders([
            {
              label: sizeLabel,
              wire: 'h9Size',
              min: 0, max: 1, step: 0.01,
              value: rig.spatialH9.size,
              defaultValue: 0.65,
              valueText: sizeText,
              apply: (r, v) => { r.spatialH9.size = v; },
            },
            {
              label: decayLabel,
              wire: 'h9Decay',
              min: 0.05, max: 0.99, step: 0.01,
              value: rig.spatialH9.decay,
              defaultValue: 0.78,
              valueText: `${Math.round(rig.spatialH9.decay * 100)}%`,
              apply: (r, v) => { r.spatialH9.decay = v; },
            },
            {
              label: pitchLabel,
              wire: 'h9PitchAmount',
              min: 0, max: 1, step: 0.01,
              value: rig.spatialH9.pitchAmount,
              defaultValue: 0.55,
              valueText: `${Math.round(rig.spatialH9.pitchAmount * 100)}%`,
              apply: (r, v) => { r.spatialH9.pitchAmount = v; },
            },
            {
              label: isDualDelay ? 'Tap Mod' : 'Orbital Mod',
              wire: 'h9ModDepth',
              min: 0, max: 1, step: 0.01,
              value: rig.spatialH9.modDepth,
              defaultValue: 0.45,
              valueText: `${Math.round(rig.spatialH9.modDepth * 100)}%`,
              apply: (r, v) => { r.spatialH9.modDepth = v; },
            },
            {
              label: 'Tone (LPF)',
              wire: 'h9ToneHz',
              min: 1000, max: 12000, step: 100,
              value: rig.spatialH9.toneHz,
              defaultValue: 6800,
              valueText: `${Math.round(rig.spatialH9.toneHz)} Hz`,
              apply: (r, v) => { r.spatialH9.toneHz = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'h9Blend',
              min: 0, max: 1, step: 0.01,
              value: rig.spatialH9.blend,
              defaultValue: 0.45,
              valueText: `${Math.round(rig.spatialH9.blend * 100)}%`,
              apply: (r, v) => { r.spatialH9.blend = v; },
            },
          ])}
        `;
      }

      case 11: {
        const tracks = this.looperMeters.snapshot;
        return html`
          <div id="fx-actions" class="action-strip">
            <en-toggle-button
              id="btn-loop-sync"
              size="small"
              variant="secondary"
              .pressed=${rig.looper.sync}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                rigStore.mutateRig('looperSync', (r) => { r.looper.sync = e.detail.proposed; }, e.detail.proposed);
              }}
            >Sync: ${rig.looper.sync ? 'ON' : 'FREE'}</en-toggle-button>
            <en-button-group size="small" joined label="Global looper actions">
              <en-button id="btn-loop-stop-all" size="inherit" variant="secondary" @click=${() => rigStore.looperAction('stop-all')}>Stop All</en-button>
              <en-button id="btn-loop-clear-all" size="inherit" variant="secondary" @click=${() => rigStore.looperAction('clear-all')}>Clear All</en-button>
            </en-button-group>
          </div>
          <td-tooltip for="btn-loop-sync" warmup-group="fx-actions" arrow>
            <span slot="content">Quantize Track 2 loop length to a multiple of Track 1 (FREE allows independent lengths)</span>
          </td-tooltip>
          <td-tooltip for="btn-loop-stop-all" warmup-group="fx-actions" arrow>
            <span slot="content">Stop playback and recording on both tracks without erasing loops</span>
          </td-tooltip>
          <td-tooltip for="btn-loop-clear-all" warmup-group="fx-actions" arrow>
            <span slot="content">Erase recorded audio from both looper tracks</span>
          </td-tooltip>
          <div class="looper-tracks">
            ${([0, 1] as const).map((t) => {
              const lvl = t === 0 ? rig.looper.track0Level : rig.looper.track1Level;
              const rev = t === 0 ? rig.looper.track0Rev : rig.looper.track1Rev;
              const half = t === 0 ? rig.looper.track0Half : rig.looper.track1Half;
              const tr = tracks?.[t];
              const stateIdx = tr?.state ?? 0;
              const stateText = `${LOOPER_STATE_LABELS[stateIdx] ?? 'EMPTY'}${tr && tr.lenSec > 0.05 ? ` · ${tr.lenSec.toFixed(1)}s` : ''}`;
              const variant = LOOPER_STATE_VARIANTS[stateIdx] ?? 'neutral';
              const nextActionLabel =
                stateIdx === 0 ? 'Rec' : stateIdx === 1 ? 'Play' : stateIdx === 2 ? 'Dub' : 'Play';
              const nextActionVariant =
                stateIdx === 1 ? 'danger' : stateIdx === 2 ? 'secondary' : 'primary';
              const nextActionTip =
                stateIdx === 0
                  ? `Start recording a new loop on Track ${t + 1}`
                  : stateIdx === 1
                    ? `Finish recording and switch Track ${t + 1} to playback`
                    : stateIdx === 2
                      ? `Start overdubbing a new layer onto Track ${t + 1}`
                      : `Resume playback on Track ${t + 1}`;
              return html`
                <div class="looper-track">
                  <div class="looper-head">
                    <span>Track ${t + 1}</span>
                    <en-badge size="small" variant=${variant} class="mono">${stateText}</en-badge>
                  </div>
                  <en-progress-bar
                    class="looper-bar"
                    label=${`Track ${t + 1} playback progress`}
                    max="1"
                    .value=${Math.max(0, Math.min(1, tr?.progress ?? 0))}
                  ></en-progress-bar>
                  <div id=${`loop-t${t}`} class="action-strip">
                    <en-button-group size="small" joined label=${`Track ${t + 1} transport`}>
                      <en-button id=${`btn-t${t}-trig`} size="inherit" variant=${nextActionVariant} @click=${() => rigStore.looperAction('trigger', t)}>${nextActionLabel}</en-button>
                      <en-button id=${`btn-t${t}-stop`} size="inherit" variant="secondary" @click=${() => rigStore.looperAction('stop', t)}>Stop</en-button>
                      <en-button id=${`btn-t${t}-undo`} size="inherit" variant="secondary" @click=${() => rigStore.looperAction('undo', t)}>Undo</en-button>
                      <en-button id=${`btn-t${t}-clear`} size="inherit" variant="secondary" @click=${() => rigStore.looperAction('clear', t)}>Clear</en-button>
                    </en-button-group>
                    <en-toggle-button
                      id=${`btn-t${t}-rev`}
                      size="small"
                      variant="secondary"
                      .pressed=${rev}
                      @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                        if (e.target !== e.currentTarget) return;
                        const p = t === 0 ? 'looperTrack0Rev' : 'looperTrack1Rev';
                        rigStore.mutateRig(p, (r) => {
                          if (t === 0) r.looper.track0Rev = e.detail.proposed;
                          else r.looper.track1Rev = e.detail.proposed;
                        }, e.detail.proposed);
                      }}
                    >Rev</en-toggle-button>
                    <en-toggle-button
                      id=${`btn-t${t}-half`}
                      size="small"
                      variant="secondary"
                      .pressed=${half}
                      @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                        if (e.target !== e.currentTarget) return;
                        const p = t === 0 ? 'looperTrack0Half' : 'looperTrack1Half';
                        rigStore.mutateRig(p, (r) => {
                          if (t === 0) r.looper.track0Half = e.detail.proposed;
                          else r.looper.track1Half = e.detail.proposed;
                        }, e.detail.proposed);
                      }}
                    >0.5×</en-toggle-button>
                  </div>
                  <td-tooltip for=${`btn-t${t}-trig`} warmup-group=${`loop-t${t}`} arrow>
                    <span slot="content">${nextActionTip}</span>
                  </td-tooltip>
                  <td-tooltip for=${`btn-t${t}-stop`} warmup-group=${`loop-t${t}`} arrow>
                    <span slot="content">Stop Track ${t + 1} without erasing its recorded loop</span>
                  </td-tooltip>
                  <td-tooltip for=${`btn-t${t}-undo`} warmup-group=${`loop-t${t}`} arrow>
                    <span slot="content">Undo the last overdub layer recorded on Track ${t + 1}</span>
                  </td-tooltip>
                  <td-tooltip for=${`btn-t${t}-clear`} warmup-group=${`loop-t${t}`} arrow>
                    <span slot="content">Erase all recorded audio from Track ${t + 1}</span>
                  </td-tooltip>
                  <td-tooltip for=${`btn-t${t}-rev`} warmup-group=${`loop-t${t}`} arrow>
                    <span slot="content">Play Track ${t + 1} backwards in reverse</span>
                  </td-tooltip>
                  <td-tooltip for=${`btn-t${t}-half`} warmup-group=${`loop-t${t}`} arrow>
                    <span slot="content">Play Track ${t + 1} at half speed (one octave lower)</span>
                  </td-tooltip>
                  ${this.renderSliders([
                    {
                      label: `Track ${t + 1} Level`,
                      wire: t === 0 ? 'looperTrack0Level' : 'looperTrack1Level',
                      min: 0, max: 1.5, step: 0.01,
                      value: lvl,
                      defaultValue: 0.95,
                      valueText: `${Math.round(lvl * 100)}%`,
                      apply: (r, v) => {
                        if (t === 0) r.looper.track0Level = v;
                        else r.looper.track1Level = v;
                      },
                    },
                  ])}
                </div>
              `;
            })}
          </div>
          ${this.renderSliders([
            {
              label: 'Overdub Retention',
              wire: 'looperDubFeedback',
              min: 0.3, max: 1, step: 0.01,
              value: rig.looper.dubFeedback,
              defaultValue: 0.95,
              valueText: `${Math.round(rig.looper.dubFeedback * 100)}%`,
              apply: (r, v) => { r.looper.dubFeedback = v; },
            },
            {
              label: 'Master Loop Mix',
              wire: 'looperMix',
              min: 0, max: 1.5, step: 0.01,
              value: rig.looper.mix,
              defaultValue: 1.0,
              valueText: `${Math.round(rig.looper.mix * 100)}%`,
              apply: (r, v) => { r.looper.mix = v; },
            },
          ])}
        `;
      }

      case 12:
      default: {
        const bIdx = this.state.snapshot.peqBand;
        const band = rig.parametricEq.bands[bIdx];
        const defaultFreqs = [110, 420, 1800, 4800];
        const defaultQs = [0.75, 1.4, 1.4, 0.75];
        return html`
          ${this.renderRecipes(EFFECT_RECIPES[12])}
          <td-peq-graph mode="parametric"></td-peq-graph>
          ${this.renderModeGroup('EQ band', PEQ_BAND_LABELS, bIdx, (i) => {
            rigStore.peqSelectedBand.set(i);
          })}
          ${this.renderSliders([
            {
              label: `${PEQ_BAND_LABELS[bIdx]} Freq`,
              wire: `peqBand${bIdx}Freq`,
              min: 30, max: 14000, step: 10,
              value: band.freqHz,
              defaultValue: defaultFreqs[bIdx] ?? 1000,
              valueText: `${Math.round(band.freqHz)} Hz`,
              apply: (r, v) => { r.parametricEq.bands[bIdx].freqHz = v; },
            },
            {
              label: `${PEQ_BAND_LABELS[bIdx]} Gain`,
              wire: `peqBand${bIdx}Gain`,
              min: -15, max: 15, step: 0.5,
              value: band.gainDb,
              defaultValue: 0,
              valueText: `${band.gainDb.toFixed(1)} dB`,
              apply: (r, v) => { r.parametricEq.bands[bIdx].gainDb = v; },
            },
            {
              label: `${PEQ_BAND_LABELS[bIdx]} Q`,
              wire: `peqBand${bIdx}Q`,
              min: 0.35, max: 8, step: 0.05,
              value: band.q,
              defaultValue: defaultQs[bIdx] ?? 1.0,
              valueText: band.q.toFixed(2),
              apply: (r, v) => { r.parametricEq.bands[bIdx].q = v; },
            },
          ])}
        `;
      }
    }
  }

  override render() {
    void this.state.snapshot;
    const rig = rigStore.activeRig;
    const bypassed = getRigEffectBypass(rig, this.effectId);
    if (this.bypassed !== bypassed) {
      this.bypassed = bypassed;
    }
    const name = EFFECT_NAMES[this.effectId];
    const hasTrails =
      this.effectId === 2 ||
      this.effectId === 3 ||
      this.effectId === 8 ||
      this.effectId === 9 ||
      this.effectId === 10;
    const powerTip = bypassed
      ? `Enable ${name} in the signal chain`
      : hasTrails
        ? `Bypass ${name} (new input stops; existing tails decay naturally while Trails is ON)`
        : `Bypass ${name}`;

    return html`
      <div class="head">
        <div class="title-wrap">
          <span class="status-dot" aria-hidden="true"></span>
          <span class="title">${name}</span>
        </div>
        <div id="fx-head" class="head-actions">
          <en-button
            id="btn-reset"
            size="small"
            variant="secondary"
            icon-only
            @click=${() => rigStore.resetEffect(this.effectId)}
          >
            <en-icon slot="prefix" name="undo"></en-icon>
            <span slot="label">Reset ${name} to defaults</span>
          </en-button>
          ${this.allowMinimize && !bypassed
            ? html`<en-button
                id="btn-min"
                size="small"
                variant="secondary"
                aria-label=${`Minimize ${name}`}
                @click=${() => rigStore.toggleMinimize(this.effectId)}
              >Min</en-button>`
            : nothing}
          <en-toggle-button
            id="btn-power"
            size="small"
            class=${bypassed ? 'state-off' : 'state-on'}
            variant="secondary"
            aria-label=${`${bypassed ? 'Enable' : 'Bypass'} ${name}`}
            .pressed=${!bypassed}
            @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
              if (e.target !== e.currentTarget) return;
              if (e.detail.proposed === bypassed) rigStore.toggleEffectBypass(this.effectId);
            }}
          >${bypassed ? 'OFF' : 'ON'}</en-toggle-button>
        </div>
      </div>
      <div class="body">${this.renderBody(rig)}</div>

      <td-tooltip for="btn-reset" warmup-group="fx-head" arrow>
        <span slot="content">Reset ${name} parameters back to musical defaults</span>
      </td-tooltip>
      ${this.allowMinimize && !bypassed
        ? html`
            <td-tooltip for="btn-min" warmup-group="fx-head" arrow>
              <span slot="content">Minimize panel from the rack while keeping ${name} active</span>
            </td-tooltip>
          `
        : nothing}
      <td-tooltip for="btn-power" warmup-group="fx-head" arrow>
        <span slot="content">${powerTip}</span>
      </td-tooltip>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-effect-panel': TdEffectPanel;
  }
}
