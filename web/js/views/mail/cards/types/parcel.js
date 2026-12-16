/**
 * The parcel card: a shipment from schema.org ParcelDelivery markup. The item, the carrier and the status badge are in the
 * container's frame; this is the expected arrival, the rest of the facts the server listed, and the Track package button.
 */
import { html } from '../../../../core/dom.js';

export const type = 'parcel';
export const accent = 'amber';
export const icon = 'package';

/** The body of a parcel card. */
export function render(card, tools) {
  const expected = typeof card.dates.expected === 'string' ? card.dates.expected : '';
  const when = expected ? (card.allDay ? tools.date(expected) : tools.dateTime(expected)) : '';
  const hint = expected ? tools.hint(expected) : '';
  const facts = card.fields.filter((field) => field.kind === 'text' && typeof field.value === 'string');
  const track = card.actions.find((action) => action.type === 'track');
  return html`<div class="ec-order">
      ${tools.imageBlock()}
      <div class="ec-order-main">
        ${when ? html`<p class="ec-total"><span>Expected</span><b>${when}</b></p>` : ''}
        ${hint ? html`<p class="ec-muted">${hint}</p>` : ''}
        <dl class="ec-fields">${facts.map((field) => html`<dt>${field.label}</dt><dd>${field.value}</dd>`)}</dl>
      </div>
    </div>
    ${track ? html`<div class="ec-actions">${tools.link(track, { primary: true })}</div>` : ''}`;
}
