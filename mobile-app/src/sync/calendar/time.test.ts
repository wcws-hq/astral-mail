import {
  allDayFromNative,
  allDayToNative,
  epochToDay,
  epochToWall,
  shiftDay,
  syncWindow,
  timedFromNative,
  timedToNative,
  wallToEpoch,
  weekdayOf,
  type Platform,
} from './time';

const iso = (epoch: number): string => new Date(epoch).toISOString();
const BERLIN = 'Europe/Berlin';
const NEW_YORK = 'America/New_York';
const KOLKATA = 'Asia/Kolkata';

describe('wall time and instants', () => {
  it('converts in UTC, Berlin, New York and Kolkata, winter and summer', () => {
    expect(iso(wallToEpoch('2030-01-15T09:00', 'UTC'))).toBe('2030-01-15T09:00:00.000Z');
    expect(iso(wallToEpoch('2030-01-15T09:00', BERLIN))).toBe('2030-01-15T08:00:00.000Z');
    expect(iso(wallToEpoch('2030-07-15T09:00', BERLIN))).toBe('2030-07-15T07:00:00.000Z');
    expect(iso(wallToEpoch('2030-01-15T09:00', NEW_YORK))).toBe('2030-01-15T14:00:00.000Z');
    expect(iso(wallToEpoch('2030-07-15T09:00', NEW_YORK))).toBe('2030-07-15T13:00:00.000Z');
    expect(iso(wallToEpoch('2030-01-15T09:00', KOLKATA))).toBe('2030-01-15T03:30:00.000Z');
    expect(iso(wallToEpoch('2030-01-15T00:15', KOLKATA))).toBe('2030-01-14T18:45:00.000Z');
  });

  it('reads an instant back as the same wall time in every zone', () => {
    for (const zone of ['UTC', BERLIN, NEW_YORK, KOLKATA, 'Pacific/Auckland']) {
      for (const wall of ['2030-01-15T09:00', '2030-07-15T23:59', '2030-12-31T00:00', '2030-02-28T12:30']) {
        expect(epochToWall(wallToEpoch(wall, zone), zone)).toBe(wall);
      }
    }
  });

  it('treats a date without a time as midnight', () => {
    expect(wallToEpoch('2030-01-15', BERLIN)).toBe(wallToEpoch('2030-01-15T00:00', BERLIN));
  });

  it('moves a time that does not exist (the clocks jump forward) to the same reading an hour on', () => {
    expect(iso(wallToEpoch('2030-03-10T02:30', NEW_YORK))).toBe('2030-03-10T07:30:00.000Z');
    expect(epochToWall(wallToEpoch('2030-03-10T02:30', NEW_YORK), NEW_YORK)).toBe('2030-03-10T03:30');
    expect(iso(wallToEpoch('2030-03-31T02:30', BERLIN))).toBe('2030-03-31T01:30:00.000Z');
    expect(epochToWall(wallToEpoch('2030-03-31T02:30', BERLIN), BERLIN)).toBe('2030-03-31T03:30');
  });

  it('takes one of the two instants when the clocks fall back, and reads it back unchanged', () => {
    expect(['2030-11-03T05:30:00.000Z', '2030-11-03T06:30:00.000Z']).toContain(
      iso(wallToEpoch('2030-11-03T01:30', NEW_YORK)),
    );
    expect(['2030-10-27T00:30:00.000Z', '2030-10-27T01:30:00.000Z']).toContain(
      iso(wallToEpoch('2030-10-27T02:30', BERLIN)),
    );
    expect(epochToWall(wallToEpoch('2030-11-03T01:30', NEW_YORK), NEW_YORK)).toBe('2030-11-03T01:30');
    expect(epochToWall(wallToEpoch('2030-10-27T02:30', BERLIN), BERLIN)).toBe('2030-10-27T02:30');
  });

  it('keeps wall times on both sides of a change day exact', () => {
    for (const wall of [
      '2030-03-10T01:59',
      '2030-03-10T03:00',
      '2030-03-10T23:30',
      '2030-11-03T00:30',
      '2030-11-03T03:00',
    ]) {
      expect(epochToWall(wallToEpoch(wall, NEW_YORK), NEW_YORK)).toBe(wall);
    }
  });

  it('rejects text that is not a date', () => {
    expect(() => wallToEpoch('tomorrow', BERLIN)).toThrow();
    expect(() => wallToEpoch('2030-02-30T10:00', BERLIN)).toThrow();
    expect(() => wallToEpoch('2030-02-10T25:00', BERLIN)).toThrow();
  });

  it('finds days and weekdays', () => {
    expect(epochToDay(Date.UTC(2030, 0, 15, 23, 30), BERLIN)).toBe('2030-01-16');
    expect(shiftDay('2030-02-28', 1)).toBe('2030-03-01');
    expect(shiftDay('2030-01-01', -1)).toBe('2029-12-31');
    expect(weekdayOf('2030-06-12')).toBe(3);
    expect(weekdayOf('2030-06-16T10:00')).toBe(0);
  });
});

describe('sync window', () => {
  it('reaches 30 days back and 365 days ahead of today in the SOGo zone', () => {
    const window = syncWindow(new Date(Date.UTC(2030, 5, 10, 10, 0)), BERLIN);
    expect(window.first.toISOString().slice(0, 10)).toBe('2030-05-11');
    expect(window.last.toISOString().slice(0, 10)).toBe('2031-06-10');
    expect(window.from.toISOString()).toBe('2030-05-10T22:00:00.000Z');
    expect(window.to.toISOString()).toBe('2031-06-10T22:00:00.000Z');
  });

  it('counts today by the zone, not by UTC', () => {
    const late = new Date(Date.UTC(2030, 5, 10, 23, 30));
    expect(syncWindow(late, BERLIN).first.toISOString().slice(0, 10)).toBe('2030-05-12');
    expect(syncWindow(late, NEW_YORK).first.toISOString().slice(0, 10)).toBe('2030-05-11');
  });
});

describe('timed events', () => {
  it('are written as instants with the SOGo zone and read back as the same wall times', () => {
    const span = timedToNative('2030-06-12T09:00', '2030-06-12T10:30', BERLIN);
    expect(span.start.toISOString()).toBe('2030-06-12T07:00:00.000Z');
    expect(span.end.toISOString()).toBe('2030-06-12T08:30:00.000Z');
    expect(span.timeZone).toBe(BERLIN);
    expect(timedFromNative(span.start, span.end, BERLIN)).toEqual({
      start: '2030-06-12T09:00',
      end: '2030-06-12T10:30',
    });
  });

  it('read back in the SOGo zone whatever zone the phone is in', () => {
    const { start, end } = timedToNative('2030-01-12T23:30', '2030-01-13T00:30', KOLKATA);
    expect(timedFromNative(start, end, KOLKATA)).toEqual({ start: '2030-01-12T23:30', end: '2030-01-13T00:30' });
  });
});

describe('all-day events', () => {
  const DEVICE_ZONES = [
    'UTC',
    BERLIN,
    NEW_YORK,
    KOLKATA,
    'Pacific/Auckland',
    'Pacific/Kiritimati',
    'Pacific/Pago_Pago',
  ];
  const PLATFORMS: Platform[] = ['ios', 'android'];

  it('round trip exactly on both platforms in every phone zone, for one and for several days', () => {
    for (const platform of PLATFORMS) {
      for (const zone of DEVICE_ZONES) {
        for (const [start, end] of [
          ['2030-06-12', '2030-06-12'],
          ['2030-06-12', '2030-06-14'],
          ['2030-12-31', '2031-01-02'],
          ['2030-02-28', '2030-03-01'],
        ] as const) {
          const span = allDayToNative(start, end, platform, zone);
          expect(allDayFromNative(span.start, span.end, platform, zone)).toEqual({ start, end });
        }
      }
    }
  });

  it('round trip on the days the clocks change', () => {
    for (const [zone, start, end] of [
      [NEW_YORK, '2030-03-10', '2030-03-10'],
      [NEW_YORK, '2030-11-03', '2030-11-04'],
      [BERLIN, '2030-03-31', '2030-03-31'],
      [BERLIN, '2030-10-27', '2030-10-28'],
      ['America/Sao_Paulo', '2018-11-04', '2018-11-04'],
    ] as const) {
      const span = allDayToNative(start, end, 'ios', zone);
      expect(allDayFromNative(span.start, span.end, 'ios', zone)).toEqual({ start, end });
    }
  });

  it('on iOS run from midnight of the first day to the last second of the last day on the phone clock, with no zone', () => {
    const span = allDayToNative('2030-06-12', '2030-06-13', 'ios', NEW_YORK);
    expect(span.start.toISOString()).toBe('2030-06-12T04:00:00.000Z');
    expect(span.end.toISOString()).toBe('2030-06-14T03:59:59.000Z');
    expect(span.timeZone).toBeNull();
  });

  it('on Android run from UTC midnight to the UTC midnight after the last day, in the zone UTC', () => {
    const span = allDayToNative('2030-06-12', '2030-06-13', 'android', NEW_YORK);
    expect(span.start.toISOString()).toBe('2030-06-12T00:00:00.000Z');
    expect(span.end.toISOString()).toBe('2030-06-14T00:00:00.000Z');
    expect(span.timeZone).toBe('UTC');
  });

  it('are read back whichever way another app ended them', () => {
    const at = (text: string) => new Date(wallToEpoch(text, NEW_YORK));
    // Exclusive end at the midnight after the last day.
    expect(allDayFromNative(at('2030-06-12'), at('2030-06-14'), 'ios', NEW_YORK)).toEqual({
      start: '2030-06-12',
      end: '2030-06-13',
    });
    // An end on the last second of the last day.
    expect(allDayFromNative(at('2030-06-12'), at('2030-06-13T23:59'), 'ios', NEW_YORK)).toEqual({
      start: '2030-06-12',
      end: '2030-06-13',
    });
    // A one day event that starts and ends at the same midnight.
    expect(allDayFromNative(at('2030-06-12'), at('2030-06-12'), 'ios', NEW_YORK)).toEqual({
      start: '2030-06-12',
      end: '2030-06-12',
    });
    // An end before the start never makes the event end before it begins.
    expect(allDayFromNative(at('2030-06-12'), at('2030-06-10'), 'ios', NEW_YORK)).toEqual({
      start: '2030-06-12',
      end: '2030-06-12',
    });
    const utc = (text: string) => new Date(`${text}T00:00:00.000Z`);
    expect(allDayFromNative(utc('2030-06-12'), utc('2030-06-13'), 'android', NEW_YORK)).toEqual({
      start: '2030-06-12',
      end: '2030-06-12',
    });
    expect(allDayFromNative(utc('2030-06-12'), utc('2030-06-12'), 'android', NEW_YORK)).toEqual({
      start: '2030-06-12',
      end: '2030-06-12',
    });
  });

  it('keep their days when the phone moves to another zone (floating on iOS)', () => {
    const span = allDayToNative('2030-06-12', '2030-06-12', 'ios', BERLIN);
    expect(allDayFromNative(span.start, span.end, 'ios', BERLIN)).toEqual({ start: '2030-06-12', end: '2030-06-12' });
    // The same floating event after the phone flew to New York is midnight to 23:59:59 on the New York clock.
    const moved = allDayToNative('2030-06-12', '2030-06-12', 'ios', NEW_YORK);
    expect(allDayFromNative(moved.start, moved.end, 'ios', NEW_YORK)).toEqual({
      start: '2030-06-12',
      end: '2030-06-12',
    });
  });
});
