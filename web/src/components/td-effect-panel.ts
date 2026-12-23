import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { LitElement, TemplateResult, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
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
import { EFFECT_NAMES, getRigEffectBypass, rigStore } from '../state/rig-store';
import { consoleStyles } from './shared-styles';
import './td-peq-graph';

const LOOPER_STATE_LABELS = ['EMPTY', 'REC', 'PLAY', 'DUB', 'STOP'] as const;
const LOOPER_STATE_VARIANTS = ['neutral', 'danger', 'success', 'warning', 'neutral'] as const;
const PEQ_BAND_LABELS = ['Low Shelf', 'Low-Mid', 'High-Mid', 'High Shelf'] as const;

type SliderSpec = {
  label: string;
  wire: string;
  min: number;
  max: number;
  step: number;
  value: number;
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

  private renderBody(rig: RigPreset): TemplateResult {
    switch (this.effectId) {
      case 0: {
        const intervals = ['-24', '-12', '-7', '7', '12'];
        const labels = ['-2o', '-1o', '-5th', '+5th', '+1o'];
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
              valueText: `${rig.pitch.semitones.toFixed(1)} st`,
              apply: (r, v) => { r.pitch.semitones = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'pitchBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.pitch.blend,
              valueText: `${Math.round(rig.pitch.blend * 100)}%`,
              apply: (r, v) => { r.pitch.blend = v; },
            },
            {
              label: 'Voice Tone (LPF)',
              wire: 'pitchToneHz',
              min: 800, max: 12000, step: 100,
              value: rig.pitch.toneHz,
              valueText: `${Math.round(rig.pitch.toneHz)} Hz`,
              apply: (r, v) => { r.pitch.toneHz = v; },
            },
          ])}
        `;
      }

      case 1:
        return html`
          ${this.renderModeGroup('Carrier waveform', ['Sine', 'Triangle'], rig.ring.waveform, (i) => {
            const w = i === 1 ? 1 : 0;
            rigStore.mutateRig('ringWaveform', (r) => { r.ring.waveform = w; }, w);
          }, true)}
          ${this.renderSliders([
            {
              label: 'Carrier Freq',
              wire: 'ringFreqHz',
              min: 2, max: 1000, step: 1,
              value: rig.ring.freqHz,
              valueText: `${Math.round(rig.ring.freqHz)} Hz`,
              apply: (r, v) => { r.ring.freqHz = v; },
            },
            {
              label: 'Envelope Sweep',
              wire: 'ringEnvMod',
              min: 0, max: 1, step: 0.01,
              value: rig.ring.envMod,
              valueText: `${Math.round(rig.ring.envMod * 100)}%`,
              apply: (r, v) => { r.ring.envMod = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'ringBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.ring.blend,
              valueText: `${Math.round(rig.ring.blend * 100)}%`,
              apply: (r, v) => { r.ring.blend = v; },
            },
          ])}
        `;

      case 2:
        return html`
          <div class="action-strip">
            <en-toggle-button
              size="small"
              variant="secondary"
              .pressed=${rig.reverb.trails}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                rigStore.mutateRig('reverbTrails', (r) => { r.reverb.trails = e.detail.proposed; }, e.detail.proposed);
              }}
            >Trails: ${rig.reverb.trails ? 'ON' : 'OFF'}</en-toggle-button>
            <en-button size="small" variant="secondary" @click=${() => rigStore.clearEffect(2)}>Clear</en-button>
          </div>
          ${this.renderSliders([
            {
              label: 'Decay',
              wire: 'reverbDecay',
              min: 0.05, max: 0.98, step: 0.01,
              value: rig.reverb.decay,
              valueText: `${Math.round(rig.reverb.decay * 100)}%`,
              apply: (r, v) => { r.reverb.decay = v; },
            },
            {
              label: 'HF Damping',
              wire: 'reverbDamping',
              min: 0, max: 1, step: 0.01,
              value: rig.reverb.damping,
              valueText: `${Math.round(rig.reverb.damping * 100)}%`,
              apply: (r, v) => { r.reverb.damping = v; },
            },
            {
              label: 'Pre-Delay',
              wire: 'reverbPreDelayMs',
              min: 0, max: 120, step: 1,
              value: rig.reverb.preDelayMs,
              valueText: `${Math.round(rig.reverb.preDelayMs)} ms`,
              apply: (r, v) => { r.reverb.preDelayMs = v; },
            },
            {
              label: 'Hall Mod',
              wire: 'reverbModDepth',
              min: 0, max: 1, step: 0.01,
              value: rig.reverb.modDepth,
              valueText: `${Math.round(rig.reverb.modDepth * 100)}%`,
              apply: (r, v) => { r.reverb.modDepth = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'reverbBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.reverb.blend,
              valueText: `${Math.round(rig.reverb.blend * 100)}%`,
              apply: (r, v) => { r.reverb.blend = v; },
            },
          ])}
        `;

      case 3:
        return html`
          ${this.renderModeGroup('Granular mode', GRANULAR_MODES, rig.granular.mode, (i) => {
            rigStore.mutateRig('granularMode', (r) => { r.granular.mode = i; }, i);
          })}
          <div class="action-strip">
            <en-toggle-button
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
              size="small"
              variant="secondary"
              .pressed=${rig.granular.trails}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                rigStore.mutateRig('granularTrails', (r) => { r.granular.trails = e.detail.proposed; }, e.detail.proposed);
              }}
            >Trails: ${rig.granular.trails ? 'ON' : 'OFF'}</en-toggle-button>
            <en-button size="small" variant="secondary" @click=${() => rigStore.clearEffect(3)}>Clear</en-button>
          </div>
          ${this.renderSliders([
            {
              label: rig.granular.mode >= 5 ? 'Pitch Shift' : 'Delay Time',
              wire: 'granularDelayPitch',
              min: 0, max: 1, step: 0.01,
              value: rig.granular.delayPitch,
              valueText: `${Math.round(rig.granular.delayPitch * 100)}%`,
              apply: (r, v) => { r.granular.delayPitch = v; },
            },
            {
              label: 'Mode Param',
              wire: 'granularParam',
              min: 0, max: 1, step: 0.01,
              value: rig.granular.param,
              valueText: `${Math.round(rig.granular.param * 100)}%`,
              apply: (r, v) => { r.granular.param = v; },
            },
            {
              label: 'Chop / Auto-Freeze',
              wire: 'granularChop',
              min: 0, max: 1, step: 0.01,
              value: rig.granular.chop,
              valueText: `${Math.round(rig.granular.chop * 100)}%`,
              apply: (r, v) => { r.granular.chop = v; },
            },
            {
              label: 'Feedback',
              wire: 'granularFeedback',
              min: 0, max: 0.95, step: 0.01,
              value: rig.granular.feedback,
              valueText: `${Math.round(rig.granular.feedback * 100)}%`,
              apply: (r, v) => { r.granular.feedback = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'granularBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.granular.blend,
              valueText: `${Math.round(rig.granular.blend * 100)}%`,
              apply: (r, v) => { r.granular.blend = v; },
            },
          ])}
        `;

      case 4:
        return this.renderSliders([
          {
            label: 'Sustain',
            wire: 'compSustain',
            min: 0, max: 1, step: 0.01,
            value: rig.compressor.sustain,
            valueText: `${Math.round(rig.compressor.sustain * 100)}%`,
            apply: (r, v) => { r.compressor.sustain = v; },
          },
          {
            label: 'Attack',
            wire: 'compAttackMs',
            min: 2, max: 50, step: 1,
            value: rig.compressor.attackMs,
            valueText: `${Math.round(rig.compressor.attackMs)} ms`,
            apply: (r, v) => { r.compressor.attackMs = v; },
          },
          {
            label: 'Makeup Level',
            wire: 'compLevelDb',
            min: -6, max: 12, step: 0.5,
            value: rig.compressor.levelDb,
            valueText: `${rig.compressor.levelDb.toFixed(1)} dB`,
            apply: (r, v) => { r.compressor.levelDb = v; },
          },
          {
            label: 'Parallel Blend',
            wire: 'compBlend',
            min: 0, max: 1, step: 0.01,
            value: rig.compressor.blend,
            valueText: `${Math.round(rig.compressor.blend * 100)}%`,
            apply: (r, v) => { r.compressor.blend = v; },
          },
        ]);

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
              valueText: `${rig.toneEq.lowDb.toFixed(1)} dB`,
              apply: (r, v) => { r.toneEq.lowDb = v; },
            },
            {
              label: 'Mid (850 Hz)',
              wire: 'eqMidDb',
              min: -12, max: 12, step: 0.5,
              value: rig.toneEq.midDb,
              valueText: `${rig.toneEq.midDb.toFixed(1)} dB`,
              apply: (r, v) => { r.toneEq.midDb = v; },
            },
            {
              label: 'High (3.5 kHz)',
              wire: 'eqHighDb',
              min: -12, max: 12, step: 0.5,
              value: rig.toneEq.highDb,
              valueText: `${rig.toneEq.highDb.toFixed(1)} dB`,
              apply: (r, v) => { r.toneEq.highDb = v; },
            },
          ])}
        `;

      case 6:
        return html`
          ${this.renderModeGroup('Drive mode', DRIVE_MODES, rig.driveSynth.mode, (i) => {
            rigStore.mutateRig('driveMode', (r) => { r.driveSynth.mode = i; }, i);
          }, true)}
          ${this.renderSliders([
            {
              label: 'Drive',
              wire: 'driveAmount',
              min: 0, max: 1, step: 0.01,
              value: rig.driveSynth.drive,
              valueText: `${Math.round(rig.driveSynth.drive * 100)}%`,
              apply: (r, v) => { r.driveSynth.drive = v; },
            },
            {
              label: 'Tone (LPF)',
              wire: 'driveToneHz',
              min: 600, max: 8000, step: 50,
              value: rig.driveSynth.toneHz,
              valueText: `${Math.round(rig.driveSynth.toneHz)} Hz`,
              apply: (r, v) => { r.driveSynth.toneHz = v; },
            },
            {
              label: 'Clean / Wet Blend',
              wire: 'driveBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.driveSynth.blend,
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
          ${this.renderSliders([
            {
              label: 'LFO Rate',
              wire: 'modRateHz',
              min: 0.1, max: 8, step: 0.05,
              value: rig.modulation.rateHz,
              valueText: `${rig.modulation.rateHz.toFixed(2)} Hz`,
              apply: (r, v) => { r.modulation.rateHz = v; },
            },
            {
              label: 'Depth',
              wire: 'modDepth',
              min: 0, max: 1, step: 0.01,
              value: rig.modulation.depth,
              valueText: `${Math.round(rig.modulation.depth * 100)}%`,
              apply: (r, v) => { r.modulation.depth = v; },
            },
            {
              label: 'Feedback',
              wire: 'modFeedback',
              min: 0, max: 0.85, step: 0.01,
              value: rig.modulation.feedback,
              valueText: `${Math.round(rig.modulation.feedback * 100)}%`,
              apply: (r, v) => { r.modulation.feedback = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'modBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.modulation.blend,
              valueText: `${Math.round(rig.modulation.blend * 100)}%`,
              apply: (r, v) => { r.modulation.blend = v; },
            },
          ])}
        `;

      case 8:
        return html`
          <div class="action-strip">
            <en-button size="small" variant="primary" @click=${() => rigStore.tapDelayTempo()}>Tap Tempo</en-button>
            <en-toggle-button
              size="small"
              variant="secondary"
              .pressed=${rig.delay.trails}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                rigStore.mutateRig('delayTrails', (r) => { r.delay.trails = e.detail.proposed; }, e.detail.proposed);
              }}
            >Trails: ${rig.delay.trails ? 'ON' : 'OFF'}</en-toggle-button>
            <en-button size="small" variant="secondary" @click=${() => rigStore.clearEffect(8)}>Clear</en-button>
          </div>
          ${this.renderSliders([
            {
              label: 'Delay Time',
              wire: 'delayTimeMs',
              min: 40, max: 1500, step: 5,
              value: rig.delay.timeMs,
              valueText: `${Math.round(rig.delay.timeMs)} ms`,
              apply: (r, v) => { r.delay.timeMs = v; },
            },
            {
              label: 'Feedback',
              wire: 'delayFeedback',
              min: 0, max: 0.92, step: 0.01,
              value: rig.delay.feedback,
              valueText: `${Math.round(rig.delay.feedback * 100)}%`,
              apply: (r, v) => { r.delay.feedback = v; },
            },
            {
              label: 'Analog Tone',
              wire: 'delayToneHz',
              min: 1000, max: 12000, step: 100,
              value: rig.delay.toneHz,
              valueText: `${Math.round(rig.delay.toneHz)} Hz`,
              apply: (r, v) => { r.delay.toneHz = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'delayBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.delay.blend,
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
          <div class="action-strip">
            <en-toggle-button
              size="small"
              variant="secondary"
              .pressed=${rig.tapeDelay.trails}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                rigStore.mutateRig('tapeTrails', (r) => { r.tapeDelay.trails = e.detail.proposed; }, e.detail.proposed);
              }}
            >Trails: ${rig.tapeDelay.trails ? 'ON' : 'OFF'}</en-toggle-button>
            <en-button size="small" variant="secondary" @click=${() => rigStore.clearEffect(9)}>Clear</en-button>
          </div>
          ${this.renderSliders([
            {
              label: 'Tape Time',
              wire: 'tapeTimeMs',
              min: 60, max: 1500, step: 5,
              value: rig.tapeDelay.timeMs,
              valueText: `${Math.round(rig.tapeDelay.timeMs)} ms`,
              apply: (r, v) => { r.tapeDelay.timeMs = v; },
            },
            {
              label: 'Repeats',
              wire: 'tapeRepeats',
              min: 0, max: 0.95, step: 0.01,
              value: rig.tapeDelay.repeats,
              valueText: `${Math.round(rig.tapeDelay.repeats * 100)}%`,
              apply: (r, v) => { r.tapeDelay.repeats = v; },
            },
            {
              label: 'Wow & Flutter',
              wire: 'tapeWowFlutter',
              min: 0, max: 1, step: 0.01,
              value: rig.tapeDelay.wowFlutter,
              valueText: `${Math.round(rig.tapeDelay.wowFlutter * 100)}%`,
              apply: (r, v) => { r.tapeDelay.wowFlutter = v; },
            },
            {
              label: 'Tape Age',
              wire: 'tapeAge',
              min: 0, max: 1, step: 0.01,
              value: rig.tapeDelay.tapeAge,
              valueText: `${Math.round(rig.tapeDelay.tapeAge * 100)}%`,
              apply: (r, v) => { r.tapeDelay.tapeAge = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'tapeBlend',
              min: 0, max: 1, step: 0.01,
              value: rig.tapeDelay.blend,
              valueText: `${Math.round(rig.tapeDelay.blend * 100)}%`,
              apply: (r, v) => { r.tapeDelay.blend = v; },
            },
          ])}
        `;

      case 10:
        return html`
          ${this.renderModeGroup('H9 algorithm', H9_MODES, rig.spatialH9.mode, (i) => {
            rigStore.mutateRig('h9Mode', (r) => { r.spatialH9.mode = i; }, i);
          }, true)}
          <div class="action-strip">
            <en-toggle-button
              size="small"
              variant="secondary"
              .pressed=${rig.spatialH9.trails}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                rigStore.mutateRig('h9Trails', (r) => { r.spatialH9.trails = e.detail.proposed; }, e.detail.proposed);
              }}
            >Trails: ${rig.spatialH9.trails ? 'ON' : 'OFF'}</en-toggle-button>
            <en-button size="small" variant="secondary" @click=${() => rigStore.clearEffect(10)}>Clear</en-button>
          </div>
          ${this.renderSliders([
            {
              label: 'Space Size',
              wire: 'h9Size',
              min: 0, max: 1, step: 0.01,
              value: rig.spatialH9.size,
              valueText: `${Math.round(rig.spatialH9.size * 100)}%`,
              apply: (r, v) => { r.spatialH9.size = v; },
            },
            {
              label: 'Decay / Gravity',
              wire: 'h9Decay',
              min: 0.05, max: 0.99, step: 0.01,
              value: rig.spatialH9.decay,
              valueText: `${Math.round(rig.spatialH9.decay * 100)}%`,
              apply: (r, v) => { r.spatialH9.decay = v; },
            },
            {
              label: 'Shimmer / Pitch',
              wire: 'h9PitchAmount',
              min: 0, max: 1, step: 0.01,
              value: rig.spatialH9.pitchAmount,
              valueText: `${Math.round(rig.spatialH9.pitchAmount * 100)}%`,
              apply: (r, v) => { r.spatialH9.pitchAmount = v; },
            },
            {
              label: 'Orbital Mod',
              wire: 'h9ModDepth',
              min: 0, max: 1, step: 0.01,
              value: rig.spatialH9.modDepth,
              valueText: `${Math.round(rig.spatialH9.modDepth * 100)}%`,
              apply: (r, v) => { r.spatialH9.modDepth = v; },
            },
            {
              label: 'Tone (LPF)',
              wire: 'h9ToneHz',
              min: 1000, max: 12000, step: 100,
              value: rig.spatialH9.toneHz,
              valueText: `${Math.round(rig.spatialH9.toneHz)} Hz`,
              apply: (r, v) => { r.spatialH9.toneHz = v; },
            },
            {
              label: 'Wet / Dry Blend',
              wire: 'h9Blend',
              min: 0, max: 1, step: 0.01,
              value: rig.spatialH9.blend,
              valueText: `${Math.round(rig.spatialH9.blend * 100)}%`,
              apply: (r, v) => { r.spatialH9.blend = v; },
            },
          ])}
        `;

      case 11: {
        const tracks = this.looperMeters.snapshot;
        return html`
          <div class="action-strip">
            <en-toggle-button
              size="small"
              variant="secondary"
              .pressed=${rig.looper.sync}
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                rigStore.mutateRig('looperSync', (r) => { r.looper.sync = e.detail.proposed; }, e.detail.proposed);
              }}
            >Sync: ${rig.looper.sync ? 'ON' : 'FREE'}</en-toggle-button>
            <en-button-group size="small" joined label="Global looper actions">
              <en-button size="inherit" variant="secondary" @click=${() => rigStore.looperAction('stop-all')}>Stop All</en-button>
              <en-button size="inherit" variant="secondary" @click=${() => rigStore.looperAction('clear-all')}>Clear All</en-button>
            </en-button-group>
          </div>
          <div class="looper-tracks">
            ${([0, 1] as const).map((t) => {
              const lvl = t === 0 ? rig.looper.track0Level : rig.looper.track1Level;
              const rev = t === 0 ? rig.looper.track0Rev : rig.looper.track1Rev;
              const half = t === 0 ? rig.looper.track0Half : rig.looper.track1Half;
              const tr = tracks?.[t];
              const stateIdx = tr?.state ?? 0;
              const stateText = `${LOOPER_STATE_LABELS[stateIdx] ?? 'EMPTY'}${tr && tr.lenSec > 0.05 ? ` · ${tr.lenSec.toFixed(1)}s` : ''}`;
              const variant = LOOPER_STATE_VARIANTS[stateIdx] ?? 'neutral';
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
                  <div class="action-strip">
                    <en-button-group size="small" joined label=${`Track ${t + 1} transport`}>
                      <en-button size="inherit" variant="primary" @click=${() => rigStore.looperAction('trigger', t)}>Rec/Play</en-button>
                      <en-button size="inherit" variant="secondary" @click=${() => rigStore.looperAction('stop', t)}>Stop</en-button>
                      <en-button size="inherit" variant="secondary" @click=${() => rigStore.looperAction('undo', t)}>Undo</en-button>
                      <en-button size="inherit" variant="secondary" @click=${() => rigStore.looperAction('clear', t)}>Clear</en-button>
                    </en-button-group>
                    <en-toggle-button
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
                  ${this.renderSliders([
                    {
                      label: `Track ${t + 1} Level`,
                      wire: t === 0 ? 'looperTrack0Level' : 'looperTrack1Level',
                      min: 0, max: 1.5, step: 0.01,
                      value: lvl,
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
              valueText: `${Math.round(rig.looper.dubFeedback * 100)}%`,
              apply: (r, v) => { r.looper.dubFeedback = v; },
            },
            {
              label: 'Master Loop Mix',
              wire: 'looperMix',
              min: 0, max: 1.5, step: 0.01,
              value: rig.looper.mix,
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
        return html`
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
              valueText: `${Math.round(band.freqHz)} Hz`,
              apply: (r, v) => { r.parametricEq.bands[bIdx].freqHz = v; },
            },
            {
              label: `${PEQ_BAND_LABELS[bIdx]} Gain`,
              wire: `peqBand${bIdx}Gain`,
              min: -15, max: 15, step: 0.5,
              value: band.gainDb,
              valueText: `${band.gainDb.toFixed(1)} dB`,
              apply: (r, v) => { r.parametricEq.bands[bIdx].gainDb = v; },
            },
            {
              label: `${PEQ_BAND_LABELS[bIdx]} Q`,
              wire: `peqBand${bIdx}Q`,
              min: 0.35, max: 8, step: 0.05,
              value: band.q,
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

    return html`
      <div class="head">
        <div class="title-wrap">
          <span class="status-dot" aria-hidden="true"></span>
          <span class="title">${EFFECT_NAMES[this.effectId]}</span>
        </div>
        <div class="head-actions">
          ${this.allowMinimize && !bypassed
            ? html`<en-button
                size="small"
                variant="secondary"
                aria-label=${`Minimize ${EFFECT_NAMES[this.effectId]}`}
                @click=${() => rigStore.toggleMinimize(this.effectId)}
              >Min</en-button>`
            : nothing}
          <en-toggle-button
            size="small"
            class=${bypassed ? 'state-off' : 'state-on'}
            variant="secondary"
            aria-label=${`${bypassed ? 'Enable' : 'Bypass'} ${EFFECT_NAMES[this.effectId]}`}
            .pressed=${!bypassed}
            @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
              if (e.target !== e.currentTarget) return;
              if (e.detail.proposed === bypassed) rigStore.toggleEffectBypass(this.effectId);
            }}
          >${bypassed ? 'OFF' : 'ON'}</en-toggle-button>
        </div>
      </div>
      <div class="body">${this.renderBody(rig)}</div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-effect-panel': TdEffectPanel;
  }
}
