import { civil, isoDay } from './dates';
import { VIEWS, VIEW_LABELS, parseCalendarParams, stepDate, switchDate } from './route';

const today = civil(2026, 11, 10);

describe('calendar route', () => {
  it('reads view and date params', () => {
    expect(parseCalendarParams(undefined, undefined, today)).toEqual({ view: 'month', date: today });
    expect(parseCalendarParams('week', '20261201', today).view).toBe('week');
    expect(isoDay(parseCalendarParams('day', '20261201', today).date)).toBe('2026-12-01');
    expect(parseCalendarParams('bogus', 'x', today)).toEqual({ view: 'month', date: today });
    expect(parseCalendarParams('tasks', undefined, today).view).toBe('month');
  });

  it('has the four views with labels', () => {
    expect(VIEWS).toEqual(['month', 'week', 'day', 'agenda']);
    expect(VIEWS.map((view) => VIEW_LABELS[view])).toEqual(['Month', 'Week', 'Day', 'Agenda']);
  });

  it('steps by one period', () => {
    expect(isoDay(stepDate('month', civil(2026, 11, 1), 1, 0))).toBe('2026-12-01');
    expect(isoDay(stepDate('month', civil(2026, 1, 31), -1, 0))).toBe('2025-12-01');
    expect(isoDay(stepDate('week', civil(2026, 11, 11), 1, 1))).toBe('2026-11-16');
    expect(isoDay(stepDate('day', civil(2026, 11, 11), -1, 1))).toBe('2026-11-10');
    expect(isoDay(stepDate('agenda', civil(2026, 11, 11), 1, 1))).toBe('2026-11-12');
  });

  it('hands the selected day to views that hold no date', () => {
    const first = civil(2026, 11, 1);
    const selected = civil(2026, 11, 13);
    expect(switchDate('month', first, selected)).toBe(selected);
    expect(switchDate('agenda', first, selected)).toBe(selected);
    expect(switchDate('week', first, selected)).toBe(first);
    expect(switchDate('day', first, selected)).toBe(first);
  });
});
