import { civil } from '../dates';
import { makeCalendarFormat } from '../format';
import { buildTimeGrid, foldAllDay, scrollMinute, slotAt } from './grid-model';
import { event, fmt, wall } from './fixtures';
import { eventRow } from './row-model';
import { must } from '@/mail/test-support';

const days = [civil(2026, 11, 15), civil(2026, 11, 16)];
const today = civil(2026, 11, 15);
const colorOf = (pid: string): string => (pid === 'work' ? '#2EAE82' : '#8653ED');

function grid(events = [event()], nowMinute = 600) {
  return buildTimeGrid({ days, events, today, nowMinute, colorOf, fmt });
}

describe('time grid', () => {
  it('places overlapping events side by side and lone events at full width', () => {
    const model = grid([
      event({ id: 'a', title: 'A', startWall: wall(2026, 11, 15, 9), endWall: wall(2026, 11, 15, 10) }),
      event({ id: 'b', title: 'B', startWall: wall(2026, 11, 15, 9, 30), endWall: wall(2026, 11, 15, 10, 30) }),
      event({ id: 'c', title: 'C', startWall: wall(2026, 11, 15, 13), endWall: wall(2026, 11, 15, 14) }),
    ]);
    const [a, b, c] = must(model.days[0]).blocks;
    expect([a?.left, a?.width]).toEqual([0, 50]);
    expect([b?.left, b?.width]).toEqual([50, 50]);
    expect([c?.left, c?.width]).toEqual([0, 100]);
    expect(a?.top).toBeCloseTo(37.5);
    expect(a?.height).toBeCloseTo(100 / 24);
    expect(a?.row.color).toBe('#8653ED');
  });

  it('draws a timed event that crosses midnight in both columns', () => {
    const model = grid([event({ startWall: wall(2026, 11, 15, 22), endWall: wall(2026, 11, 16, 2) })]);
    expect(model.days.map((day) => day.blocks.map((block) => [block.startMin, block.endMin]))).toEqual([
      [[1320, 1440]],
      [[0, 120]],
    ]);
  });

  it('keeps all-day events out of the grid and reports them', () => {
    const model = grid([event({ allDay: true, startWall: wall(2026, 11, 15), endWall: wall(2026, 11, 16) })]);
    expect(model.hasAllDay).toBe(true);
    expect(must(model.days[0]).blocks).toHaveLength(0);
    expect(must(model.days[0]).allDay.map((row) => row.time)).toEqual(['All day']);
    expect(grid([]).hasAllDay).toBe(false);
  });

  it('puts the current-time line on today only', () => {
    const model = grid();
    expect(model.days[0]?.isToday).toBe(true);
    expect(model.days[0]?.nowPercent).toBeCloseTo((600 / 1440) * 100);
    expect(model.days[1]?.nowPercent).toBeNull();
  });

  it('labels the 24 hours and the day headers', () => {
    const model = grid();
    expect(model.hours).toHaveLength(24);
    expect(model.hours[9]?.label.replace(/\s/g, ' ')).toBe('9 AM');
    expect(model.days[0]).toMatchObject({ weekday: 'Sun', number: 15, label: 'Sunday, November 15, today' });
    expect(model.days[1]).toMatchObject({ weekday: 'Mon', number: 16, label: 'Monday, November 16' });
  });

  it('labels the rail with the hour only, whatever the time pattern', () => {
    const custom = makeCalendarFormat({ SOGoTimeFormat: '%I:%M %p' });
    const model = buildTimeGrid({ days, events: [], today, nowMinute: 0, colorOf, fmt: custom });
    expect(model.hours[8]?.label.replace(/\s/g, ' ')).toBe('8 AM');
    expect(model.hours[13]?.label.replace(/\s/g, ' ')).toBe('1 PM');
    const clock = makeCalendarFormat({ SOGoTimeFormat: '%H:%M' });
    expect(buildTimeGrid({ days, events: [], today, nowMinute: 0, colorOf, fmt: clock }).hours[8]?.label).toBe('08');
  });

  it('scrolls to just before the first event or the start of the working day', () => {
    const at = (hour: number) => event({ startWall: wall(2026, 11, 15, hour), endWall: wall(2026, 11, 15, hour + 1) });
    expect(scrollMinute(grid([]), 480)).toBe(450);
    expect(scrollMinute(grid([at(14)]), 480)).toBe(450);
    expect(scrollMinute(grid([at(6)]), 480)).toBe(330);
    expect(scrollMinute(grid([]), 0)).toBe(0);
  });

  it('turns a tap into a day and a time snapped to half an hour', () => {
    expect(slotAt(today, 560, 1344)).toEqual({ day: today, time: '10:00' });
    expect(slotAt(today, 590, 1344).time).toBe('10:30');
    expect(slotAt(today, -20, 1344).time).toBe('00:00');
    expect(slotAt(today, 1344, 1344).time).toBe('23:30');
  });

  it('folds long all-day lists', () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map((id) =>
      eventRow(
        {
          event: event({ id, allDay: true }),
          segment: { day: today, dayKey: '20261115', startMin: 0, endMin: 1440, first: true, last: true },
        },
        '#8653ED',
        fmt,
      ),
    );
    expect(foldAllDay(rows)).toMatchObject({ hidden: 2 });
    expect(foldAllDay(rows).shown).toHaveLength(3);
    expect(foldAllDay(rows.slice(0, 2))).toMatchObject({ hidden: 0 });
  });
});
