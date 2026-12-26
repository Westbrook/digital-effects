import { css } from 'lit';

/**
 * Shared console styling tokens & En Reve CSS Part layouts.
 * Strictly flat, balanced hairline surfaces: no nested cards, no unbalanced
 * accent stripes, no glowing selection box-shadows.
 */
export const consoleStyles = css`
  :host {
    box-sizing: border-box;
    --font-mono: ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, Consolas, monospace;
    --surface-well: #05080c;
  }

  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }

  .section-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 50px;
    padding: 6px 12px;
    background: var(--en-color-surface-subtle, #111824);
    border-bottom: 1px solid var(--en-color-line, #1f2a3b);
  }

  .section-title {
    margin: 0;
    font-size: 0.7rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.1em;
    color: var(--en-color-text-muted, #8b9bb4);
    white-space: nowrap;
  }

  .mono {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
  }

  .muted {
    color: var(--en-color-text-muted, #8b9bb4);
  }

  /* Compact, uniform en-slider layout for dense instrument racks */
  en-slider {
    display: block;
    width: 100%;
    --en-field-gap: 2px;
    --en-slider-track-size: 4px;
    --en-slider-thumb-size: 14px;
    --en-slider-length: 100%;
  }

  en-slider::part(field) {
    gap: 2px;
  }

  en-slider::part(label) {
    font-size: 0.72rem;
    font-weight: 500;
    color: var(--en-color-text-muted, #8b9bb4);
    line-height: 1.2;
  }

  en-slider::part(row) {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 60px;
    align-items: center;
    gap: 8px;
    min-height: 28px;
  }

  en-slider::part(control) {
    width: 100%;
    min-width: 0;
    margin: 0;
    touch-action: pan-y;
  }

  en-slider::part(output) {
    font-family: var(--font-mono);
    font-size: 0.72rem;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    color: var(--en-color-action-text, #f5b947);
    text-align: right;
    white-space: nowrap;
  }

  /* Balanced compact toggle groups (no unbalanced border or glow) */
  en-toggle-group {
    display: block;
    width: 100%;
    --en-field-gap: 4px;
  }

  en-toggle-group::part(label) {
    font-size: 0.68rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--en-color-text-muted, #8b9bb4);
  }

  en-toggle-group:not([joined])::part(options) {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  en-toggle-group[joined]::part(option) {
    padding: 3px 7px;
  }

  en-toggle-group::part(option) {
    min-height: 28px;
    padding: 3px 8px;
    font-size: 0.71rem;
    font-weight: 600;
    white-space: nowrap;
  }

  en-button::part(control),
  en-toggle-button::part(control) {
    white-space: nowrap;
  }

  en-button[size='small'],
  en-toggle-button[size='small'] {
    --en-control-min-size: 28px;
    --en-button-inline-padding: 9px;
  }

  /* Quiet resting neutral buttons; clear full-fill active states via En Reve override hooks */
  en-toggle-button.state-on {
    --en-button-background: #103227;
    --en-button-border-color: #2f8c6d;
    --en-button-color: #a7f3d0;
  }

  en-toggle-button.state-min {
    --en-button-background: #142c3e;
    --en-button-border-color: #2d6f96;
    --en-button-color: #bae6fd;
  }

  en-toggle-button.state-off {
    --en-button-background: #0a0f17;
    --en-button-border-color: #1f2a3b;
    --en-button-color: #8b9bb4;
  }

  en-toggle-button.state-freeze {
    --en-button-background: #142c3e;
    --en-button-border-color: #38bdf8;
    --en-button-color: #e0f2fe;
  }

  en-progress-bar {
    display: block;
    width: 100%;
    --en-progress-track-color: #05080c;
    --en-progress-size: 8px;
  }

  en-tooltip,
  td-tooltip {
    position: absolute;
    --en-overlay-background: #141d2b;
    --en-overlay-color: #edf2f7;
    --en-overlay-padding: 6px 9px;
    --en-overlay-radius: 5px;
  }

  en-tooltip::part(surface),
  td-tooltip::part(surface) {
    max-inline-size: 245px;
    border: 1px solid var(--en-color-boundary, #31415a);
    font-size: 0.72rem;
    line-height: 1.35;
  }

  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      transition-duration: 0.01ms !important;
      animation-duration: 0.01ms !important;
    }
  }
`;
