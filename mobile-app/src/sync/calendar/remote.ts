/**
 * The server side of calendar sync: SOGo's calendars as a RemoteAdapter of canonical events.
 *
 * Keys. A collection is a SOGo calendar (its id). An event that does not repeat is 'pid/id'; every occurrence of a
 * repeating event is its own item 'pid/id#occurrenceId'. Repeating events are always expanded by the server itself
 * (so exceptions and deleted occurrences are right), the phone gets one event per occurrence, and editing or deleting
 * one saves or deletes that occurrence on the server.
 *
 * A repeating event made on the phone is created as a series under the key 'pid/id'. The server then lists its
 * occurrences as new items, and the series key is no longer listed but still exists (outside the synced window as far as
 * the engine can tell), so the next run replaces the phone's repeating event with one event per occurrence.
 */
import type * as calendarApi from '@/calendar/api';
import type { CalendarInfo } from '@/calendar/calendars';
import { buildSavePayload, modelFromView, type EventModel, type SogoDefaults } from '@/calendar/event-model';
import { parseEventsBlocks, type CalendarEvent } from '@/calendar/listing';
import { ApiError } from '@/core/errors';
import { fingerprint } from '../core/canon';
import type { RemoteAdapter, RemoteCollection, RemoteListing, RemoteRow } from '../core/types';
import { SyncError } from '../feature';
import { applyCanon, canonFromModel, modelForNewEvent, type CanonEvent } from './canon';
import type { SyncWindow } from './time';

/** The server calls the adapter makes: the plain functions of src/calendar/api.ts. */
export type RemoteApi = Pick<
  typeof calendarApi,
  'fetchEventsBlocks' | 'fetchItem' | 'newGuid' | 'saveItem' | 'deleteItem'
>;

export interface RemoteDeps {
  api: RemoteApi;
  /** Every calendar the server lists, with its visibility and rights. */
  calendars: readonly CalendarInfo[];
  /** The SOGo time zone. */
  timeZone: string;
  /** The SOGo defaults, the base of events created on the phone. */
  defaults: SogoDefaults;
  window: SyncWindow;
}

interface EventRef {
  pid: string;
  id: string;
  occurrenceId: string | null;
}

/** Occurrences this close to the edge of the window may be on either side of it, so they are never called deleted. */
const EDGE_MARGIN_MS = 2 * 86_400_000;
const MS_PER_SECOND = 1000;
const OCCURRENCE_EPOCH = /(\d{9,})$/;

function eventKey({ pid, id, occurrenceId }: EventRef): string {
  return occurrenceId === null ? `${pid}/${id}` : `${pid}/${id}#${occurrenceId}`;
}

function parseKey(key: string): EventRef {
  const slash = key.indexOf('/');
  const hash = key.indexOf('#');
  if (slash < 1) throw new Error(`"${key}" is not an event key.`);
  const end = hash < 0 ? key.length : hash;
  return {
    pid: key.slice(0, slash),
    id: key.slice(slash + 1, end),
    occurrenceId: hash < 0 ? null : key.slice(hash + 1),
  };
}

/** The fields the listing shows; the same value means the event did not change. */
function signature(event: CalendarEvent): string {
  return fingerprint({
    title: event.title,
    start: event.startWall,
    end: event.endWall,
    allDay: event.allDay,
    location: event.location,
    status: event.status,
    description: event.description,
    categories: event.categories,
    nextAlarm: event.nextAlarm,
    partstates: event.partstates,
    userState: event.userState,
    classification: event.classification,
  });
}

/** Web calendars are read-only; a shared calendar is writable when the person may add events to it. */
function toCollection(calendar: CalendarInfo): RemoteCollection {
  return {
    id: calendar.id,
    name: calendar.name,
    color: calendar.color,
    writable: !calendar.isWeb && (calendar.isOwned || (calendar.isSubscription && calendar.canCreate)),
  };
}

const isStatus = (error: unknown, status: number): boolean => error instanceof ApiError && error.status === status;

/** A refusal becomes the engine's "forbidden", which undoes the phone's copy; anything else is reported as it is. */
function writeFailure(error: unknown): unknown {
  return isStatus(error, 403) ? new SyncError('forbidden', 'The server does not let you change this event.') : error;
}

export function createRemoteAdapter(deps: RemoteDeps): RemoteAdapter<CanonEvent> {
  const { api, window, timeZone, defaults } = deps;
  const active = deps.calendars.filter((calendar) => calendar.active);
  const activeIds = new Set(active.map((calendar) => calendar.id));

  /** The event as the server's editor model, or null when the server says it is not there. */
  async function fetchModel(ref: EventRef): Promise<EventModel | null> {
    try {
      return modelFromView(await api.fetchItem(ref.pid, ref.id, ref.occurrenceId), defaults);
    } catch (error) {
      if (isStatus(error, 404)) return null;
      throw error;
    }
  }

  /** Saves a model. A time conflict (409) is saved again once with the conflict check off. */
  async function save(model: EventModel): Promise<void> {
    try {
      await api.saveItem(model, buildSavePayload(model));
    } catch (error) {
      if (!isStatus(error, 409)) throw writeFailure(error);
      try {
        await api.saveItem(model, buildSavePayload(model, { ignoreConflicts: true }));
      } catch (retry) {
        throw writeFailure(retry);
      }
    }
  }

  return {
    async list(): Promise<RemoteListing> {
      const response = active.length === 0 ? [] : await api.fetchEventsBlocks('monthview', window.first, window.last);
      const items: RemoteRow[] = parseEventsBlocks(response, timeZone)
        .filter((event) => activeIds.has(event.pid) && event.viewable && event.status !== 'cancelled')
        .map((event) => ({ key: eventKey(event), collection: event.pid, sig: signature(event) }));
      return { items, collections: active.map(toCollection) };
    },

    async load(key: string): Promise<CanonEvent | null> {
      const model = await fetchModel(parseKey(key));
      return model === null ? null : canonFromModel(model);
    },

    async exists(key: string): Promise<boolean> {
      const ref = parseKey(key);
      const epoch = OCCURRENCE_EPOCH.exec(ref.occurrenceId ?? '')?.[1];
      if (epoch !== undefined) {
        const at = Number(epoch) * MS_PER_SECOND;
        // Inside the window the listing is complete: an occurrence missing from it is gone.
        if (at >= window.from.getTime() + EDGE_MARGIN_MS && at < window.to.getTime() - EDGE_MARGIN_MS) return false;
      }
      return (await fetchModel({ ...ref, occurrenceId: null })) !== null;
    },

    async create(collection: string, item: CanonEvent) {
      const guid = await api.newGuid(collection);
      // The server answers with another calendar when the person may not add events to this one.
      if (guid.pid !== collection) throw new SyncError('forbidden', 'You cannot add events to this calendar.');
      const model: EventModel = { ...modelForNewEvent(collection, item, defaults), id: guid.id, pid: guid.pid };
      await save(model);
      const saved = canonFromModel(model);
      return {
        key: eventKey({ pid: guid.pid, id: guid.id, occurrenceId: null }),
        sig: '',
        item: item.repeat === undefined ? saved : { ...saved, repeat: item.repeat },
      };
    },

    async update(key: string, item: CanonEvent) {
      const current = await fetchModel(parseKey(key));
      if (current === null) throw new SyncError('unavailable', 'This event is no longer on the server.');
      if (!current.isEditable) throw new SyncError('forbidden', 'You cannot change this event.');
      const model = applyCanon(current, item);
      await save(model);
      return { sig: '', item: canonFromModel(model) };
    },

    async remove(key: string): Promise<void> {
      const ref = parseKey(key);
      try {
        await api.deleteItem(ref.pid, ref.id, ref.occurrenceId);
      } catch (error) {
        if (!isStatus(error, 404)) throw writeFailure(error);
      }
    },
  };
}
