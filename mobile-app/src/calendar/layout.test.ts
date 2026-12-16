import { civil } from './dates';
import { blockStyle, eventSegments, groupByDay, layoutColumns, minuteFromOffset } from './layout';

const wall = (y: number, m: number, d: number, h = 0, min = 0): number => Date.UTC(y, m - 1, d, h, min) / 60000;

describe('layout', () => {
  it('splits multi-day events over days', () => {
    const segments = eventSegments({
      startWall: wall(2026, 11, 13, 22),
      endWall: wall(2026, 11, 15, 1),
      allDay: false,
    });
    expect(segments.map((s) => [s.dayKey, s.startMin, s.endMin, s.first, s.last])).toEqual([
      ['20261113', 1320, 1440, true, false],
      ['20261114', 0, 1440, false, false],
      ['20261115', 0, 60, false, true],
    ]);
  });

  it('does not spill an event ending at midnight into the next day', () => {
    expect(
      eventSegments({ startWall: wall(2026, 11, 13, 22), endWall: wall(2026, 11, 14), allDay: false }),
    ).toHaveLength(1);
    const allDay = eventSegments({ startWall: wall(2026, 11, 13), endWall: wall(2026, 11, 15), allDay: true });
    expect(allDay.map((s) => s.dayKey)).toEqual(['20261113', '20261114']);
  });

  it('gives zero-length events a day', () => {
    expect(
      eventSegments({ startWall: wall(2026, 11, 13, 9), endWall: wall(2026, 11, 13, 9), allDay: false }),
    ).toHaveLength(1);
  });

  it('groups events by day with all-day first', () => {
    const events = [
      { key: 'b', title: 'B', startWall: wall(2026, 11, 13, 10), endWall: wall(2026, 11, 13, 11), allDay: false },
      { key: 'a', title: 'A', startWall: wall(2026, 11, 13), endWall: wall(2026, 11, 14), allDay: true },
      { key: 'c', title: 'C', startWall: wall(2026, 11, 13, 9), endWall: wall(2026, 11, 13, 9, 30), allDay: false },
      { key: 'x', title: 'X', startWall: wall(2026, 12, 25, 9), endWall: wall(2026, 12, 25, 10), allDay: false },
    ];
    const groups = groupByDay(events, civil(2026, 11, 9), civil(2026, 11, 15));
    expect(groups.get('20261113')?.map((entry) => entry.event.key)).toEqual(['a', 'c', 'b']);
    expect(groups.has('20261225')).toBe(false);
  });

  it('places overlapping events side by side', () => {
    const result = layoutColumns([
      { key: 'a', startMin: 540, endMin: 600 },
      { key: 'b', startMin: 560, endMin: 620 },
      { key: 'c', startMin: 600, endMin: 660 },
      { key: 'd', startMin: 900, endMin: 960 },
    ]);
    expect(result.get('a')).toEqual({ column: 0, columns: 2 });
    expect(result.get('b')).toEqual({ column: 1, columns: 2 });
    expect(result.get('c')).toEqual({ column: 0, columns: 2 });
    expect(result.get('d')).toEqual({ column: 0, columns: 1 });
  });

  it('treats very short events as 15 minutes when checking overlap', () => {
    const result = layoutColumns([
      { key: 'a', startMin: 600, endMin: 600 },
      { key: 'b', startMin: 605, endMin: 610 },
    ]);
    expect(result.get('a')?.columns).toBe(2);
  });

  it('turns a tap into snapped minutes', () => {
    expect(minuteFromOffset(120, 1152, 15)).toBe(150);
    expect(minuteFromOffset(5000, 1152, 15)).toBe(1425);
    expect(minuteFromOffset(-5, 1152, 15)).toBe(0);
  });

  it('positions a block as percentages of the grid', () => {
    expect(blockStyle({ startMin: 540, endMin: 600 }, { column: 1, columns: 2 }, 480, 1080)).toEqual({
      top: 10,
      height: 10,
      left: 50,
      width: 50,
    });
  });
});
