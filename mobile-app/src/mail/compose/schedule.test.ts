import {
  dateInputValue,
  describeSendTime,
  parseCustomTime,
  quickPicks,
  timeInputValue,
  validateSendTime,
} from '../compose-schedule';
import { makeFormatter } from '../format';
import { must } from '../test-support';
import { stepWallTime } from './schedule';

describe('stepWallTime', () => {
  const start = { date: '2030-01-31', time: '23:00' };

  it('moves by day, hour and five minutes and carries over', () => {
    expect(stepWallTime(start, 'day', 1)).toEqual({ date: '2030-02-01', time: '23:00' });
    expect(stepWallTime(start, 'day', -1)).toEqual({ date: '2030-01-30', time: '23:00' });
    expect(stepWallTime(start, 'hour', 1)).toEqual({ date: '2030-02-01', time: '00:00' });
    expect(stepWallTime({ date: '2030-03-01', time: '00:00' }, 'hour', -1)).toEqual({
      date: '2030-02-28',
      time: '23:00',
    });
    expect(stepWallTime({ date: '2030-01-03', time: '23:55' }, 'minute', 1)).toEqual({
      date: '2030-01-04',
      time: '00:00',
    });
    expect(stepWallTime({ date: '2030-01-03', time: '10:00' }, 'minute', -1)).toEqual({
      date: '2030-01-03',
      time: '09:55',
    });
  });

  it('knows leap years', () => {
    expect(stepWallTime({ date: '2032-02-28', time: '12:00' }, 'day', 1).date).toBe('2032-02-29');
    expect(stepWallTime({ date: '2031-02-28', time: '12:00' }, 'day', 1).date).toBe('2031-03-01');
  });
});

describe('schedule times in the zone of the preferences', () => {
  const zone = 'Europe/Paris';

  it('turns the stepper into an exact instant in that zone', () => {
    const wall = stepWallTime({ date: '2030-01-03', time: '23:55' }, 'minute', 1);
    expect(parseCustomTime(wall.date, wall.time, zone)).toEqual({ at: Date.UTC(2030, 0, 3, 23, 0) });
    expect(parseCustomTime('2030-07-03', '08:00', zone)).toEqual({ at: Date.UTC(2030, 6, 3, 6, 0) });
  });

  it('puts the quick choices at 08:00 and 17:00 of that zone', () => {
    const now = Date.UTC(2030, 0, 2, 10, 0);
    const picks = quickPicks(now, zone);
    expect(picks.map((pick) => pick.id)).toEqual(['later', 'tomorrow', 'monday']);
    expect(must(picks[0]).at).toBe(Date.UTC(2030, 0, 2, 16, 0));
    expect(must(picks[1]).at).toBe(Date.UTC(2030, 0, 3, 7, 0));
    expect(dateInputValue(must(picks[2]).at, zone)).toBe('2030-01-07');
    expect(timeInputValue(must(picks[2]).at, zone)).toBe('08:00');
  });

  it('shows the exact time and zone before confirming', () => {
    const formatter = makeFormatter({ SOGoTimeZone: zone });
    const text = describeSendTime(Date.UTC(2030, 0, 3, 7, 0), formatter, zone);
    expect(text).toContain('January 3, 2030');
    expect(text).toContain('Europe/Paris');
  });

  it('refuses a time that is too soon, too far or not real', () => {
    const now = Date.UTC(2030, 0, 2, 10, 0);
    expect(validateSendTime(now + 30_000, now, 168)).toBe('Choose a time at least a minute from now.');
    expect(validateSendTime(now + 200 * 3_600_000, now, 168)).toBe('Choose a time within the next 7 days.');
    expect(validateSendTime(now + 3_600_000, now, 168)).toBeNull();
    expect(parseCustomTime('2030-02-30', '08:00', zone)).toEqual({ error: 'That date or time is not valid.' });
    expect(parseCustomTime('2030-03-31', '02:30', zone)).toMatchObject({
      error: expect.stringContaining('does not exist'),
    });
  });
});
