import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { openBrowserAsync } from 'expo-web-browser';
import { Linking } from 'react-native';
import { requestSync } from '@/sync/runner';
import { useToastStore } from '@/ui';
import type { EventModel, EventView } from '../event-model';
import { EventScreen } from './event-screen';
import { eventModel, groups, plain, settings } from './fixtures';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);
let mockParams: { pid?: string; id?: string; occ?: string } = {};
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(() => Promise.resolve({ type: 'opened' })) }));
jest.mock('@/sync/runner', () => ({ requestSync: jest.fn(() => Promise.resolve()) }));
jest.mock('@/settings/use-now', () => ({ useNow: () => Date.UTC(2026, 10, 15, 10, 0) }));

interface MockEvent {
  data: EventModel | undefined;
  isError: boolean;
  refetch: jest.Mock;
}
const mockEvent = jest.fn<MockEvent, []>();
const mockRsvp = jest.fn();
const mockDelete = jest.fn();
jest.mock('../queries', () => ({
  useCalendarSettings: () => mockSettings(),
  useCalendars: () => ({ data: mockGroups() }),
  useEvent: () => mockEvent(),
  useRsvp: () => ({ mutate: mockRsvp, isPending: false, variables: undefined }),
  useDeleteEvent: () => ({ mutate: mockDelete, isPending: false }),
}));
const mockSettings = jest.fn(() => settings());
const mockGroups = jest.fn(() => groups);

const show = (patch: Partial<EventView> = {}): MockEvent => {
  const result = { data: eventModel(patch), isError: false, refetch: jest.fn() };
  mockEvent.mockReturnValue(result);
  return result;
};
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const toastMessage = (): string | undefined => useToastStore.getState().current?.message;
const series: Partial<EventView> = { repeat: { frequency: 'daily', interval: 1 } };

beforeEach(() => {
  mockParams = { pid: 'personal', id: 'e1' };
  show();
  mockRsvp.mockReset();
  mockDelete.mockReset();
  jest.mocked(router.push).mockClear();
  jest.mocked(router.back).mockClear();
  jest.mocked(requestSync).mockClear();
  jest.mocked(openBrowserAsync).mockClear();
  useToastStore.setState({ current: null });
});

describe('Event detail', () => {
  it('shows the event in words', async () => {
    show({
      summary: 'Planning',
      location: 'Room 4',
      comment: 'Bring the slides',
      classification: 'PRIVATE',
      isTransparent: 1,
      repeat: { frequency: 'weekly', interval: 2 },
      alarm: { action: 'display', quantity: 15, unit: 'MINUTES', reference: 'BEFORE', relation: 'START' },
      attachUrls: [{ value: 'https://example.org/agenda' }],
      organizer: { name: 'Dana Reyes', email: 'dana@example.org' },
      attendees: [
        { name: 'Dana Reyes', email: 'dana@example.org', role: 'chair', partstat: 'accepted' },
        { name: 'Sam Lee', email: 'sam@example.org', role: 'req-participant', partstat: 'tentative' },
      ],
    });
    await render(<EventScreen />);
    expect(screen.getByRole('header', { name: 'Planning' })).toBeTruthy();
    expect(screen.getByLabelText('Calendar: Personal')).toBeTruthy();
    expect(screen.getByText('Sunday, November 15')).toBeTruthy();
    expect(screen.getByText(/^9:30\sAM to 10:30\sAM$/)).toBeTruthy();
    expect(screen.getByText('Every 2 weeks')).toBeTruthy();
    expect(screen.getByText('Room 4')).toBeTruthy();
    expect(screen.getByText('15 minutes before the start')).toBeTruthy();
    expect(screen.getByText('Guests (2)')).toBeTruthy();
    expect(screen.getByText('Organizer, Accepted')).toBeTruthy();
    expect(screen.getByText('Required, Maybe')).toBeTruthy();
    expect(screen.getByText('Bring the slides')).toBeTruthy();
    expect(screen.getByText('https://example.org/agenda')).toBeTruthy();
    expect(screen.getByText('Private, shown as free')).toBeTruthy();
  });

  it('leaves out what the event does not have', async () => {
    await render(<EventScreen />);
    expect(screen.queryByText('Notes')).toBeNull();
    expect(screen.queryByText(/^Guests/)).toBeNull();
    expect(screen.queryByTestId('event-location')).toBeNull();
    expect(screen.queryByTestId('rsvp-card')).toBeNull();
    expect(screen.getByText('Public, shown as busy')).toBeTruthy();
  });

  it('opens the place in the maps app and a web address in the browser', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    show({ location: 'Room 4', attachUrls: [{ value: 'https://example.org/agenda' }] });
    await render(<EventScreen />);
    await fireEvent.press(screen.getByTestId('event-location'));
    expect(open).toHaveBeenCalledWith('https://maps.apple.com/?q=Room%204');
    await fireEvent.press(screen.getByText('https://example.org/agenda'));
    expect(openBrowserAsync).toHaveBeenCalledWith('https://example.org/agenda');
    open.mockRestore();
  });

  it('explains a missing event and offers to try again', async () => {
    const failed: MockEvent = { data: undefined, isError: true, refetch: jest.fn() };
    mockEvent.mockReturnValue(failed);
    await render(<EventScreen />);
    expect(screen.getByText('This event could not be opened')).toBeTruthy();
    await press('Try again');
    expect(failed.refetch).toHaveBeenCalled();
  });

  it('shows a placeholder while it loads and explains a link without an event', async () => {
    mockEvent.mockReturnValue({ data: undefined, isError: false, refetch: jest.fn() });
    const loading = await render(<EventScreen />);
    expect(screen.getByLabelText('Loading event')).toBeTruthy();
    await loading.unmount();
    mockParams = {};
    await render(<EventScreen />);
    expect(screen.getByText('This event could not be opened')).toBeTruthy();
  });
});

describe('Event detail, replying', () => {
  const invited: Partial<EventView> = {
    userHasRSVP: 1,
    reply: 3,
    attendees: [{ email: 'me@example.org', partstat: 'tentative' }],
  };

  it('asks "Are you going?" with the current reply chosen', async () => {
    show(invited);
    await render(<EventScreen />);
    expect(screen.getByText('Are you going?')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Maybe' }).props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByRole('button', { name: 'Accept' }).props.accessibilityState).toMatchObject({ selected: false });
  });

  it('sends the reply, says so and tells the sync engine', async () => {
    show(invited);
    mockRsvp.mockImplementation((_variables: unknown, options: { onSuccess: () => void }) => {
      options.onSuccess();
    });
    await render(<EventScreen />);
    await press('Decline');
    expect(mockRsvp).toHaveBeenCalledWith(
      { model: expect.objectContaining({ id: 'e1', pid: 'personal' }) as EventModel, reply: 'declined' },
      expect.any(Object),
    );
    expect(toastMessage()).toBe('You declined');
    expect(requestSync).toHaveBeenCalledWith('app-edit', ['calendar']);
  });

  it('shows why a reply failed', async () => {
    show(invited);
    mockRsvp.mockImplementation((_variables: unknown, options: { onError: (error: unknown) => void }) => {
      options.onError(new Error('boom'));
    });
    await render(<EventScreen />);
    await press('Accept');
    expect(toastMessage()).toBe('Your reply could not be sent. Try again.');
    expect(requestSync).not.toHaveBeenCalled();
  });
});

describe('Event detail, editing', () => {
  it('opens the editor', async () => {
    await render(<EventScreen />);
    await press('Edit event');
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/calendar-edit', params: { pid: 'personal', id: 'e1' } });
  });

  it('hides edit and delete when the event cannot be changed', async () => {
    show({ isEditable: 0, isErasable: 0 });
    await render(<EventScreen />);
    expect(screen.queryByRole('button', { name: 'Edit event' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete event' })).toBeNull();
  });

  it('asks which events of a series to edit', async () => {
    mockParams = { pid: 'personal', id: 'e1', occ: 'occ1' };
    show({ ...series, occurrenceId: 'occ1' });
    await render(<EventScreen />);
    await press('Edit event');
    await press('Only this event');
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: '/calendar-edit',
      params: { pid: 'personal', id: 'e1', occ: 'occ1' },
    });
    await press('Edit event');
    await press('All events in the series');
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/calendar-edit', params: { pid: 'personal', id: 'e1' } });
  });
});

describe('Event detail, deleting', () => {
  const dialog = () => within(screen.getByTestId('delete-dialog'));

  it('confirms by name, then deletes, goes back and syncs', async () => {
    mockDelete.mockImplementation((_variables: unknown, options: { onSuccess: () => void }) => {
      options.onSuccess();
    });
    await render(<EventScreen />);
    await press('Delete event');
    expect(dialog().getByText('Delete Planning?')).toBeTruthy();
    await fireEvent.press(dialog().getByRole('button', { name: 'Delete event' }));
    expect(mockDelete).toHaveBeenCalledWith({ pid: 'personal', id: 'e1', occurrenceId: null }, expect.any(Object));
    expect(toastMessage()).toBe('Event deleted');
    expect(requestSync).toHaveBeenCalledWith('app-edit', ['calendar']);
    expect(router.back).toHaveBeenCalled();
  });

  it('keeps the event when the person cancels', async () => {
    await render(<EventScreen />);
    await press('Delete event');
    await fireEvent.press(dialog().getByRole('button', { name: 'Cancel' }));
    expect(mockDelete).not.toHaveBeenCalled();
    expect(screen.queryByText('Delete Planning?')).toBeNull();
  });

  it('asks which part of a repeating event to delete', async () => {
    mockParams = { pid: 'personal', id: 'e1', occ: 'occ1' };
    show({ ...series, occurrenceId: 'occ1' });
    mockDelete.mockImplementation((_variables: unknown, options: { onSuccess: () => void }) => {
      options.onSuccess();
    });
    await render(<EventScreen />);
    await press('Delete event');
    expect(screen.getByText('Delete repeating event')).toBeTruthy();
    await press('Only this event');
    expect(dialog().getByText('Only this event is removed. The rest of the series stays.')).toBeTruthy();
    await fireEvent.press(dialog().getByRole('button', { name: 'Delete event' }));
    expect(mockDelete).toHaveBeenLastCalledWith(
      { pid: 'personal', id: 'e1', occurrenceId: 'occ1' },
      expect.any(Object),
    );

    await press('Delete event');
    await press('All events in the series');
    expect(dialog().getByText('Every event in the series is removed. This cannot be undone.')).toBeTruthy();
    await fireEvent.press(dialog().getByRole('button', { name: 'Delete event' }));
    expect(mockDelete).toHaveBeenLastCalledWith({ pid: 'personal', id: 'e1', occurrenceId: null }, expect.any(Object));
  });

  it('shows why a delete failed and stays on the event', async () => {
    mockDelete.mockImplementation((_variables: unknown, options: { onError: (error: unknown) => void }) => {
      options.onError(new Error('boom'));
    });
    await render(<EventScreen />);
    await press('Delete event');
    await fireEvent.press(dialog().getByRole('button', { name: 'Delete event' }));
    expect(toastMessage()).toBe('The event could not be deleted. Try again.');
    expect(router.back).not.toHaveBeenCalled();
    expect(plain(screen.getByText('Planning').props.children as string)).toBe('Planning');
  });
});
