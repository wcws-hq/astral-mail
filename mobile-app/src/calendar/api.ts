/**
 * The SOGo requests the calendar makes, through the server's proxy. A port of web/js/views/calendar/api.js: the same
 * paths and bodies. Each function names the SOGo source it was derived from (paths are relative to /SOGo/so/<user>/).
 * Plain functions that call getApi() when used, so the sync engine can call them outside React.
 */
import { getApi } from '@/core/runtime';
import { dayKey } from './dates';
import type { EventModel, EventView, SavePayload } from './event-model';

const CALENDAR = 'Calendar';
const MAX_SUGGESTIONS = 8;

const sogo = () => getApi().sogo;

function itemPath(pid: string, id: string, occurrenceId?: string | null): string[] {
  return occurrenceId ? [CALENDAR, pid, id, occurrenceId] : [CALENDAR, pid, id];
}

/** GET Calendar/calendarslist. UI/Scheduler/UIxCalendarSelector.m calendarsListAction. */
export const fetchCalendars = (): Promise<unknown> => sogo().get([CALENDAR, 'calendarslist']);

/** POST Calendar/createFolder {name}. UI/Common/UIxParentFolderActions.m createFolderAction. */
export const createCalendar = (name: string): Promise<unknown> => sogo().post([CALENDAR, 'createFolder'], { name });

/** POST Calendar/saveFoldersActivation {<id>: 0|1}. js/Scheduler/Calendar.service.js saveFoldersActivation. */
export const saveActivation = (payload: Record<string, number>): Promise<unknown> =>
  sogo().post([CALENDAR, 'saveFoldersActivation'], payload);

/** POST Calendar/<id>/save. UI/Scheduler/UIxCalendarProperties.m savePropertiesAction. */
export const saveCalendarProperties = (id: string, payload: unknown): Promise<unknown> =>
  sogo().post([CALENDAR, id, 'save'], payload);

/** GET Calendar/<id>/delete. js/Common/Resource.service.js remove, used by Calendar.service.js $delete. */
export const deleteCalendar = (id: string): Promise<unknown> => sogo().get([CALENDAR, id, 'delete']);

/** GET Calendar/<id>/unsubscribe. js/Scheduler/Calendar.service.js $delete for subscriptions. */
export const unsubscribeCalendar = (id: string): Promise<unknown> => sogo().get([CALENDAR, id, 'unsubscribe']);

/**
 * GET Calendar/eventsblocks?view=&sd=&ed=. UIxCalListingActions.m eventsBlocksAction. Only the events are used;
 * SOGo's server-side column layout (blocks) is ignored because the grid is laid out on the phone.
 * `first` and `last` are civil dates.
 */
export const fetchEventsBlocks = (
  view: 'dayview' | 'weekview' | 'monthview',
  first: Date,
  last: Date,
): Promise<unknown> => sogo().get([CALENDAR, 'eventsblocks'], { view, sd: dayKey(first), ed: dayKey(last) });

/** The query of an eventslist request. */
export interface EventsListQuery {
  filterpopup: string;
  sort?: string;
  asc?: number;
  search?: string;
  value?: string;
  day?: string;
}

/** GET Calendar/eventslist with a time filter, sort and optional search. UIxCalListingActions.m eventsListAction. */
export const fetchEventsList = (query: EventsListQuery): Promise<unknown> =>
  sogo().get([CALENDAR, 'eventslist'], { ...query });

/** GET Calendar/<pid>/<id>[/<occurrence>]/view. UIxAppointmentEditor.m viewAction. */
export const fetchItem = (pid: string, id: string, occurrenceId?: string | null): Promise<EventView> =>
  sogo().get<EventView>([...itemPath(pid, id, occurrenceId), 'view']);

/** GET Calendar/<pid>/newguid -> {id, pid}. UI/Common/UIxFolderActions.m newguidAction. */
export const newGuid = (pid: string): Promise<{ id: string; pid: string }> =>
  sogo().get<{ id: string; pid: string }>([CALENDAR, pid, 'newguid']);

/**
 * Saves an event. New events use saveAsAppointment on a fresh id from newguid (the caller sets `model.id`); existing
 * ones use save. UIxAppointmentEditor.m saveAction, js/Scheduler/Component.service.js $save.
 */
export const saveItem = (
  model: Pick<EventModel, 'isNew' | 'pid' | 'id' | 'occurrenceId'>,
  payload: SavePayload,
): Promise<unknown> =>
  sogo().post(
    [...itemPath(model.pid, model.id, model.occurrenceId), model.isNew ? 'saveAsAppointment' : 'save'],
    payload,
  );

/** GET Calendar/<pid>/<id>[/<occurrence>]/delete. UIxOccurenceEditor.m deleteAction and UI/Common UIxObjectActions delete. */
export const deleteItem = (pid: string, id: string, occurrenceId?: string | null): Promise<unknown> =>
  sogo().get([...itemPath(pid, id, occurrenceId), 'delete']);

/** POST .../rsvpAppointment. UIxAppointmentEditor.m rsvpAction. */
export const rsvp = (
  pid: string,
  id: string,
  occurrenceId: string | null | undefined,
  payload: unknown,
): Promise<unknown> => sogo().post([...itemPath(pid, id, occurrenceId), 'rsvpAppointment'], payload);

/** A person found in the address books. */
export interface Person {
  name: string;
  email: string;
  uid: string;
  container: string;
}

interface ContactHit {
  c_cn?: string;
  c_uid?: string;
  containerName?: string;
  isgroup?: unknown;
  isGroup?: unknown;
  emails?: { value?: string }[];
}

/**
 * GET Contacts/allContactSearch?search=&excludeLists=1, for the attendee suggestions (web editor-attendees.js
 * searchPeople). Contact lists are left out because expanding them needs a second request per list.
 */
export async function searchPeople(term: string): Promise<Person[]> {
  const response = await sogo().get<{ contacts?: ContactHit[] } | null>(['Contacts', 'allContactSearch'], {
    search: term,
    excludeLists: 1,
  });
  const people: Person[] = [];
  for (const contact of response?.contacts ?? []) {
    const email = contact.emails?.[0]?.value;
    if (!email || contact.isgroup || contact.isGroup) continue;
    people.push({ name: contact.c_cn ?? '', email, uid: contact.c_uid ?? '', container: contact.containerName ?? '' });
  }
  return people.slice(0, MAX_SUGGESTIONS);
}
