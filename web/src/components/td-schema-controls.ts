import { SignalController } from '@en-reve/primitives/interactions/signal-controller.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import {
  SchemaParam,
  formatSchemaValue,
  getEffectSchema,
  getParamStep,
  readRigParam,
  writeRigParam,
} from '../audio/dsp-schema';
import { rigStore } from '../state/rig-store';
import { consoleStyles } from './shared-styles';

/**
 * Schema-driven parameter renderer powered directly by `dsp-schema.json` (exported from Rust).
 * Automatically renders `choice` (`<en-toggle-group>`), `bool` (`<en-toggle-button>`), and
 * `float` (`<en-slider>` with dblclick-reset and unit formatting) for any registered effect.
 */
@customElement('td-schema-controls')
export class TdSchemaControls extends LitElement {
  static override styles = [
    consoleStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
      }

      .bool-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
      }

      .controls-grid {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 6px 14px;
      }

      :host([layout='editor']) .controls-grid {
        grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
      }
    `,
  ];

  @property({ type: Number })
  effectId = 0;

  @property({ type: String, reflect: true })
  layout: 'rack' | 'editor' = 'rack';

  /** Wire parameter names to exclude because the parent panel renders custom UI for them (e.g. Trails). */
  @property({ attribute: false })
  exclude: readonly string[] = [];

  private readonly state = new SignalController(this, () => ({
    rev: rigStore.rigRev.get(),
  }));

  private commit(p: SchemaParam, value: number | boolean): void {
    const numVal = typeof value === 'boolean' ? value : Number(value);
    rigStore.mutateRig(
      p.name,
      (rig) => {
        writeRigParam(rig, p.name, numVal);
      },
      numVal
    );
  }

  override render() {
    this.state.snapshot; // subscribe to rig revisions
    const schema = getEffectSchema(this.effectId);
    if (!schema) return nothing;

    const skip = new Set(this.exclude);
    const params = schema.params.filter((p) => !skip.has(p.name));
    const choices = params.filter((p) => p.kind === 'choice');
    const bools = params.filter((p) => p.kind === 'bool');
    const floats = params.filter((p) => p.kind === 'float');
    const rig = rigStore.activeRig;

    return html`
      ${choices.map((p) => {
        const cur = Number(readRigParam(rig, p.name, p.default));
        const labels = p.choices && p.choices.length > 0
          ? p.choices
          : Array.from({ length: Math.round(p.max) + 1 }, (_, i) => String(i));
        return html`
          <en-toggle-group
            size="small"
            joined
            label=${p.label}
            .items=${labels.map((label, idx) => ({ value: String(idx), label }))}
            .value=${[String(Math.round(cur))]}
            @en-change=${(e: CustomEvent<{ proposed: readonly string[] }>) => {
              if (e.target !== e.currentTarget) return;
              const next = e.detail.proposed[0];
              if (next === undefined) return;
              this.commit(p, Number(next));
            }}
          ></en-toggle-group>
        `;
      })}
      ${bools.length > 0
        ? html`
            <div class="bool-row">
              ${bools.map((p) => {
                const pressed = Boolean(readRigParam(rig, p.name, p.default));
                return html`
                  <en-toggle-button
                    size="small"
                    variant="secondary"
                    .pressed=${pressed}
                    @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                      if (e.target !== e.currentTarget) return;
                      this.commit(p, e.detail.proposed);
                    }}
                  >${p.label}: ${pressed ? 'ON' : 'OFF'}</en-toggle-button>
                `;
              })}
            </div>
          `
        : nothing}
      ${floats.length > 0
        ? html`
            <div class="controls-grid">
              ${floats.map((p) => {
                const val = Number(readRigParam(rig, p.name, p.default));
                return html`
                  <en-slider
                    size="small"
                    label=${p.label}
                    min=${p.min}
                    max=${p.max}
                    step=${getParamStep(p)}
                    show-value
                    .value=${val}
                    value-text=${formatSchemaValue(p, val)}
                    @dblclick=${() => this.commit(p, p.default)}
                    @en-change=${(e: CustomEvent<{ proposed: number }>) => {
                      if (e.target !== e.currentTarget) return;
                      const v = e.detail.proposed;
                      if (!Number.isFinite(v)) return;
                      this.commit(p, v);
                    }}
                  ></en-slider>
                `;
              })}
            </div>
          `
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-schema-controls': TdSchemaControls;
  }
}
