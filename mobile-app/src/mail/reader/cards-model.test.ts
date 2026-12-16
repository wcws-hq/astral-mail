import { must } from '../test-support';
import { MAX_CARDS, hostOf, isTrustedHost, markupHint, normalizeCard, normalizeCards, safeUrl } from './cards-model';

const order = {
  id: 'order:A-1',
  type: 'order',
  title: 'Acme Store',
  subtitle: 'Order A-1',
  status: 'processing',
  dates: { ordered: '2026-11-10', junk: 'not a date' },
  source: 'jsonld',
  fields: [
    { label: 'Total', kind: 'money', value: '24.99', currency: 'usd' },
    { label: 'Items', kind: 'list', value: ['Pen', 'Ink'] },
    { label: 'Bad', kind: 'unknown', value: 'x' },
  ],
  actions: [
    { label: 'View order', kind: 'primary', type: 'link', url: 'https://shop.test/o/1', sameDomain: true },
    { label: 'Evil', kind: 'primary', type: 'link', url: 'javascript:alert(1)' },
    { label: 'Credentials', kind: 'primary', type: 'link', url: 'https://user:pw@shop.test/o/1' },
  ],
  image: '/api/cards/image?u=abc&s=def',
  sender: { domain: 'shop.test', matchesLinks: true },
  data: { items: [{ name: 'Pen' }], __proto__: { polluted: true }, constructor: 'x' },
};

describe('normalizeCard', () => {
  it('keeps what is well formed and drops the rest', () => {
    const card = must(normalizeCard(order));
    expect(card.status).toBe('processing');
    expect(card.dates).toEqual({ ordered: '2026-11-10' });
    expect(card.fields.map((field) => field.label)).toEqual(['Total', 'Items']);
    expect(card.fields[0]).toMatchObject({ currency: 'USD' });
    expect(card.actions.map((action) => action.label)).toEqual(['View order']);
    expect(card.actions[0]).toMatchObject({ host: 'shop.test', sameDomain: true });
    expect(card.image).toBe('/api/cards/image?u=abc&s=def');
    expect(card.sources).toEqual(['jsonld']);
    expect(Object.keys(card.data)).toEqual(['items']);
  });

  it('refuses an image that is not a path of the server image proxy', () => {
    expect(must(normalizeCard({ ...order, image: 'https://tracker.test/p.gif' })).image).toBeNull();
    expect(must(normalizeCard({ ...order, image: '/api/other?x=1' })).image).toBeNull();
  });

  it('refuses a card without an identity, a title or a source', () => {
    expect(normalizeCard({ ...order, id: '' })).toBeNull();
    expect(normalizeCard({ ...order, title: '   ' })).toBeNull();
    expect(normalizeCard({ ...order, type: 'Not A Type' })).toBeNull();
    expect(normalizeCard({ ...order, source: 'magic' })).toBeNull();
    expect(normalizeCard(null)).toBeNull();
    expect(normalizeCard('card')).toBeNull();
  });

  it('only accepts a status it knows', () => {
    expect(must(normalizeCard({ ...order, status: 'shipped-ish' })).status).toBeNull();
  });

  it('lets an answer action (RSVP) have no address', () => {
    const card = must(
      normalizeCard({
        ...order,
        actions: [
          { label: 'Yes', type: 'rsvp', url: null, response: 'accept' },
          { label: 'x', type: 'bad' },
        ],
      }),
    );
    expect(card.actions).toEqual([
      { label: 'Yes', kind: 'secondary', type: 'rsvp', url: null, host: null, sameDomain: false, response: 'accept' },
    ]);
  });
});

describe('normalizeCards', () => {
  it('reads the cards of an answer and caps their number', () => {
    expect(normalizeCards({ cards: [order, { nope: true }] })).toHaveLength(1);
    expect(
      normalizeCards({ cards: Array.from({ length: 20 }, (_, index) => ({ ...order, id: `o${index}` })) }),
    ).toHaveLength(MAX_CARDS);
  });

  it('means no cards for anything else', () => {
    expect(normalizeCards(null)).toEqual([]);
    expect(normalizeCards({})).toEqual([]);
    expect(normalizeCards({ cards: 'x' })).toEqual([]);
    expect(normalizeCards([order])).toEqual([]);
  });
});

describe('safeUrl', () => {
  it('accepts plain http and https addresses', () => {
    expect(safeUrl('https://example.com/a?b=c#d')).toBe('https://example.com/a?b=c#d');
    expect(safeUrl('http://example.com:8080/')).toBe('http://example.com:8080/');
    expect(hostOf('https://Shop.Test:8443/x')).toBe('shop.test');
  });

  it('refuses everything else', () => {
    for (const value of [
      'javascript:alert(1)',
      'mailto:a@b.test',
      'ftp://example.com',
      'https://user@example.com',
      'https://user:pw@example.com',
      'https://exa mple.com',
      'https://example.com/\u0000',
      'https:///path',
      '//example.com',
      'example.com',
      '',
      42,
      null,
    ])
      expect(safeUrl(value)).toBeNull();
    expect(safeUrl(`https://example.com/${'a'.repeat(2100)}`)).toBeNull();
  });
});

describe('isTrustedHost', () => {
  it('trusts meeting services and the sender own domain, with subdomains', () => {
    expect(isTrustedHost('us02web.zoom.us', 'shop.test')).toBe(true);
    expect(isTrustedHost('meet.google.com', '')).toBe(true);
    expect(isTrustedHost('track.shop.test', 'shop.test')).toBe(true);
    expect(isTrustedHost('shop.test', 'shop.test')).toBe(true);
  });

  it('does not trust a look-alike', () => {
    expect(isTrustedHost('evilshop.test', 'shop.test')).toBe(false);
    expect(isTrustedHost('zoom.us.evil.test', '')).toBe(false);
    expect(isTrustedHost('', 'shop.test')).toBe(false);
  });
});

describe('markupHint', () => {
  it('spots structured data in an HTML body', () => {
    expect(markupHint([{ kind: 'html', html: '<script type="application/ld+json">{}</script>' }])).toBe(true);
    expect(markupHint([{ kind: 'html', html: '<div itemtype="https://schema.org/Order"></div>' }])).toBe(true);
    expect(markupHint([{ kind: 'text', html: 'ld+json' }])).toBe(false);
    expect(markupHint([{ kind: 'html', html: '<p>Hello</p>' }])).toBe(false);
  });
});
