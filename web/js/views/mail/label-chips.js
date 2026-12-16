/**
 * Markup for labels: the chips of a list row and of the message header (rounded, a tint of the label color, a colored
 * dot and the name), the "+N" chip, and the row accent. The colors for both themes are computed in
 * core/label-colors.js; labels.css picks the set that fits the theme.
 */
import { html } from '../../core/dom.js';
import { labelStyle } from '../../core/label-colors.js';
import { splitChips } from './label-model.js';

/**
 * One chip. `fresh` marks a label that was just put on the message, which plays a short highlight once.
 * @param {{id: string, name: string, color: string}} label
 */
export function labelChip(label, { fresh = false } = {}) {
  return html`<span class="lbl-chip${fresh ? ' is-new' : ''}" style="${labelStyle(label.color)}" data-label="${label.id}" title="Label: ${label.name}"><span class="lbl-dot" aria-hidden="true"></span><span class="lbl-name">${label.name}</span></span>`;
}

/**
 * The chips of a message: at most `max` and then a "+N" chip that names the rest in its tooltip. Pass no `max` for all of them.
 * @param {{id: string, name: string, color: string}[]} labels the message's labels, already in display order
 * @param {{max?: number, fresh?: Set<string>}} [options] `fresh` holds the ids of labels to highlight
 */
export function labelChips(labels, { max = labels.length, fresh = new Set() } = {}) {
  const { shown, hidden } = splitChips(labels, max);
  const more = hidden.length > 0
    ? html`<span class="lbl-chip lbl-more" title="${hidden.map((label) => label.name).join(', ')}" aria-label="${hidden.length} more ${hidden.length === 1 ? 'label' : 'labels'}: ${hidden.map((label) => label.name).join(', ')}">+${hidden.length}</span>`
    : '';
  return html`${shown.map((label) => labelChip(label, { fresh: fresh.has(label.id) }))}${more}`;
}

/** A plain colored dot (the sidebar, the menu). */
export const labelDot = (color) => html`<span class="lbl-dot" style="${labelStyle(color)}" aria-hidden="true"></span>`;
