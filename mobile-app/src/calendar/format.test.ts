import { civil } from './dates';
import { makeCalendarFormat } from './format';

const wall = (h: number, min = 0, day = 13): number => Date.UTC(2026, 10, day, h, min) / 60000;

describe('calendar format', () => {
  const format = makeCalendarFormat({});

  it('formats times and dates in the zone of the civil date', () => {
    expect(format.time(wall(15, 30))).toMatch(/^3:30\s?PM$/);
    expect(format.hour(wall(8))).toMatch(/^8\s?AM$/);
    expect(format.shortTime(wall(9, 30))).toBe('9:30a');
    expect(format.weekdayLong(civil(2026, 11, 13))).toBe('Friday');
    expect(format.monthYear(civil(2026, 11, 13))).toBe('November 2026');
    expect(format.dayMonth(civil(2026, 11, 13))).toBe('Nov 13');
    expect(format.weekRange(civil(2026, 11, 9), civil(2026, 11, 15))).toBe('Nov 9 to Nov 15, 2026');
  });

  it('labels the times of an event', () => {
    const allDay = { allDay: true, startWall: wall(0), endWall: wall(0, 0, 14) };
    expect(format.eventTimes(allDay)).toBe('All day');
    expect(format.eventTimes({ allDay: false, startWall: wall(9), endWall: wall(10) })).toMatch(
      /^9:00\s?AM to 10:00\s?AM$/,
    );
    expect(format.eventTimes({ allDay: false, startWall: wall(22), endWall: wall(1, 0, 14) })).toMatch(
      /Nov 13, 2026 10:00\s?PM to Nov 14, 2026 1:00\s?AM/,
    );
  });

  it('honours the date and time patterns of the preferences', () => {
    const custom = makeCalendarFormat({
      SOGoTimeFormat: '%H:%M',
      SOGoShortDateFormat: '%d/%m/%Y',
      SOGoLanguage: 'German',
    });
    expect(custom.time(wall(15, 30))).toBe('15:30');
    expect(custom.shortDate(civil(2026, 11, 13))).toBe('13/11/2026');
    expect(custom.language).toBe('de');
    expect(custom.weekdayLong(civil(2026, 11, 13))).toBe('Freitag');
  });
});
