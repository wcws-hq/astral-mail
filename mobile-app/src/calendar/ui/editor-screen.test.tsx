import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { ApiError } from '@/core/errors';
import { requestSync } from '@/sync/runner';
import { useToastStore } from '@/ui';
import type { CalendarGroups } from '../calendars';
import { buildSavePayload, type EventModel, type EventView } from '../event-model';
import type { Person } from '../api';
import { EditorScreen } from './editor-screen';
import { eventModel, groups, settings } from './fixtures';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  router: {
    push: jest.fn(),
    back: jest.fn(),
    replace: jest.fn(),
    canGoBack: jest.fn(() => true),
    dismissTo: jest.fn(),
  },
  useLocalSearchParams: () => mockParams,
  Stack: { Screen: () => null },
}));
jest.mock('@/sync/runner', () => ({ requestSync: jest.fn(() => Promise.resolve()) }));
jest.mock('@/settings/use-now', () => ({ useNow: () => Date.UTC(2026, 10, 15, 10, 5) }));

/** What the date and time picker reports when the test presses it. */
let mockPicked = new Date(Date.UTC(2026, 10, 25, 16, 0));
jest.mock('@react-native-community/datetimepicker', () => {
  const { Pressable } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    __esModule: true,
    default: ({
      value,
      mode,
      onValueChange,
    }: {
      value: Date;
      mode: string;
      onValueChange: (event: object, date: Date) => void;
    }) => (
      <Pressable
        accessibilityLabel={`picker ${mode} ${value.toISOString()}`}
        testID="picker"
        onPress={() => {
          onValueChange({ nativeEvent: { timestamp: 0, utcOffset: 0 } }, mockPicked);
        }}
      />
    ),
    DateTimePickerAndroid: { open: jest.fn() },
  };
});

interface MockLoad {
  data: EventModel | undefined;
  isError: boolean;
  refetch: jest.Mock;
}
const mockEvent = jest.fn<MockLoad, []>();
const mockCalendars = jest.fn<{ data: CalendarGroups | undefined; isError: boolean; refetch: jest.Mock }, []>();
const mockSave = jest.fn();
const mockDelete = jest.fn();
const mockPeople = jest.fn<Person[], [string]>(() => []);
const mockSettings = jest.fn(() => settings());
jest.mock('../queries', () => ({
  useCalendarSettings: () => mockSettings(),
  useCalendars: () => mockCalendars(),
  useEvent: () => mockEvent(),
  useSaveEvent: () => ({ mutate: mockSave, isPending: false }),
  useDeleteEvent: () => ({ mutate: mockDelete, isPending: false }),
  usePeopleSearch: (term: string) => ({ data: mockPeople(term) }),
}));

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const toastMessage = (): string | undefined => useToastStore.getState().current?.message;
const field = (label: string) => screen.getByLabelText(label);
const type = (label: string, text: string) => fireEvent.changeText(field(label), text);
const save = () => screen.getByRole('button', { name: 'Save' });
const saveSucceeds = (): void => {
  mockSave.mockImplementation((_variables: unknown, options: { onSuccess: () => void }) => {
    options.onSuccess();
  });
};
const lastSaved = (): EventModel => (mockSave.mock.lastCall as [{ model: EventModel }])[0].model;
const openNew = async (params: Record<string, string> = { day: '20261120', time: '14:30' }) => {
  mockParams = params;
  await render(<EditorScreen />);
};
const openExisting = async (
  patch: Partial<EventView> = {},
  params: Record<string, string> = { pid: 'personal', id: 'e1' },
) => {
  mockParams = params;
  mockEvent.mockReturnValue({ data: eventModel(patch), isError: false, refetch: jest.fn() });
  await render(<EditorScreen />);
};

beforeEach(() => {
  mockParams = {};
  mockCalendars.mockReturnValue({ data: groups, isError: false, refetch: jest.fn() });
  mockEvent.mockReset();
  mockSave.mockReset();
  mockDelete.mockReset();
  mockPeople.mockReset();
  mockPeople.mockReturnValue([]);
  mockPicked = new Date(Date.UTC(2026, 10, 25, 16, 0));
  jest.mocked(router.back).mockClear();
  jest.mocked(router.dismissTo).mockClear();
  jest.mocked(requestSync).mockClear();
  useToastStore.setState({ current: null });
});

describe('New event', () => {
  it('opens on the day and time that were tapped, an hour long', async () => {
    await openNew();
    expect(screen.getByRole('header', { name: 'New event' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Starts date, Fri, Nov 20' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Starts time, 2:30\sPM$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Ends time, 3:30\sPM$/ })).toBeTruthy();
    expect(screen.getByText('Personal')).toBeTruthy();
    expect(screen.getByText('Does not repeat')).toBeTruthy();
  });

  it('cannot be saved until it has a title, then saves what was entered', async () => {
    saveSucceeds();
    await openNew();
    expect(save().props.accessibilityState).toMatchObject({ disabled: true });
    await type('Title', 'Lunch');
    await type('Location', 'Cafe');
    await type('Notes', 'Booked');
    expect(save().props.accessibilityState).toMatchObject({ disabled: false });
    await fireEvent.press(save());

    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockSave.mock.lastCall?.[0]).toMatchObject({ ignoreConflicts: false });
    expect(lastSaved()).toMatchObject({
      isNew: true,
      summary: 'Lunch',
      location: 'Cafe',
      comment: 'Booked',
      calendar: 'personal',
    });
    expect(buildSavePayload(lastSaved())).toMatchObject({
      summary: 'Lunch',
      destinationCalendar: 'personal',
      startDate: '2026-11-20',
      startTime: '14:30',
      endDate: '2026-11-20',
      endTime: '15:30',
      isAllDay: 0,
      isTransparent: 0,
      alarm: {},
    });
    expect(toastMessage()).toBe('Event saved');
    expect(requestSync).toHaveBeenCalledWith('app-edit', ['calendar']);
    expect(router.back).toHaveBeenCalled();
  });

  it('shows a title error once the field has been left empty', async () => {
    await openNew();
    expect(screen.queryByText('Give it a title.')).toBeNull();
    await fireEvent(field('Title'), 'blur');
    expect(screen.getByText('Give it a title.')).toBeTruthy();
  });

  it('lets the person pick the calendar from the writable ones', async () => {
    saveSucceeds();
    await openNew();
    await press('Calendar');
    const sheet = within(screen.getByTestId('calendar-choices'));
    expect(sheet.getByRole('button', { name: 'Personal' })).toBeTruthy();
    expect(sheet.queryByRole('button', { name: 'Team' })).toBeNull();
    await fireEvent.press(sheet.getByRole('button', { name: 'Work' }));
    expect(within(screen.getByTestId('editor-calendar')).getByText('Work')).toBeTruthy();
    await type('Title', 'Standup');
    await fireEvent.press(save());
    expect(lastSaved().calendar).toBe('work');
  });

  it('uses the default calendar of the preferences', async () => {
    mockSettings
      .mockReturnValueOnce(settings({ defaultCalendarPreference: 'first' }))
      .mockReturnValue(settings({ defaultCalendarPreference: 'first' }));
    mockCalendars.mockReturnValue({
      data: {
        ...groups,
        own: groups.own.map((calendar) => (calendar.id === 'personal' ? { ...calendar, active: false } : calendar)),
      },
      isError: false,
      refetch: jest.fn(),
    });
    await openNew();
    expect(screen.getByText('Work')).toBeTruthy();
  });

  it('turns all-day on and off', async () => {
    await openNew();
    await fireEvent.press(screen.getByRole('switch', { name: 'All-day' }));
    expect(screen.queryByRole('button', { name: /^Starts time/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Starts date, Fri, Nov 20' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('switch', { name: 'All-day' }));
    expect(screen.getByRole('button', { name: /^Starts time, 8:00\sAM$/ })).toBeTruthy();
  });

  it('opens on an all-day event when asked to', async () => {
    await openNew({ day: '20261120', allDay: '1' });
    expect(screen.getByRole('switch', { name: 'All-day' }).props.accessibilityState).toMatchObject({ checked: true });
  });

  it('suggests the next half hour for today and the working day start for others', async () => {
    await openNew({});
    expect(screen.getByRole('button', { name: /^Starts time, 10:30\sAM$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Starts date, Sun, Nov 15' })).toBeTruthy();
  });

  it('waits for the calendars and offers to try again', async () => {
    const calendars = { data: undefined, isError: true, refetch: jest.fn() };
    mockCalendars.mockReturnValue(calendars);
    await openNew();
    expect(screen.getByText('The event could not be opened')).toBeTruthy();
    await press('Try again');
    expect(calendars.refetch).toHaveBeenCalled();
  });
});

describe('Editor, dates', () => {
  it('moves the end when the start moves, through the picker with the wall clock', async () => {
    await openNew();
    await press('Starts date, Fri, Nov 20');
    expect(screen.getByLabelText('picker date 2026-11-20T14:30:00.000Z')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('picker'));
    expect(screen.getByRole('button', { name: 'Starts date, Wed, Nov 25' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ends date, Wed, Nov 25' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Done' }));

    await press('Starts time, 2:30 PM'.replace(' ', '\u202f'));
    expect(screen.getByLabelText('picker time 2026-11-25T14:30:00.000Z')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('picker'));
    expect(screen.getByRole('button', { name: /^Starts time, 4:00\sPM$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Ends time, 5:00\sPM$/ })).toBeTruthy();
  });

  it('says so when the end is before the start and does not allow saving', async () => {
    await openNew();
    await type('Title', 'Lunch');
    mockPicked = new Date(Date.UTC(2026, 10, 20, 13, 0));
    await press('Ends time, 3:30 PM'.replace(' ', '\u202f'));
    await fireEvent.press(screen.getByTestId('picker'));
    expect(screen.getByText('The end cannot be before the start.')).toBeTruthy();
    expect(save().props.accessibilityState).toMatchObject({ disabled: true });
  });
});

describe('Editor, repeat and reminder', () => {
  it('repeats with a plain choice', async () => {
    saveSucceeds();
    await openNew();
    await press('Repeat');
    await press('Every week');
    expect(within(screen.getByTestId('editor-repeat')).getByText('Every week')).toBeTruthy();
    await type('Title', 'Gym');
    await fireEvent.press(save());
    expect(buildSavePayload(lastSaved()).repeat).toEqual({ frequency: 'weekly', interval: 1 });
  });

  it('builds a custom rule: every 2 weeks on Monday and Friday, ending after 5 times', async () => {
    saveSucceeds();
    await openNew();
    await press('Repeat');
    await press('Custom');
    await press('Increase number of weeks');
    await press('Monday');
    await fireEvent.press(screen.getByRole('radio', { name: 'After' }));
    await press('Increase number of times');
    expect(screen.getByText('Every 2 weeks on Monday and Friday, 11 times')).toBeTruthy();
    for (let step = 0; step < 6; step += 1) await press('Decrease number of times');
    await fireEvent.press(screen.getByTestId('repeat-done'));
    expect(
      within(screen.getByTestId('editor-repeat')).getByText('Every 2 weeks on Monday and Friday, 5 times'),
    ).toBeTruthy();
    await type('Title', 'Sprint');
    await fireEvent.press(save());
    expect(buildSavePayload(lastSaved()).repeat).toEqual({
      frequency: 'weekly',
      interval: 2,
      days: [{ day: 'MO' }, { day: 'FR' }],
      count: 5,
    });
  });

  it('repeats monthly on the same weekday and ends on a date', async () => {
    await openNew();
    await press('Repeat');
    await press('Custom');
    await fireEvent.press(screen.getByRole('radio', { name: 'Months' }));
    await fireEvent.press(screen.getByRole('radio', { name: 'Same weekday' }));
    await fireEvent.press(screen.getByRole('radio', { name: 'On a date' }));
    expect(screen.getByText('Every month on the third Friday, until 2026-12-20')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('repeat-until'));
    mockPicked = new Date(Date.UTC(2027, 5, 1));
    await fireEvent.press(screen.getByTestId('picker'));
    expect(screen.getByText('Every month on the third Friday, until 2027-06-01')).toBeTruthy();
  });

  it('holds back a rule that ends before the event does', async () => {
    await openNew();
    await press('Repeat');
    await press('Custom');
    await fireEvent.press(screen.getByRole('radio', { name: 'On a date' }));
    await fireEvent.press(screen.getByTestId('repeat-until'));
    mockPicked = new Date(Date.UTC(2026, 10, 1));
    await fireEvent.press(screen.getByTestId('picker'));
    expect(screen.getByText('The repeat cannot end before the event ends.')).toBeTruthy();
    expect(screen.getByTestId('repeat-done').props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('sets a reminder', async () => {
    saveSucceeds();
    await openNew();
    await press('Reminder');
    await press('15 minutes before');
    expect(within(screen.getByTestId('editor-reminder')).getByText('15 minutes before')).toBeTruthy();
    await type('Title', 'Call');
    await fireEvent.press(save());
    expect(buildSavePayload(lastSaved()).alarm).toMatchObject({ quantity: 15, unit: 'MINUTES', reference: 'BEFORE' });
  });
});

describe('Editor, guests', () => {
  it('adds typed addresses ended with a comma and removes them again', async () => {
    await openNew();
    await type('Invite people', 'sam@example.org,');
    expect(screen.getByText('sam@example.org')).toBeTruthy();
    expect(screen.getByText('You are the organizer. Guests get an email invitation.')).toBeTruthy();
    await press('Remove sam@example.org');
    expect(screen.queryByText('sam@example.org')).toBeNull();
  });

  it('suggests people from the address books', async () => {
    mockPeople.mockImplementation((term) =>
      term === 'sa' ? [{ name: 'Sam Lee', email: 'sam@example.org', uid: 'sam', container: 'personal' }] : [],
    );
    saveSucceeds();
    await openNew();
    await type('Invite people', 'sa');
    await press('Invite Sam Lee, sam@example.org');
    expect(screen.getByText('Sam Lee')).toBeTruthy();
    await type('Title', 'Review');
    await fireEvent.press(save());
    expect(buildSavePayload(lastSaved()).attendees).toEqual([
      { name: 'Sam Lee', email: 'sam@example.org', role: 'req-participant', partstat: 'needs-action', uid: 'sam' },
    ]);
  });

  it('refuses an address that is not one', async () => {
    await openNew();
    await type('Invite people', 'nobody');
    await fireEvent(field('Invite people'), 'submitEditing');
    expect(screen.getByText('"nobody" is not a valid email address.')).toBeTruthy();
  });

  it('adds an address that was typed but not ended when saving', async () => {
    saveSucceeds();
    await openNew();
    await type('Title', 'Review');
    await type('Invite people', 'lee@example.org');
    await fireEvent.press(save());
    expect(lastSaved().attendees.map((guest) => guest.email)).toEqual(['lee@example.org']);
  });

  it('does not save with a half-typed address that is wrong', async () => {
    await openNew();
    await type('Title', 'Review');
    await type('Invite people', 'lee@');
    await fireEvent.press(save());
    expect(mockSave).not.toHaveBeenCalled();
    expect(toastMessage()).toBe('"lee@" is not a valid email address.');
  });
});

describe('Editor, more', () => {
  it('shows as free and sets privacy', async () => {
    saveSucceeds();
    await openNew();
    await fireEvent.press(screen.getByRole('radio', { name: 'Free' }));
    await fireEvent.press(screen.getByRole('radio', { name: 'Private' }));
    await type('Title', 'Dentist');
    await fireEvent.press(save());
    expect(buildSavePayload(lastSaved())).toMatchObject({ isTransparent: 1, classification: 'private' });
  });

  it('offers no delete for a new event', async () => {
    await openNew();
    expect(screen.queryByTestId('editor-delete')).toBeNull();
  });
});

describe('Editor, saving trouble', () => {
  it('names a conflict and saves anyway on request', async () => {
    mockSave.mockImplementationOnce((_variables: unknown, options: { onError: (error: unknown) => void }) => {
      options.onError(
        new ApiError(409, 'conflict', 'Conflict', undefined, { message: { unavailableAttendees: ['Sam Lee'] } }),
      );
    });
    await openNew();
    await type('Title', 'Review');
    await fireEvent.press(save());
    const dialog = within(screen.getByTestId('conflict-dialog'));
    expect(dialog.getByText('Someone is not free')).toBeTruthy();
    expect(dialog.getByText('Sam Lee is busy at that time. You can save the event anyway.')).toBeTruthy();
    expect(requestSync).not.toHaveBeenCalled();

    saveSucceeds();
    await fireEvent.press(dialog.getByRole('button', { name: 'Save anyway' }));
    expect(mockSave).toHaveBeenCalledTimes(2);
    expect(mockSave.mock.lastCall?.[0]).toMatchObject({ ignoreConflicts: true });
    expect(toastMessage()).toBe('Event saved');
    expect(router.back).toHaveBeenCalled();
  });

  it('keeps the form and says what went wrong for other errors', async () => {
    mockSave.mockImplementation((_variables: unknown, options: { onError: (error: unknown) => void }) => {
      options.onError(new Error('boom'));
    });
    await openNew();
    await type('Title', 'Review');
    await fireEvent.press(save());
    expect(toastMessage()).toBe('The event could not be saved. Try again.');
    expect(screen.queryByTestId('conflict-dialog')).toBeNull();
    expect(router.back).not.toHaveBeenCalled();
  });
});

describe('Editor, leaving', () => {
  it('closes at once when nothing changed', async () => {
    await openNew();
    await press('Cancel');
    expect(router.back).toHaveBeenCalled();
  });

  it('asks before throwing changes away', async () => {
    await openNew();
    await type('Title', 'Lunch');
    await press('Cancel');
    expect(router.back).not.toHaveBeenCalled();
    const dialog = within(screen.getByTestId('discard-dialog'));
    expect(dialog.getByText('Discard changes?')).toBeTruthy();
    await fireEvent.press(dialog.getByRole('button', { name: 'Keep editing' }));
    expect(router.back).not.toHaveBeenCalled();
    await press('Cancel');
    await fireEvent.press(within(screen.getByTestId('discard-dialog')).getByRole('button', { name: 'Discard' }));
    expect(router.back).toHaveBeenCalled();
  });

  it('counts a half-typed guest as a change', async () => {
    await openNew();
    await type('Invite people', 'sam');
    await press('Cancel');
    expect(screen.getByText('Discard changes?')).toBeTruthy();
  });
});

describe('Editing an event', () => {
  it('opens with what the event has', async () => {
    await openExisting({
      summary: 'Planning',
      location: 'Room 4',
      comment: 'Slides',
      repeat: { frequency: 'daily', interval: 1 },
      alarm: { action: 'display', quantity: 1, unit: 'HOURS', reference: 'BEFORE', relation: 'START' },
    });
    expect(screen.getByRole('header', { name: 'Edit event' })).toBeTruthy();
    expect(field('Title').props.value).toBe('Planning');
    expect(field('Location').props.value).toBe('Room 4');
    expect(field('Notes').props.value).toBe('Slides');
    expect(screen.getByText('Every day')).toBeTruthy();
    expect(screen.getByText('1 hour before')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Starts time, 9:30\sAM$/ })).toBeTruthy();
  });

  it('saves changes to the same event', async () => {
    saveSucceeds();
    await openExisting();
    await type('Title', 'Planning day');
    await fireEvent.press(save());
    expect(lastSaved()).toMatchObject({ isNew: false, id: 'e1', pid: 'personal', summary: 'Planning day' });
  });

  it('changes only one event of a series', async () => {
    await openExisting(
      { occurrenceId: 'occ1', repeat: { frequency: 'daily', interval: 1 } },
      { pid: 'personal', id: 'e1', occ: 'occ1' },
    );
    expect(screen.getByText(/You are changing only this event/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Repeat' })).toBeNull();
  });

  it('waits for the event and explains when it is gone', async () => {
    mockParams = { pid: 'personal', id: 'e1' };
    const failed: MockLoad = { data: undefined, isError: true, refetch: jest.fn() };
    mockEvent.mockReturnValue(failed);
    await render(<EditorScreen />);
    expect(screen.getByText('The event could not be opened')).toBeTruthy();
    await press('Try again');
    expect(failed.refetch).toHaveBeenCalled();
  });

  it('deletes from the editor and returns to the calendar', async () => {
    mockDelete.mockImplementation((_variables: unknown, options: { onSuccess: () => void }) => {
      options.onSuccess();
    });
    await openExisting();
    await fireEvent.press(screen.getByTestId('editor-delete'));
    const dialog = within(screen.getByTestId('delete-dialog'));
    expect(dialog.getByText('Delete Planning?')).toBeTruthy();
    await fireEvent.press(dialog.getByRole('button', { name: 'Delete event' }));
    expect(mockDelete).toHaveBeenCalledWith({ pid: 'personal', id: 'e1', occurrenceId: null }, expect.any(Object));
    expect(router.dismissTo).toHaveBeenCalledWith('/calendar');
    expect(requestSync).toHaveBeenCalledWith('app-edit', ['calendar']);
  });

  it('leaves out delete when the event cannot be erased', async () => {
    await openExisting({ isErasable: 0 });
    expect(screen.queryByTestId('editor-delete')).toBeNull();
  });
});

describe('Editor, odd old data', () => {
  it('names a problem with a part that has no field on screen', async () => {
    await openExisting({ priority: 12 });
    expect(screen.getByText('Priority is a number from 0 to 9.')).toBeTruthy();
    expect(save().props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('keeps announcing nothing while idle', async () => {
    await openNew();
    await act(async () => {
      await Promise.resolve();
    });
    expect(toastMessage()).toBeUndefined();
  });
});
