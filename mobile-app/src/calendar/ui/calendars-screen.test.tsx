import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { requestSync } from '@/sync/runner';
import { useToastStore } from '@/ui';
import type { CalendarGroups } from '../calendars';
import { CalendarsScreen } from './calendars-screen';
import { groups } from './fixtures';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
}));
jest.mock('@/sync/runner', () => ({ requestSync: jest.fn(() => Promise.resolve()) }));

interface MockList {
  data: CalendarGroups | undefined;
  isLoading: boolean;
  refetch: jest.Mock;
}
const mockList = jest.fn<MockList, []>();
const mockToggle = jest.fn();
const mockCreate = jest.fn();
const mockRemove = jest.fn();
const mockUpdate = jest.fn();
jest.mock('../queries', () => ({
  useCalendars: () => mockList(),
  useToggleCalendar: () => ({ mutate: mockToggle }),
  useCreateCalendar: () => ({ mutate: mockCreate, isPending: false }),
  useDeleteCalendar: () => ({ mutate: mockRemove, isPending: false }),
  useUpdateCalendar: () => ({ mutate: mockUpdate, isPending: false }),
}));

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const toastMessage = (): string | undefined => useToastStore.getState().current?.message;
const succeeds = (mock: jest.Mock): void => {
  mock.mockImplementation((_variables: unknown, options?: { onSuccess?: () => void }) => {
    options?.onSuccess?.();
  });
};

beforeEach(() => {
  mockList.mockReturnValue({ data: groups, isLoading: false, refetch: jest.fn(() => Promise.resolve()) });
  for (const mock of [mockToggle, mockCreate, mockRemove, mockUpdate]) mock.mockReset();
  jest.mocked(router.back).mockClear();
  jest.mocked(requestSync).mockClear();
  useToastStore.setState({ current: null });
});

describe('Calendars', () => {
  it('lists the groups with their calendars and says what hiding does', async () => {
    await render(<CalendarsScreen />);
    expect(screen.getByText('My calendars')).toBeTruthy();
    expect(screen.getByText('Shared with me')).toBeTruthy();
    expect(screen.getByText('Subscribed')).toBeTruthy();
    expect(screen.getByText('Personal')).toBeTruthy();
    expect(screen.getByText('Shared by ann@example.org')).toBeTruthy();
    expect(
      screen.getByText('Hidden calendars are not shown here or copied to the Calendar app on this phone.'),
    ).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Show Work' }).props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByRole('switch', { name: 'Show Team' }).props.accessibilityState).toMatchObject({
      checked: false,
    });
  });

  it('shows or hides a calendar with its switch', async () => {
    await render(<CalendarsScreen />);
    await fireEvent.press(screen.getByRole('switch', { name: 'Show Work' }));
    expect(mockToggle).toHaveBeenLastCalledWith({ id: 'work', active: false }, expect.any(Object));
    await fireEvent.press(screen.getByRole('switch', { name: 'Show Team' }));
    expect(mockToggle).toHaveBeenLastCalledWith({ id: 'ann_shared', active: true }, expect.any(Object));
  });

  it('says so when a switch could not be saved', async () => {
    mockToggle.mockImplementation((_variables: unknown, options: { onError: (error: unknown) => void }) => {
      options.onError(new Error('boom'));
    });
    await render(<CalendarsScreen />);
    await fireEvent.press(screen.getByRole('switch', { name: 'Show Work' }));
    expect(toastMessage()).toBe('This calendar could not be changed. Try again.');
  });

  it('goes back', async () => {
    await render(<CalendarsScreen />);
    await press('Back');
    expect(router.back).toHaveBeenCalled();
  });
});

describe('Calendars, creating', () => {
  it('asks for a name and creates the calendar', async () => {
    succeeds(mockCreate);
    await render(<CalendarsScreen />);
    await press('New calendar');
    const dialog = within(screen.getByTestId('create-dialog'));
    expect(dialog.getByRole('button', { name: 'Create calendar' }).props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await fireEvent.changeText(dialog.getByLabelText('Name'), '  Family ');
    await fireEvent.press(dialog.getByRole('button', { name: 'Create calendar' }));
    expect(mockCreate).toHaveBeenCalledWith('Family', expect.any(Object));
    expect(toastMessage()).toBe('Calendar created');
    expect(requestSync).toHaveBeenCalledWith('app-edit', ['calendar']);
  });

  it('shows why a calendar could not be created', async () => {
    mockCreate.mockImplementation((_name: string, options: { onError: (error: unknown) => void }) => {
      options.onError(new Error('boom'));
    });
    await render(<CalendarsScreen />);
    await press('New calendar');
    await fireEvent.changeText(within(screen.getByTestId('create-dialog')).getByLabelText('Name'), 'Family');
    await fireEvent.press(within(screen.getByTestId('create-dialog')).getByRole('button', { name: 'Create calendar' }));
    expect(toastMessage()).toBe('The calendar could not be created. Try again.');
    expect(requestSync).not.toHaveBeenCalled();
  });
});

describe('Calendars, one calendar', () => {
  it('renames and recolors your own calendar', async () => {
    succeeds(mockUpdate);
    await render(<CalendarsScreen />);
    await press('Work');
    const sheet = within(screen.getByTestId('calendar-sheet'));
    expect(sheet.getByRole('button', { name: 'Save' }).props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.changeText(sheet.getByLabelText('Name'), 'Office');
    await fireEvent.press(screen.getByTestId('swatch-#E4577D'));
    await fireEvent.press(sheet.getByRole('button', { name: 'Save' }));
    expect(mockUpdate).toHaveBeenCalledWith(
      { id: 'work', payload: expect.objectContaining({ name: 'Office', color: '#E4577D' }) as object },
      expect.any(Object),
    );
    expect(toastMessage()).toBe('Calendar saved');
    expect(requestSync).toHaveBeenCalledWith('app-edit', ['calendar']);
  });

  it('deletes after a confirmation', async () => {
    succeeds(mockRemove);
    await render(<CalendarsScreen />);
    await press('Work');
    await fireEvent.press(screen.getByTestId('calendar-remove'));
    const dialog = within(screen.getByTestId('remove-dialog'));
    expect(dialog.getByText('Delete Work?')).toBeTruthy();
    await fireEvent.press(dialog.getByRole('button', { name: 'Delete calendar' }));
    expect(mockRemove).toHaveBeenCalledWith({ id: 'work', isSubscription: false }, expect.any(Object));
    expect(toastMessage()).toBe('Work deleted');
  });

  it('does not offer to delete the personal calendar', async () => {
    await render(<CalendarsScreen />);
    await press('Personal');
    expect(screen.queryByTestId('calendar-remove')).toBeNull();
    expect(screen.getByLabelText('Name')).toBeTruthy();
  });

  it('only lets you unsubscribe from a calendar shared with you', async () => {
    succeeds(mockRemove);
    await render(<CalendarsScreen />);
    await press('Team. Shared by ann@example.org');
    expect(screen.queryByLabelText('Name')).toBeNull();
    await fireEvent.press(screen.getByTestId('calendar-remove'));
    const dialog = within(screen.getByTestId('remove-dialog'));
    expect(dialog.getByText('Unsubscribe from Team?')).toBeTruthy();
    await fireEvent.press(dialog.getByRole('button', { name: 'Unsubscribe' }));
    expect(mockRemove).toHaveBeenCalledWith({ id: 'ann_shared', isSubscription: true }, expect.any(Object));
    expect(toastMessage()).toBe('Unsubscribed from Team');
  });
});

describe('Calendars, states', () => {
  it('shows placeholders while loading', async () => {
    mockList.mockReturnValue({ data: undefined, isLoading: true, refetch: jest.fn() });
    await render(<CalendarsScreen />);
    expect(screen.getByLabelText('Loading calendars')).toBeTruthy();
  });

  it('says what went wrong and tries again', async () => {
    const result: MockList = { data: undefined, isLoading: false, refetch: jest.fn(() => Promise.resolve()) };
    mockList.mockReturnValue(result);
    await render(<CalendarsScreen />);
    expect(screen.getByText('Could not load your calendars')).toBeTruthy();
    await press('Try again');
    expect(result.refetch).toHaveBeenCalled();
  });

  it('refetches and syncs on pull to refresh', async () => {
    const result: MockList = { data: groups, isLoading: false, refetch: jest.fn(() => Promise.resolve()) };
    mockList.mockReturnValue(result);
    await render(<CalendarsScreen />);
    const control = screen.getByTestId('calendars-list').props.refreshControl as { props: { onRefresh: () => void } };
    await act(async () => {
      control.props.onRefresh();
      await Promise.resolve();
    });
    expect(result.refetch).toHaveBeenCalledTimes(1);
    expect(requestSync).toHaveBeenCalledWith('pull-to-refresh', ['calendar']);
  });
});
