import type { Invitation } from '../parts';
import { must } from '../test-support';
import { buildCardItems, currentAnswer, fallbackCard, matchInvitations, normalizeAnswer } from './card-invitations';
import { normalizeCard, type Card } from './cards-model';
import { calendarView, cardState, orderView, parcelView, type CardEnvironment } from './card-views';

const ENV: CardEnvironment = {
  locale: 'en-US',
  timeZone: 'UTC',
  now: new Date('2026-11-15T10:00:00Z'),
  ownEmail: 'demo@example.test',
};

const invitation = (extra: Partial<Invitation> = {}): Invitation => ({
  path: '2/invite.ics',
  actions: ['accept', 'tentative', 'decline', 'addToCalendar'],
  fields: [
    { label: 'Summary', value: 'Planning' },
    { label: 'Location', value: 'Room 4' },
  ],
  notes: ['Dana invited you.'],
  participants: [
    { name: 'Demo', email: 'demo@example.test', status: 'needs-action' },
    { name: 'Dana Reyes', email: 'dana@example.test', status: 'accepted' },
  ],
  parseError: false,
  ...extra,
});

const calendarCard = (patch: Record<string, unknown> = {}): Card =>
  must(
    normalizeCard({
      id: 'calendar:1',
      type: 'calendar',
      title: 'Planning',
      status: 'confirmed',
      source: 'ical',
      dates: { start: '2026-11-20T15:00:00Z', end: '2026-11-20T16:00:00Z' },
      sender: { domain: 'example.test' },
      actions: [{ label: 'Join', kind: 'primary', type: 'join', url: 'https://meet.google.com/abc' }],
      data: {
        method: 'REQUEST',
        organizer: { name: 'Dana Reyes', email: 'dana@example.test' },
        attendees: [
          { name: 'Demo', email: 'demo@example.test', status: 'needs-action', self: true },
          { name: 'Dana Reyes', email: 'dana@example.test', status: 'accepted' },
        ],
        attendeeCount: 9,
        location: 'Room 4',
        join: { provider: 'meet' },
        description: 'Agenda attached.',
      },
      ...patch,
    }),
  );

describe('normalizeAnswer', () => {
  it('reads iCalendar answers', () => {
    expect(normalizeAnswer('ACCEPTED')).toBe('accepted');
    expect(normalizeAnswer('needs_action')).toBe('needs-action');
    expect(normalizeAnswer('maybe')).toBeNull();
    expect(normalizeAnswer(undefined)).toBeNull();
  });
});

describe('matchInvitations', () => {
  it('pairs an iCalendar card with the invitation that shares its people', () => {
    const other = invitation({
      path: '3/other.ics',
      participants: [{ name: 'Kim', email: 'kim@example.test', status: '' }],
    });
    const { forCard, unmatched } = matchInvitations([calendarCard()], [other, invitation()]);
    expect(forCard).toEqual([1]);
    expect(unmatched).toEqual([0]);
  });

  it('leaves cards of other kinds alone', () => {
    const order = must(normalizeCard({ id: 'o', type: 'order', title: 'Shop', source: 'jsonld' }));
    expect(matchInvitations([order], [invitation()])).toEqual({ forCard: [null], unmatched: [0] });
  });
});

describe('fallbackCard', () => {
  it('makes a card from the invitation alone, with its fields and participants', () => {
    const card = fallbackCard(invitation(), 0, 'demo@example.test');
    expect(card).toMatchObject({ type: 'calendar', title: 'Planning', subtitle: 'Dana invited you.', status: null });
    expect(card.fields).toEqual([{ label: 'Location', kind: 'text', value: 'Room 4' }]);
    expect(card.data.method).toBe('REQUEST');
    expect((card.data.attendees as { self: boolean }[]).map((person) => person.self)).toEqual([true, false]);
  });

  it('reads the kind of message from what SOGo offers', () => {
    expect(fallbackCard(invitation({ actions: ['deleteFromCalendar'] }), 0, '')).toMatchObject({ status: 'cancelled' });
    expect(fallbackCard(invitation({ actions: ['updateUserStatus'] }), 0, '').data.method).toBe('REPLY');
    expect(fallbackCard(invitation({ fields: [] }), 0, '').title).toBe('Calendar invitation');
  });
});

describe('buildCardItems', () => {
  it('adds a card for an invitation that the server did not find', () => {
    const items = buildCardItems([], [invitation()], 'demo@example.test');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ fallback: true, invitation: { path: '2/invite.ics' } });
  });

  it('keeps the server card and gives it its invitation', () => {
    const items = buildCardItems([calendarCard()], [invitation()], 'demo@example.test');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ fallback: false });
    expect(items[0]?.invitation?.path).toBe('2/invite.ics');
  });

  it('leaves out cards of a type the app does not draw', () => {
    const flight = must(normalizeCard({ id: 'f', type: 'flight', title: 'Flight', source: 'jsonld' }));
    expect(buildCardItems([flight], [], '')).toEqual([]);
  });
});

describe('currentAnswer', () => {
  it('prefers what SOGo lists for the reader over what the card said when it was sent', () => {
    const answered = invitation({ participants: [{ name: 'Demo', email: 'DEMO@example.test', status: 'declined' }] });
    expect(currentAnswer(calendarCard(), answered, 'demo@example.test')).toBe('declined');
    expect(currentAnswer(calendarCard(), null, 'demo@example.test')).toBe('needs-action');
    expect(currentAnswer(calendarCard({ data: {} }), null, '')).toBeNull();
  });
});

describe('calendarView', () => {
  it('summarises the event', () => {
    const view = calendarView(calendarCard(), invitation(), ENV);
    expect(view.when).toBe('Fri, Nov 20, 3:00 PM to 4:00 PM (UTC)');
    expect(view.hint).toBe('In 5 days');
    expect(view.location).toBe('Room 4');
    expect(view.organizer).toBe('Organized by Dana Reyes');
    expect(view.join).toMatchObject({ label: 'Join with Google Meet' });
    expect(view.description).toBe('Agenda attached.');
    expect(view.guests.map((guest) => [guest.name, guest.statusText])).toEqual([
      ['Demo', 'No reply'],
      ['Dana Reyes', 'Accepted'],
    ]);
    expect(view.moreGuests).toBe(7);
  });

  it('offers the answers SOGo offers and shows the one already given as chosen', () => {
    expect(calendarView(calendarCard(), invitation(), ENV).rsvp).toEqual([
      { action: 'accept', label: 'Accept', chosen: false },
      { action: 'tentative', label: 'Tentative', chosen: false },
      { action: 'decline', label: 'Decline', chosen: false },
    ]);
    const accepted = invitation({
      actions: ['tentative', 'decline', 'addToCalendar'],
      participants: [{ name: 'Demo', email: 'demo@example.test', status: 'accepted' }],
    });
    const view = calendarView(calendarCard(), accepted, ENV);
    expect(view.rsvp.map((entry) => [entry.action, entry.chosen])).toEqual([
      ['accept', true],
      ['tentative', false],
      ['decline', false],
    ]);
    expect(view.guests[0]?.statusText).toBe('Accepted');
  });

  it('offers no answers without an invitation, for a cancelled event or for a reply', () => {
    expect(calendarView(calendarCard(), null, ENV).rsvp).toEqual([]);
    const cancelled = calendarView(
      calendarCard({ status: 'cancelled' }),
      invitation({ actions: ['deleteFromCalendar'] }),
      ENV,
    );
    expect(cancelled.rsvp).toEqual([]);
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.join).toBeNull();
    expect(cancelled.links).toEqual([{ action: 'deleteFromCalendar', label: 'Remove from calendar' }]);
    const reply = calendarView(
      calendarCard({
        data: { method: 'REPLY', attendees: [{ name: 'Dana Reyes', email: 'dana@example.test', status: 'declined' }] },
      }),
      invitation({ actions: ['updateUserStatus'] }),
      ENV,
    );
    expect(reply.rsvp).toEqual([]);
    expect(reply.reply?.text).toBe('Dana Reyes declined');
    expect(reply.guests).toEqual([]);
    expect(reply.links).toEqual([{ action: 'updateUserStatus', label: 'Update status' }]);
  });

  it('keeps the answers on a past event, which the screen then locks', () => {
    const past = calendarView(calendarCard({ dates: { start: '2026-11-01T15:00:00Z' } }), invitation(), ENV);
    expect(past.past).toBe(true);
    expect(past.rsvp).toHaveLength(3);
  });

  it('lists SOGo actions that go beyond answering', () => {
    expect(calendarView(calendarCard(), invitation(), ENV).links).toEqual([
      { action: 'addToCalendar', label: 'Add to calendar' },
    ]);
  });
});

describe('cardState', () => {
  it('badges the status, hides "confirmed" for calendar parts and flags past events', () => {
    expect(cardState(calendarCard(), ENV).badges).toEqual([]);
    expect(cardState(calendarCard({ status: 'updated' }), ENV).badges).toEqual([{ text: 'Updated', tone: 'neutral' }]);
    expect(cardState(calendarCard({ status: 'cancelled' }), ENV)).toMatchObject({
      cancelled: true,
      past: false,
      badges: [{ text: 'Cancelled', tone: 'bad' }],
    });
    expect(cardState(calendarCard({ dates: { start: '2026-11-01T15:00:00Z' } }), ENV).badges).toEqual([
      { text: 'Past', tone: 'neutral' },
    ]);
  });

  it('treats a whole-day event as over after its last day', () => {
    expect(cardState(calendarCard({ dates: { start: '2026-11-15' } }), ENV).past).toBe(false);
    expect(cardState(calendarCard({ dates: { start: '2026-11-14' } }), ENV).past).toBe(true);
  });
});

describe('orderView and parcelView', () => {
  const order = must(
    normalizeCard({
      id: 'order:A-1',
      type: 'order',
      title: 'Acme Store',
      status: 'processing',
      source: 'jsonld',
      dates: { ordered: '2026-11-10' },
      actions: [{ label: 'View order', kind: 'primary', type: 'link', url: 'https://shop.test/o/1' }],
      data: {
        orderNumber: 'A-1',
        total: { amount: '24.99', currency: 'USD' },
        items: [
          { name: 'Pen', quantity: 2, price: { amount: 3, currency: 'USD' } },
          { name: 'Ink' },
          { name: 'Paper' },
          { name: 'Stapler' },
        ],
        moreItems: 2,
      },
    }),
  );

  it('shows the first items, the rest as a count, the total and where to open the order', () => {
    const view = orderView(order, ENV);
    expect(view.items.map((item) => [item.name, item.quantity, item.price])).toEqual([
      ['Pen', 2, '$3.00'],
      ['Ink', null, ''],
      ['Paper', null, ''],
    ]);
    expect(view.more).toBe(3);
    expect(view.total).toBe('$24.99');
    expect(view.meta).toBe('Order A-1, Placed Nov 10, 2026');
    expect(view.open?.url).toBe('https://shop.test/o/1');
  });

  it('shows the expected date and the plain facts of a parcel', () => {
    const parcel = must(
      normalizeCard({
        id: 'parcel:1',
        type: 'parcel',
        title: 'Pen',
        source: 'jsonld',
        dates: { expected: '2026-11-17' },
        allDay: true,
        fields: [
          { label: 'Carrier', kind: 'text', value: 'DHL' },
          { label: 'Items', kind: 'list', value: ['a'] },
        ],
        actions: [{ label: 'Track package', kind: 'primary', type: 'track', url: 'https://dhl.test/t/1' }],
      }),
    );
    expect(parcelView(parcel, ENV)).toEqual({
      expected: 'Nov 17, 2026',
      hint: 'In 2 days',
      facts: [{ label: 'Carrier', value: 'DHL' }],
      track: expect.objectContaining({ label: 'Track package' }),
    });
  });
});
