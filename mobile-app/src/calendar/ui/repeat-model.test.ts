import { civil } from '../dates';
import { defaultRepeat, describeRepeat, repeatFromPreset } from '../recurrence';
import {
  monthWeekdayChoice,
  setCount,
  setEnd,
  setEvery,
  setMonthMode,
  setUnit,
  startCustom,
  toggleWeekday,
  weekdayCode,
} from './repeat-model';

const sunday = civil(2026, 11, 15);

describe('custom repeat', () => {
  it('starts every week on the weekday of the event, or from the rule already there', () => {
    expect(startCustom(defaultRepeat(), sunday)).toMatchObject({ frequency: 'weekly', interval: 1, days: ['SU'] });
    expect(startCustom(repeatFromPreset('weekly'), sunday).days).toEqual(['SU']);
    expect(startCustom(repeatFromPreset('biweekly'), sunday)).toMatchObject({ interval: 2, days: ['SU'] });
    expect(startCustom(repeatFromPreset('monthly'), sunday)).toMatchObject({ frequency: 'monthly', days: [] });
  });

  it('changes the unit and picks the start weekday for weeks', () => {
    expect(setUnit(repeatFromPreset('daily'), 'weekly', civil(2026, 11, 18)).days).toEqual(['WE']);
    expect(setUnit(repeatFromPreset('weekly'), 'monthly', sunday).frequency).toBe('monthly');
  });

  it('keeps the interval and the count in range', () => {
    expect(setEvery(defaultRepeat(), 0).interval).toBe(1);
    expect(setEvery(defaultRepeat(), 250).interval).toBe(99);
    expect(setCount(defaultRepeat(), 0).count).toBe(1);
    expect(setCount(defaultRepeat(), 5000).count).toBe(999);
  });

  it('toggles weekdays and keeps them in week order', () => {
    let repeat = startCustom(defaultRepeat(), sunday);
    repeat = toggleWeekday(toggleWeekday(repeat, 'FR'), 'MO');
    expect(repeat.days).toEqual(['SU', 'MO', 'FR']);
    expect(toggleWeekday(repeat, 'SU').days).toEqual(['MO', 'FR']);
  });

  it('repeats on the same weekday of the month as the start', () => {
    expect(monthWeekdayChoice(civil(2026, 11, 10))).toEqual({ occurrence: '2', day: 'TU' });
    expect(monthWeekdayChoice(civil(2026, 11, 1))).toEqual({ occurrence: '1', day: 'SU' });
    expect(monthWeekdayChoice(civil(2026, 11, 27))).toEqual({ occurrence: '-1', day: 'FR' });
    const monthly = setMonthMode(setUnit(defaultRepeat(), 'monthly', sunday), 'byday', civil(2026, 11, 10));
    expect(describeRepeat(monthly)).toBe('Every month on the second Tuesday');
    expect(setMonthMode(monthly, 'same', sunday).monthMode).toBe('same');
  });

  it('ends after a count or on a date a month after the start', () => {
    const base = setUnit(defaultRepeat(), 'daily', sunday);
    expect(setEnd(base, 'count', sunday).end).toBe('count');
    expect(setEnd(base, 'until', sunday)).toMatchObject({ end: 'until', until: '2026-12-15' });
    expect(setEnd({ ...base, until: '2027-01-01' }, 'until', sunday).until).toBe('2027-01-01');
  });

  it('names weekdays by code', () => {
    expect(weekdayCode(civil(2026, 11, 16))).toBe('MO');
  });
});
