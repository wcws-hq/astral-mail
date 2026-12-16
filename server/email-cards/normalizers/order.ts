/**
 * schema.org Order (Gmail's "order" markup) to a card. Required, following Google's Order reference: the seller (or the older
 * name `merchant`), an order number, at least one accepted offer or ordered item with a name, and a total with its currency.
 * The View order action is optional: Google's own basic example has none, and a card without an address simply has no button.
 */
import type { Card, CardAction, CardStatus, SchemaThing } from '../model.ts';
import { defineNormalizer } from '../model.ts';
import { enumerationName, firstScalar, firstText, firstThing, firstUrl, isSchemaOf, linkAction, linksMatchSender, thingsOf, valuesOf } from '../schema.ts';
import { cleanCount, cleanMoney, cleanText, parseIsoDate } from '../values.ts';

const MAX_ITEMS = 10;
const STATUS: Readonly<Partial<Record<string, CardStatus>>> = {
  OrderCancelled: 'cancelled',
  OrderDelivered: 'delivered',
  OrderProcessing: 'processing',
  OrderPaymentDue: 'payment-due',
  OrderPickupAvailable: 'ready',
  OrderReturned: 'returned',
  OrderInTransit: 'in-transit',
  OrderProblem: 'problem',
};

interface Item {
  readonly name: string;
  readonly quantity: number | null;
  readonly price: { readonly amount: string; readonly currency: string } | null;
  readonly image: string | null;
}

/** The product behind an Offer (`itemOffered`) or an OrderItem (`orderedItem`), or the node itself when it already is the product. */
function productOf(node: SchemaThing): SchemaThing {
  return firstThing(node, 'itemOffered', 'orderedItem') ?? node;
}

function readItem(node: SchemaThing, base: string | null, proxy: (url: string) => string): Item | undefined {
  const product = productOf(node);
  const offered = valuesOf(node, 'itemOffered', 'orderedItem')[0];
  const name = typeof offered === 'string' ? cleanText(offered, 160) : firstText(product, ['name'], 160);
  if (name === undefined) return undefined;
  const quantityThing = firstThing(node, 'eligibleQuantity', 'orderQuantity');
  const quantity = cleanCount(quantityThing ? firstScalar(quantityThing, 'value') : firstScalar(node, 'orderQuantity', 'quantity'));
  const specification = firstThing(node, 'priceSpecification');
  const price = cleanMoney(firstScalar(node, 'price') ?? (specification ? firstScalar(specification, 'price') : undefined), firstScalar(node, 'priceCurrency') ?? (specification ? firstScalar(specification, 'priceCurrency') : undefined));
  const image = firstUrl(product, ['image'], base, true);
  return { name, quantity: quantity ?? null, price: price ?? null, image: image === undefined ? null : proxy(image) };
}

/** The address behind "View order": a ViewAction's url or target, else the order's url, else its status page. */
function viewUrl(order: SchemaThing, base: string | null): string | undefined {
  for (const action of thingsOf(order, 'potentialAction')) {
    if (!action.types.includes('ViewAction')) continue;
    const url = firstUrl(action, ['url', 'target'], base);
    if (url !== undefined) return url;
  }
  return firstUrl(order, ['url', 'orderStatusURL', 'orderStatusUrl'], base);
}

export const normalizer = defineNormalizer({
  type: 'order',
  accepts: isSchemaOf('Order'),
  normalize(order, context): Card | null {
    const merchant = firstText(order, ['seller', 'merchant'], 120);
    const orderNumber = cleanText(firstScalar(order, 'orderNumber'), 64);
    const items = thingsOf(order, 'acceptedOffer', 'orderedItem')
      .map((node) => readItem(node, context.baseUrl, context.proxyImage))
      .filter((item): item is Item => item !== undefined);
    const specification = firstThing(order, 'priceSpecification');
    const total = cleanMoney(
      firstScalar(order, 'price') ?? (specification ? firstScalar(specification, 'price') : undefined),
      firstScalar(order, 'priceCurrency') ?? (specification ? firstScalar(specification, 'priceCurrency') : undefined),
    );
    if (merchant === undefined || orderNumber === undefined || items.length === 0 || total === undefined) return null;

    const ordered = parseIsoDate(firstScalar(order, 'orderDate'));
    const statusName = enumerationName(valuesOf(order, 'orderStatus')[0]);
    const status = statusName !== undefined && Object.hasOwn(STATUS, statusName) ? (STATUS[statusName] ?? null) : null;
    const view = viewUrl(order, context.baseUrl);
    const actions: CardAction[] = view === undefined ? [] : [linkAction('View order', view, context)];
    const quantities = items.map((item) => item.quantity);
    const itemCount = quantities.every((quantity) => quantity !== null) ? quantities.reduce<number>((sum, quantity) => sum + quantity, 0) : items.length;
    const shown = items.slice(0, MAX_ITEMS);
    const image = items.find((item) => item.image !== null)?.image ?? null;
    return {
      id: `order:${merchant.toLowerCase()}:${orderNumber}`,
      type: 'order',
      title: merchant,
      subtitle: `Order ${orderNumber}`,
      status,
      dates: ordered ? { ordered: ordered.iso } : {},
      timeZone: null,
      allDay: false,
      fields: [
        { label: 'Order number', kind: 'text', value: orderNumber },
        ...(ordered ? [{ label: 'Order date', kind: ordered.allDay ? ('date' as const) : ('datetime' as const), value: ordered.iso }] : []),
        { label: 'Total', kind: 'money', value: total.amount, currency: total.currency },
      ],
      image,
      actions,
      source: order.source,
      sources: [order.source],
      confidence: { hasAllRequired: true, duplicates: 0 },
      ids: { orderNumber },
      sender: { domain: context.senderDomain, matchesLinks: linksMatchSender(actions) },
      data: {
        merchant,
        orderNumber,
        orderDate: ordered?.iso ?? null,
        total,
        itemCount,
        items: shown,
        moreItems: items.length - shown.length,
      },
    };
  },
});
