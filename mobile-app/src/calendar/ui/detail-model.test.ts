import type { EventView } from '../event-model';
import { detailModel, guestRows, isRecurring, mapsUrl, whenLines } from './detail-model';
import { eventModel, fmt, plain } from './fixtures';

const lines = (patch: Partial<EventView>): string[] => whenLines(eventModel(patch), fmt).map(plain);

describe('when lines', () => {
  it('words a timed event on one day', () => {
    expect(lines({})).toEqual(['Sunday, November 15', '9:30 AM to 10:30 AM']);
  });

  it('words all-day events, one day and several', () => {
    expect(lines({ isAllDay: 1, startDate: '2026-11-15', endDate: '2026-11-15' })).toEqual([
      'Sunday, November 15',
      'All day',
    ]);
    expect(lines({ isAllDay: 1, startDate: '2026-11-15', endDate: '2026-11-17' })).toEqual([
      'Sunday, November 15',
      'to Tuesday, November 17',
      'All day',
    ]);
  });

  it('words an event over several days with both ends', () => {
    expect(lines({ startDate: '2026-11-15T22:00+00:00', endDate: '2026-11-16T02:00+00:00' })).toEqual([
      'Sunday, November 15, 10:00 PM',
      'to Monday, November 16, 2:00 AM',
    ]);
  });

  it('keeps an event that ends at midnight on its own day', () => {
    expect(lines({ startDate: '2026-11-15T22:00+00:00', endDate: '2026-11-16T00:00+00:00' })).toEqual([
      'Sunday, November 15',
      '10:00 PM to 12:00 AM',
    ]);
  });
});

describe('guests', () => {
  const model = eventModel({
    organizer: { name: 'Dana Reyes', email: 'dana@example.org' },
    attendees: [
      { name: 'Dana Reyes', email: 'dana@example.org', role: 'chair', partstat: 'accepted' },
      { name: 'Sam', email: 'sam@example.org', role: 'opt-participant', partstat: 'tentative' },
      { email: 'lee@example.org', role: 'req-participant', partstat: 'needs-action' },
    ],
  });

  it('says role and reply in words and marks the organizer', () => {
    expect(guestRows(model).map((row) => [row.name, row.detail, row.organizer])).toEqual([
      ['Dana Reyes', 'Organizer, Accepted', true],
      ['Sam', 'Optional, Maybe', false],
      ['lee@example.org', 'Required, No reply yet', false],
    ]);
  });

  it('lists an organizer who is not among the guests first', () => {
    const rows = guestRows(
      eventModel({
        organizer: { name: 'Pat', email: 'pat@example.org' },
        attendees: [{ email: 'sam@example.org', partstat: 'accepted' }],
      }),
    );
    expect(rows.map((row) => [row.name, row.detail])).toEqual([
      ['Pat', 'Organizer'],
      ['sam@example.org', 'Required, Accepted'],
    ]);
  });

  it('has no guest section without guests', () => {
    expect(guestRows(eventModel({ organizer: { name: 'Pat', email: 'pat@example.org' } }))).toEqual([]);
  });
});

describe('detail model', () => {
  it('gathers the words of a plain event', () => {
    const detail = detailModel(
      eventModel({ location: 'Room 4', comment: ' Bring slides ', classification: 'PRIVATE', isTransparent: 1 }),
      fmt,
    );
    expect(detail).toMatchObject({
      title: 'Planning',
      location: 'Room 4',
      notes: 'Bring slides',
      repeat: null,
      reminder: null,
      footer: 'Private, shown as free',
      invitation: null,
      recurring: false,
      canScope: false,
      canEdit: true,
      canDelete: true,
    });
  });

  it('describes repeat and reminder in words', () => {
    const detail = detailModel(
      eventModel({
        repeat: { frequency: 'weekly', interval: 2 },
        alarm: { action: 'display', quantity: 15, unit: 'MINUTES', reference: 'BEFORE', relation: 'START' },
      }),
      fmt,
    );
    expect(detail.repeat).toBe('Every 2 weeks');
    expect(detail.reminder).toBe('15 minutes before the start');
    expect(detail.recurring).toBe(true);
  });

  it('offers the invitation with the current reply', () => {
    expect(detailModel(eventModel({ userHasRSVP: 1, reply: 3 }), fmt).invitation).toEqual({ reply: 'tentative' });
  });

  it('can tell one occurrence from the series only when it has an occurrence id', () => {
    const series = eventModel({ repeat: { frequency: 'daily', interval: 1 } });
    expect(isRecurring(series)).toBe(true);
    expect(detailModel(series, fmt).canScope).toBe(false);
    const one = eventModel({ occurrenceId: '1763197800', repeat: { frequency: 'daily', interval: 1 } });
    expect(detailModel(one, fmt).canScope).toBe(true);
  });

  it('shows no empty titles and keeps web addresses', () => {
    const detail = detailModel(
      eventModel({ summary: ' ', attachUrls: [{ value: 'https://example.org/a' }, { value: ' ' }] }),
      fmt,
    );
    expect(detail.title).toBe('No title');
    expect(detail.links).toEqual(['https://example.org/a']);
  });
});

describe('maps address', () => {
  it('uses Apple Maps on iOS and a geo link elsewhere', () => {
    expect(mapsUrl('Room 4 & Co', 'ios')).toBe('https://maps.apple.com/?q=Room%204%20%26%20Co');
    expect(mapsUrl('Room 4', 'android')).toBe('geo:0,0?q=Room%204');
  });
});
