import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { ApiError } from '@/core/errors';
import { useSogoPreferences } from '@/mail/queries';
import {
  createCalendar,
  deleteCalendar,
  fetchCalendars,
  fetchEventsBlocks,
  fetchEventsList,
  fetchItem,
  newGuid,
  saveActivation,
  saveItem,
  searchPeople,
  unsubscribeCalendar,
} from './api';
import { civil } from './dates';
import { newEvent } from './event-model';
import { calendarKeys } from './keys';
import {
  useAgenda,
  useCalendarSettings,
  useCalendars,
  useCreateCalendar,
  useDeleteCalendar,
  useEvent,
  useEventsInRange,
  usePeopleSearch,
  useSaveEvent,
  useToggleCalendar,
} from './queries';

jest.mock('@/auth/session-store', () => ({
  useSession: (select: (state: { session: { username: string } }) => unknown) =>
    select({ session: { username: 'me@x.org' } }),
}));
jest.mock('@/mail/queries', () => ({ useSogoPreferences: jest.fn() }));
jest.mock('./api');

const CALENDARS = {
  calendars: [
    { id: 'personal', name: 'Personal', active: 1, owner: 'me@x.org', acls: { objectCreator: 1 } },
    { id: 'ann', name: 'Ann', active: 1, owner: 'ann@x.org', acls: { objectCreator: 0 } },
  ],
};
const FIELDS = ['c_name', 'c_folder', 'c_title', 'c_startdate', 'c_enddate'];
const epoch = Date.UTC(2026, 10, 13, 15) / 1000;

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

beforeEach(() => {
  jest.resetAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  jest.mocked(useSogoPreferences).mockReturnValue({
    data: { defaults: { SOGoTimeZone: 'Asia/Tokyo', SOGoCalendarDefaultReminder: 'NONE' }, settings: {} },
  } as unknown as ReturnType<typeof useSogoPreferences>);
  jest.mocked(fetchCalendars).mockResolvedValue(CALENDARS);
});

afterEach(() => {
  client.clear();
});

describe('calendar queries', () => {
  it('derives the settings from the preferences', async () => {
    const { result } = await renderHook(() => useCalendarSettings(), { wrapper });
    expect(result.current.timeZone).toBe('Asia/Tokyo');
  });

  it('loads the calendars grouped for the signed-in user', async () => {
    const { result } = await renderHook(() => useCalendars(), { wrapper });
    await waitFor(() => {
      expect(result.current.data).toBeDefined();
    });
    expect(result.current.data?.own.map((calendar) => calendar.id)).toEqual(['personal']);
    expect(result.current.data?.subscriptions.map((calendar) => calendar.id)).toEqual(['ann']);
  });

  it('parses a range in the time zone of the preferences', async () => {
    jest
      .mocked(fetchEventsBlocks)
      .mockResolvedValue([{ eventsFields: FIELDS, events: [['a.ics', 'personal', 'Lunch', epoch, epoch + 3600]] }]);
    const { result } = await renderHook(() => useEventsInRange(civil(2026, 11, 1), civil(2026, 11, 30), 'month'), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.data).toBeDefined();
    });
    expect(fetchEventsBlocks).toHaveBeenCalledWith('monthview', civil(2026, 11, 1), civil(2026, 11, 30));
    expect(result.current.data?.[0]?.startWall).toBe(Date.UTC(2026, 10, 14, 0) / 60000);
  });

  it('asks for the agenda with a filter and a search', async () => {
    jest.mocked(fetchEventsList).mockResolvedValue({ fields: FIELDS, events: {} });
    const { result } = await renderHook(() => useAgenda('view_next14', 'lunch'), { wrapper });
    await waitFor(() => {
      expect(result.current.data).toEqual([]);
    });
    expect(fetchEventsList).toHaveBeenCalledWith({
      filterpopup: 'view_next14',
      sort: 'start',
      asc: 1,
      search: 'title_Category_Location',
      value: 'lunch',
    });
  });

  it('reads one event as an editor model', async () => {
    jest.mocked(fetchItem).mockResolvedValue({
      id: 'a.ics',
      pid: 'personal',
      summary: 'Lunch',
      startDate: '2026-11-13T12:00+00:00',
      endDate: '2026-11-13T13:00+00:00',
    });
    const { result } = await renderHook(() => useEvent({ pid: 'personal', id: 'a.ics', occurrenceId: 'occ1' }), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.data).toBeDefined();
    });
    expect(fetchItem).toHaveBeenCalledWith('personal', 'a.ics', 'occ1');
    expect(result.current.data?.summary).toBe('Lunch');
    expect(result.current.data?.startTime).toBe('12:00');
  });

  it('only searches people from two characters', async () => {
    jest.mocked(searchPeople).mockResolvedValue([]);
    const { result, rerender } = await renderHook(({ term }: { term: string }) => usePeopleSearch(term), {
      wrapper,
      initialProps: { term: 'a' },
    });
    expect(result.current.fetchStatus).toBe('idle');
    await rerender({ term: 'an' });
    await waitFor(() => {
      expect(searchPeople).toHaveBeenCalledWith('an');
    });
  });
});

describe('calendar mutations', () => {
  it('allocates an id for a new event, saves it and invalidates the calendar', async () => {
    jest.mocked(newGuid).mockResolvedValue({ id: 'guid.ics', pid: 'personal' });
    jest.mocked(saveItem).mockResolvedValue(null);
    const spy = jest.spyOn(client, 'invalidateQueries');
    const { result } = await renderHook(() => useSaveEvent(), { wrapper });
    const model = { ...newEvent({ pid: 'personal', day: civil(2026, 11, 13), defaults: {} }), summary: 'Lunch' };
    await act(async () => {
      await result.current.mutateAsync({ model, ignoreConflicts: true });
    });
    expect(newGuid).toHaveBeenCalledWith('personal');
    const [saved, payload] = jest.mocked(saveItem).mock.calls[0] ?? [];
    expect(saved?.id).toBe('guid.ics');
    expect(payload?.ignoreConflicts).toBe(1);
    expect(spy).toHaveBeenCalledWith({ queryKey: calendarKeys.all });
  });

  it('does not ask for an id when editing', async () => {
    jest.mocked(saveItem).mockResolvedValue(null);
    const { result } = await renderHook(() => useSaveEvent(), { wrapper });
    const model = {
      ...newEvent({ pid: 'personal', day: civil(2026, 11, 13), defaults: {} }),
      summary: 'Lunch',
      isNew: false,
      id: 'a.ics',
    };
    await act(async () => {
      await result.current.mutateAsync({ model });
    });
    expect(newGuid).not.toHaveBeenCalled();
  });

  it('surfaces a conflict as an ApiError with status 409 and the server message', async () => {
    jest.mocked(newGuid).mockResolvedValue({ id: 'guid.ics', pid: 'personal' });
    jest
      .mocked(saveItem)
      .mockRejectedValue(new ApiError(409, 'request_failed', 'Time conflict', undefined, { message: 'Time conflict' }));
    const { result } = await renderHook(() => useSaveEvent(), { wrapper });
    const model = { ...newEvent({ pid: 'personal', day: civil(2026, 11, 13), defaults: {} }), summary: 'Lunch' };
    await act(async () => {
      await result.current.mutateAsync({ model }).catch(() => undefined);
    });
    await waitFor(() => {
      expect(result.current.error).toBeInstanceOf(ApiError);
    });
    expect((result.current.error as ApiError).status).toBe(409);
    expect(result.current.error?.message).toBe('Time conflict');
  });

  it('hides a calendar at once and sends every calendar activation', async () => {
    const calendars = await renderHook(() => useCalendars(), { wrapper });
    await waitFor(() => {
      expect(calendars.result.current.data).toBeDefined();
    });
    let release: () => void = () => undefined;
    jest.mocked(saveActivation).mockReturnValue(
      new Promise((resolve) => {
        release = () => {
          resolve(null);
        };
      }),
    );
    const toggle = await renderHook(() => useToggleCalendar(), { wrapper });
    await act(() => {
      toggle.result.current.mutate({ id: 'ann', active: false });
    });
    await waitFor(() => {
      expect(calendars.result.current.data?.subscriptions[0]?.active).toBe(false);
    });
    expect(saveActivation).toHaveBeenCalledWith({ personal: 1, ann: 0 });
    await act(() => {
      release();
    });
  });

  it('puts the calendar back when the server refuses', async () => {
    const calendars = await renderHook(() => useCalendars(), { wrapper });
    await waitFor(() => {
      expect(calendars.result.current.data).toBeDefined();
    });
    jest.mocked(saveActivation).mockRejectedValue(new ApiError(500, 'request_failed', 'no'));
    const toggle = await renderHook(() => useToggleCalendar(), { wrapper });
    await act(async () => {
      await toggle.result.current.mutateAsync({ id: 'ann', active: false }).catch(() => undefined);
    });
    await waitFor(() => {
      expect(calendars.result.current.data?.subscriptions[0]?.active).toBe(true);
    });
  });

  it('creates calendars and deletes or unsubscribes', async () => {
    jest.mocked(createCalendar).mockResolvedValue(null);
    jest.mocked(deleteCalendar).mockResolvedValue(null);
    jest.mocked(unsubscribeCalendar).mockResolvedValue(null);
    const created = await renderHook(() => useCreateCalendar(), { wrapper });
    const removed = await renderHook(() => useDeleteCalendar(), { wrapper });
    await act(async () => {
      await created.result.current.mutateAsync('Trips');
      await removed.result.current.mutateAsync({ id: 'personal2', isSubscription: false });
      await removed.result.current.mutateAsync({ id: 'ann', isSubscription: true });
    });
    expect(createCalendar).toHaveBeenCalledWith('Trips');
    expect(deleteCalendar).toHaveBeenCalledWith('personal2');
    expect(unsubscribeCalendar).toHaveBeenCalledWith('ann');
  });
});
