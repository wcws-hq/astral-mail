import { must } from '@/mail/test-support';
import { parseEventsBlocks, parseEventsList } from './listing';

const EVENT_FIELDS = [
  'c_name',
  'c_folder',
  'calendarName',
  'c_status',
  'c_isopaque',
  'c_title',
  'c_startdate',
  'startHour',
  'c_enddate',
  'c_location',
  'c_isallday',
  'c_classification',
  'c_category',
  'c_priority',
  'c_partmails',
  'c_partstates',
  'c_owner',
  'c_iscycle',
  'c_nextalarm',
  'c_recurrence_id',
  'isException',
  'viewable',
  'editable',
  'erasable',
  'ownerIsOrganizer',
  'c_description',
];
const epoch = (y: number, m: number, d: number, h = 0, min = 0): number => Date.UTC(y, m - 1, d, h, min) / 1000;

describe('listing parsers', () => {
  it('normalises event rows and reads times in the user zone', () => {
    const row = [
      'a.ics',
      'personal',
      'Personal',
      1,
      1,
      'Lunch',
      epoch(2026, 11, 13, 15),
      '3:00 PM',
      epoch(2026, 11, 13, 16),
      'Cafe',
      0,
      2,
      ['Meeting'],
      0,
      ['x@y.org'],
      ['accepted'],
      'me',
      1,
      0,
      'occurence1',
      0,
      1,
      1,
      1,
      0,
      'Notes',
    ];
    const event = must(parseEventsBlocks([{ eventsFields: EVENT_FIELDS, events: [row] }], 'Asia/Tokyo')[0]);
    expect(event.title).toBe('Lunch');
    expect(event.startWall).toBe(Date.UTC(2026, 10, 14, 0, 0) / 60000);
    expect(event.classification).toBe('confidential');
    expect(event.occurrenceId).toBe('occurence1');
    expect(event.key).toBe('personal/a.ics/occurence1');
    expect(event.recurring).toBe(true);
    expect(event.categories).toEqual(['Meeting']);
    expect(event.status).toBe('confirmed');
    expect(event.editable).toBe(true);
    expect(event.partmails).toEqual(['x@y.org']);
    expect(event.nextAlarm).toBeNull();
    const alarmed = [...row];
    alarmed[18] = epoch(2026, 11, 13, 14);
    expect(parseEventsBlocks([{ eventsFields: EVENT_FIELDS, events: [alarmed] }], 'UTC')[0]?.nextAlarm).toBe(
      epoch(2026, 11, 13, 14),
    );
  });

  it("reads all-day events in GMT with SOGo's inclusive end", () => {
    const row = [
      'b.ics',
      'personal',
      'P',
      1,
      1,
      'Holiday',
      epoch(2026, 11, 13),
      '',
      epoch(2026, 11, 15) - 1,
      '',
      1,
      0,
      '',
      0,
      '',
      '',
      'me',
      0,
      0,
      null,
      0,
      1,
      1,
      1,
      0,
      '',
    ];
    const event = must(parseEventsBlocks([{ eventsFields: EVENT_FIELDS, events: [row] }], 'America/New_York')[0]);
    expect(event.allDay).toBe(true);
    expect(event.startWall).toBe(Date.UTC(2026, 10, 13) / 60000);
    expect(event.endWall).toBe(Date.UTC(2026, 10, 15) / 60000);
    expect(event.occurrenceId).toBeNull();
  });

  it('drops duplicates across columns and tolerates a bad response', () => {
    const row = [
      'a.ics',
      'personal',
      'P',
      1,
      1,
      'A',
      epoch(2026, 11, 14, 9),
      '',
      epoch(2026, 11, 14, 10),
      '',
      0,
      0,
      '',
      0,
      '',
      '',
      'me',
      0,
      0,
      null,
      0,
      1,
      1,
      1,
      0,
      '',
    ];
    const view = { eventsFields: EVENT_FIELDS, events: [row] };
    expect(parseEventsBlocks([view, view], 'UTC')).toHaveLength(1);
    expect(parseEventsBlocks(null, 'UTC')).toEqual([]);
    expect(parseEventsBlocks([{}], 'UTC')).toEqual([]);
  });

  it('flattens an eventslist', () => {
    const row = [
      'a.ics',
      'personal',
      'P',
      1,
      1,
      'A',
      epoch(2026, 11, 14, 9),
      '',
      epoch(2026, 11, 14, 10),
      '',
      0,
      0,
      '',
      0,
      '',
      '',
      'me',
      0,
      0,
      null,
      0,
      1,
      1,
      1,
      0,
      '',
      '9:00',
      '10:00',
      'accepted',
    ];
    const events = parseEventsList(
      {
        fields: [...EVENT_FIELDS, 'formatted_startdate', 'formatted_enddate', 'userState'],
        events: { 202611: { days: { 20261114: { events: [row] } } } },
      },
      'UTC',
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.userState).toBe('accepted');
    expect(parseEventsList(null, 'UTC')).toEqual([]);
  });
});
