/** Server state of the calendar as react-query hooks over api.ts. Mutations invalidate the whole calendar key root. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { useSession } from '@/auth/session-store';
import { PERSIST } from '@/mail/keys';
import { useSogoPreferences } from '@/mail/queries';
import {
  createCalendar,
  deleteCalendar,
  deleteItem,
  fetchCalendars,
  fetchEventsBlocks,
  fetchEventsList,
  fetchItem,
  newGuid,
  rsvp,
  saveActivation,
  saveCalendarProperties,
  saveItem,
  searchPeople,
  unsubscribeCalendar,
  type EventsListQuery,
} from './api';
import {
  activationPayload,
  allCalendars,
  groupCalendars,
  type CalendarGroups,
  type CalendarInfo,
  type PropertiesPayload,
} from './calendars';
import { dayKey } from './dates';
import { buildRsvpPayload, buildSavePayload, modelFromView, type EventModel, type Reply } from './event-model';
import { calendarKeys } from './keys';
import { parseEventsBlocks, parseEventsList } from './listing';
import { calendarSettingsFrom, type CalendarSettings } from './settings';

const EMPTY_PREFERENCES = { defaults: {}, settings: {} };
const GRID_VIEWS = { month: 'monthview', week: 'weekview', day: 'dayview' } as const;
const MIN_SEARCH_LENGTH = 2;

/** The calendar settings from the SOGo preferences; sane values until they have loaded. */
export function useCalendarSettings(): CalendarSettings {
  const { data } = useSogoPreferences();
  return useMemo(() => calendarSettingsFrom(data ?? EMPTY_PREFERENCES), [data]);
}

/** The signed-in user's calendars, grouped into own, subscriptions and web calendars. */
export function useCalendars() {
  const login = useSession((state) => state.session?.username ?? '');
  return useQuery({
    queryKey: calendarKeys.calendars(login),
    queryFn: async (): Promise<CalendarGroups> => groupCalendars(await fetchCalendars(), login),
    meta: PERSIST,
    staleTime: 60_000,
  });
}

/** Events between two civil dates (inclusive) for a grid view, read in the preferences' time zone. */
export function useEventsInRange(first: Date, last: Date, view: 'month' | 'week' | 'day') {
  const { timeZone } = useCalendarSettings();
  return useQuery({
    queryKey: calendarKeys.range(view, dayKey(first), dayKey(last), timeZone),
    queryFn: async () => parseEventsBlocks(await fetchEventsBlocks(GRID_VIEWS[view], first, last), timeZone),
    meta: PERSIST,
    staleTime: 30_000,
  });
}

/** The agenda: events matching a time filter (`AGENDA_FILTERS` id) and an optional text search. */
export function useAgenda(filter: string, search: string) {
  const { timeZone } = useCalendarSettings();
  return useQuery({
    queryKey: calendarKeys.agenda(filter, search, timeZone),
    queryFn: async () => {
      const query: EventsListQuery = { filterpopup: filter, sort: 'start', asc: 1 };
      if (search) {
        query.search = 'title_Category_Location';
        query.value = search;
      }
      return parseEventsList(await fetchEventsList(query), timeZone);
    },
    staleTime: 30_000,
  });
}

/** One event as an editor model. */
export function useEvent(ref: { pid: string; id: string; occurrenceId?: string | null }) {
  const { defaults } = useCalendarSettings();
  const occurrenceId = ref.occurrenceId ?? '';
  const select = useCallback((view: Parameters<typeof modelFromView>[0]) => modelFromView(view, defaults), [defaults]);
  return useQuery({
    queryKey: calendarKeys.event(ref.pid, ref.id, occurrenceId),
    queryFn: () => fetchItem(ref.pid, ref.id, occurrenceId),
    select,
  });
}

/**
 * Saves an event. A new event gets its id from newguid first, as the web editor does. A time conflict or a refused
 * invitation fails with an ApiError whose `status` is 409 (see `conflictFrom`); save again with `ignoreConflicts`.
 * Resolves with the model as saved (with its new id).
 */
export function useSaveEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      model,
      ignoreConflicts,
    }: {
      model: EventModel;
      ignoreConflicts?: boolean;
    }): Promise<EventModel> => {
      let target = model;
      if (model.isNew) {
        const guid = await newGuid(model.calendar);
        target = { ...model, id: guid.id, pid: guid.pid };
      }
      await saveItem(target, buildSavePayload(target, { ignoreConflicts: ignoreConflicts === true }));
      return target;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: calendarKeys.all }),
  });
}

export function useDeleteEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ pid, id, occurrenceId }: { pid: string; id: string; occurrenceId?: string | null }) =>
      deleteItem(pid, id, occurrenceId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: calendarKeys.all }),
  });
}

/** Answers an invitation. */
export function useRsvp() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      model,
      reply,
      delegatedTo,
    }: {
      model: EventModel;
      reply: Exclude<Reply, 'needs-action'>;
      delegatedTo?: string;
    }) => rsvp(model.pid, model.id, model.occurrenceId, buildRsvpPayload(model, reply, delegatedTo)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: calendarKeys.all }),
  });
}

/** Shows or hides a calendar. The list changes at once and goes back if the server refuses. */
export function useToggleCalendar() {
  const queryClient = useQueryClient();
  const login = useSession((state) => state.session?.username ?? '');
  const key = calendarKeys.calendars(login);
  return useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const groups = queryClient.getQueryData<CalendarGroups>(key);
      const calendars = allCalendars(groups ?? { own: [], subscriptions: [], web: [] });
      return saveActivation(
        activationPayload(calendars.map((calendar) => (calendar.id === id ? { id, active } : calendar))),
      );
    },
    onMutate: async ({ id, active }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<CalendarGroups>(key);
      if (previous) {
        const patch = (list: CalendarInfo[]): CalendarInfo[] =>
          list.map((calendar) => (calendar.id === id ? { ...calendar, active } : calendar));
        queryClient.setQueryData<CalendarGroups>(key, {
          own: patch(previous.own),
          subscriptions: patch(previous.subscriptions),
          web: patch(previous.web),
        });
      }
      return { previous };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: calendarKeys.all }),
  });
}

export function useCreateCalendar() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => createCalendar(name),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: calendarKeys.all }),
  });
}

/** Saves a calendar's properties (build the payload with `propertiesPayload`). */
export function useUpdateCalendar() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: PropertiesPayload }) => saveCalendarProperties(id, payload),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: calendarKeys.all }),
  });
}

/** Deletes a calendar you own, or unsubscribes from one shared with you. */
export function useDeleteCalendar() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, isSubscription }: Pick<CalendarInfo, 'id' | 'isSubscription'>) =>
      isSubscription ? unsubscribeCalendar(id) : deleteCalendar(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: calendarKeys.all }),
  });
}

/** Address book matches for the attendee field; waits for two characters. */
export function usePeopleSearch(term: string) {
  const trimmed = term.trim();
  return useQuery({
    queryKey: calendarKeys.people(trimmed),
    queryFn: () => searchPeople(trimmed),
    enabled: trimmed.length >= MIN_SEARCH_LENGTH,
    staleTime: 60_000,
  });
}
