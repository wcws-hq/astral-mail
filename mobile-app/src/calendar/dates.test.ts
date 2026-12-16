import {
  addMonths,
  beginOfWeek,
  civil,
  dayKey,
  isoDay,
  monthGrid,
  parseDay,
  parseViewDate,
  visibleWeekdays,
  wallMinutes,
  weekNumber,
} from './dates';
import { must } from '@/mail/test-support';

const iso = (date: Date | undefined): string => isoDay(must(date, 'date'));

describe('dates', () => {
  it('parses and formats civil dates', () => {
    expect(dayKey(must(parseDay('2026-11-13T10:00+00:00')))).toBe('20261113');
    expect(iso(parseDay('20261113') ?? undefined)).toBe('2026-11-13');
    expect(parseDay('2026-02-30')).toBeNull();
    expect(parseDay('nope')).toBeNull();
  });

  it('keeps a year below 1000 as written, as a date field reports it while the year is typed', () => {
    expect(isoDay(civil(2, 11, 18))).toBe('0002-11-18');
    expect(iso(parseDay('0020-11-18') ?? undefined)).toBe('0020-11-18');
    expect(dayKey(must(parseDay('0202-11-18')))).toBe('02021118');
    expect(isoDay(civil(2026, 14, 1))).toBe('2027-02-01');
  });

  it('clamps month arithmetic', () => {
    expect(isoDay(addMonths(civil(2026, 1, 31), 1))).toBe('2026-02-28');
  });

  it('wall minutes follow the zone', () => {
    const epoch = Date.UTC(2026, 10, 13, 15, 0) / 1000;
    expect(wallMinutes(epoch, 'UTC')).toBe(Date.UTC(2026, 10, 13, 15, 0) / 60000);
    expect(wallMinutes(epoch, 'Asia/Tokyo')).toBe(Date.UTC(2026, 10, 14, 0, 0) / 60000);
  });

  it('parses view dates in the user zone', () => {
    const parsed = must(parseViewDate('2026-11-13T10:30+00:00'));
    expect(isoDay(parsed.date)).toBe('2026-11-13');
    expect(parsed.time).toBe('10:30');
  });
});

describe('week and month grids', () => {
  it('starts weeks on the chosen day', () => {
    expect(isoDay(beginOfWeek(civil(2026, 11, 13), 0))).toBe('2026-11-08');
    expect(isoDay(beginOfWeek(civil(2026, 11, 13), 1))).toBe('2026-11-09');
    expect(isoDay(beginOfWeek(civil(2026, 11, 15), 1))).toBe('2026-11-09');
  });

  it('builds month grids with whole weeks', () => {
    const sunday = monthGrid(civil(2026, 11, 13), 0);
    expect(sunday).toHaveLength(5);
    expect(iso(sunday[0]?.[0])).toBe('2026-11-01');
    expect(iso(sunday[4]?.[6])).toBe('2026-12-05');
    const monday = monthGrid(civil(2026, 11, 13), 1);
    expect(iso(monday[0]?.[0])).toBe('2026-10-26');
    expect(monday).toHaveLength(6);
    expect(iso(monday[5]?.[0])).toBe('2026-11-30');
    for (const week of monday) expect(week).toHaveLength(7);
    expect(monthGrid(civil(2026, 2, 1), 1)).toHaveLength(5);
    expect(monthGrid(civil(2026, 2, 1), 0)).toHaveLength(4);
  });

  it('honours the visible weekdays preference', () => {
    expect(visibleWeekdays(['MO', 'TU', 'WE', 'TH', 'FR'], 1)).toEqual([1, 2, 3, 4, 5]);
    expect(visibleWeekdays(['MO', 'FR', 'SU'], 0)).toEqual([0, 1, 5]);
    expect(visibleWeekdays([], 1)).toEqual([1, 2, 3, 4, 5, 6, 0]);
  });

  it('numbers weeks by SOGo first-week-of-year rules', () => {
    const rules = (firstWeekOfYear: string, firstDayOfWeek = 1) => ({ firstDayOfWeek, firstWeekOfYear });
    expect(weekNumber(civil(2026, 11, 9), rules('First4DayWeek'))).toBe(46);
    expect(weekNumber(civil(2026, 1, 5), rules('First4DayWeek'))).toBe(2);
    expect(weekNumber(civil(2025, 12, 29), rules('First4DayWeek'))).toBe(1);
    expect(weekNumber(civil(2025, 12, 29), rules('January1'))).toBe(1);
    expect(weekNumber(civil(2026, 1, 5), rules('January1'))).toBe(2);
    expect(weekNumber(civil(2026, 1, 5), rules('FirstFullWeek'))).toBe(1);
    expect(weekNumber(civil(2025, 12, 29), rules('FirstFullWeek'))).toBe(52);
  });
});
