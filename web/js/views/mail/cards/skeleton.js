/** The placeholder shown while the cards of a message that probably has one are being read. Flat, with a slow pulse (css). */
import { html } from '../../../core/dom.js';

export function skeletonCard() {
  return html`<div class="ec-skeleton" aria-hidden="true">
    <span class="ec-sk-tile"></span>
    <span class="ec-sk-line ec-sk-title"></span>
    <span class="ec-sk-line ec-sk-sub"></span>
    <span class="ec-sk-line ec-sk-text"></span>
    <span class="ec-sk-line ec-sk-text short"></span>
    <span class="ec-sk-line ec-sk-button"></span>
  </div>`;
}
