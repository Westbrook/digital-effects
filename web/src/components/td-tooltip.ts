import { EnTooltip } from '@en-reve/elements/tooltip.js';
import { customElement } from 'lit/decorators.js';

/**
 * Extends En Reve's `EnTooltip` via its documented `acceptsTrigger()` hook so
 * `<en-toggle-button>` (which extends `EnButton` and forwards `aria-describedby`
 * to its native `<button>`) is supported alongside `<en-button>` and `<button>`.
 */
@customElement('td-tooltip')
export class TdTooltip extends EnTooltip {
  protected override acceptsTrigger(element: Element): boolean {
    return (
      super.acceptsTrigger(element) ||
      (element.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
        element.localName === 'en-toggle-button')
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'td-tooltip': TdTooltip;
  }
}
