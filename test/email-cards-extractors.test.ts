import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readPage } from '../server/email-cards/extractors/html.ts';
import { extractCalendars } from '../server/email-cards/extractors/ical.ts';
import { extractJsonLd } from '../server/email-cards/extractors/jsonld.ts';
import { extractMicrodata } from '../server/email-cards/extractors/microdata.ts';
import type { SchemaThing, SchemaValue } from '../server/email-cards/model.ts';

const jsonld = (...blocks: string[]): SchemaThing[] => extractJsonLd(blocks);
const microdata = (html: string): SchemaThing[] => extractMicrodata(readPage(html));
const first = (thing: SchemaThing | undefined, name: string): SchemaValue | undefined => thing?.props.get(name)?.[0];
const names = (things: readonly SchemaThing[]): string[] => things.flatMap((thing) => thing.types);
const text = (value: SchemaValue | undefined): string => (typeof value === 'string' ? value : '');

describe('JSON-LD', () => {
  it('reads a typed object with the http or https schema.org context', () => {
    for (const context of ['http://schema.org', 'https://schema.org', 'https://schema.org/', 'http://www.schema.org', ['https://schema.org', { '@language': 'en' }], { '@vocab': 'https://schema.org/' }]) {
      const things = jsonld(JSON.stringify({ '@context': context, '@type': 'Order', orderNumber: 'A1' }));
      assert.deepEqual(names(things), ['Order'], JSON.stringify(context));
      assert.equal(first(things[0], 'orderNumber'), 'A1');
    }
  });

  it('ignores blocks that are not schema.org or have no @type', () => {
    assert.deepEqual(jsonld('{"@type":"Order"}'), []);
    assert.deepEqual(jsonld('{"@context":"https://example.com/ns","@type":"Order"}'), []);
    assert.deepEqual(jsonld('{"@context":"https://schema.org","name":"x"}'), []);
  });

  it('reads @graph, top-level arrays, several blocks and @type arrays or full URLs', () => {
    const graph = jsonld('{"@context":"https://schema.org","@graph":[{"@type":"Order","orderNumber":"1"},{"@type":["Thing","http://schema.org/ParcelDelivery"],"trackingNumber":"T"}]}');
    assert.deepEqual(names(graph), ['Order', 'Thing', 'ParcelDelivery']);
    const array = jsonld('[{"@context":"https://schema.org","@type":"Order"},{"@context":"https://schema.org","@type":"Event"}]');
    assert.deepEqual(names(array), ['Order', 'Event']);
    const several = jsonld('{"@context":"https://schema.org","@type":"Order"}', 'nope', '{"@context":"https://schema.org","@type":"Event"}');
    assert.deepEqual(names(several), ['Order', 'Event']);
    assert.deepEqual(names(jsonld('{"@context":"https://schema.org","@type":"schema:Order"}')), ['Order']);
  });

  it('flattens arrays of values, reads nested objects and @value objects, and keeps numbers and booleans', () => {
    const [order] = jsonld('{"@context":"https://schema.org","@type":"Order","acceptedOffer":[{"@type":"Offer","price":9.5},{"@type":"Offer","price":{"@value":"7"}}],"isGift":false,"merchant":{"@type":"Organization","name":"Acme"}}');
    assert.equal(order?.props.get('acceptedOffer')?.length, 2);
    const offers = order?.props.get('acceptedOffer') as SchemaThing[];
    assert.equal(first(offers[0], 'price'), 9.5);
    assert.equal(first(offers[1], 'price'), '7');
    assert.equal(first(order, 'isGift'), false);
    assert.equal(first(first(order, 'merchant') as SchemaThing, 'name'), 'Acme');
  });

  it('follows @id references inside the block and survives reference cycles', () => {
    const [order, shop] = jsonld('{"@context":"https://schema.org","@graph":[{"@type":"Order","merchant":{"@id":"#shop"}},{"@id":"#shop","@type":"Organization","name":"Acme","parentOrganization":{"@id":"#shop"}}]}');
    assert.equal(first(first(order, 'merchant') as SchemaThing, 'name'), 'Acme');
    assert.ok(shop);
  });

  it('skips malformed JSON, wrappers around valid JSON are tolerated, and huge blocks are ignored', () => {
    assert.deepEqual(jsonld('{ not json', '', '[', '{"@context":"https://schema.org","@type":"Order",}'), []);
    assert.deepEqual(names(jsonld('<!--\n{"@context":"https://schema.org","@type":"Order"}\n-->')), ['Order']);
    assert.deepEqual(names(jsonld('//<![CDATA[\n{"@context":"https://schema.org","@type":"Order"}\n//]]>')), ['Order']);
    const huge = `{"@context":"https://schema.org","@type":"Order","name":"${'x'.repeat(600 * 1024)}"}`;
    assert.deepEqual(jsonld(huge), []);
  });

  it('survives deep nesting, huge strings and node floods without throwing', () => {
    assert.deepEqual(jsonld(`${'['.repeat(200_000)}${']'.repeat(200_000)}`), []);
    let nested = '"leaf"';
    for (let depth = 0; depth < 500; depth += 1) nested = `{"@type":"Thing","child":${nested}}`;
    const deep = jsonld(`{"@context":"https://schema.org","@type":"Order","child":${nested}}`);
    assert.equal(deep.length, 1);
    const long = jsonld(`{"@context":"https://schema.org","@type":"Order","name":"${'y'.repeat(100_000)}"}`);
    assert.ok(text(first(long[0], 'name')).length <= 4096);
    const flood = jsonld(`{"@context":"https://schema.org","@type":"Order","acceptedOffer":[${Array.from({ length: 5000 }, () => '{"@type":"Offer"}').join(',')}]}`);
    assert.ok((flood[0]?.props.get('acceptedOffer')?.length ?? 0) <= 60);
  });

  it('does not let a block name the same object twice to grow without limit (shared references)', () => {
    const things = jsonld('{"@context":"https://schema.org","@graph":[{"@id":"#a","@type":"Thing","x":{"@id":"#b"},"y":{"@id":"#b"}},{"@id":"#b","@type":"Thing","x":{"@id":"#a"},"y":{"@id":"#a"}}]}');
    assert.equal(things.length, 2);
  });
});

describe('Microdata', () => {
  it('reads an item with meta, link and time values the way the specification says', () => {
    const [order] = microdata(`<div itemscope itemtype="http://schema.org/Order">
      <meta itemprop="orderNumber" content="123"/>
      <link itemprop="orderStatus" href="http://schema.org/OrderProcessing"/>
      <time itemprop="orderDate" datetime="2026-11-13T10:00:00Z">Friday</time>
      <time itemprop="other">Saturday</time>
      <a itemprop="url" href="https://shop.example/o/1">Order</a>
      <img itemprop="image" src="https://shop.example/i.png" alt="">
      <data itemprop="sku" value="SKU-1">sku one</data>
      <span itemprop="note">Plain <b>text</b> here</span>
    </div>`);
    assert.deepEqual(order?.types, ['Order']);
    assert.equal(first(order, 'orderNumber'), '123');
    assert.equal(first(order, 'orderStatus'), 'http://schema.org/OrderProcessing');
    assert.equal(first(order, 'orderDate'), '2026-11-13T10:00:00Z');
    assert.equal(first(order, 'other'), 'Saturday');
    assert.equal(first(order, 'url'), 'https://shop.example/o/1');
    assert.equal(first(order, 'image'), 'https://shop.example/i.png');
    assert.equal(first(order, 'sku'), 'SKU-1');
    assert.equal(first(order, 'note'), 'Plain text here');
  });

  it('nests items, keeps nested properties out of the outer item, and reads itemid and several itemtypes', () => {
    const [order] = microdata(`<div itemscope itemtype="https://schema.org/Order https://example.com/Other http://schema.org/Thing" itemid="urn:order:1">
      <div itemprop="seller" itemscope itemtype="https://schema.org/Organization"><meta itemprop="name" content="Acme"/></div>
      <meta itemprop="orderNumber" content="9"/>
    </div>`);
    assert.deepEqual(order?.types, ['Order', 'Thing']);
    assert.equal(order?.id, 'urn:order:1');
    const seller = first(order, 'seller') as SchemaThing;
    assert.equal(first(seller, 'name'), 'Acme');
    assert.equal(order?.props.has('name'), false);
  });

  it('collects a property that names several properties, and ignores vocabulary URLs as property names', () => {
    const [thing] = microdata('<div itemscope itemtype="https://schema.org/Order"><span itemprop="name alternateName">X</span><span itemprop="http://evil.example/p">Y</span></div>');
    assert.equal(first(thing, 'name'), 'X');
    assert.equal(first(thing, 'alternateName'), 'X');
    assert.equal(thing?.props.size, 2);
  });

  it('follows itemref to elements elsewhere in the page', () => {
    const [order] = microdata(`<div itemscope itemtype="https://schema.org/Order" itemref="num extra"></div>
      <p id="num"><span itemprop="orderNumber">77</span></p>
      <div id="extra" itemprop="priceCurrency">EUR</div>`);
    assert.equal(first(order, 'orderNumber'), '77');
    assert.equal(first(order, 'priceCurrency'), 'EUR');
  });

  it('survives an itemref cycle', () => {
    const things = microdata('<div itemscope itemtype="https://schema.org/Order" id="a" itemref="b"><span itemprop="name">a</span></div><div itemscope itemprop="x" itemtype="https://schema.org/Thing" id="b" itemref="a"></div>');
    assert.equal(things.length, 1);
  });

  it('resolves relative addresses against the document base', () => {
    const [order] = microdata('<base href="https://shop.example/mail/"><div itemscope itemtype="https://schema.org/Order"><link itemprop="url" href="/o/5"><a itemprop="orderStatus" href="status">s</a></div>');
    assert.equal(first(order, 'url'), 'https://shop.example/o/5');
    assert.equal(first(order, 'orderStatus'), 'https://shop.example/mail/status');
  });

  it('ignores items without a schema.org type and items that are only the value of a property', () => {
    assert.deepEqual(microdata('<div itemscope><span itemprop="name">x</span></div>'), []);
    assert.deepEqual(microdata('<div itemscope itemtype="https://example.com/Order"></div>'), []);
    const things = microdata('<div itemscope itemtype="https://schema.org/Order"><div itemprop="seller" itemscope itemtype="https://schema.org/Organization"></div></div>');
    assert.deepEqual(names(things), ['Order']);
  });

  it('reads sloppy markup the way a browser does: unclosed tags, stray end tags, bad nesting', () => {
    const [order] = microdata('<div itemscope itemtype="https://schema.org/Order"><span itemprop="orderNumber">42<p>unclosed</b></i><div itemprop="priceCurrency">EUR');
    assert.ok(text(first(order, 'orderNumber')).startsWith('42'));
    assert.ok(first(order, 'priceCurrency'));
  });

  it('does not read microdata inside a template or a script, and does not run anything', () => {
    assert.deepEqual(microdata('<template><div itemscope itemtype="https://schema.org/Order"></div></template><script>var x = \'<div itemscope itemtype="https://schema.org/Order"></div>\'</script>'), []);
  });

  it('survives a document nested a hundred thousand deep and a flood of items', () => {
    assert.ok(Array.isArray(microdata(`${'<div>'.repeat(100_000)}<div itemscope itemtype="https://schema.org/Order"></div>`)));
    const flood = microdata(Array.from({ length: 5000 }, () => '<div itemscope itemtype="https://schema.org/Order"></div>').join(''));
    assert.ok(flood.length <= 64);
  });

  it('cuts a huge text value and does not expand entities beyond it', () => {
    const [order] = microdata(`<div itemscope itemtype="https://schema.org/Order"><span itemprop="name">${'&lt;'.repeat(500_000)}</span></div>`);
    assert.ok(text(first(order, 'name')).length <= 4096);
  });
});

describe('the HTML page reader', () => {
  it('collects JSON-LD scripts in order, whatever the type parameters, and the first absolute base', () => {
    const page = readPage('<head><base href="not a url"><base href="https://a.example/"></head><body><script type="application/ld+json">A</script><script type=" Application/LD+JSON ; charset=utf-8">B</script><script type="text/javascript">C</script></body>');
    assert.deepEqual(page.jsonLd, ['A', 'B']);
    assert.equal(page.base, 'https://a.example/');
  });
});

const BERLIN = (extra: string): string =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:u1@example\r\nSEQUENCE:1\r\nDTSTART;TZID=Europe/Berlin:20270720T150000\r\nDTEND;TZID=Europe/Berlin:20270720T160000\r\nSUMMARY:Review\r\n${extra}END:VEVENT\r\nEND:VCALENDAR\r\n`;
const events = (text: string, method: string | null = null) => extractCalendars([{ text, method }]);

describe('iCalendar', () => {
  it('resolves a TZID given as an IANA name, with the offset in force on that date', () => {
    const [summer] = events(BERLIN(''));
    assert.equal(summer?.start?.iso, '2027-07-20T15:00:00+02:00');
    assert.equal(summer?.start?.zone, 'Europe/Berlin');
    assert.equal(summer?.start?.ms, Date.UTC(2027, 6, 20, 13, 0));
    assert.equal(summer?.end?.iso, '2027-07-20T16:00:00+02:00');
    const [winter] = events(BERLIN('').replaceAll('20270720', '20271220'));
    assert.equal(winter?.start?.iso, '2027-12-20T15:00:00+01:00');
  });

  it('resolves a custom TZID through the VTIMEZONE in the same file', () => {
    const text = `BEGIN:VCALENDAR\r\nBEGIN:VTIMEZONE\r\nTZID:Custom Zone\r\nBEGIN:STANDARD\r\nDTSTART:16010101T000000\r\nTZOFFSETFROM:-0500\r\nTZOFFSETTO:-0500\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT\r\nUID:z\r\nDTSTART;TZID=Custom Zone:20270301T090000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
    const [event] = events(text);
    assert.equal(event?.start?.iso, '2027-03-01T09:00:00-05:00');
    assert.equal(event?.start?.zone, null);
  });

  it('reads UTC, floating and unknown-zone times, whole days and DURATION', () => {
    const base = (line: string): string => `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:t\r\n${line}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
    assert.equal(events(base('DTSTART:20270301T090000Z\r\nDURATION:PT45M'))[0]?.end?.iso, '2027-03-01T09:45:00Z');
    assert.equal(events(base('DTSTART:20270301T090000'))[0]?.start?.floating, true);
    assert.equal(events(base('DTSTART:20270301T090000'))[0]?.start?.iso, '2027-03-01T09:00:00');
    assert.equal(events(base('DTSTART;TZID=Nowhere/Land:20270301T090000'))[0]?.start?.floating, true);
    const day = events(base('DTSTART;VALUE=DATE:20270301\r\nDTEND;VALUE=DATE:20270303'))[0];
    assert.equal(day?.start?.allDay, true);
    assert.equal(day?.start?.iso, '2027-03-01');
    assert.equal(day?.end?.iso, '2027-03-03', 'the exclusive iCalendar end is kept here; the card makes it inclusive');
    assert.equal(events(base('DTSTART;TZID=Europe/Berlin:20270720T150000\r\nDURATION:PT1H'))[0]?.end?.iso, '2027-07-20T16:00:00+02:00');
  });

  it('refuses an event without UID or DTSTART, and years outside 1990 to 2100', () => {
    assert.deepEqual(events('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20270301T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'), []);
    assert.deepEqual(events('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\nSUMMARY:s\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'), []);
    assert.deepEqual(events('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\nDTSTART:19000101T000000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'), []);
    assert.deepEqual(events('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\nDTSTART:29990101T000000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'), []);
  });

  it('reads method, sequence, organizer, attendees with their answers, and takes the method from the part when the calendar has none', () => {
    const [event] = events(BERLIN('ORGANIZER;CN="Moore, Sophie":mailto:Sophie@Copperfield.example\r\nATTENDEE;CN=Demo;PARTSTAT=ACCEPTED;ROLE=CHAIR:mailto:demo@example.test\r\nATTENDEE:mailto:bare@example.test\r\nATTENDEE:urn:uuid:abc\r\n'));
    assert.equal(event?.method, 'REQUEST');
    assert.equal(event?.sequence, 1);
    assert.deepEqual(event?.organizer, { name: 'Moore, Sophie', email: 'sophie@copperfield.example' });
    assert.deepEqual(event?.attendees.map((person) => [person.email, person.partstat, person.role]), [['demo@example.test', 'accepted', 'chair'], ['bare@example.test', 'needs-action', '']]);
    const noMethod = BERLIN('').replace('METHOD:REQUEST\r\n', '');
    assert.equal(events(noMethod, 'cancel')[0]?.method, 'CANCEL');
    assert.equal(events(noMethod)[0]?.method, null);
  });

  it('reads recurrence rules and flags the ones the card does not word', () => {
    const rule = (line: string) => events(BERLIN(`${line}\r\n`))[0]?.recurrence;
    assert.deepEqual(rule('RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;COUNT=8'), { freq: 'WEEKLY', interval: 2, byDay: ['TU', 'TH'], byMonthDay: [], byMonth: [], count: 8, until: null, complex: false });
    assert.equal(rule('RRULE:FREQ=MONTHLY;BYDAY=-1FR')?.byDay[0], '-1FR');
    assert.equal(rule('RRULE:FREQ=DAILY;UNTIL=20271231T000000Z')?.until, '2027-12-31T00:00:00Z');
    assert.equal(rule('RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1')?.complex, true);
    assert.equal(rule('RRULE:FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=4')?.complex, false);
    assert.equal(rule('RRULE:FREQ=NEVER'), undefined);
    assert.equal(events(BERLIN(''))[0]?.recurrence, null);
  });

  it('keeps one copy of an event found in the text/calendar part and the .ics attachment, the one with the higher SEQUENCE', () => {
    const older = BERLIN('').replace('SEQUENCE:1', 'SEQUENCE:0');
    const found = extractCalendars([{ text: older, method: null }, { text: BERLIN(''), method: null }, { text: BERLIN(''), method: null }]);
    assert.equal(found.length, 1);
    assert.equal(found[0]?.sequence, 1);
  });

  it('collects conference properties', () => {
    const [event] = events(BERLIN('X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij\r\n'));
    assert.deepEqual(event?.conferenceUrls, ['https://meet.google.com/abc-defg-hij']);
  });

  it('survives garbage, binary, empty and enormous input', () => {
    for (const text of ['', 'garbage', '\u0000\u0001\u0002', 'BEGIN:VCALENDAR', 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR', `BEGIN:VCALENDAR\r\n${'X-A:b\r\n'.repeat(100_000)}END:VCALENDAR\r\n`]) {
      assert.deepEqual(events(text), [], text.slice(0, 20));
    }
    assert.deepEqual(events(`${BERLIN('')}${'x'.repeat(600 * 1024)}`), [], 'parts over 512 KB are skipped');
  });

  it('caps the number of events and of attendees it keeps', () => {
    const many = `BEGIN:VCALENDAR\r\n${Array.from({ length: 100 }, (_unused, index) => `BEGIN:VEVENT\r\nUID:e${index}\r\nDTSTART:20270301T090000Z\r\nEND:VEVENT\r\n`).join('')}END:VCALENDAR\r\n`;
    assert.ok(events(many).length <= 12);
    const people = Array.from({ length: 400 }, (_unused, index) => `ATTENDEE:mailto:p${index}@example.test\r\n`).join('');
    assert.equal(events(BERLIN(people))[0]?.attendees.length, 100);
  });
});
