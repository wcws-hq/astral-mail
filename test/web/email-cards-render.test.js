import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fallbackCard } from '../../web/js/views/mail/cards/invitations.js';
import { normalizeCard } from '../../web/js/views/mail/cards/model.js';
import { loadRenderer } from '../../web/js/views/mail/cards/registry.js';
import { cardState } from '../../web/js/views/mail/cards/states.js';
import { createTools } from '../../web/js/views/mail/cards/tools.js';

const NOW = new Date('2026-11-18T12:00:00Z');
const ZONE = { locale: 'en-US', timeZone: 'Europe/Berlin' };
const HOSTILE = '<img onerror=x src=x>';

function base(extra = {}) {
  return {
    id: 'x', type: 'calendar', title: 'Planning', subtitle: 'Invitation', status: null, dates: { start: '2026-11-20T15:00:00+01:00', end: '2026-11-20T16:00:00+01:00' }, timeZone: 'Europe/Berlin', allDay: false,
    fields: [], image: null, actions: [], source: 'ical', sources: ['ical'], confidence: { hasAllRequired: true, duplicates: 0 }, ids: { uid: 'abc' }, sender: { domain: 'example.com', matchesLinks: true },
    data: {}, ...extra,
  };
}

function eventCard(extra = {}, data = {}) {
  return base({
    data: { method: 'REQUEST', uid: 'abc', sequence: 0, organizer: { name: 'Olga Ivanova', email: 'olga@example.com' }, attendees: [], attendeeCount: 0, location: null, join: null, description: null, recurrence: null, recurring: false, ...data },
    ...extra,
  });
}

function orderCard(extra = {}, data = {}) {
  return base({
    id: 'order:acme:1', type: 'order', title: 'Acme Store', subtitle: 'Order 114-2847561', status: 'processing', dates: { ordered: '2026-11-14' }, timeZone: null, allDay: false, source: 'jsonld', sources: ['jsonld'], ids: { orderNumber: '114-2847561' },
    image: '/api/cards/image?u=abc&s=def',
    actions: [{ label: 'View order', kind: 'primary', type: 'link', url: 'https://acme.example/orders/1', host: 'acme.example', sameDomain: true }],
    data: { merchant: 'Acme Store', orderNumber: '114-2847561', orderDate: '2026-11-14', total: { amount: '24.99', currency: 'USD' }, itemCount: 3, items: [{ name: 'Widget', quantity: 2, price: { amount: '12.00', currency: 'USD' } }, { name: 'Gadget', quantity: 1, price: { amount: '0.99', currency: 'USD' } }], moreItems: 0, ...data },
    ...extra,
  });
}

/** What the container does for one card: the state, the loaders, the tools, then the renderer. */
async function draw(card, { invitation = null, allowImages = false, failedImages = [], extras = {}, busy = false, delegateOpen = false, ownEmail = 'me@example.com', now = NOW } = {}) {
  const module = await loadRenderer(card.type);
  const view = cardState(card, { now, timeZone: ZONE.timeZone });
  const specs = module.loaders?.(card, { ...ZONE, past: view.past, cancelled: view.cancelled }) ?? [];
  const map = new Map(Object.entries(extras).map(([key, value]) => [`${card.id}:${key}`, { value }]));
  const tools = createTools({ item: { card, module, invitation }, index: 0, view, specs, env: { ...ZONE, now, ownEmail, busy, delegateOpen, imagesAllowed: () => allowImages, failedImages: new Set(failedImages), extras: map } });
  return { markup: String(module.render(card, tools)), view, specs, tools };
}

const invitation = (actions, participants = []) => ({ path: '2/invite.ics', actions, fields: [], notes: [], participants, parseError: false });
const ALL = ['accept', 'decline', 'tentative', 'delegate', 'addToCalendar', 'updateUserStatus', 'deleteFromCalendar'];
const button = (markup, arg) => new RegExp(`<button[^>]*data-arg="${arg}"[^>]*>`).exec(markup)?.[0] ?? null;
const unsafe = (markup) => /<[^>]*\son\w+\s*=|<script|javascript:|<img onerror/i.test(markup.replace(/<img class="ec-img"[^>]*>/g, ''));

describe('the calendar card', () => {
  it('shows the time with a hint, the place, the organiser and the guests', async () => {
    const card = eventCard({}, {
      location: 'Room 4, 2nd floor',
      attendees: [{ name: 'Me', email: 'me@example.com', status: 'accepted', role: '', self: true }, { name: 'Pat', email: 'pat@example.com', status: 'declined', role: '', self: false }, { name: 'Sam', email: 'sam@example.com', status: 'tentative', role: '', self: false }, { name: 'Kim', email: 'kim@example.com', status: 'needs-action', role: '', self: false }],
      attendeeCount: 4,
      description: 'Line one\nLine two',
      recurrence: { freq: 'WEEKLY', interval: 1, byDay: ['FR'] },
    });
    const { markup } = await draw(card);
    assert.match(markup, /<span class="ec-hint">In 2 days<\/span>, <span class="ec-date">Fri, Nov 20, 3:00 PM to 4:00 PM \(/);
    assert.match(markup, /Every week on Friday/);
    assert.match(markup, /Room 4, 2nd floor/);
    assert.match(markup, /Organized by Olga Ivanova/);
    for (const text of ['Me', 'Pat', 'Sam', 'Kim']) assert.match(markup, new RegExp(`ec-chip-name">${text}`));
    assert.match(markup, /Accepted/);
    assert.match(markup, /Declined/);
    assert.match(markup, /Maybe/);
    assert.match(markup, /No reply/);
    assert.match(markup, /<span class="ec-you">You<\/span>/);
    assert.match(markup, /<p class="ec-desc">Line one\nLine two<\/p>/, 'newlines stay newlines in the text, for css to show');
    assert.doesNotMatch(markup, /<br/);
  });

  it('caps the guests at six and says how many more', async () => {
    const attendees = Array.from({ length: 10 }, (_, index) => ({ name: `Guest ${index}`, email: `g${index}@example.com`, status: 'needs-action', role: '', self: false }));
    const { markup } = await draw(eventCard({}, { attendees, attendeeCount: 25 }));
    assert.equal((markup.match(/<li class="ec-chip"/g) ?? []).length, 6);
    assert.match(markup, /and 19 more/);
  });

  it('offers a join button, primary only while the event is ahead', async () => {
    const join = { label: 'Join meeting', kind: 'primary', type: 'join', url: 'https://meet.google.com/abc-defg-hij', host: 'meet.google.com', sameDomain: false };
    const ahead = await draw(eventCard({ actions: [join] }, { join: { url: join.url, provider: 'meet', host: 'meet.google.com' } }));
    assert.match(ahead.markup, /<button[^>]*class="ec-btn primary"[^>]*data-card-act="open"[^>]*>\s*<span>Join with Google Meet<\/span>/);
    assert.doesNotMatch(ahead.markup, /meet\.google\.com/, 'the address is not in the markup');
    const over = await draw(eventCard({ actions: [join], dates: { start: '2026-11-10T15:00:00Z', end: '2026-11-10T16:00:00Z' } }, { join: { url: join.url, provider: 'other', host: 'x' } }));
    assert.match(over.markup, /class="ec-btn"[^>]*data-card-act="open"[^>]*>\s*<span>Join meeting<\/span>/);
    const cancelled = await draw(eventCard({ actions: [join], status: 'cancelled' }));
    assert.doesNotMatch(cancelled.markup, /data-card-act="open"/);
  });

  it('offers exactly the answers SOGo offers, with the current one pressed and locked', async () => {
    const card = eventCard({}, { attendees: [{ name: 'Me', email: 'me@example.com', status: 'needs-action', role: '', self: true }] });
    const plain = await draw(card, { invitation: invitation(['accept', 'decline']) });
    assert.ok(button(plain.markup, 'accept'));
    assert.ok(button(plain.markup, 'decline'));
    assert.equal(button(plain.markup, 'tentative'), null);
    assert.match(button(plain.markup, 'accept'), /aria-pressed="false"/);
    assert.doesNotMatch(button(plain.markup, 'accept'), /disabled/);
    assert.match(plain.markup, /role="group" aria-label="Your response"/);

    const omitted = await draw(card, { invitation: invitation(['decline', 'tentative'], [{ name: 'Me', email: 'me@example.com', status: 'accepted' }]) });
    assert.match(button(omitted.markup, 'accept'), /aria-pressed="true"[^>]*disabled/, 'the answer SOGo no longer offers is still shown');
    assert.ok(button(omitted.markup, 'decline'));
    const accepted = await draw(card, { invitation: invitation(ALL, [{ name: 'Me', email: 'me@example.com', status: 'accepted' }]) });
    assert.match(button(accepted.markup, 'accept'), /aria-pressed="true"[^>]*disabled/);
    assert.match(button(accepted.markup, 'accept'), /class="ec-btn chosen"/);
    assert.match(accepted.markup, /data-icon="check" class="ec-btn-icon"/);
    assert.match(button(accepted.markup, 'decline'), /aria-pressed="false"/);
    assert.doesNotMatch(button(accepted.markup, 'decline'), /disabled/);
    assert.match(plain.markup, /<li class="ec-chip" data-answer="needs-action">/, 'the guest list shows the reader as not having answered');
    assert.match(accepted.markup, /<li class="ec-chip" data-answer="accepted"><span class="ec-chip-name">Me <span class="ec-you">You<\/span>/, 'and as accepted once SOGo holds that answer, whatever the message said');
  });

  it('has no answer buttons without an invitation from SOGo, and a delegate form on request', async () => {
    const none = await draw(eventCard());
    assert.doesNotMatch(none.markup, /data-card-act="imip"/);
    assert.doesNotMatch(none.markup, /Add to calendar|Remove from calendar|Delegate/);
    const closed = await draw(eventCard(), { invitation: invitation(ALL) });
    assert.match(closed.markup, /data-card-act="delegate"/);
    assert.match(closed.markup, /Add to calendar/);
    assert.match(closed.markup, /Update status/);
    assert.match(closed.markup, /Remove from calendar/);
    assert.doesNotMatch(closed.markup, /<form/);
    const open = await draw(eventCard(), { invitation: invitation(ALL), delegateOpen: true });
    assert.match(open.markup, /<form class="ec-delegate" data-card-form="delegate"[^>]*><input class="ec-input" type="email"/);
  });

  it('locks the buttons while a request is running', async () => {
    const { markup } = await draw(eventCard(), { invitation: invitation(ALL), busy: true });
    for (const arg of ['accept', 'decline', 'tentative', 'addToCalendar']) assert.match(button(markup, arg), /disabled/, arg);
  });

  it('is quiet and without answers when cancelled, but keeps removal', async () => {
    const { markup, view } = await draw(eventCard({ status: 'cancelled', subtitle: 'Cancelled event' }), { invitation: invitation(ALL) });
    assert.equal(view.cancelled, true);
    assert.match(markup, /This event was cancelled/);
    assert.equal(button(markup, 'accept'), null);
    assert.equal(button(markup, 'decline'), null);
    assert.equal(button(markup, 'tentative'), null);
    assert.ok(button(markup, 'deleteFromCalendar'));
    assert.equal(button(markup, 'addToCalendar'), null);
    assert.doesNotMatch(markup, /Delegate/);
    assert.match(markup, /<span class="ec-date">/, 'the date is marked so the card can strike it through');
    assert.doesNotMatch(markup, /Checking your calendar/);
  });

  it('is locked when the event is over', async () => {
    const { markup, view } = await draw(eventCard({ dates: { start: '2026-11-10T15:00:00Z', end: '2026-11-10T16:00:00Z' } }), { invitation: invitation(['accept', 'decline', 'tentative']) });
    assert.equal(view.past, true);
    for (const arg of ['accept', 'decline', 'tentative']) assert.match(button(markup, arg), /disabled/, arg);
    assert.doesNotMatch(markup, /Checking your calendar/);
  });

  it('reports a reply in words and offers only the status update', async () => {
    const card = eventCard({ subtitle: 'Reply' }, { method: 'REPLY', attendees: [{ name: 'Pat Lee', email: 'pat@example.com', status: 'accepted', role: '', self: false }], attendeeCount: 1 });
    const { markup } = await draw(card, { invitation: invitation(['updateUserStatus', 'addToCalendar', 'delegate']) });
    assert.match(markup, /Pat Lee accepted/);
    assert.ok(button(markup, 'updateUserStatus'));
    assert.equal(button(markup, 'addToCalendar'), null);
    assert.doesNotMatch(markup, /Your response|data-card-act="delegate"|Guests/);
    for (const [status, words] of [['declined', 'declined'], ['tentative', 'replied maybe'], ['needs-action', 'has not answered']]) {
      const other = await draw(eventCard({}, { method: 'REPLY', attendees: [{ name: 'Pat Lee', email: 'p@example.com', status, role: '', self: false }] }));
      assert.match(other.markup, new RegExp(`Pat Lee ${words}`));
    }
  });

  it('shows the revision and what changed for an update', async () => {
    const card = eventCard({ status: 'updated' }, { sequence: 3 });
    const before = await draw(card);
    assert.match(before.markup, /Revision 3/);
    assert.doesNotMatch(before.markup, /What changed/);
    assert.deepEqual(before.specs.map((spec) => spec.key), ['conflicts', 'changes']);
    const after = await draw(card, { extras: { conflicts: [], changes: ['Time changed', 'Location changed'] } });
    assert.match(after.markup, /What changed<\/p><ul><li>Time changed<\/li><li>Location changed<\/li><\/ul>/);
    const none = await draw(card, { extras: { conflicts: [], changes: [] } });
    assert.doesNotMatch(none.markup, /What changed/);
  });

  it('holds the place of the calendar check, then says what it found', async () => {
    const card = eventCard();
    assert.match((await draw(card)).markup, /Checking your calendar/);
    assert.match((await draw(card, { extras: { conflicts: [] } })).markup, /No events at this time/);
    const clash = (title, start, end) => ({ title, start: Date.UTC(2026, 10, 20, start) / 60_000, end: Date.UTC(2026, 10, 20, end) / 60_000, allDay: false });
    const found = await draw(card, { extras: { conflicts: [clash('Standup', 15, 16), clash('Lunch', 15, 16), clash('Call', 15, 16), clash('Gym', 15, 16), clash('Nap', 15, 16)] } });
    assert.match(found.markup, /Conflicts with: Standup \(3:00 PM to 4:00 PM\), Lunch \(3:00 PM to 4:00 PM\), Call \(3:00 PM to 4:00 PM\) and 2 more/);
    const allDay = await draw(card, { extras: { conflicts: [{ title: '', start: 0, end: 1440, allDay: true }] } });
    assert.match(allDay.markup, /Conflicts with: No title \(all day\)/);
    // a failed check is not shown at all
    const failed = await draw(card, { extras: { conflicts: null } });
    assert.doesNotMatch(failed.markup, /Checking your calendar|No events at this time|Conflicts with/);
  });

  it('draws the card SOGo\'s invitation alone makes, with its actions', async () => {
    const inv = { path: '2/invite.ics', actions: ['accept', 'decline', 'tentative'], fields: [{ label: 'Summary', value: 'Budget review' }, { label: 'Where', value: 'Room 4' }, { label: 'When', value: 'Friday, 3 PM' }], notes: [], participants: [{ name: 'Me', email: 'me@example.com', status: 'needs-action' }], parseError: false };
    const made = fallbackCard(inv, 0, 'me@example.com');
    const { markup, specs } = await draw(made, { invitation: inv });
    assert.deepEqual(specs, []);
    assert.match(markup, /<dt>Where<\/dt><dd>Room 4<\/dd><dt>When<\/dt><dd>Friday, 3 PM<\/dd>/);
    assert.ok(button(markup, 'accept'));
    assert.match(markup, /Me/);
  });
});

describe('the order card', () => {
  it('shows the items, the total, the date and the button', async () => {
    const { markup } = await draw(orderCard());
    assert.match(markup, /<li class="ec-item"><span class="ec-item-name">Widget <span class="ec-qty">x2<\/span><\/span><span class="ec-price">\$12\.00<\/span><\/li>/);
    assert.match(markup, /<li class="ec-item"><span class="ec-item-name">Gadget<\/span><span class="ec-price">\$0\.99<\/span><\/li>/);
    assert.match(markup, /<p class="ec-total"><span>Total<\/span><b>\$24\.99<\/b><\/p>/);
    assert.match(markup, /Placed Nov 14, 2026/);
    assert.match(markup, /<button[^>]*class="ec-btn primary"[^>]*data-card-act="open"[^>]*data-arg="0"[^>]*>\s*<span>View order<\/span>/);
    assert.doesNotMatch(markup, /acme\.example/, 'the address is not in the markup');
    assert.doesNotMatch(markup, /Order 114/, 'the number is already the subtitle');
  });

  it('shows three items at most and counts the rest', async () => {
    const items = Array.from({ length: 5 }, (_, index) => ({ name: `Item ${index}`, quantity: 1, price: { amount: '1', currency: 'USD' } }));
    const { markup } = await draw(orderCard({}, { items, moreItems: 2 }));
    assert.equal((markup.match(/<li class="ec-item"/g) ?? []).length, 3);
    assert.match(markup, /\+4 more items/);
    assert.match((await draw(orderCard({}, { items: items.slice(0, 3), moreItems: 1 }))).markup, /\+1 more item</);
  });

  it('writes an invalid currency as text and does not break', async () => {
    const { markup } = await draw(orderCard({}, { total: { amount: '24.99', currency: 'ZZZZ' } }));
    assert.match(markup, /<b>24\.99 ZZZZ<\/b>/);
  });

  it('shows the picture only when pictures are allowed and it loads', async () => {
    const hidden = await draw(orderCard());
    assert.match(hidden.markup, /ec-media ec-media-empty"><span data-icon="shopping-bag">/);
    assert.doesNotMatch(hidden.markup, /<img/);
    const shown = await draw(orderCard(), { allowImages: true });
    assert.match(shown.markup, /<img class="ec-img" src="\/api\/cards\/image\?u=abc&amp;s=def" alt="" width="96" height="96" loading="lazy" decoding="async" referrerpolicy="no-referrer">/);
    const broken = await draw(orderCard(), { allowImages: true, failedImages: ['/api/cards/image?u=abc&s=def'] });
    assert.doesNotMatch(broken.markup, /<img/);
    assert.match(broken.markup, /ec-media-empty/);
    const without = await draw(orderCard({ image: null }), { allowImages: true });
    assert.doesNotMatch(without.markup, /<img/);
  });

  it('has no button when the order has no address, and no total when it has none', async () => {
    const { markup } = await draw(orderCard({ actions: [] }, { total: null }));
    assert.doesNotMatch(markup, /<button/);
    assert.doesNotMatch(markup, /ec-total/);
  });

  it('puts the order number in the body only when the frame has no subtitle', async () => {
    assert.match((await draw(orderCard({ subtitle: '' }))).markup, /Order 114-2847561, Placed Nov 14, 2026/);
  });
});

describe('what a card can do to the page', () => {
  it('escapes every string of a calendar card, however hostile', async () => {
    const raw = eventCard({
      title: HOSTILE, subtitle: HOSTILE, id: HOSTILE,
      fields: [{ label: HOSTILE, kind: 'text', value: HOSTILE }],
      actions: [{ label: HOSTILE, kind: 'primary', type: 'join', url: 'https://meet.google.com/x', host: HOSTILE, sameDomain: true }],
      ids: { uid: HOSTILE },
    }, {
      method: 'REQUEST', organizer: { name: HOSTILE, email: HOSTILE }, location: HOSTILE, description: `${HOSTILE}\n${HOSTILE}`, join: { url: 'https://meet.google.com/x', provider: HOSTILE, host: HOSTILE },
      attendees: [{ name: HOSTILE, email: HOSTILE, status: HOSTILE, role: HOSTILE, self: true }], attendeeCount: HOSTILE, sequence: HOSTILE, recurrence: { freq: HOSTILE, interval: HOSTILE, byDay: [HOSTILE], byMonthDay: [HOSTILE], byMonth: [HOSTILE], count: HOSTILE, until: HOSTILE },
    });
    const card = normalizeCard(raw);
    assert.ok(card);
    for (const status of [null, 'updated', 'cancelled']) {
      const { markup } = await draw({ ...card, status }, { invitation: { path: HOSTILE, actions: ALL, fields: [], notes: [HOSTILE], participants: [{ name: HOSTILE, email: HOSTILE, status: HOSTILE }], parseError: false }, delegateOpen: true, extras: { conflicts: [{ title: HOSTILE, start: 0, end: 10, allDay: false }], changes: [HOSTILE] } });
      assert.equal(unsafe(markup), false, markup);
      assert.ok(markup.includes('&lt;img onerror=x src=x&gt;'), 'the text is still shown, as text');
    }
  });

  it('escapes every string of an order card, however hostile', async () => {
    const raw = orderCard({ title: HOSTILE, subtitle: HOSTILE, status: HOSTILE, fields: [{ label: HOSTILE, kind: 'money', value: HOSTILE, currency: HOSTILE }], ids: { orderNumber: HOSTILE } }, {
      merchant: HOSTILE, orderNumber: HOSTILE, orderDate: HOSTILE, total: { amount: HOSTILE, currency: HOSTILE }, items: [{ name: HOSTILE, quantity: HOSTILE, price: { amount: HOSTILE, currency: HOSTILE } }, { name: HOSTILE, quantity: 1, price: { amount: '1', currency: HOSTILE } }], moreItems: HOSTILE,
    });
    const card = normalizeCard(raw);
    assert.ok(card);
    const { markup } = await draw(card, { allowImages: true });
    assert.equal(unsafe(markup), false, markup);
    assert.ok(markup.includes('&lt;img onerror=x src=x&gt;'));
    const hostileUrl = normalizeCard(orderCard({ actions: [{ label: 'Go', kind: 'primary', type: 'link', url: 'javascript:alert(1)', host: 'x', sameDomain: true }], image: 'javascript:alert(1)' }));
    const drawn = await draw(hostileUrl, { allowImages: true });
    assert.equal(unsafe(drawn.markup), false);
    assert.doesNotMatch(drawn.markup, /<button/, 'an unsafe address gives no button');
    assert.doesNotMatch(drawn.markup, /<img/, 'an unsafe picture address gives no picture');
  });

  it('refuses to make a button for an address that is not http(s), even if the card was not validated', async () => {
    const card = orderCard({ actions: [{ label: 'Go', kind: 'primary', type: 'link', url: 'javascript:alert(1)', host: 'x', sameDomain: true }] });
    const { tools } = await draw(card);
    assert.equal(String(tools.link(card.actions[0])), '');
    assert.equal(String(tools.link({ label: 'Not one of the card\'s', url: 'https://a.example/' })), '');
  });

  it('survives a card whose data is the wrong shape', async () => {
    for (const data of [{}, { attendees: 'x', recurrence: 5, organizer: [], join: 'y', location: 5, description: {}, sequence: 'z' }, { items: 'x', total: 5, moreItems: -3 }]) {
      for (const make of [eventCard, orderCard]) {
        const { markup } = await draw(make({}, data));
        assert.equal(typeof markup, 'string');
        assert.equal(unsafe(markup), false);
      }
    }
  });
});
