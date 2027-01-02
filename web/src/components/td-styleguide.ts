import type { CommandPaletteCommand } from '@en-reve/elements/command-palette.js';
import { LitElement, css, html } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { EffectIdNum } from '../audio/presets';
import { EFFECT_NAMES } from '../state/rig-store';
import { consoleStyles } from './shared-styles';
import './td-effect-panel';
import './td-peq-graph';
import './td-piano-keys';
import './td-schema-controls';
import './td-xy-pad';

interface TokenSpec {
  readonly name: string;
  readonly label: string;
  readonly group: 'Surfaces' | 'Borders & Ink' | 'Accent & Focus' | 'Status';
}

const COLOR_TOKENS: readonly TokenSpec[] = [
  { name: '--en-color-canvas', label: 'Canvas', group: 'Surfaces' },
  { name: '--en-color-surface', label: 'Surface', group: 'Surfaces' },
  { name: '--en-color-surface-subtle', label: 'Surface Subtle', group: 'Surfaces' },
  { name: '--en-color-surface-raised', label: 'Surface Raised', group: 'Surfaces' },
  { name: '--surface-well', label: 'Instrument Well (local)', group: 'Surfaces' },

  { name: '--en-color-line', label: 'Line', group: 'Borders & Ink' },
  { name: '--en-color-boundary', label: 'Boundary', group: 'Borders & Ink' },
  { name: '--en-color-text', label: 'Text', group: 'Borders & Ink' },
  { name: '--en-color-text-muted', label: 'Text Muted', group: 'Borders & Ink' },
  { name: '--en-color-on-action', label: 'On Action', group: 'Borders & Ink' },

  { name: '--en-color-action', label: 'Action', group: 'Accent & Focus' },
  { name: '--en-color-action-hover', label: 'Action Hover', group: 'Accent & Focus' },
  { name: '--en-color-action-pressed', label: 'Action Pressed', group: 'Accent & Focus' },
  { name: '--en-color-action-text', label: 'Action Text', group: 'Accent & Focus' },
  { name: '--en-color-selected', label: 'Selected', group: 'Accent & Focus' },
  { name: '--en-color-focus', label: 'Focus', group: 'Accent & Focus' },
  { name: '--en-color-link', label: 'Link', group: 'Accent & Focus' },

  { name: '--en-color-success-text', label: 'Success Text', group: 'Status' },
  { name: '--en-color-warning-text', label: 'Warning Text', group: 'Status' },
  { name: '--en-color-danger-text', label: 'Danger Text', group: 'Status' },
];

const SCALE_TOKENS: readonly { name: string; label: string }[] = [
  { name: '--en-radius-control', label: 'Control radius' },
  { name: '--en-radius-container', label: 'Container radius' },
  { name: '--en-radius-dialog', label: 'Dialog radius' },
  { name: '--en-border-width', label: 'Border width' },
  { name: '--en-duration-fast', label: 'Fast duration' },
  { name: '--en-duration-overlay-enter', label: 'Overlay enter' },
  { name: '--en-duration-overlay-exit', label: 'Overlay exit' },
  { name: '--en-ease-standard', label: 'Standard easing' },
];

const TOKEN_GROUPS = ['Surfaces', 'Borders & Ink', 'Accent & Focus', 'Status'] as const;

const APP_ICONS = [
  'search',
  'warning',
  'undo',
  'redo',
  'chevron-left',
  'chevron-right',
] as const;

const EFFECT_IDS: readonly EffectIdNum[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

const SAMPLE_COMMANDS: readonly CommandPaletteCommand[] = [
  { action: 'jump-tokens', label: 'Jump to Theme Tokens', shortcut: '1' },
  { action: 'jump-en-reve', label: 'Jump to En Reve Elements', shortcut: '2' },
  { action: 'jump-overlays', label: 'Jump to Overlays & Feedback', shortcut: '3' },
  { action: 'jump-local', label: 'Jump to Local Components', shortcut: '4' },
  { action: 'toast-info', label: 'Trigger Info Toast', shortcut: 'I' },
  { action: 'toast-success', label: 'Trigger Success Toast', shortcut: 'S' },
  { action: 'toast-warning', label: 'Trigger Warning Toast', shortcut: 'W' },
  { action: 'toast-danger', label: 'Trigger Danger Toast', shortcut: 'D' },
  { action: 'sample-long-1', label: 'A/B Compare (Switch to Snapshot B)', shortcut: '⇧⌘B' },
  { action: 'sample-long-2', label: 'Unmute Output Monitor (-12 dB Safe)', shortcut: 'U' },
  { action: 'sample-long-3', label: 'Inspect Granular Freeze (Chain & Edit)' },
  { action: 'sample-long-4', label: 'Inspect Parametric EQ (Chain & Edit)' },
];

interface DemoToast {
  id: number;
  message: string;
  variant: 'info' | 'success' | 'warning' | 'danger';
}

/**
 * Isolated review entry for Trombone DSP's custom En Reve theme (`bridge-dark`)
 * and every local custom element. Does not initialize Web Audio, WASM, or SW.
 */
@customElement('td-styleguide')
export class TdStyleguide extends LitElement {
  static override styles = [
    consoleStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 100dvh;
        background: var(--en-color-canvas, #070a0f);
        color: var(--en-color-text, #edf2f7);
        padding-bottom: max(32px, env(safe-area-inset-bottom));
      }

      .top-bar {
        position: sticky;
        inset-block-start: env(safe-area-inset-top, 0px);
        z-index: 40;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px 16px;
        padding: 8px 16px;
        background: var(--en-color-surface, #0d121a);
        border-bottom: 1px solid var(--en-color-line, #1f2a3b);
      }

      .brand {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
      }

      .brand-mark {
        width: 22px;
        height: 22px;
        border-radius: 5px;
        flex-shrink: 0;
      }

      .brand-title {
        margin: 0;
        font-size: 0.86rem;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        white-space: nowrap;
      }

      .nav-links {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }

      .nav-links a {
        color: var(--en-color-text-muted, #8b9bb4);
        text-decoration: none;
        font-size: 0.72rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        padding: 4px 8px;
        border-radius: var(--en-radius-control, 5px);
        border: 1px solid transparent;
      }

      .nav-links a:hover {
        color: var(--en-color-text, #edf2f7);
        border-color: var(--en-color-line, #1f2a3b);
      }

      .nav-links a:focus-visible {
        outline: 2px solid var(--en-color-focus, #38bdf8);
        outline-offset: 1px;
      }

      .back-link {
        color: var(--en-color-link, #7dd3fc) !important;
      }

      main {
        display: flex;
        flex-direction: column;
        gap: 1px;
        background: var(--en-color-line, #1f2a3b);
        border-bottom: 1px solid var(--en-color-line, #1f2a3b);
      }

      .band {
        background: var(--en-color-surface, #0d121a);
        scroll-margin-top: 64px;
      }

      .band-body {
        padding: 14px 16px;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }

      .subhead {
        margin: 0 0 8px 0;
        font-size: 0.68rem;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: var(--en-color-text-muted, #8b9bb4);
      }

      .grid-2 {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
        gap: 1px;
        background: var(--en-color-line, #1f2a3b);
        border: 1px solid var(--en-color-line, #1f2a3b);
      }

      .cell {
        background: var(--en-color-surface, #0d121a);
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 0;
      }

      .row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }

      /* Token swatches */
      .swatch-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
        gap: 1px;
        background: var(--en-color-line, #1f2a3b);
        border: 1px solid var(--en-color-line, #1f2a3b);
      }

      .swatch {
        display: grid;
        grid-template-columns: 34px minmax(0, 1fr);
        align-items: center;
        gap: 10px;
        padding: 8px 10px;
        background: var(--en-color-surface, #0d121a);
      }

      .swatch-chip {
        width: 34px;
        height: 34px;
        border-radius: var(--en-radius-control, 5px);
        border: 1px solid var(--en-color-boundary, #31415a);
      }

      .swatch-meta {
        display: flex;
        flex-direction: column;
        min-width: 0;
        gap: 1px;
      }

      .swatch-name {
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--en-color-text, #edf2f7);
      }

      .swatch-var,
      .swatch-val {
        font-family: var(--font-mono);
        font-size: 0.65rem;
        color: var(--en-color-text-muted, #8b9bb4);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .scale-table {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
        gap: 1px;
        background: var(--en-color-line, #1f2a3b);
        border: 1px solid var(--en-color-line, #1f2a3b);
      }

      .scale-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 10px;
        background: var(--en-color-surface, #0d121a);
        font-size: 0.72rem;
      }

      .type-stack {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .type-sample {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        justify-content: space-between;
        gap: 8px;
        padding-bottom: 6px;
        border-bottom: 1px solid var(--en-color-line, #1f2a3b);
      }

      .type-sample:last-child {
        border-bottom: 0;
        padding-bottom: 0;
      }

      .icon-grid {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }

      .icon-tile {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 10px;
        border: 1px solid var(--en-color-line, #1f2a3b);
        border-radius: var(--en-radius-control, 5px);
        background: var(--en-color-surface-subtle, #111824);
        font-family: var(--font-mono);
        font-size: 0.68rem;
      }

      .alerts-stack {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      en-alert {
        display: block;
      }

      en-alert.app-warning {
        --en-alert-background: #1a150b;
        --en-alert-border-color: #3a2e16;
        --en-alert-color: #fde68a;
      }

      .meter-demo {
        display: grid;
        grid-template-columns: 44px minmax(0, 1fr) 52px;
        align-items: center;
        gap: 8px;
        font-family: var(--font-mono);
        font-size: 0.72rem;
      }

      .qr-frame {
        display: inline-flex;
        padding: 8px;
        background: #ffffff;
        border-radius: var(--en-radius-control, 5px);
      }

      .qr-frame en-qr-code {
        width: 148px;
        max-width: 100%;
        display: block;
        --en-color-surface: #ffffff;
        --en-color-text: #070a0f;
        --en-color-line: #ffffff;
        --en-color-text-muted: #334155;
      }

      .qr-frame en-qr-code::part(svg) {
        display: block;
        width: 148px;
        height: 148px;
        border: none;
      }

      .qr-frame en-qr-code::part(caption) {
        color: #334155;
        font-family: var(--font-mono);
        font-size: 0.68rem;
        text-align: center;
      }

      .panel-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: 10px;
      }

      .panel-toolbar en-select {
        min-width: 220px;
      }

      .local-frame {
        border: 1px solid var(--en-color-line, #1f2a3b);
        background: var(--en-color-surface, #0d121a);
        padding: 12px;
        min-width: 0;
      }

      .xy-frame {
        max-width: 340px;
      }

      .peq-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
        gap: 12px;
      }

      en-command-palette {
        --en-option-list-max-block-size: min(360px, 55dvh);
      }

      en-toast-region {
        position: fixed;
        right: 12px;
        bottom: max(12px, env(safe-area-inset-bottom));
        z-index: 50;
      }
    `,
  ];

  @state() private tokenValues: Record<string, string> = {};
  @state() private demoToggle = true;
  @state() private demoMode = '1';
  @state() private demoJoined = 'b';
  @state() private demoSlider = 0.62;
  @state() private demoFreqSlider = 1240;
  @state() private demoSwitch = true;
  @state() private demoSelect = 'granular';
  @state() private demoTab = 'overview';
  @state() private paletteOpen = false;
  @state() private toasts: DemoToast[] = [];
  @state() private schemaEffectId: EffectIdNum = 13;
  @state() private panelEffectId: EffectIdNum = 3;
  @state() private panelLayout: 'rack' | 'editor' = 'rack';
  @state() private panelBypassed = false;

  private toastSeq = 0;

  protected override firstUpdated(): void {
    const computed = getComputedStyle(document.documentElement);
    const localComputed = getComputedStyle(this);
    const next: Record<string, string> = {};
    for (const t of COLOR_TOKENS) {
      const source = t.name === '--surface-well' ? localComputed : computed;
      next[t.name] = source.getPropertyValue(t.name).trim();
    }
    for (const s of SCALE_TOKENS) {
      next[s.name] = computed.getPropertyValue(s.name).trim();
    }
    this.tokenValues = next;
  }

  private pushToast(message: string, variant: DemoToast['variant']): void {
    const id = ++this.toastSeq;
    this.toasts = [...this.toasts.slice(-2), { id, message, variant }];
  }

  private dismissToast(id: number): void {
    this.toasts = this.toasts.filter((t) => t.id !== id);
  }

  private scrollToSection(id: string, e?: Event): void {
    e?.preventDefault();
    this.renderRoot.querySelector<HTMLElement>(`#${id}`)?.scrollIntoView({ behavior: 'smooth' });
  }

  private onPaletteAction(e: CustomEvent<{ action: string }>): void {
    const action = e.detail.action;
    if (action.startsWith('jump-')) {
      const id = action.replace('jump-', 'sec-');
      this.scrollToSection(id);
      return;
    }
    if (action === 'toast-info') this.pushToast('Info notification from palette', 'info');
    if (action === 'toast-success') this.pushToast('Snapshot saved cleanly', 'success');
    if (action === 'toast-warning') this.pushToast('Headphone check recommended', 'warning');
    if (action === 'toast-danger') this.pushToast('Input clip detected', 'danger');
  }

  override render() {
    return html`
      <header class="top-bar">
        <div class="brand">
          <img class="brand-mark" src="./favicon.svg" alt="" width="22" height="22" />
          <h1 class="brand-title">Trombone DSP · Styleguide</h1>
          <en-badge size="small" variant="neutral" class="mono">bridge-dark · compact</en-badge>
        </div>
        <nav class="nav-links" aria-label="Styleguide sections">
          <a href="#sec-tokens" @click=${(e: Event) => this.scrollToSection('sec-tokens', e)}>Tokens</a>
          <a href="#sec-en-reve" @click=${(e: Event) => this.scrollToSection('sec-en-reve', e)}>En Reve</a>
          <a href="#sec-overlays" @click=${(e: Event) => this.scrollToSection('sec-overlays', e)}>Overlays</a>
          <a href="#sec-local" @click=${(e: Event) => this.scrollToSection('sec-local', e)}>Local Components</a>
          <a class="back-link" href="./index.html">← Console</a>
        </nav>
      </header>

      <main>
        <!-- 1. Theme Tokens -->
        <section id="sec-tokens" class="band" aria-labelledby="h-tokens">
          <div class="section-bar">
            <h2 id="h-tokens" class="section-title">1 · En Reve Theme Tokens</h2>
            <span class="mono muted">web/src/styles/bridge-theme.css</span>
          </div>
          <div class="band-body">
            ${TOKEN_GROUPS.map((group) => {
              const items = COLOR_TOKENS.filter((t) => t.group === group);
              return html`
                <div>
                  <h3 class="subhead">${group}</h3>
                  <div class="swatch-grid">
                    ${items.map(
                      (t) => html`
                        <div class="swatch">
                          <div class="swatch-chip" style=${`background: var(${t.name});`}></div>
                          <div class="swatch-meta">
                            <span class="swatch-name">${t.label}</span>
                            <span class="swatch-var">${t.name}</span>
                            <span class="swatch-val">${this.tokenValues[t.name] || '—'}</span>
                          </div>
                        </div>
                      `
                    )}
                  </div>
                </div>
              `;
            })}

            <div>
              <h3 class="subhead">Geometry &amp; Motion Tokens</h3>
              <div class="scale-table">
                ${SCALE_TOKENS.map(
                  (s) => html`
                    <div class="scale-row">
                      <span>${s.label}</span>
                      <span class="mono muted">${this.tokenValues[s.name] || '—'}</span>
                    </div>
                  `
                )}
              </div>
            </div>

            <div>
              <h3 class="subhead">Typography</h3>
              <div class="type-stack">
                <div class="type-sample">
                  <span style="font-size:0.86rem;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;">
                    Console Heading / Brand
                  </span>
                  <span class="mono muted">0.86rem · 700 · +0.07em</span>
                </div>
                <div class="type-sample">
                  <span class="section-title">Section Bar Title</span>
                  <span class="mono muted">0.70rem · 700 · +0.10em</span>
                </div>
                <div class="type-sample">
                  <span style="font-size:0.82rem;">Body / control label copy for dense pro-audio UI</span>
                  <span class="mono muted">system-ui · 400</span>
                </div>
                <div class="type-sample">
                  <span class="mono" style="font-size:0.82rem;color:var(--en-color-action-text);">
                    -12.4 dB · 1240 Hz · 120.0 BPM · 00:14.2
                  </span>
                  <span class="mono muted">--font-mono · tabular-nums</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- 2. En Reve Primitives -->
        <section id="sec-en-reve" class="band" aria-labelledby="h-en-reve">
          <div class="section-bar">
            <h2 id="h-en-reve" class="section-title">2 · En Reve Elements (Themed)</h2>
            <span class="mono muted">Registered in web/src/en-reve.ts</span>
          </div>
          <div class="band-body">
            <div class="grid-2">
              <div class="cell">
                <h3 class="subhead">Buttons &amp; Button Group</h3>
                <div class="row">
                  <en-button size="small" variant="primary">Primary</en-button>
                  <en-button size="small" variant="secondary">Secondary</en-button>
                  <en-button size="small" variant="danger">Danger</en-button>
                  <en-button size="small" variant="secondary" disabled>Disabled</en-button>
                </div>
                <div class="row">
                  <en-button variant="secondary">
                    <en-icon slot="prefix" name="search"></en-icon>
                    With Icon
                  </en-button>
                  <en-button-group size="small" joined label="Joined demo actions">
                    <en-button size="inherit" variant="secondary">−1</en-button>
                    <en-button size="inherit" variant="secondary">Tap</en-button>
                    <en-button size="inherit" variant="secondary">+1</en-button>
                  </en-button-group>
                </div>
              </div>

              <div class="cell">
                <h3 class="subhead">Toggle Buttons (Local Console States)</h3>
                <div class="row">
                  <en-toggle-button
                    size="small"
                    variant="secondary"
                    class=${this.demoToggle ? 'state-on' : 'state-off'}
                    .pressed=${this.demoToggle}
                    @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                      if (e.target !== e.currentTarget) return;
                      this.demoToggle = e.detail.proposed;
                    }}
                  >${this.demoToggle ? 'ON' : 'OFF'}</en-toggle-button>
                  <en-toggle-button size="small" variant="secondary" class="state-on" pressed>state-on</en-toggle-button>
                  <en-toggle-button size="small" variant="secondary" class="state-min" pressed>state-min</en-toggle-button>
                  <en-toggle-button size="small" variant="secondary" class="state-freeze" pressed>state-freeze</en-toggle-button>
                  <en-toggle-button size="small" variant="secondary" class="state-off">state-off</en-toggle-button>
                </div>
              </div>

              <div class="cell">
                <h3 class="subhead">Toggle Groups</h3>
                <en-toggle-group
                  size="small"
                  label="Wrapped options"
                  .items=${[
                    { value: '0', label: 'Delay + Density' },
                    { value: '1', label: 'Delay + Random' },
                    { value: '2', label: 'Delay + Reverse' },
                    { value: '3', label: 'Pitch + LFO' },
                  ]}
                  .value=${[this.demoMode]}
                  @en-change=${(e: CustomEvent<{ proposed: string[] }>) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.detail.proposed[0]) this.demoMode = e.detail.proposed[0];
                  }}
                ></en-toggle-group>
                <en-toggle-group
                  size="small"
                  joined
                  label="Joined options"
                  .items=${[
                    { value: 'a', label: 'All' },
                    { value: 'b', label: 'Comp' },
                    { value: 'c', label: 'Granular' },
                    { value: 'd', label: 'Reverb' },
                  ]}
                  .value=${[this.demoJoined]}
                  @en-change=${(e: CustomEvent<{ proposed: string[] }>) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.detail.proposed[0]) this.demoJoined = e.detail.proposed[0];
                  }}
                ></en-toggle-group>
              </div>

              <div class="cell">
                <h3 class="subhead">Sliders (Compact Rack Layout)</h3>
                <en-slider
                  size="small"
                  label="Wet / Dry Blend"
                  min="0"
                  max="1"
                  step="0.01"
                  show-value
                  .value=${this.demoSlider}
                  value-text=${`${Math.round(this.demoSlider * 100)}%`}
                  @en-change=${(e: CustomEvent<{ proposed: number }>) => {
                    if (e.target !== e.currentTarget) return;
                    this.demoSlider = e.detail.proposed;
                  }}
                ></en-slider>
                <en-slider
                  size="small"
                  label="Filter Cutoff"
                  min="80"
                  max="8000"
                  step="10"
                  show-value
                  .value=${this.demoFreqSlider}
                  value-text=${`${Math.round(this.demoFreqSlider)} Hz`}
                  @en-change=${(e: CustomEvent<{ proposed: number }>) => {
                    if (e.target !== e.currentTarget) return;
                    this.demoFreqSlider = e.detail.proposed;
                  }}
                ></en-slider>
              </div>

              <div class="cell">
                <h3 class="subhead">Switch &amp; Select</h3>
                <div class="row">
                  <en-switch
                    size="small"
                    label="Noise Gate"
                    .checked=${this.demoSwitch}
                    @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                      if (e.target !== e.currentTarget) return;
                      this.demoSwitch = e.detail.proposed;
                    }}
                  ></en-switch>
                  <en-switch size="small" label="Disabled" disabled></en-switch>
                </div>
                <en-select
                  size="small"
                  label="Macro Target"
                  .value=${this.demoSelect}
                  @en-change=${(e: CustomEvent<{ proposed: string }>) => {
                    if (e.target !== e.currentTarget) return;
                    this.demoSelect = e.detail.proposed;
                  }}
                >
                  <en-select-option value="granular">Granular Delay Scatter (±)</en-select-option>
                  <en-select-option value="pitch">Pitch Shift Semitones</en-select-option>
                  <en-select-option value="reverb">Reverb Decay Time</en-select-option>
                </en-select>
              </div>

              <div class="cell">
                <h3 class="subhead">Badges &amp; Telemetry Progress Bars</h3>
                <div class="row">
                  <en-badge size="small" variant="neutral" class="mono">GATE</en-badge>
                  <en-badge size="small" variant="success" class="mono">READY</en-badge>
                  <en-badge size="small" variant="warning" class="mono">440 Hz</en-badge>
                  <en-badge size="small" variant="danger" class="mono">CLIP</en-badge>
                </div>
                <div class="meter-demo">
                  <span class="muted">IN</span>
                  <en-progress-bar label="Demo input meter" min="0" max="100" value="42"></en-progress-bar>
                  <span class="muted" style="text-align:right;">-14 dB</span>
                </div>
                <div class="meter-demo">
                  <span class="muted">OUT</span>
                  <en-progress-bar label="Demo output meter" min="0" max="100" value="78"></en-progress-bar>
                  <span class="muted" style="text-align:right;">-4 dB</span>
                </div>
              </div>

              <div class="cell">
                <h3 class="subhead">Tabs</h3>
                <en-tabs
                  label="Styleguide sample tabs"
                  size="small"
                  .value=${this.demoTab}
                  @en-change=${(e: CustomEvent<{ proposed: string }>) => {
                    if (e.target !== e.currentTarget) return;
                    this.demoTab = e.detail.proposed;
                  }}
                >
                  <en-tab slot="tab" id="sg-t1" value="overview" role="tab" aria-controls="sg-p1" aria-selected=${String(this.demoTab === 'overview')} tabindex=${this.demoTab === 'overview' ? '0' : '-1'}>Overview</en-tab>
                  <en-tab slot="tab" id="sg-t2" value="routing" role="tab" aria-controls="sg-p2" aria-selected=${String(this.demoTab === 'routing')} tabindex=${this.demoTab === 'routing' ? '0' : '-1'}>Routing</en-tab>
                  <en-tab slot="tab" id="sg-t3" value="metrics" role="tab" aria-controls="sg-p3" aria-selected=${String(this.demoTab === 'metrics')} tabindex=${this.demoTab === 'metrics' ? '0' : '-1'}>Metrics</en-tab>
                  <en-tab-panel slot="panel" id="sg-p1" value="overview" role="tabpanel" aria-labelledby="sg-t1" ?hidden=${this.demoTab !== 'overview'}>
                    <p class="muted" style="margin:8px 0 0;font-size:0.78rem;">Overview panel content — flat hairline indicator styled by bridge-dark.</p>
                  </en-tab-panel>
                  <en-tab-panel slot="panel" id="sg-p2" value="routing" role="tabpanel" aria-labelledby="sg-t2" ?hidden=${this.demoTab !== 'routing'}>
                    <p class="muted" style="margin:8px 0 0;font-size:0.78rem;">Routing panel content.</p>
                  </en-tab-panel>
                  <en-tab-panel slot="panel" id="sg-p3" value="metrics" role="tabpanel" aria-labelledby="sg-t3" ?hidden=${this.demoTab !== 'metrics'}>
                    <p class="muted" style="margin:8px 0 0;font-size:0.78rem;">Metrics panel content.</p>
                  </en-tab-panel>
                </en-tabs>
              </div>

              <div class="cell">
                <h3 class="subhead">Icons &amp; QR Code</h3>
                <div class="icon-grid">
                  ${APP_ICONS.map(
                    (name) => html`
                      <span class="icon-tile">
                        <en-icon name=${name}></en-icon>
                        <span>${name}</span>
                      </span>
                    `
                  )}
                </div>
                <div>
                  <div class="qr-frame">
                    <en-qr-code
                      value="https://westbrook.github.io/digital-effects/styleguide.html"
                      label="Styleguide sample QR code"
                      error-correction="M"
                      quiet-zone="2"
                    >SG-DEMO</en-qr-code>
                  </div>
                </div>
              </div>
            </div>

            <div>
              <h3 class="subhead">File Upload</h3>
              <en-file-upload
                size="small"
                label="Dry Test Loop (.WAV / .MP3)"
                choose-label="Choose audio file"
                drop-label="Drop an audio file here to test the upload surface"
                accept="audio/*"
              ></en-file-upload>
            </div>

            <div>
              <h3 class="subhead">Alerts</h3>
              <div class="alerts-stack">
                <en-alert variant="info" open>Update available banner using default bridge-dark info styling.</en-alert>
                <en-alert class="app-warning" variant="warning" open>
                  <en-icon slot="icon" name="warning"></en-icon>
                  Safety notice with local app warning overrides (wired headphones recommended).
                </en-alert>
              </div>
            </div>
          </div>
        </section>

        <!-- 3. Overlays & Feedback -->
        <section id="sec-overlays" class="band" aria-labelledby="h-overlays">
          <div class="section-bar">
            <h2 id="h-overlays" class="section-title">3 · Overlays, Tooltips &amp; Toasts</h2>
            <span class="mono muted">en-tooltip · en-command-palette · en-toast-region</span>
          </div>
          <div class="band-body">
            <div class="row">
              <en-button
                id="sg-btn-palette"
                size="small"
                variant="primary"
                @click=${() => { this.paletteOpen = true; }}
              >
                <en-icon slot="prefix" name="search"></en-icon>
                Open Command Palette
              </en-button>
              <en-button id="sg-btn-tip-a" size="small" variant="secondary">Hover / Focus Tooltip A</en-button>
              <en-button id="sg-btn-tip-b" size="small" variant="secondary">Tooltip B (Warmup Group)</en-button>
              <en-button size="small" variant="secondary" @click=${() => this.pushToast('Info notification', 'info')}>Info Toast</en-button>
              <en-button size="small" variant="secondary" @click=${() => this.pushToast('Preset saved', 'success')}>Success Toast</en-button>
              <en-button size="small" variant="secondary" @click=${() => this.pushToast('Feedback notch active', 'warning')}>Warning Toast</en-button>
              <en-button size="small" variant="danger" @click=${() => this.pushToast('Output clipping detected', 'danger')}>Danger Toast</en-button>
            </div>
            <en-tooltip for="sg-btn-palette" arrow>
              <span slot="content">Opens the modal command palette with live search and scroll lock</span>
            </en-tooltip>
            <en-tooltip for="sg-btn-tip-a" warmup-group="sg-tips" arrow>
              <span slot="content">Arrow tooltip styled with --en-overlay-border-color</span>
            </en-tooltip>
            <en-tooltip for="sg-btn-tip-b" warmup-group="sg-tips" arrow>
              <span slot="content">Instant transition inside the same warmup group</span>
            </en-tooltip>
          </div>
        </section>

        <!-- 4. Local Components -->
        <section id="sec-local" class="band" aria-labelledby="h-local">
          <div class="section-bar">
            <h2 id="h-local" class="section-title">4 · Local Project Components</h2>
            <span class="mono muted">Running against in-memory rigStore (no WASM required)</span>
          </div>
          <div class="band-body">
            <div>
              <h3 class="subhead">td-xy-pad (Touch pin grows to 52×52px while active)</h3>
              <div class="local-frame xy-frame">
                <td-xy-pad></td-xy-pad>
              </div>
            </div>

            <div>
              <h3 class="subhead">td-peq-graph (Drag nodes to adjust frequency &amp; gain)</h3>
              <div class="peq-grid">
                <div class="local-frame">
                  <p class="subhead">mode="parametric"</p>
                  <td-peq-graph mode="parametric"></td-peq-graph>
                </div>
                <div class="local-frame">
                  <p class="subhead">mode="tone"</p>
                  <td-peq-graph mode="tone"></td-peq-graph>
                </div>
              </div>
            </div>

            <div>
              <h3 class="subhead">td-piano-keys (Responsive 2–4 octaves, touch-hardened)</h3>
              <div class="local-frame">
                <td-piano-keys></td-piano-keys>
              </div>
            </div>

            <div>
              <h3 class="subhead">td-schema-controls (Auto-generated from dsp-schema.json)</h3>
              <div class="panel-toolbar" style="margin-bottom:10px;">
                <en-select
                  size="small"
                  label="Inspect DSP Effect Schema"
                  .value=${String(this.schemaEffectId)}
                  @en-change=${(e: CustomEvent<{ proposed: string }>) => {
                    if (e.target !== e.currentTarget) return;
                    this.schemaEffectId = Number(e.detail.proposed) as EffectIdNum;
                  }}
                >
                  ${EFFECT_IDS.map(
                    (id) => html`<en-select-option value=${String(id)}>${id}: ${EFFECT_NAMES[id]}</en-select-option>`
                  )}
                </en-select>
              </div>
              <div class="local-frame">
                <td-schema-controls .effectId=${this.schemaEffectId} layout="editor"></td-schema-controls>
              </div>
            </div>

            <div>
              <h3 class="subhead">td-effect-panel (Full effect module)</h3>
              <div class="panel-toolbar" style="margin-bottom:10px;">
                <en-select
                  size="small"
                  label="Effect Module"
                  .value=${String(this.panelEffectId)}
                  @en-change=${(e: CustomEvent<{ proposed: string }>) => {
                    if (e.target !== e.currentTarget) return;
                    this.panelEffectId = Number(e.detail.proposed) as EffectIdNum;
                  }}
                >
                  ${EFFECT_IDS.map(
                    (id) => html`<en-select-option value=${String(id)}>${id}: ${EFFECT_NAMES[id]}</en-select-option>`
                  )}
                </en-select>
                <en-toggle-group
                  style="width:auto;"
                  size="small"
                  joined
                  label="Layout"
                  .items=${[
                    { value: 'rack', label: 'rack' },
                    { value: 'editor', label: 'editor' },
                  ]}
                  .value=${[this.panelLayout]}
                  @en-change=${(e: CustomEvent<{ proposed: string[] }>) => {
                    if (e.target !== e.currentTarget) return;
                    const v = e.detail.proposed[0];
                    if (v === 'rack' || v === 'editor') this.panelLayout = v;
                  }}
                ></en-toggle-group>
                <en-switch
                  size="small"
                  label="Bypassed"
                  .checked=${this.panelBypassed}
                  @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                    if (e.target !== e.currentTarget) return;
                    this.panelBypassed = e.detail.proposed;
                  }}
                ></en-switch>
              </div>
              <div class="local-frame" style="padding:0;">
                <td-effect-panel
                  .effectId=${this.panelEffectId}
                  .layout=${this.panelLayout}
                  .bypassed=${this.panelBypassed}
                  allowMinimize
                ></td-effect-panel>
              </div>
            </div>
          </div>
        </section>
      </main>

      <en-command-palette
        label="Styleguide Palette"
        search-label="Jump to section or trigger sample toast"
        placeholder="Type a section or toast..."
        empty-text="No matching styleguide commands"
        .open=${this.paletteOpen}
        .commands=${SAMPLE_COMMANDS}
        @en-action=${this.onPaletteAction}
        @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
          if (e.target !== e.currentTarget) return;
          this.paletteOpen = e.detail.proposed;
        }}
      ></en-command-palette>

      <en-toast-region label="Styleguide notifications" placement="bottom-end" max="3">
        ${this.toasts.map(
          (t) => html`
            <en-toast
              size="small"
              variant=${t.variant}
              duration="2800"
              open
              @en-change=${(e: CustomEvent<{ proposed: boolean }>) => {
                if (e.target !== e.currentTarget) return;
                if (!e.detail.proposed) this.dismissToast(t.id);
              }}
            >${t.message}</en-toast>
          `
        )}
      </en-toast-region>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-styleguide': TdStyleguide;
  }
}
