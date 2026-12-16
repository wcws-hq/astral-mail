import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import { describeChanges } from '../../web/js/views/mail/cards/changes.js';
import { cardSpan, overlapping } from '../../web/js/views/mail/cards/conflicts.js';
import { currentAnswer, fallbackCard, matchInvitations, normalizeAnswer } from '../../web/js/views/mail/cards/invitations.js';
import { MAX_CARDS, normalizeCard, normalizeCards } from '../../web/js/views/mail/cards/model.js';
import { ACCENTS, loadRenderer } from '../../web/js/views/mail/cards/registry.js';
import { STATUS_LABELS, cardState, isPast } from '../../web/js/views/mail/cards/states.js';
import { markupHint } from '../../web/js/views/mail/cards/container.js';
import { iconSvg } from '../../web/js/core/icons.js';

/** A card as the server sends it. */
function orderCard(extra = {}) {
  return {
    id: 'order:acme:114-2847561',
    type: 'order',
    title: 'Acme Store',
    subtitle: 'Order 114-2847561',
    status: 'processing',
    dates: { ordered: '2026-11-14' },
    timeZone: null,
    allDay: false,
    fields: [{ label: 'Total', kind: 'money', value: '24.99', currency: 'USD' }],
    image: '/api/cards/image?u=https%3A%2F%2Fcdn.example%2Fa.png&s=abc-DEF_123',
    actions: [{ label: 'View order', kind: 'primary', type: 'link', url: 'https://acme.example/orders/1', host: 'acme.example', sameDomain: true }],
    source: 'jsonld',
    sources: ['jsonld'],
    confidence: { hasAllRequired: true, duplicates: 0 },
    ids: { orderNumber: '114-2847561' },
    sender: { domain: 'acme.example', matchesLinks: true },
    data: { merchant: 'Acme Store', orderNumber: '114-2847561', total: { amount: '24.99', currency: 'USD' }, items: [{ name: 'Widget', quantity: 2, price: { amount: '12.00', currency: 'USD' } }], moreItems: 0 },
    ...extra,
  };
}

function eventCard(extra = {}) {
  return {
    id: 'calendar:abc',
    type: 'calendar',
    title: 'Planning',
    subtitle: 'Invitation',
    status: 'confirmed',
    dates: { start: '2026-11-20T15:00:00+01:00', end: '2026-11-20T16:00:00+01:00' },
    timeZone: 'Europe/Berlin',
    allDay: false,
    fields: [],
    image: null,
    actions: [],
    source: 'ical',
    sources: ['ical'],
    confidence: { hasAllRequired: true, duplicates: 0 },
    ids: { uid: 'abc' },
    sender: { domain: 'example.com', matchesLinks: true },
    data: { method: 'REQUEST', uid: 'abc', sequence: 0, organizer: { name: 'Olga', email: 'olga@example.com' }, attendees: [{ name: 'Me', email: 'me@example.com', status: 'needs-action', role: '', self: true }], attendeeCount: 1, location: null, join: null, description: null, recurrence: null, recurring: false },
    ...extra,
  };
}

describe('card validation', () => {
  it('keeps a well formed card as it is', () => {
    const card = normalizeCard(orderCard());
    assert.equal(card.id, 'order:acme:114-2847561');
    assert.equal(card.type, 'order');
    assert.equal(card.title, 'Acme Store');
    assert.equal(card.status, 'processing');
    assert.equal(card.image, '/api/cards/image?u=https%3A%2F%2Fcdn.example%2Fa.png&s=abc-DEF_123');
    assert.equal(card.actions.length, 1);
    assert.equal(card.actions[0].url, 'https://acme.example/orders/1');
    assert.equal(card.actions[0].host, 'acme.example');
    assert.deepEqual(card.fields, [{ label: 'Total', kind: 'money', value: '24.99', currency: 'USD' }]);
    assert.equal(card.data.items[0].name, 'Widget');
  });

  it('keeps text as text: markup in a string is not removed, it is left for the escaping renderer', () => {
    const card = normalizeCard(orderCard({ title: '<img src=x onerror=alert(1)>', subtitle: '<script>x</script>' }));
    assert.equal(card.title, '<img src=x onerror=alert(1)>');
    assert.equal(card.subtitle, '<script>x</script>');
  });

  it('drops a card that is missing something it needs or has the wrong types', () => {
    for (const bad of [null, undefined, 'card', 5, [], {}, orderCard({ id: 5 }), orderCard({ id: '' }), orderCard({ title: 5 }), orderCard({ title: '   ' }), orderCard({ title: 'x'.repeat(301) }),
      orderCard({ type: 5 }), orderCard({ type: '../x' }), orderCard({ type: 'Order' }), orderCard({ type: 'a/b' }), orderCard({ type: '' }), orderCard({ source: 'rumour', sources: ['rumour'] })]) {
      assert.equal(normalizeCard(bad), null, JSON.stringify(bad)?.slice(0, 80));
    }
  });

  it('only accepts http(s) addresses in actions, and drops the action otherwise', () => {
    const card = normalizeCard(orderCard({
      actions: [
        { label: 'a', kind: 'primary', type: 'link', url: 'javascript:alert(1)', host: 'x', sameDomain: true },
        { label: 'b', kind: 'primary', type: 'link', url: 'data:text/html,x', host: 'x', sameDomain: true },
        { label: 'c', kind: 'primary', type: 'link', url: 'https://user:pw@evil.example/', host: 'x', sameDomain: true },
        { label: 'd', kind: 'primary', type: 'link', url: null, host: null, sameDomain: false },
        { label: 'e', kind: 'primary', type: 'weird', url: 'https://ok.example/', host: 'ok.example', sameDomain: false },
        { label: '<b>f</b>', kind: 'nonsense', type: 'link', url: 'https://ok.example/path', host: 'lying.example', sameDomain: 'yes' },
        'text', null, 7,
      ],
    }));
    assert.deepEqual(card.actions.map((action) => action.label), ['<b>f</b>']);
    assert.equal(card.actions[0].kind, 'secondary');
    assert.equal(card.actions[0].host, 'ok.example', 'the host is read from the address, not taken from the server');
    assert.equal(card.actions[0].sameDomain, false, 'only true counts');
    const answer = normalizeCard(orderCard({ actions: [{ label: 'Yes', kind: 'primary', type: 'rsvp', url: null, host: null, sameDomain: true, response: 'accept' }] }));
    assert.equal(answer.actions[0].response, 'accept');
    assert.equal(answer.actions[0].url, null);
  });

  it('accepts a picture only from this server\'s image proxy', () => {
    for (const image of ['https://evil.example/a.png', 'http://evil.example/a.png', '//evil.example/a.png', '/api/cards/image', '/api/cards/image?', '/api/cards/imagex?u=1', '/api/other?u=1', 'javascript:alert(1)', 'data:image/png;base64,AAAA', '/api/cards/image?u=<script>', '/api/cards/image?u=a b', `/api/cards/image?u=${'a'.repeat(3000)}`, 5, {}, null]) {
      assert.equal(normalizeCard(orderCard({ image })).image, null, String(image).slice(0, 50));
    }
  });

  it('reduces odd values to safe ones', () => {
    const card = normalizeCard(orderCard({
      status: 'exploded',
      dates: { ordered: '2026-11-14', evil: 5, 'bad key!': '2026-11-14', soon: 'tomorrow', start: '<img>' },
      timeZone: 7,
      allDay: 'yes',
      ids: { orderNumber: 'x', big: 'y'.repeat(5000), nested: { a: 1 } },
      sender: 'me',
      evil: '<script>alert(1)</script>',
    }));
    assert.equal(card.status, null);
    assert.deepEqual(card.dates, { ordered: '2026-11-14' });
    assert.equal(card.timeZone, null);
    assert.equal(card.allDay, false);
    assert.deepEqual(card.ids, { orderNumber: 'x' });
    assert.deepEqual(card.sender, { domain: '', matchesLinks: false });
    assert.equal('evil' in card, false, 'unknown keys are not copied');
  });

  it('caps arrays, strings and depth, and drops keys that reach a prototype', () => {
    const many = Array.from({ length: 500 }, (_, index) => ({ label: `l${index}`, kind: 'text', value: 'v' }));
    const hostile = JSON.parse('{"__proto__":{"polluted":1},"constructor":{"x":1},"items":[],"deep":{"a":{"b":{"c":{"d":{"e":{"f":1}}}}}},"big":"' + 'z'.repeat(9000) + '"}');
    hostile.items = Array.from({ length: 500 }, (_, index) => index);
    const card = normalizeCard(orderCard({ fields: many, actions: Array.from({ length: 50 }, () => ({ label: 'x', kind: 'primary', type: 'link', url: 'https://a.example/', host: 'a.example', sameDomain: true })), data: hostile }));
    assert.equal(card.fields.length, 20);
    assert.equal(card.actions.length, 6);
    assert.equal(card.data.items.length, 60);
    assert.equal(card.data.big.length, 4000);
    assert.equal(Object.hasOwn(card.data, '__proto__'), false);
    assert.equal(Object.hasOwn(card.data, 'constructor'), false);
    assert.equal({}.polluted, undefined);
    assert.equal(card.data.deep.a.b.c.d, null, 'depth is limited');
  });

  it('checks every field of a field list', () => {
    const card = normalizeCard(orderCard({ fields: [{ label: 'ok', kind: 'list', value: ['a', 'b'] }, { label: 'bad kind', kind: 'html', value: 'x' }, { label: 5, kind: 'text', value: 'x' }, { label: 'n', kind: 'text', value: 5 }, { label: 'l', kind: 'list', value: ['a', 5] }, { label: 'cur', kind: 'money', value: '1', currency: '<b>' }] }));
    assert.deepEqual(card.fields, [{ label: 'ok', kind: 'list', value: ['a', 'b'] }, { label: 'cur', kind: 'money', value: '1' }]);
  });

  it('takes at most eight cards, and nothing from an answer that is not the promised shape', () => {
    const cards = Array.from({ length: 30 }, (_, index) => orderCard({ id: `order:${index}` }));
    assert.equal(normalizeCards({ cards }).length, MAX_CARDS);
    assert.equal(normalizeCards({ cards: [orderCard(), { nonsense: true }, null, orderCard({ id: 'two' })] }).length, 2);
    for (const answer of [null, undefined, [], 'cards', 5, {}, { cards: 'x' }, { cards: {} }, [orderCard()]]) assert.deepEqual(normalizeCards(answer), []);
  });
});

describe('matching SOGo invitations to calendar cards', () => {
  const invitation = (emails, actions = ['accept', 'decline']) => ({ path: '2/invite.ics', actions, fields: [], notes: [], participants: emails.map((email) => ({ name: '', email, status: 'needs-action' })), parseError: false });
  const card = (organizer, attendees, extra = {}) => eventCard({ data: { ...eventCard().data, organizer: { name: '', email: organizer }, attendees: attendees.map((email) => ({ name: '', email, status: 'needs-action', role: '', self: false })) }, ...extra });

  it('pairs by shared participants, whatever the order', () => {
    const cards = [card('a@x.test', ['me@x.test', 'b@x.test']), card('c@x.test', ['me@x.test', 'd@x.test'])];
    const invitations = [invitation(['c@x.test', 'D@x.test']), invitation(['a@x.test', 'b@x.test'])];
    const { forCard, unmatched } = matchInvitations(cards, invitations);
    assert.deepEqual(forCard, [1, 0]);
    assert.deepEqual(unmatched, []);
  });

  it('falls back to order when nobody is shared, and uses an invitation at most once', () => {
    const cards = [card('a@x.test', []), card('b@x.test', []), card('c@x.test', [])];
    const { forCard, unmatched } = matchInvitations(cards, [invitation(['p@x.test']), invitation(['q@x.test'])]);
    assert.deepEqual(forCard, [0, 1, null]);
    assert.deepEqual(unmatched, []);
  });

  it('reports invitations no card took, and ignores cards that did not come from a calendar part', () => {
    const cards = [orderCard(), eventCard({ source: 'jsonld', sources: ['jsonld'] }), card('a@x.test', [])];
    const { forCard, unmatched } = matchInvitations(cards, [invitation(['z@x.test']), invitation(['y@x.test'])]);
    assert.deepEqual(forCard, [null, null, 0]);
    assert.deepEqual(unmatched, [1]);
    assert.deepEqual(matchInvitations([], [invitation([])]), { forCard: [], unmatched: [0] });
    assert.deepEqual(matchInvitations(cards, []), { forCard: [null, null, null], unmatched: [] });
  });

  it('knows the answer the signed-in person gave, preferring SOGo\'s list', () => {
    const inv = invitation([]);
    inv.participants = [{ name: 'Me', email: 'Me@X.test', status: 'ACCEPTED' }];
    const mine = eventCard({ data: { ...eventCard().data, attendees: [{ name: 'Me', email: 'me@x.test', status: 'needs-action', role: '', self: true }] } });
    assert.equal(currentAnswer(mine, inv, 'me@x.test'), 'accepted');
    assert.equal(currentAnswer(mine, null, 'me@x.test'), 'needs-action');
    assert.equal(currentAnswer(mine, null, ''), 'needs-action');
    assert.equal(currentAnswer(eventCard({ data: { ...eventCard().data, attendees: [] } }), null, 'me@x.test'), null);
    assert.equal(normalizeAnswer('NEEDS_ACTION'), 'needs-action');
    assert.equal(normalizeAnswer('<b>'), null);
  });

  it('builds a card from the invitation alone', () => {
    const inv = {
      path: '2/invite.ics',
      actions: ['accept', 'decline', 'tentative', 'delegate'],
      fields: [{ label: 'Summary', value: 'Budget review' }, { label: 'Location', value: 'Room 4' }],
      notes: ['Olga invited you.'],
      participants: [{ name: 'Olga', email: 'olga@x.test', status: 'accepted' }, { name: 'Me', email: 'me@x.test', status: 'needs-action' }],
      parseError: false,
    };
    const made = fallbackCard(inv, 0, 'me@x.test');
    assert.equal(made.type, 'calendar');
    assert.equal(made.source, 'ical');
    assert.equal(made.title, 'Budget review');
    assert.deepEqual(made.fields, [{ label: 'Location', kind: 'text', value: 'Room 4' }]);
    assert.equal(made.data.attendees.find((person) => person.self).email, 'me@x.test');
    assert.equal(made.data.method, 'REQUEST');
    assert.equal(made.status, null);
    assert.equal(normalizeCard(made)?.title, 'Budget review', 'it passes the same validation as a server card');
    assert.equal(fallbackCard({ ...inv, fields: [] }, 1, '').title, 'Calendar invitation');
    const cancelled = fallbackCard({ ...inv, actions: ['deleteFromCalendar'] }, 0, '');
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.data.method, 'CANCEL');
    assert.equal(fallbackCard({ ...inv, actions: ['updateUserStatus'] }, 0, '').data.method, 'REPLY');
  });
});

describe('conflicts with the reader\'s calendar', () => {
  const wall = (text) => Date.UTC(...text.split(/[-T:]/).map((part, index) => Number(part) - (index === 1 ? 1 : 0))) / 60_000;
  const event = (id, start, end, extra = {}) => ({ id, title: `Event ${id}`, startWall: wall(start), endWall: wall(end), allDay: false, status: 'confirmed', opaque: true, ...extra });

  it('turns a card into wall minutes in the reader\'s zone', () => {
    assert.deepEqual(cardSpan(eventCard(), 'Europe/Berlin'), { start: wall('2026-11-20T15:00'), end: wall('2026-11-20T16:00') });
    assert.deepEqual(cardSpan(eventCard(), 'America/New_York'), { start: wall('2026-11-20T09:00'), end: wall('2026-11-20T10:00') });
    assert.deepEqual(cardSpan(eventCard({ dates: { start: '2026-11-20T15:00:00', end: '2026-11-20T16:30:00' } }), 'Asia/Tokyo'), { start: wall('2026-11-20T15:00'), end: wall('2026-11-20T16:30') });
    assert.deepEqual(cardSpan(eventCard({ dates: { start: '2026-11-20T15:00:00' } }), 'UTC'), { start: wall('2026-11-20T15:00'), end: wall('2026-11-20T15:00') + 1 });
    assert.deepEqual(cardSpan(eventCard({ dates: { start: '2026-11-20', end: '2026-11-22' }, allDay: true }), 'Asia/Tokyo'), { start: wall('2026-11-20T00:00'), end: wall('2026-11-23T00:00') });
    assert.deepEqual(cardSpan(eventCard({ dates: { start: '2026-11-20' }, allDay: true }), 'UTC'), { start: wall('2026-11-20T00:00'), end: wall('2026-11-21T00:00') });
    assert.equal(cardSpan(eventCard({ dates: {} }), 'UTC'), null);
  });

  it('keeps the events that overlap, and leaves out the rest', () => {
    const span = { start: wall('2026-11-20T15:00'), end: wall('2026-11-20T16:00') };
    const found = overlapping([
      event('inside', '2026-11-20T15:15', '2026-11-20T15:45'),
      event('straddles-start', '2026-11-20T14:30', '2026-11-20T15:30'),
      event('straddles-end', '2026-11-20T15:30', '2026-11-20T17:00'),
      event('covers', '2026-11-20T14:00', '2026-11-20T18:00'),
      event('touches-before', '2026-11-20T14:00', '2026-11-20T15:00'),
      event('touches-after', '2026-11-20T16:00', '2026-11-20T17:00'),
      event('other-day', '2026-11-21T15:00', '2026-11-21T16:00'),
      event('abc.ics', '2026-11-20T15:00', '2026-11-20T16:00'),
      event('cancelled', '2026-11-20T15:00', '2026-11-20T16:00', { status: 'cancelled' }),
      event('free', '2026-11-20T15:00', '2026-11-20T16:00', { opaque: false }),
    ], span, 'abc');
    assert.deepEqual(found.map((entry) => entry.title), ['Event covers', 'Event straddles-start', 'Event inside', 'Event straddles-end']);
    assert.deepEqual(found[2], { title: 'Event inside', start: wall('2026-11-20T15:15'), end: wall('2026-11-20T15:45'), allDay: false });
  });

  it('does not exclude anything by UID when the card has none, and caps the list', () => {
    const span = { start: 0, end: 100 };
    const events = Array.from({ length: 40 }, (_, index) => ({ id: `e${index}.ics`, title: 'x', startWall: index, endWall: index + 10, allDay: false, status: 'confirmed', opaque: true }));
    assert.equal(overlapping(events, span, '').length, 20);
    assert.equal(overlapping([{ ...events[0], id: '.ics' }], span, '').length, 1);
  });
});

describe('what an update changed', () => {
  const view = (extra = {}) => ({ summary: 'Planning', location: 'Room 1', startDate: '2026-11-20T15:00:00+01:00', endDate: '2026-11-20T16:00:00+01:00', isAllDay: 0, ...extra });
  const card = (data = {}, extra = {}) => eventCard({ data: { ...eventCard().data, location: 'Room 1', ...data }, ...extra });

  it('says nothing when nothing differs', () => {
    assert.deepEqual(describeChanges(card(), view(), 'Europe/Berlin'), []);
  });

  it('lists the time, the place and the title', () => {
    assert.deepEqual(describeChanges(card({}, { dates: { start: '2026-11-20T16:00:00+01:00', end: '2026-11-20T17:00:00+01:00' } }), view(), 'Europe/Berlin'), ['Time changed']);
    assert.deepEqual(describeChanges(card({ location: 'Room 2' }), view(), 'Europe/Berlin'), ['Location changed']);
    assert.deepEqual(describeChanges(card({ location: null }), view(), 'Europe/Berlin'), ['Location changed']);
    assert.deepEqual(describeChanges(card({}, { title: 'Budget' }), view(), 'Europe/Berlin'), ['Title changed']);
    assert.deepEqual(describeChanges(card({ location: 'Room 2' }, { title: 'Budget', dates: { start: '2026-11-21T15:00:00+01:00', end: '2026-11-21T16:00:00+01:00' } }), view(), 'Europe/Berlin'), ['Time changed', 'Location changed', 'Title changed']);
  });

  it('compares whole days as days', () => {
    const allDay = card({ location: 'Room 1' }, { dates: { start: '2026-11-20', end: '2026-11-21' }, allDay: true });
    assert.deepEqual(describeChanges(allDay, view({ startDate: '2026-11-20', endDate: '2026-11-21', isAllDay: 1 }), 'Europe/Berlin'), []);
    assert.deepEqual(describeChanges(allDay, view({ startDate: '2026-11-20', endDate: '2026-11-20', isAllDay: 1 }), 'Europe/Berlin'), ['Time changed']);
  });
});

describe('states every card can be in', () => {
  const options = { now: new Date('2026-11-18T12:00:00Z'), timeZone: 'Europe/Berlin' };

  it('is past once the end (else the start, else the due date) is behind now', () => {
    assert.equal(isPast(eventCard({ dates: { start: '2026-11-17T09:00:00Z', end: '2026-11-17T10:00:00Z' } }), options), true);
    assert.equal(isPast(eventCard({ dates: { start: '2026-11-18T09:00:00Z', end: '2026-11-18T14:00:00Z' } }), options), false, 'still running');
    assert.equal(isPast(eventCard({ dates: { start: '2026-11-17T09:00:00Z' } }), options), true);
    assert.equal(isPast(eventCard({ dates: { due: '2026-11-17T09:00:00Z' } }), options), true);
    assert.equal(isPast(eventCard({ dates: { start: '2026-11-25T09:00:00Z' } }), options), false);
    assert.equal(isPast(eventCard({ dates: { start: '2026-11-18T09:00:00' } }), options), true, 'a floating time is read on the reader\'s clock');
  });

  it('counts a whole day through its last day', () => {
    assert.equal(isPast(eventCard({ dates: { start: '2026-11-18' }, allDay: true }), options), false);
    assert.equal(isPast(eventCard({ dates: { start: '2026-11-16', end: '2026-11-18' }, allDay: true }), options), false);
    assert.equal(isPast(eventCard({ dates: { start: '2026-11-16', end: '2026-11-17' }, allDay: true }), options), true);
  });

  it('leaves cards without a time, and repeating events, alone', () => {
    assert.equal(isPast(orderCard(), options), false);
    const repeating = eventCard({ dates: { start: '2020-01-06T09:00:00Z', end: '2020-01-06T10:00:00Z' }, data: { ...eventCard().data, recurring: true, recurrence: { freq: 'WEEKLY' } } });
    assert.equal(isPast(repeating, options), false);
    const ended = eventCard({ dates: repeating.dates, data: { ...repeating.data, recurrence: { freq: 'WEEKLY', until: '2020-12-31' } } });
    assert.equal(isPast(ended, options), true);
  });

  it('has one badge per state, in words', () => {
    assert.deepEqual(cardState(eventCard({ status: 'updated' }), options).badges, [{ text: 'Updated', tone: 'neutral' }]);
    assert.deepEqual(cardState(eventCard({ status: 'cancelled', dates: { start: '2020-01-01T10:00:00Z' } }), options), { cancelled: true, past: false, badges: [{ text: 'Cancelled', tone: 'bad' }] });
    const past = cardState(eventCard({ status: 'confirmed', dates: { start: '2020-01-01T10:00:00Z' } }), options);
    assert.deepEqual(past.badges.map((badge) => badge.text), ['Past'], 'a calendar event that is merely confirmed has no badge');
    assert.deepEqual(cardState(orderCard({ status: 'confirmed', dates: { ordered: '2026-01-01' } }), options).badges.map((badge) => badge.text), ['Confirmed']);
    assert.equal(past.past, true);
    assert.deepEqual(cardState(eventCard({ status: null, dates: { start: '2030-01-01T10:00:00Z' } }), options).badges, []);
    for (const status of Object.keys(STATUS_LABELS)) assert.equal(cardState(orderCard({ status }), options).badges[0].text, STATUS_LABELS[status]);
    assert.equal(STATUS_LABELS['payment-due'], 'Payment due');
    assert.equal(STATUS_LABELS.delivered, 'Delivered');
  });
});

describe('finding a renderer', () => {
  it('loads the types that exist and checks their shape', async () => {
    for (const type of ['calendar', 'order']) {
      const module = await loadRenderer(type);
      assert.equal(module.type, type);
      assert.ok(ACCENTS.includes(module.accent));
      assert.equal(typeof module.render, 'function');
      assert.notEqual(iconSvg(module.icon), iconSvg('no such icon'), `${type} icon exists`);
    }
    assert.equal(await loadRenderer('calendar'), await loadRenderer('calendar'), 'one module per type');
  });

  it('answers null for names that are not types, without touching the file system', async () => {
    for (const bad of ['../x', '../../core/dom', 'Order', 'a/b', 'a.b', '', '-a', '1a', 'a'.repeat(33), 'order.js', 'order%2f', ' order', 'order\n', 'nope', 'calendar-x', null, undefined, 5, {}, ['order']]) {
      assert.equal(await loadRenderer(bad), null, String(bad));
    }
  });

  it('has a renderer for every file in types, each with its own accent', async () => {
    const files = readdirSync(new URL('../../web/js/views/mail/cards/types/', import.meta.url)).filter((name) => name.endsWith('.js'));
    assert.ok(files.length >= 2);
    const accents = [];
    for (const file of files) {
      const module = await loadRenderer(file.replace(/\.js$/, ''));
      assert.ok(module, file);
      accents.push(module.accent);
    }
    assert.equal(new Set(accents).size, accents.length, 'no two types share an accent');
  });
});

describe('expecting a card before it arrives', () => {
  it('sees structured data in the message', () => {
    assert.equal(markupHint([{ kind: 'html', html: '<script type="application/ld+json">{"@type":"Order"}</script>' }]), true);
    assert.equal(markupHint([{ kind: 'html', html: '<div itemscope itemtype="http://schema.org/Order">' }]), true);
    assert.equal(markupHint([{ kind: 'html', html: '<div itemtype=https://schema.org/Order>' }]), true);
    assert.equal(markupHint([{ kind: 'html', html: '<p>Your order has shipped</p>' }, { kind: 'text', html: 'ld+json' }]), false);
    assert.equal(markupHint([]), false);
  });
});
