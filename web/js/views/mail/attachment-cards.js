/** Markup of a message's attachments: the cards under the body and the chip row above it. Clicking either opens the viewer. */
import { html } from '../../core/dom.js';
import { describeFile } from './attachment-model.js';

/** "3 attachments" */
export const countLabel = (count) => `${count} ${count === 1 ? 'attachment' : 'attachments'}`;

function thumbnail(entry) {
  if (entry.kind === 'image') {
    // A fixed-ratio box: the picture is cropped to fill it and loaded only when it scrolls near, so a long message stays light.
    return html`<span class="att-thumb att-thumb-image"><img src="${entry.viewUrl}" alt="" loading="lazy" decoding="async" draggable="false"></span>`;
  }
  return html`<span class="att-thumb att-thumb-icon"><span data-icon="${entry.icon}" class="lg"></span><span class="att-ext">${entry.extension.slice(0, 5) || entry.categoryLabel}</span></span>`;
}

function card(entry) {
  return html`<div class="attachment-card att-card" data-category="${entry.category}">
    <button type="button" class="att-open" data-att-open="${entry.index}" aria-label="Preview ${entry.label}">
      ${thumbnail(entry)}
      <span class="att-foot"><span class="file-icon"><span data-icon="${entry.icon}" class="sm"></span></span><span class="attachment-text"><b title="${entry.filename}">${entry.label}</b><span>${describeFile(entry)}</span></span></span>
    </button>
    ${entry.downloadUrl ? html`<a class="icon-button att-download" href="${entry.downloadUrl}" download aria-label="Download ${entry.label}" title="Download"><span data-icon="download"></span></a>` : ''}
  </div>`;
}

/** The grid of cards, in the order SOGo lists the attachments. */
export function attachmentCards(entries) {
  return html`<div class="att-grid">${entries.map(card)}</div>`;
}

/** One line above the body with a chip per attachment, so they can be opened without scrolling past a long message. */
export function attachmentSummary(entries) {
  return html`<div class="att-summary" role="group" aria-label="${countLabel(entries.length)}">
    <span class="att-summary-title"><span data-icon="paperclip" class="xs"></span>${countLabel(entries.length)}</span>
    <div class="att-chips">${entries.map((entry) => html`<button type="button" class="att-chip" data-att-open="${entry.index}" data-category="${entry.category}" title="${entry.label}" aria-label="Preview ${entry.label}"><span class="att-chip-icon"><span data-icon="${entry.icon}" class="xs"></span></span><span class="att-chip-name">${entry.label}</span>${entry.size ? html`<small>${entry.size}</small>` : ''}</button>`)}</div>
  </div>`;
}

