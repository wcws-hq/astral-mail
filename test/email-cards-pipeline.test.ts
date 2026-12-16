import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Card, Entity, Normalizer } from '../server/email-cards/model.ts';
import { defineNormalizer } from '../server/email-cards/model.ts';
import { buildCards, MAX_CARDS } from '../server/email-cards/pipeline.ts';
import { loadNormalizers } from '../server/email-cards/registry.ts';
import { loadFixture } from './fixtures/email-cards/load.ts';

const NOW = Date.parse('2026-11-14T12:00:00Z');
const ME = 'demo@example.test';
const proxy = (url: string): string => `/proxy?u=${encodeURIComponent(url)}`;
const cardsOf = (source: string, normalizers?: readonly Normalizer[]): Promise<Card[]> =>
  buildCards(source, { selfEmail: ME, proxyImage: proxy, now: NOW, ...(normalizers ? { normalizers } : {}) });
const fixture = (name: string): Promise<Card[]> => cardsOf(loadFixture(name, NOW));
const html = (body: string, from = 'shop@northwind.example'): string => `From: Shop <${from}>\r\nTo: ${ME}\r\nSubject: x\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><body>${body}</body></html>`;
const ld = (value: unknown): string => `<script type="application/ld+json">${typeof value === 'string' ? value : JSON.stringify(value)}</script>`;
const ORDER = {
  '@context': 'https://schema.org',
  '@type': 'Order',
  merchant: { '@type': 'Organization', name: 'Acme Store' },
  orderNumber: 'AC-1',
  priceCurrency: 'USD',
  price: '29.99',
  acceptedOffer: { '@type': 'Offer', itemOffered: { '@type': 'Product', name: 'Chromecast' }, price: '29.99', priceCurrency: 'USD' },
};
const only = (cards: readonly Card[]): Card => {
  const [card] = cards;
  assert.equal(cards.length, 1);
  assert.ok(card);
  return card;
};
const data = (card: Card): Readonly<Record<string, unknown>> => card.data;

describe('order cards from real-shaped messages', () => {
  it('JSON-LD: merchant, items, count, total, status, date, image through the proxy and the View order action', async () => {
    const card = only(await fixture('order-jsonld.eml'));
    assert.equal(card.type, 'order');
    assert.equal(card.title, 'Northwind Store');
    assert.equal(card.subtitle, 'Order 114-2847561');
    assert.equal(card.status, 'processing');
    assert.equal(card.source, 'jsonld');
    assert.deepEqual(card.dates, { ordered: '2026-11-13T10:05:00+01:00' });
    assert.deepEqual(card.ids, { orderNumber: '114-2847561' });
    assert.deepEqual(card.fields.find((field) => field.kind === 'money'), { label: 'Total', kind: 'money', value: '289.97', currency: 'EUR' });
    assert.equal(card.image, proxy('https://cdn.northwind.example/img/trailhead-28.jpg'));
    assert.deepEqual(card.actions, [{ label: 'View order', kind: 'primary', type: 'link', url: 'https://www.northwind.example/account/orders/114-2847561', host: 'www.northwind.example', sameDomain: true }]);
    assert.deepEqual(card.sender, { domain: 'northwind.example', matchesLinks: true });
    const items = data(card)['items'] as { name: string; quantity: number | null; price: { amount: string } | null }[];
    assert.deepEqual(items.map((item) => [item.name, item.quantity, item.price?.amount]), [['Trailhead 28L backpack', 2, '129.99'], ['Merino hiking socks (3 pack)', 1, '29.99']]);
    assert.equal(data(card)['itemCount'], 3);
    assert.equal(data(card)['moreItems'], 0);
    assert.ok(card.confidence.hasAllRequired);
  });

  it('Microdata: a delivered order whose image address is upgraded to https and whose price has a comma decimal', async () => {
    const card = only(await fixture('order-microdata.eml'));
    assert.equal(card.status, 'delivered');
    assert.equal(card.source, 'microdata');
    assert.equal(card.title, 'Fjord Outfitters');
    assert.deepEqual(card.fields.find((field) => field.kind === 'money'), { label: 'Total', kind: 'money', value: '1249', currency: 'NOK' });
    assert.equal(card.image, proxy('https://img.fjord-outfitters.example/fleece-slate.png'));
    assert.equal(card.actions[0]?.url, 'https://www.fjord-outfitters.example/orders/A-90417');
    assert.equal(card.dates['ordered'], '2026-11-02T08:30:00Z');
  });

  it('the same order in JSON-LD and Microdata is one card that lists both formats', async () => {
    const card = only(await fixture('order-both-formats.eml'));
    assert.equal(card.id, 'order:brightside books:BB-5521');
    assert.deepEqual([...card.sources].sort(), ['jsonld', 'microdata']);
    assert.equal(card.confidence.duplicates, 1);
  });

  it('several cards in one message: two orders and two events, events first', async () => {
    const cards = await fixture('multi-cards.eml');
    assert.deepEqual(cards.map((card) => `${card.type}:${card.title}`), ['calendar:Airport transfer briefing', 'calendar:Guided city walk', 'order:Atlas Travel', 'order:Atlas Travel']);
    assert.deepEqual(cards.filter((card) => card.type === 'order').map((card) => card.status), ['payment-due', null]);
  });

  it('maps every Order status enumeration, in schema.org form or bare', async () => {
    const expected: Record<string, string | null> = {
      OrderCancelled: 'cancelled', OrderDelivered: 'delivered', OrderProcessing: 'processing', OrderPaymentDue: 'payment-due', OrderPickupAvailable: 'ready',
      OrderReturned: 'returned', OrderInTransit: 'in-transit', OrderProblem: 'problem', OrderSomethingNew: null, constructor: null, __proto__: null,
    };
    for (const [name, status] of Object.entries(expected)) {
      for (const value of [`http://schema.org/${name}`, `https://schema.org/${name}`, name]) {
        assert.equal(only(await cardsOf(html(ld({ ...ORDER, orderStatus: value })))).status, status, value);
      }
    }
  });

  it('takes the View order address from a ViewAction (url or target), else url, else orderStatusURL, and refuses unsafe ones', async () => {
    const view = async (extra: object): Promise<string | null | undefined> => only(await cardsOf(html(ld({ ...ORDER, ...extra })))).actions[0]?.url;
    assert.equal(await view({ potentialAction: { '@type': 'ViewAction', target: 'https://acme.example/t' }, url: 'https://acme.example/u' }), 'https://acme.example/t');
    assert.equal(await view({ potentialAction: { '@type': 'ViewAction', url: 'https://acme.example/a' } }), 'https://acme.example/a');
    assert.equal(await view({ potentialAction: { '@type': 'ViewAction', target: { '@type': 'EntryPoint', urlTemplate: 'https://acme.example/e' } } }), 'https://acme.example/e');
    assert.equal(await view({ url: 'https://acme.example/u' }), 'https://acme.example/u');
    assert.equal(await view({ orderStatusURL: 'https://acme.example/s' }), 'https://acme.example/s');
    assert.equal(await view({ potentialAction: { '@type': 'ViewAction', url: 'javascript:alert(1)' }, url: 'https://acme.example/fallback' }), 'https://acme.example/fallback');
    assert.equal(await view({ url: 'javascript:alert(1)', orderStatusURL: 'data:text/html,x' }), undefined);
    assert.equal(await view({ potentialAction: { '@type': 'ViewAction', target: 'https://acme.example/{order_id}' } }), undefined);
  });

  it('a link to another domain is marked, the card says so, and an Order without any link has no button', async () => {
    const other = only(await cardsOf(html(ld({ ...ORDER, url: 'https://tracker.other-domain.example/o/1' }))));
    assert.equal(other.actions[0]?.sameDomain, false);
    assert.equal(other.sender.matchesLinks, false);
    const none = only(await cardsOf(html(ld(ORDER))));
    assert.deepEqual(none.actions, []);
    assert.equal(none.sender.matchesLinks, true);
  });

  it('reads the older merchant name, seller as plain text, orderedItem, priceSpecification and relative addresses with a base', async () => {
    const card = only(
      await cardsOf(
        html(
          `<base href="https://acme.example/mail/">${ld({
            '@context': 'http://schema.org',
            '@type': 'Order',
            seller: 'Acme Plain',
            orderNumber: 7,
            priceSpecification: { '@type': 'PriceSpecification', price: 12.5, priceCurrency: 'eur' },
            orderedItem: [{ '@type': 'OrderItem', orderQuantity: 3, orderedItem: { '@type': 'Product', name: 'Widget', image: '/img/w.png' } }],
            url: '/orders/7',
          })}`,
        ),
      ),
    );
    assert.equal(card.title, 'Acme Plain');
    assert.deepEqual(card.ids, { orderNumber: '7' });
    assert.deepEqual(data(card)['total'], { amount: '12.5', currency: 'EUR' });
    assert.equal(card.actions[0]?.url, 'https://acme.example/orders/7');
    assert.equal(card.image, proxy('https://acme.example/img/w.png'));
    assert.equal(data(card)['itemCount'], 3);
  });
});

describe('no card without the required fields', () => {
  const without = (key: string): object => Object.fromEntries(Object.entries(ORDER).filter(([name]) => name !== key));

  it('needs a seller or merchant name, an order number, a named item, a total and a currency', async () => {
    for (const missing of ['merchant', 'orderNumber', 'acceptedOffer', 'price', 'priceCurrency']) {
      assert.deepEqual(await cardsOf(html(ld(without(missing)))), [], missing);
    }
    assert.deepEqual(await cardsOf(html(ld({ ...ORDER, acceptedOffer: { '@type': 'Offer', itemOffered: { '@type': 'Product' } } }))), [], 'item without a name');
    assert.deepEqual(await cardsOf(html(ld({ ...ORDER, merchant: { '@type': 'Organization' } }))), [], 'merchant without a name');
    assert.equal((await cardsOf(html(ld(ORDER)))).length, 1, 'and the complete order is shown');
  });

  it('refuses implausible values instead of showing them', async () => {
    for (const patch of [{ price: '-5' }, { price: '1e12' }, { price: 'free' }, { priceCurrency: 'EURO' }, { priceCurrency: '$' }]) {
      assert.deepEqual(await cardsOf(html(ld({ ...ORDER, ...patch }))), [], JSON.stringify(patch));
    }
  });

  it('shows an order with a bad date or an unknown status, just without them', async () => {
    const card = only(await cardsOf(html(ld({ ...ORDER, orderDate: 'last tuesday', orderStatus: 'http://schema.org/Banana' }))));
    assert.deepEqual(card.dates, {});
    assert.equal(card.status, null);
  });

  it('shows no card for broken markup that loses a required field (bad JSON, unclosed Microdata)', async () => {
    assert.deepEqual(await fixture('broken-markup.eml'), []);
    assert.deepEqual(await cardsOf(html(ld('{"@context":"https://schema.org","@type":"Order","orderNumber":"1","merchant":{"@type":"Organization","name":"A"},'))), []);
  });

  it('still reads a good block when another block in the message is garbage', async () => {
    const cards = await cardsOf(html(`${ld('{ not json')}${ld(ORDER)}${ld('[[[[')}`));
    assert.equal(cards.length, 1);
  });

  it('shows nothing for a message without markup, without HTML, or that is not mail', async () => {
    assert.deepEqual(await cardsOf(html('<p>Hello</p>')), []);
    assert.deepEqual(await cardsOf('From: a@b.example\r\nSubject: x\r\n\r\njust text'), []);
    assert.deepEqual(await cardsOf(''), []);
    assert.deepEqual(await cardsOf('\u0000\u0001garbage'), []);
  });
});

describe('hostile values', () => {
  it('never lets a script address become a link, an image or an id, and cleans every text', async () => {
    const card = only(
      await cardsOf(
        html(
          ld({
            ...ORDER,
            merchant: { '@type': 'Organization', name: 'Acme\u202e Store\u0000\u200b <b>bold</b>' },
            orderNumber: 'A\u0007B\nC',
            url: 'javascript:alert(document.cookie)',
            potentialAction: { '@type': 'ViewAction', url: 'data:text/html,<b>x</b>' },
            acceptedOffer: { '@type': 'Offer', itemOffered: { '@type': 'Product', name: '\u2066Evil\u2069', image: 'javascript:alert(1)', url: 'javascript:1' }, price: '1', priceCurrency: 'USD' },
          }),
        ),
      ),
    );
    assert.equal(card.title, 'Acme Store <b>bold</b>');
    assert.equal(card.ids['orderNumber'], 'AB C');
    assert.deepEqual(card.actions, []);
    assert.equal(card.image, null);
    const text = JSON.stringify(card);
    // eslint-disable-next-line no-control-regex -- control characters are exactly what must be absent
    assert.doesNotMatch(text, /javascript:|data:text|[\u0000-\u0008\u202a-\u202e\u2066-\u2069\u200b]/);
  });

  it('caps a one-megabyte merchant name and a very long list of items, quickly', async () => {
    const started = performance.now();
    const many = Array.from({ length: 400 }, (_unused, index) => ({ '@type': 'Offer', itemOffered: { '@type': 'Product', name: `Item ${index}` }, price: '1', priceCurrency: 'USD' }));
    const card = only(await cardsOf(html(ld({ ...ORDER, merchant: { '@type': 'Organization', name: 'M'.repeat(300_000) }, acceptedOffer: many }))));
    assert.ok(card.title.length <= 120);
    assert.equal((data(card)['items'] as unknown[]).length, 10);
    assert.equal(data(card)['moreItems'], 50);
    assert.ok(performance.now() - started < 2000);
  });

  it('does not choke on deep nesting, entity floods or thousands of blocks', async () => {
    let nested = '"x"';
    for (let depth = 0; depth < 2000; depth += 1) nested = `{"@type":"Thing","a":${nested}}`;
    assert.deepEqual(await cardsOf(html(ld(`{"@context":"https://schema.org","@type":"Order","a":${nested}}`))), []);
    assert.deepEqual(await cardsOf(html(`<div itemscope itemtype="https://schema.org/Order"><span itemprop="orderNumber">${'&amp;'.repeat(300_000)}</span></div>`)), []);
    assert.equal((await cardsOf(html(ld(ORDER).repeat(3000)))).length, 1, 'the same block repeated is one card');
  });

  it('shows at most eight cards however many distinct ones the message holds', async () => {
    const orders = Array.from({ length: 30 }, (_unused, index) => ({ ...ORDER, orderNumber: `N-${index}` }));
    assert.equal((await cardsOf(html(ld(orders)))).length, MAX_CARDS);
  });

  it('ignores an event whose text carries script and keeps it as plain text', async () => {
    const eml = `From: a@b.example\r\nContent-Type: text/calendar; method=REQUEST\r\n\r\nBEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\nDTSTART:20270301T090000Z\r\nSUMMARY:<img src=x onerror=alert(1)>\r\nLOCATION:javascript:alert(1)\r\nURL:javascript:alert(2)\r\nDESCRIPTION:Join https://meet.google.com/abc-defg-hij or javascript:alert(3)\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
    const card = only(await cardsOf(eml));
    assert.equal(card.title, '<img src=x onerror=alert(1)>');
    assert.equal(card.fields.some((field) => field.kind === 'link'), false);
    assert.deepEqual(card.actions.filter((action) => action.url !== null).map((action) => action.url), ['https://meet.google.com/abc-defg-hij']);
  });
});

describe('calendar cards from real-shaped messages', () => {
  it('REQUEST: time in the sender zone, location, attendees with their answers, a Meet link, RSVP answers and one card although the event is in two parts', async () => {
    const card = only(await fixture('invite-request.eml'));
    assert.equal(card.type, 'calendar');
    assert.equal(card.title, 'Design review');
    assert.equal(card.subtitle, 'Invitation');
    assert.equal(card.status, 'confirmed');
    assert.equal(card.source, 'ical');
    assert.deepEqual(card.dates, { start: '2026-11-17T15:00:00+01:00', end: '2026-11-17T16:00:00+01:00' });
    assert.equal(card.timeZone, 'Europe/Berlin');
    assert.equal(card.allDay, false);
    const info = data(card);
    assert.equal(info['method'], 'REQUEST');
    assert.equal(info['location'], 'Studio B, Kastanienallee 12, Berlin');
    assert.deepEqual(info['organizer'], { name: 'Sophie Moore', email: 'sophie@copperfield.example' });
    assert.equal(info['attendeeCount'], 4);
    const attendees = info['attendees'] as { name: string; status: string; self: boolean }[];
    assert.deepEqual(attendees.map((person) => [person.name, person.status, person.self]), [['Sophie Moore', 'accepted', false], ['Demo User', 'needs-action', true], ['Noah Williams', 'tentative', false], ['Maya Chen', 'declined', false]]);
    assert.deepEqual(info['join'], { url: 'https://meet.google.com/abc-defg-hij', provider: 'meet', host: 'meet.google.com' });
    assert.equal(info['description'], 'Walk through the new homepage concepts.\nJoin on Meet: https://meet.google.com/abc-defg-hij\nAgenda: https://docs.copperfield.example/d/agenda');
    assert.deepEqual(card.actions.map((action) => [action.label, action.type, action.response ?? null, action.url]), [['Join meeting', 'join', null, 'https://meet.google.com/abc-defg-hij'], ['Yes', 'rsvp', 'accept', null], ['No', 'rsvp', 'decline', null], ['Maybe', 'rsvp', 'tentative', null]]);
    assert.equal(card.actions[0]?.sameDomain, false);
    assert.deepEqual(card.ids, { uid: 'design-review-7731@copperfield.example' });
  });

  it('CANCEL: cancelled, no RSVP answers', async () => {
    const card = only(await fixture('invite-cancel.eml'));
    assert.equal(card.status, 'cancelled');
    assert.equal(card.subtitle, 'Cancelled event');
    assert.equal(card.actions.some((action) => action.type === 'rsvp'), false);
  });

  it('REQUEST with a higher SEQUENCE is an update; recurrence and a Zoom link in the description are read', async () => {
    const card = only(await fixture('invite-update.eml'));
    assert.equal(card.status, 'updated');
    assert.equal(card.subtitle, 'Updated invitation');
    assert.equal(data(card)['sequence'], 2);
    assert.deepEqual(data(card)['recurrence'], { freq: 'WEEKLY', interval: 2, byDay: ['TU', 'TH'], byMonthDay: [], byMonth: [], count: 8, until: null, complex: false });
    assert.equal(data(card)['recurring'], true);
    assert.equal((data(card)['join'] as { provider: string }).provider, 'zoom');
  });

  it('REPLY: no state of its own and no RSVP answers', async () => {
    const card = only(await fixture('invite-reply.eml'));
    assert.equal(card.status, null);
    assert.equal(card.subtitle, 'Reply');
    assert.equal(data(card)['method'], 'REPLY');
    assert.equal(card.actions.some((action) => action.type === 'rsvp'), false);
  });

  it('PUBLISH: whole days have an inclusive last day, UTC times keep Z, DURATION gives the end, and a daily rule has an end date', async () => {
    const [offsite, standup] = await fixture('invite-allday-utc.eml');
    assert.deepEqual(offsite?.dates, { start: '2027-03-16', end: '2027-03-18' });
    assert.equal(offsite?.allDay, true);
    assert.equal(offsite?.timeZone, null);
    assert.equal(offsite?.subtitle, 'Event');
    assert.deepEqual(standup?.dates, { start: '2027-03-17T08:30:00Z', end: '2027-03-17T08:45:00Z' });
    assert.equal(standup?.timeZone, 'UTC');
    assert.equal((data(standup)['recurrence'] as { until: string }).until, '2027-03-31T00:00:00Z');
    assert.deepEqual(offsite?.actions, []);
  });

  it('a single-day whole-day event has no end', async () => {
    const eml = 'From: a@b.example\r\nContent-Type: text/calendar\r\n\r\nBEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:d\r\nDTSTART;VALUE=DATE:20270301\r\nDTEND;VALUE=DATE:20270302\r\nSUMMARY:Holiday\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
    assert.deepEqual(only(await cardsOf(eml)).dates, { start: '2027-03-01' });
  });

  it('Outlook: base64 text/calendar, a Windows time zone name from the VTIMEZONE, encoded headers and a Teams link', async () => {
    const card = only(await fixture('invite-outlook-base64.eml'));
    assert.equal(card.title, 'Prüfung Q3 Budget');
    assert.deepEqual(card.dates, { start: '2027-07-20T10:00:00+02:00', end: '2027-07-20T11:30:00+02:00' });
    assert.equal((data(card)['join'] as { provider: string }).provider, 'teams');
    assert.equal(card.sender.domain, 'contoso.example');
  });

  it('keeps a past event as an event (the browser decides it is past)', async () => {
    const card = only(await fixture('invite-past.eml'));
    assert.equal(card.dates['start'], '2025-03-10T09:00:00Z');
    assert.equal(card.status, 'confirmed');
  });

  it('recognizes the sender address of the signed-in user without regard to case', async () => {
    const card = only(await buildCards(loadFixture('invite-request.eml', NOW), { selfEmail: 'DEMO@Example.Test', proxyImage: proxy, now: NOW }));
    assert.equal((data(card)['attendees'] as { self: boolean }[]).filter((person) => person.self).length, 1);
  });

  it('shows at most 50 attendees and says how many there are', async () => {
    const people = Array.from({ length: 80 }, (_unused, index) => `ATTENDEE;CN=P${index}:mailto:p${index}@example.test\r\n`).join('');
    const eml = `From: a@b.example\r\nContent-Type: text/calendar\r\n\r\nBEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:many\r\nDTSTART:20270301T090000Z\r\n${people}END:VEVENT\r\nEND:VCALENDAR\r\n`;
    const card = only(await cardsOf(eml));
    assert.equal((data(card)['attendees'] as unknown[]).length, 50);
    assert.equal(data(card)['attendeeCount'], 80);
  });

  it('finds the invitation only in the places RFC 6047 puts it, not in a plain attachment named like text', async () => {
    const eml = `From: a@b.example\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nBEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\nDTSTART:20270301T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n--b--\r\n`;
    assert.deepEqual(await cardsOf(eml), []);
  });
});

describe('the registry and de-duplication', () => {
  it('registers every type once, under the name its normalizer carries', async () => {
    const types = (await loadNormalizers()).map((normalizer) => normalizer.type);
    assert.deepEqual(types, [...new Set(types)]);
    assert.deepEqual([...types].sort(), ['calendar', 'order', 'parcel']);
  });

  it('a normalizer that throws on hostile input drops that card only', async () => {
    const boom = defineNormalizer({
      type: 'boom',
      accepts: (entity: Entity): entity is Entity & { kind: 'schema' } => entity.kind === 'schema' && entity.types.includes('Boom'),
      normalize() {
        throw new Error('bad');
      },
    });
    const cards = await cardsOf(html(`${ld({ '@context': 'https://schema.org', '@type': 'Boom' })}${ld(ORDER)}`), [boom, ...(await loadNormalizers())]);
    assert.deepEqual(cards.map((card) => card.type), ['order']);
  });

  it('a new type is one normalizer handed to the pipeline: no other code changes', async () => {
    const hello = defineNormalizer({
      type: 'hello',
      accepts: (entity: Entity): entity is Entity & { kind: 'schema' } => entity.kind === 'schema' && entity.types.includes('Hello'),
      normalize: (entity, context) => ({
        id: 'hello:1', type: 'hello', title: 'Hello', subtitle: context.senderDomain, status: null, dates: {}, timeZone: null, allDay: false, fields: [], image: null, actions: [],
        source: entity.source, sources: [entity.source], confidence: { hasAllRequired: true, duplicates: 0 }, ids: {}, sender: { domain: context.senderDomain, matchesLinks: true }, data: {},
      }),
    });
    const cards = await cardsOf(html(ld({ '@context': 'https://schema.org', '@type': 'Hello' })), [hello]);
    assert.deepEqual(cards.map((card) => [card.type, card.subtitle]), [['hello', 'northwind.example']]);
  });
});

describe('parcel cards (the proof that a type is one normalizer, one renderer and one registry line)', () => {
  const PARCEL = {
    '@context': 'http://schema.org',
    '@type': 'ParcelDelivery',
    deliveryAddress: { '@type': 'PostalAddress', streetAddress: 'Kastanienallee 12', addressLocality: 'Berlin', postalCode: '10435', addressCountry: 'DE' },
    expectedArrivalUntil: '2026-11-18T18:00:00+01:00',
    carrier: { '@type': 'Organization', name: 'ParcelPoint' },
    itemShipped: { '@type': 'Product', name: 'Backpack' },
    partOfOrder: { '@type': 'Order', orderNumber: 'N-1', merchant: { '@type': 'Organization', name: 'Northwind' } },
    trackingUrl: 'https://track.parcelpoint.example/1',
  };

  it('from a real-shaped message: carrier, item, expected arrival, address, order and the Track package action', async () => {
    const card = only(await fixture('parcel-jsonld.eml'));
    assert.equal(card.type, 'parcel');
    assert.equal(card.title, 'Trailhead 28L backpack');
    assert.equal(card.subtitle, 'Shipped with ParcelPoint');
    assert.deepEqual(card.dates, { expected: '2026-11-18T18:00:00+01:00' });
    assert.deepEqual(card.ids, { orderNumber: '114-2847561', trackingNumber: 'PP-77120934DE' });
    assert.deepEqual(card.actions, [{ label: 'Track package', kind: 'primary', type: 'track', url: 'https://track.parcelpoint.example/PP-77120934DE', host: 'track.parcelpoint.example', sameDomain: false }]);
    assert.equal(card.sender.matchesLinks, false);
    assert.equal(card.image, proxy('https://cdn.northwind.example/img/trailhead-28.jpg'));
    assert.deepEqual(card.fields.find((field) => field.label === 'Delivering to')?.value, 'Kastanienallee 12, Berlin, 10435, DE');
  });

  it('needs the carrier, the item, the order, an expected arrival and a street and locality', async () => {
    const without = (change: (parcel: Record<string, unknown>) => void): object => {
      const copy = JSON.parse(JSON.stringify(PARCEL)) as Record<string, unknown>;
      change(copy);
      return copy;
    };
    assert.equal((await cardsOf(html(ld(PARCEL)))).length, 1);
    const broken = [
      without((parcel) => { delete parcel['carrier']; }),
      without((parcel) => { delete parcel['itemShipped']; }),
      without((parcel) => { delete parcel['partOfOrder']; }),
      without((parcel) => { delete parcel['expectedArrivalUntil']; }),
      without((parcel) => { parcel['expectedArrivalUntil'] = 'soon'; }),
      without((parcel) => { delete parcel['deliveryAddress']; }),
      without((parcel) => { parcel['deliveryAddress'] = { '@type': 'PostalAddress', streetAddress: 'Only street' }; }),
    ];
    for (const parcel of broken) assert.deepEqual(await cardsOf(html(ld(parcel))), []);
  });

  it('takes the tracking address from a TrackAction when there is no trackingUrl, and refuses unsafe ones', async () => {
    const withAction = { ...PARCEL, trackingUrl: undefined, potentialAction: { '@type': 'TrackAction', target: 'https://track.parcelpoint.example/2' } };
    assert.equal(only(await cardsOf(html(ld(withAction)))).actions[0]?.url, 'https://track.parcelpoint.example/2');
    assert.deepEqual(only(await cardsOf(html(ld({ ...PARCEL, trackingUrl: 'javascript:alert(1)' })))).actions, []);
  });
});
