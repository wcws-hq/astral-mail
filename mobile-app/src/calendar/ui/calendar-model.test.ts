import { civil } from '../dates';
import {
  clockIn,
  periodDate,
  periodTitle,
  stepLabel,
  stepState,
  visibleRange,
  type CalendarState,
} from './calendar-model';
import { fmt } from './fixtures';

const state = (view: CalendarState['view'], selected: Date): CalendarState => ({ view, selected });

describe('calendar state', () => {
  it('derives the period on show from the selected day', () => {
    const selected = civil(2026, 11, 15);
    expect(periodDate(state('month', selected), 0)).toEqual(civil(2026, 11, 1));
    expect(periodDate(state('week', selected), 0)).toEqual(civil(2026, 11, 15));
    expect(periodDate(state('week', selected), 1)).toEqual(civil(2026, 11, 9));
    expect(periodDate(state('day', selected), 1)).toEqual(selected);
    expect(periodDate(state('agenda', selected), 1)).toEqual(selected);
  });

  it('steps by a month, a week or a day and takes the selected day along', () => {
    expect(stepState(state('month', civil(2027, 1, 31)), 1).selected).toEqual(civil(2027, 2, 28));
    expect(stepState(state('month', civil(2026, 11, 15)), -1).selected).toEqual(civil(2026, 10, 15));
    expect(stepState(state('week', civil(2026, 11, 15)), 1).selected).toEqual(civil(2026, 11, 22));
    expect(stepState(state('day', civil(2026, 11, 15)), -1).selected).toEqual(civil(2026, 11, 14));
  });

  it('does not step the agenda', () => {
    const agenda = state('agenda', civil(2026, 11, 15));
    expect(stepState(agenda, 1)).toBe(agenda);
  });
});

describe('visible range', () => {
  it('covers every week that touches the month', () => {
    expect(visibleRange('month', civil(2026, 11, 1), 0)).toEqual({
      first: civil(2026, 11, 1),
      last: civil(2026, 12, 5),
    });
    expect(visibleRange('month', civil(2026, 11, 1), 1)).toEqual({
      first: civil(2026, 10, 26),
      last: civil(2026, 12, 6),
    });
  });

  it('covers a week or a day, and nothing for the agenda', () => {
    expect(visibleRange('week', civil(2026, 11, 9), 1)).toEqual({
      first: civil(2026, 11, 9),
      last: civil(2026, 11, 15),
    });
    expect(visibleRange('day', civil(2026, 11, 9), 1)).toEqual({ first: civil(2026, 11, 9), last: civil(2026, 11, 9) });
    expect(visibleRange('agenda', civil(2026, 11, 9), 1)).toBeNull();
  });
});

describe('period title', () => {
  it('names the month, the week, the day and the agenda', () => {
    expect(periodTitle('month', civil(2026, 11, 1), fmt)).toBe('November 2026');
    expect(periodTitle('week', civil(2026, 11, 8), fmt)).toBe('Nov 8 to 14');
    expect(periodTitle('week', civil(2026, 10, 26), fmt)).toBe('Oct 26 to Nov 1');
    expect(periodTitle('day', civil(2026, 11, 15), fmt)).toBe('Sunday 15 Nov');
    expect(periodTitle('agenda', civil(2026, 11, 15), fmt)).toBe('Agenda');
  });

  it('labels the arrows', () => {
    expect(stepLabel('month', -1)).toBe('Previous month');
    expect(stepLabel('week', 1)).toBe('Next week');
  });
});

describe('clock', () => {
  it('reads today and the minute in the time zone of the person', () => {
    const now = Date.UTC(2026, 10, 15, 23, 30);
    expect(clockIn(now, 'UTC')).toEqual({ today: civil(2026, 11, 15), minute: 1410 });
    expect(clockIn(now, 'Pacific/Auckland')).toEqual({ today: civil(2026, 11, 16), minute: 750 });
  });
});
