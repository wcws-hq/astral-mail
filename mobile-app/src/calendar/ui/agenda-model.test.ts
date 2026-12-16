import { civil } from '../dates';
import { agendaSections, dayLabel } from './agenda-model';
import { event, fmt, wall } from './fixtures';

const today = civil(2026, 11, 15);
const colorOf = (): string => '#8653ED';

describe('agenda', () => {
  it('names days relative to today', () => {
    expect(dayLabel(today, today, fmt)).toBe('Today');
    expect(dayLabel(civil(2026, 11, 16), today, fmt)).toBe('Tomorrow');
    expect(dayLabel(civil(2026, 11, 14), today, fmt)).toBe('Yesterday');
    expect(dayLabel(civil(2026, 11, 20), today, fmt)).toBe('Fri 20 Nov');
    expect(dayLabel(civil(2027, 1, 1), today, fmt)).toBe('Fri 1 Jan 2027');
  });

  it('groups events under one header per day, in order', () => {
    const sections = agendaSections({
      events: [
        event({ id: 'late', title: 'Late', startWall: wall(2026, 11, 17, 18), endWall: wall(2026, 11, 17, 19) }),
        event({ id: 'b', title: 'B', startWall: wall(2026, 11, 15, 13), endWall: wall(2026, 11, 15, 14) }),
        event({ id: 'a', title: 'A', startWall: wall(2026, 11, 15, 9), endWall: wall(2026, 11, 15, 10) }),
        event({
          id: 'all',
          title: 'Holiday',
          allDay: true,
          startWall: wall(2026, 11, 15),
          endWall: wall(2026, 11, 16),
        }),
      ],
      today,
      colorOf,
      fmt,
    });
    expect(sections.map((section) => [section.title, section.isToday])).toEqual([
      ['Today', true],
      ['Tue 17 Nov', false],
    ]);
    expect(sections[0]?.data.map((row) => row.title)).toEqual(['Holiday', 'A', 'B']);
    expect(sections[0]?.data[0]?.time).toBe('All day');
  });

  it('lists a multi-day event on each day it covers', () => {
    const sections = agendaSections({
      events: [event({ title: 'Trip', startWall: wall(2026, 11, 15, 20), endWall: wall(2026, 11, 17, 8) })],
      today,
      colorOf,
      fmt,
    });
    expect(sections.map((section) => section.key)).toEqual(['20261115', '20261116', '20261117']);
    expect(sections.map((section) => section.data[0]?.time.replace(/\s/g, ' '))).toEqual([
      'From 8:00 PM',
      'All day',
      'Until 8:00 AM',
    ]);
  });

  it('is empty without events', () => {
    expect(agendaSections({ events: [], today, colorOf, fmt })).toEqual([]);
  });
});
