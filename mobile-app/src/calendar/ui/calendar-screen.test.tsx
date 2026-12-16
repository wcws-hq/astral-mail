import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { requestSync } from '@/sync/runner';
import type { CalendarEvent } from '../listing';
import type { CalendarSettings } from '../settings';
import { CalendarScreen } from './calendar-screen';
import { event, groups, settings, wall } from './fixtures';
import { useLastView } from './view-memory';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);

let mockParams: { view?: string; date?: string } = {};
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/sync/runner', () => ({ requestSync: jest.fn(() => Promise.resolve()) }));
jest.mock('@/settings/use-now', () => ({ useNow: () => Date.UTC(2026, 10, 15, 10, 0) }));

interface MockResult {
  data: CalendarEvent[] | undefined;
  isLoading: boolean;
  isError: boolean;
  refetch: jest.Mock;
}
const mockRange = jest.fn<MockResult, [Date, Date, string]>();
const mockAgenda = jest.fn<MockResult, [string, string]>();
jest.mock('../queries', () => ({
  useCalendarSettings: () => mockSettings(),
  useCalendars: () => ({ data: mockGroups() }),
  useEventsInRange: (first: Date, last: Date, view: string) => mockRange(first, last, view),
  useAgenda: (filter: string, search: string) => mockAgenda(filter, search),
}));
const mockSettings = jest.fn<CalendarSettings, []>();
const mockGroups = jest.fn<typeof groups, []>();

const loaded = (data: CalendarEvent[]): MockResult => ({
  data,
  isLoading: false,
  isError: false,
  refetch: jest.fn(() => Promise.resolve()),
});
const planning = event({ title: 'Planning', location: 'Room 4' });
const lunch = event({
  id: 'e2',
  title: 'Lunch',
  startWall: wall(2026, 11, 16, 12),
  endWall: wall(2026, 11, 16, 13),
  pid: 'work',
});
const holiday = event({
  id: 'e3',
  title: 'Day off',
  allDay: true,
  startWall: wall(2026, 11, 15),
  endWall: wall(2026, 11, 16),
});

beforeEach(() => {
  mockParams = {};
  mockSettings.mockReturnValue(settings());
  mockGroups.mockReturnValue(groups);
  mockRange.mockReset();
  mockRange.mockReturnValue(loaded([planning, lunch, holiday]));
  mockAgenda.mockReset();
  mockAgenda.mockReturnValue(loaded([planning, lunch]));
  jest.mocked(router.push).mockClear();
  jest.mocked(router.back).mockClear();
  jest.mocked(requestSync).mockClear();
  useLastView.setState({ view: 'month' });
});

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const choose = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));

describe('Calendar, month view', () => {
  it('shows the month with today marked and the events of the selected day', async () => {
    await render(<CalendarScreen />);
    expect(screen.getByText('November 2026')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sunday, November 15, 2 events, today' })).toBeTruthy();
    expect(screen.getByText('Planning')).toBeTruthy();
    expect(screen.getByText('Room 4')).toBeTruthy();
    expect(screen.getByText('Day off')).toBeTruthy();
    expect(screen.getAllByText('All day').length).toBeGreaterThan(0);
    expect(screen.queryByText('Lunch')).toBeNull();
  });

  it('shows another day by tapping it and offers to add an event when it is empty', async () => {
    await render(<CalendarScreen />);
    await fireEvent.press(screen.getByTestId('day-20261116'));
    expect(screen.getByText('Lunch')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('day-20261120'));
    expect(screen.getByText('Nothing planned')).toBeTruthy();
    await press('Add event');
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/calendar-edit', params: { day: '20261120' } });
  });

  it('steps through the months and returns with Today', async () => {
    await render(<CalendarScreen />);
    await press('Next month');
    expect(screen.getByText('December 2026')).toBeTruthy();
    await press('Previous month');
    await press('Previous month');
    expect(screen.getByText('October 2026')).toBeTruthy();
    await press('Today');
    expect(screen.getByText('November 2026')).toBeTruthy();
    expect(screen.getByText('Planning')).toBeTruthy();
  });

  it('asks for the events of the weeks the grid shows', async () => {
    await render(<CalendarScreen />);
    const [first, last, view] = mockRange.mock.calls[0] ?? [];
    expect([first?.toISOString().slice(0, 10), last?.toISOString().slice(0, 10), view]).toEqual([
      '2026-11-01',
      '2026-12-05',
      'month',
    ]);
  });

  it('opens an event from its row', async () => {
    await render(<CalendarScreen />);
    await press('Planning, 9:30 AM to 10:00 AM, Room 4, Personal');
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: '/calendar-event',
      params: { pid: 'personal', id: 'e1' },
    });
  });

  it('starts a new event on the selected day with the plus button', async () => {
    await render(<CalendarScreen />);
    await fireEvent.press(screen.getByTestId('day-20261118'));
    await press('New event');
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/calendar-edit', params: { day: '20261118' } });
  });

  it('opens the calendars screen and goes back to mail', async () => {
    await render(<CalendarScreen />);
    await press('Calendars');
    expect(router.push).toHaveBeenLastCalledWith('/calendars');
    await press('Back to mail');
    expect(router.back).toHaveBeenCalled();
  });

  it('hides the weekdays the person does not use', async () => {
    mockSettings.mockReturnValue(settings({ weekdays: [1, 2, 3, 4, 5] }));
    await render(<CalendarScreen />);
    expect(screen.queryByText('Sun')).toBeNull();
    expect(screen.getByText('Mon')).toBeTruthy();
    expect(screen.queryByTestId('day-20261115')).toBeNull();
  });
});

describe('Calendar, states', () => {
  it('shows placeholders while the first load runs', async () => {
    mockRange.mockReturnValue({ data: undefined, isLoading: true, isError: false, refetch: jest.fn() });
    await render(<CalendarScreen />);
    expect(screen.getByLabelText('Loading events')).toBeTruthy();
    expect(screen.queryByText('Nothing planned')).toBeNull();
  });

  it('says what went wrong and tries again, also asking the sync engine', async () => {
    const result: MockResult = {
      data: undefined,
      isLoading: false,
      isError: true,
      refetch: jest.fn(() => Promise.resolve()),
    };
    mockRange.mockReturnValue(result);
    await render(<CalendarScreen />);
    expect(screen.getByText('Could not load events')).toBeTruthy();
    await press('Try again');
    expect(result.refetch).toHaveBeenCalledTimes(1);
    expect(requestSync).toHaveBeenCalledWith('pull-to-refresh', ['calendar']);
  });

  it('keeps showing saved events when the refresh fails', async () => {
    mockRange.mockReturnValue({ data: [planning], isLoading: false, isError: true, refetch: jest.fn() });
    await render(<CalendarScreen />);
    expect(screen.getByText('Planning')).toBeTruthy();
    expect(screen.queryByText('Could not load events')).toBeNull();
  });

  it('refetches and syncs on pull to refresh', async () => {
    const result = loaded([planning]);
    mockRange.mockReturnValue(result);
    await render(<CalendarScreen />);
    const control = screen.getByTestId('month-view').props.refreshControl as { props: { onRefresh: () => void } };
    await act(async () => {
      control.props.onRefresh();
      await Promise.resolve();
    });
    expect(result.refetch).toHaveBeenCalledTimes(1);
    expect(requestSync).toHaveBeenCalledWith('pull-to-refresh', ['calendar']);
  });
});

describe('Calendar, views', () => {
  it('switches between month, week, day and agenda', async () => {
    await render(<CalendarScreen />);
    await choose('Week');
    expect(screen.getByText('Nov 15 to 21')).toBeTruthy();
    expect(mockRange).toHaveBeenLastCalledWith(expect.any(Date), expect.any(Date), 'week');
    await choose('Day');
    expect(screen.getByText('Sunday 15 Nov')).toBeTruthy();
    expect(mockRange).toHaveBeenLastCalledWith(expect.any(Date), expect.any(Date), 'day');
    await choose('Agenda');
    expect(screen.getByRole('header', { name: 'Agenda' })).toBeTruthy();
    await choose('Month');
    expect(screen.getByText('November 2026')).toBeTruthy();
  });

  it('keeps the selected day when the view changes', async () => {
    await render(<CalendarScreen />);
    await fireEvent.press(screen.getByTestId('day-20261117'));
    await choose('Day');
    expect(screen.getByText('Tuesday 17 Nov')).toBeTruthy();
    await choose('Week');
    expect(screen.getByText('Nov 15 to 21')).toBeTruthy();
  });

  it('opens on the view and date of the route, and remembers the last view', async () => {
    mockParams = { view: 'week', date: '20261110' };
    const first = await render(<CalendarScreen />);
    expect(screen.getByText('Nov 8 to 14')).toBeTruthy();
    await choose('Day');
    expect(useLastView.getState().view).toBe('day');
    await first.unmount();
    mockParams = {};
    await render(<CalendarScreen />);
    expect(screen.getByText('Sunday 15 Nov')).toBeTruthy();
  });
});

describe('Calendar, week view', () => {
  beforeEach(() => {
    mockParams = { view: 'week' };
  });

  it('shows the day headers, the all-day strip, blocks and the current-time line', async () => {
    await render(<CalendarScreen />);
    expect(screen.getByRole('button', { name: 'Sunday, November 15, today' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Monday, November 16' })).toBeTruthy();
    expect(screen.getByTestId('all-day-strip')).toBeTruthy();
    expect(screen.getByTestId('allday-personal/e3/@20261115')).toBeTruthy();
    expect(screen.getByTestId('block-personal/e1/@20261115')).toBeTruthy();
    expect(screen.getByTestId('block-work/e2/@20261116')).toBeTruthy();
    expect(screen.getAllByTestId('now-line')).toHaveLength(1);
    expect(screen.getByText('9 AM')).toBeTruthy();
  });

  it('opens an event from its block', async () => {
    await render(<CalendarScreen />);
    await fireEvent.press(screen.getByTestId('block-work/e2/@20261116'));
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/calendar-event', params: { pid: 'work', id: 'e2' } });
  });

  it('starts an event at the tapped time, snapped to half an hour', async () => {
    await render(<CalendarScreen />);
    await fireEvent.press(screen.getByTestId('slot-20261116'), { nativeEvent: { locationY: 590 } });
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: '/calendar-edit',
      params: { day: '20261116', time: '10:30' },
    });
  });

  it('opens a day from its header', async () => {
    await render(<CalendarScreen />);
    await fireEvent.press(screen.getByTestId('header-20261116'));
    expect(screen.getByText('Monday 16 Nov')).toBeTruthy();
    expect(screen.getByTestId('day-view')).toBeTruthy();
    expect(screen.queryByTestId('header-20261116')).toBeNull();
  });

  it('steps the week with the arrows', async () => {
    await render(<CalendarScreen />);
    await press('Next week');
    expect(screen.getByText('Nov 22 to 28')).toBeTruthy();
    await press('Previous week');
    await press('Previous week');
    expect(screen.getByText('Nov 8 to 14')).toBeTruthy();
  });

  it('shows only the weekdays the person keeps', async () => {
    mockSettings.mockReturnValue(settings({ weekdays: [1, 2, 3, 4, 5] }));
    await render(<CalendarScreen />);
    expect(screen.queryByTestId('header-20261115')).toBeNull();
    expect(screen.getByTestId('header-20261116')).toBeTruthy();
  });

  it('shows loading and error states', async () => {
    mockRange.mockReturnValue({ data: undefined, isLoading: true, isError: false, refetch: jest.fn() });
    const view = await render(<CalendarScreen />);
    expect(screen.getByTestId('time-grid')).toBeTruthy();
    await view.unmount();
    mockRange.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch: jest.fn() });
    await render(<CalendarScreen />);
    expect(screen.getByText('Could not load events')).toBeTruthy();
  });
});

describe('Calendar, agenda', () => {
  beforeEach(() => {
    mockParams = { view: 'agenda' };
  });

  it('lists events under day headers', async () => {
    await render(<CalendarScreen />);
    expect(screen.getByRole('header', { name: 'Today' })).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Tomorrow' })).toBeTruthy();
    expect(screen.getByText('Planning')).toBeTruthy();
    expect(screen.getByText('Lunch')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Next month' })).toBeNull();
    expect(mockAgenda).toHaveBeenLastCalledWith('view_next7', '');
  });

  it('changes the range with the chips', async () => {
    await render(<CalendarScreen />);
    await press('This month');
    expect(mockAgenda).toHaveBeenLastCalledWith('view_thismonth', '');
    expect(screen.getByRole('button', { name: 'This month' }).props.accessibilityState).toMatchObject({
      selected: true,
    });
  });

  it('searches after the person stops typing', async () => {
    jest.useFakeTimers();
    try {
      mockAgenda.mockImplementation((_filter, search) => loaded(search === 'lunch' ? [] : [planning, lunch]));
      await render(<CalendarScreen />);
      await fireEvent.changeText(screen.getByPlaceholderText('Search events'), 'lunch');
      expect(mockAgenda).not.toHaveBeenCalledWith('view_next7', 'lunch');
      await act(async () => {
        jest.advanceTimersByTime(400);
        await Promise.resolve();
      });
      expect(mockAgenda).toHaveBeenLastCalledWith('view_next7', 'lunch');
      expect(screen.getByText('No matches')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('says so when nothing is coming up', async () => {
    mockAgenda.mockReturnValue(loaded([]));
    await render(<CalendarScreen />);
    expect(screen.getByText('Nothing coming up')).toBeTruthy();
  });

  it('shows placeholders, errors and stale data', async () => {
    mockAgenda.mockReturnValue({ data: undefined, isLoading: true, isError: false, refetch: jest.fn() });
    const view = await render(<CalendarScreen />);
    expect(screen.getByLabelText('Loading events')).toBeTruthy();
    await view.unmount();
    const failed: MockResult = {
      data: undefined,
      isLoading: false,
      isError: true,
      refetch: jest.fn(() => Promise.resolve()),
    };
    mockAgenda.mockReturnValue(failed);
    await render(<CalendarScreen />);
    await press('Try again');
    expect(failed.refetch).toHaveBeenCalled();
  });
});
