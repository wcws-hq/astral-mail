/**
 * The order card: a purchase from schema.org Order markup. Pure: markup from the card and the helpers it is given.
 * The merchant, order number and status are in the container's frame (title, subtitle, badge); this is the rest.
 */
import { html } from '../../../../core/dom.js';

export const type = 'order';
export const accent = 'teal';
export const icon = 'shopping-bag';

const MAX_ITEMS = 3;

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value) => (typeof value === 'string' ? value : '');

function money(value) {
  return isRecord(value) && (typeof value.amount === 'string' || typeof value.amount === 'number') ? { amount: value.amount, currency: str(value.currency) } : null;
}

/** The values of `card.data` this card uses, each checked for its type. */
function read(card) {
  const data = card.data;
  const items = (Array.isArray(data.items) ? data.items : []).filter(isRecord).map((item) => ({
    name: str(item.name),
    quantity: Number.isInteger(item.quantity) && item.quantity > 0 ? item.quantity : null,
    price: money(item.price),
  })).filter((item) => item.name !== '');
  return {
    orderNumber: str(data.orderNumber),
    orderDate: str(data.orderDate) || str(card.dates.ordered),
    total: money(data.total),
    items,
    moreItems: Number.isInteger(data.moreItems) && data.moreItems > 0 ? data.moreItems : 0,
  };
}

function row(item, tools) {
  const price = item.price ? tools.money(item.price.amount, item.price.currency) : '';
  return html`<li class="ec-item"><span class="ec-item-name">${item.name}${item.quantity && item.quantity > 1 ? html` <span class="ec-qty">x${item.quantity}</span>` : ''}</span>${price ? html`<span class="ec-price">${price}</span>` : ''}</li>`;
}

/** The body of an order card. */
export function render(card, tools) {
  const view = read(card);
  const shown = view.items.slice(0, MAX_ITEMS);
  const hidden = view.moreItems + view.items.length - shown.length;
  const total = view.total ? tools.money(view.total.amount, view.total.currency) : '';
  const placed = view.orderDate ? tools.date(view.orderDate) : '';
  const open = card.actions.find((action) => action.type === 'link' && action.kind === 'primary') ?? card.actions.find((action) => action.type === 'link');
  const meta = [card.subtitle === '' && view.orderNumber !== '' ? `Order ${view.orderNumber}` : '', placed ? `Placed ${placed}` : ''].filter(Boolean).join(', ');
  return html`<div class="ec-order">
      ${tools.imageBlock()}
      <div class="ec-order-main">
        ${shown.length > 0 ? html`<ul class="ec-items">${shown.map((item) => row(item, tools))}</ul>` : ''}
        ${hidden > 0 ? html`<p class="ec-muted">+${hidden} more ${hidden === 1 ? 'item' : 'items'}</p>` : ''}
        ${total ? html`<p class="ec-total"><span>Total</span><b>${total}</b></p>` : ''}
        ${meta ? html`<p class="ec-muted">${meta}</p>` : ''}
      </div>
    </div>
    ${open ? html`<div class="ec-actions">${tools.link(open, { primary: true })}</div>` : ''}`;
}
