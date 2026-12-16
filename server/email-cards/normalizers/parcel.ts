/**
 * schema.org ParcelDelivery (Gmail's "parcel delivery" markup) to a card. Required, following Google's ParcelDelivery reference:
 * the carrier's name, the shipped item's name, the order it belongs to (order number and seller), an expected arrival, and a
 * delivery address. Google lists all five address parts as required; many countries have no region, so street and locality are
 * required here and the rest is shown when present. The Track package action comes from `trackingUrl` or a TrackAction.
 */
import type { Card, CardAction, SchemaThing } from '../model.ts';
import { defineNormalizer } from '../model.ts';
import { firstScalar, firstText, firstThing, firstUrl, isSchemaOf, linkAction, linksMatchSender, thingsOf } from '../schema.ts';
import { cleanText, parseIsoDate } from '../values.ts';

const ADDRESS_PARTS = ['streetAddress', 'addressLocality', 'addressRegion', 'postalCode', 'addressCountry'] as const;

/** One line of text for a PostalAddress, or undefined when it lacks a street or a locality. */
function addressLine(address: SchemaThing | undefined): string | undefined {
  if (!address || firstText(address, ['streetAddress']) === undefined || firstText(address, ['addressLocality']) === undefined) return undefined;
  return ADDRESS_PARTS.map((part) => firstText(address, [part], 80)).filter((part): part is string => part !== undefined).join(', ');
}

export const normalizer = defineNormalizer({
  type: 'parcel',
  accepts: isSchemaOf('ParcelDelivery'),
  normalize(parcel, context): Card | null {
    const carrier = firstText(parcel, ['carrier'], 80);
    const item = firstThing(parcel, 'itemShipped');
    const itemName = item ? firstText(item, ['name'], 160) : undefined;
    const order = firstThing(parcel, 'partOfOrder');
    const orderNumber = order ? cleanText(firstScalar(order, 'orderNumber'), 64) : undefined;
    const seller = order ? firstText(order, ['seller', 'merchant'], 120) : undefined;
    const arrival = parseIsoDate(firstScalar(parcel, 'expectedArrivalUntil', 'expectedArrival', 'expectedArrivalFrom'));
    const address = addressLine(firstThing(parcel, 'deliveryAddress'));
    if (carrier === undefined || !item || itemName === undefined || orderNumber === undefined || seller === undefined || !arrival || address === undefined) return null;

    const trackingNumber = cleanText(firstScalar(parcel, 'trackingNumber'), 64);
    const trackAction = thingsOf(parcel, 'potentialAction').find((action) => action.types.includes('TrackAction'));
    const track = firstUrl(parcel, ['trackingUrl'], context.baseUrl) ?? (trackAction ? firstUrl(trackAction, ['url', 'target'], context.baseUrl) : undefined);
    const actions: CardAction[] = track === undefined ? [] : [linkAction('Track package', track, context, { type: 'track' })];
    const image = firstUrl(item, ['image'], context.baseUrl, true);
    return {
      id: `parcel:${carrier.toLowerCase()}:${trackingNumber ?? orderNumber}:${itemName.toLowerCase()}`,
      type: 'parcel',
      title: itemName,
      subtitle: `Shipped with ${carrier}`,
      status: null,
      dates: { expected: arrival.iso },
      timeZone: null,
      allDay: arrival.allDay,
      fields: [
        { label: 'Expected', kind: arrival.allDay ? 'date' : 'datetime', value: arrival.iso },
        { label: 'Carrier', kind: 'text', value: carrier },
        ...(trackingNumber === undefined ? [] : [{ label: 'Tracking number', kind: 'text' as const, value: trackingNumber }]),
        { label: 'Delivering to', kind: 'text', value: address },
        { label: 'Order', kind: 'text', value: `${seller}, ${orderNumber}` },
      ],
      image: image === undefined ? null : context.proxyImage(image),
      actions,
      source: parcel.source,
      sources: [parcel.source],
      confidence: { hasAllRequired: true, duplicates: 0 },
      ids: { orderNumber, ...(trackingNumber === undefined ? {} : { trackingNumber }) },
      sender: { domain: context.senderDomain, matchesLinks: linksMatchSender(actions) },
      data: {},
    };
  },
});
