import { civil } from '../dates';
import { must } from '@/mail/test-support';
import type { CalendarSettings } from '../settings';
import { buildMonth } from './month-model';
import { event, fmt, plain, settings, wall } from './fixtures';

const colors: Record<string, string> = { personal: '#8653ED', work: '#2EAE82', team: '#5C9FEA', other: '#E4577D' };
const colorOf = (pid: string): string => colors[pid] ?? '#AAAAAA';
const today = civil(2026, 11, 15);

function month(events = [event()], patch: Partial<CalendarSettings> = {}, selected = today) {
  return buildMonth({ date: civil(2026, 11, 1), selected, today, events, colorOf, settings: settings(patch), fmt });
}

describe('month grid', () => {
  it('draws the weeks that touch the month, starting on the first day of the week', () => {
    const sunday = month();
    expect(sunday.weeks).toHaveLength(5);
    expect(sunday.weekdays.map((item) => item.label)).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
    expect(must(sunday.weeks[0]).cells[0]?.number).toBe(1);

    const monday = month([event()], { firstDay: 1, weekdays: [1, 2, 3, 4, 5, 6, 0] });
    expect(monday.weeks).toHaveLength(6);
    expect(monday.weekdays[0]?.label).toBe('Mon');
    expect(must(monday.weeks[0]).cells[0]?.number).toBe(26);
  });

  it('leaves out the weekdays the person hides', () => {
    const workweek = month([event()], { weekdays: [1, 2, 3, 4, 5] });
    expect(workweek.weekdays.map((item) => item.label)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    expect(workweek.weeks.every((week) => week.cells.length === 5)).toBe(true);
    expect(workweek.weeks.flatMap((week) => week.cells).some((cell) => cell.day.getUTCDay() === 0)).toBe(false);
  });

  it('numbers the weeks by the first week of the year rule', () => {
    expect(month().weeks.map((week) => week.weekNumber)).toEqual([45, 46, 47, 48, 49]);
  });

  it('marks today, the selected day and days of other months', () => {
    const cells = month([], {}, civil(2026, 11, 20)).weeks.flatMap((week) => week.cells);
    const find = (day: number, inMonth = true) =>
      must(cells.find((cell) => cell.number === day && cell.inMonth === inMonth));
    expect(find(15).isToday).toBe(true);
    expect(find(15).isSelected).toBe(false);
    expect(find(20).isSelected).toBe(true);
    expect(find(2, false).inMonth).toBe(false);
    expect(find(15).label).toBe('Sunday, November 15, no events, today');
  });

  it('puts a dot in the color of each event, up to three, and a plus for more', () => {
    const events = [
      event({ id: 'a', pid: 'personal' }),
      event({ id: 'b', pid: 'work' }),
      event({ id: 'c', pid: 'team' }),
      event({ id: 'd', pid: 'other' }),
    ];
    const cell = must(
      month(events)
        .weeks.flatMap((week) => week.cells)
        .find((item) => item.isToday),
    );
    expect(cell.dots).toEqual(['#8653ED', '#2EAE82', '#5C9FEA']);
    expect(cell.more).toBe(true);
    expect(cell.label).toBe('Sunday, November 15, 4 events, today');
    const two = must(
      month(events.slice(0, 1))
        .weeks.flatMap((week) => week.cells)
        .find((item) => item.isToday),
    );
    expect(two.more).toBe(false);
    expect(two.label).toBe('Sunday, November 15, 1 event, today');
  });

  it('shows a multi-day event on every day and an all-day event only on its days', () => {
    const events = [
      event({ id: 'trip', startWall: wall(2026, 11, 14, 22), endWall: wall(2026, 11, 16, 2) }),
      event({ id: 'day', pid: 'work', allDay: true, startWall: wall(2026, 11, 20), endWall: wall(2026, 11, 21) }),
    ];
    const cells = month(events).weeks.flatMap((week) => week.cells);
    const withDots = cells.filter((cell) => cell.dots.length > 0).map((cell) => cell.number);
    expect(withDots).toEqual([14, 15, 16, 20]);
    expect(plain(must(cells.find((cell) => cell.number === 20)).label)).toContain('1 event');
  });
});
