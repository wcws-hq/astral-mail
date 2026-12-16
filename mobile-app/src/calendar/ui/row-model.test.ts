import { civil } from '../dates';
import { eventSegments } from '../layout';
import { dayEntries, eventRow, timeLabel } from './row-model';
import { event, fmt, plain, wall } from './fixtures';
import { must } from '@/mail/test-support';

describe('event rows', () => {
  it('words the time of an event on a day', () => {
    const timed = event();
    expect(plain(timeLabel(timed, must(eventSegments(timed)[0]), fmt))).toBe('9:30 AM to 10:00 AM');
    const allDay = event({ allDay: true, startWall: wall(2026, 11, 15), endWall: wall(2026, 11, 16) });
    expect(timeLabel(allDay, must(eventSegments(allDay)[0]), fmt)).toBe('All day');
  });

  it('words the days of a multi-day event', () => {
    const trip = event({ startWall: wall(2026, 11, 15, 20), endWall: wall(2026, 11, 17, 8) });
    expect(eventSegments(trip).map((segment) => plain(timeLabel(trip, segment, fmt)))).toEqual([
      'From 8:00 PM',
      'All day',
      'Until 8:00 AM',
    ]);
  });

  it('builds the row with a label a screen reader can use', () => {
    const entry = must(dayEntries([event({ location: 'Room 4', title: 'Planning' })], civil(2026, 11, 15))[0]);
    const row = eventRow(entry, '#8653ED', fmt);
    expect(row).toMatchObject({
      key: 'personal/e1/@20261115',
      title: 'Planning',
      location: 'Room 4',
      color: '#8653ED',
      occurrenceId: '',
    });
    expect(plain(row.label)).toBe('Planning, 9:30 AM to 10:00 AM, Room 4, Personal');
  });

  it('says so for cancelled and untitled events', () => {
    const entry = must(
      dayEntries([event({ title: ' ', status: 'cancelled', occurrenceId: 'occ1' })], civil(2026, 11, 15))[0],
    );
    const row = eventRow(entry, '#8653ED', fmt);
    expect(row.title).toBe('No title');
    expect(row.cancelled).toBe(true);
    expect(row.label).toContain('Cancelled');
    expect(row.occurrenceId).toBe('occ1');
  });

  it('finds the events of one day, all-day first', () => {
    const entries = dayEntries(
      [
        event({ id: 'a' }),
        event({ id: 'b', allDay: true, startWall: wall(2026, 11, 15), endWall: wall(2026, 11, 16) }),
        event({ id: 'c', startWall: wall(2026, 11, 16, 9), endWall: wall(2026, 11, 16, 10) }),
      ],
      civil(2026, 11, 15),
    );
    expect(entries.map((entry) => entry.event.id)).toEqual(['b', 'a']);
  });
});
