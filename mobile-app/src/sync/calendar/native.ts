/**
 * The phone side of calendar sync: one calendar on the phone per SOGo calendar, as a NativeAdapter of canonical events.
 *
 * The calendars are titled '<name> (Astral Mail)' and live only in a source that stays on the phone, so events never
 * leave it through an account the person has set up. Which phone calendar belongs to which SOGo calendar is kept in
 * `mapping`; when that is lost (reinstall) the calendars are found again by their title and adopted. Calendars that are
 * not ours are never touched.
 */
import { normalizeColor } from '@/calendar/calendars';
import type { NativeAdapter, NativeListed, RemoteCollection } from '../core/types';
import { SyncError } from '../feature';
import type { CanonEvent } from './canon';
import { canonFromStoreEvent, storeDataFromCanon, storePatch, type MapContext } from './native-map';
import type { CalendarStore, StoreCalendar, StoreEvent } from './store';
import type { SyncWindow } from './time';

export const CALENDAR_SUFFIX = ' (Astral Mail)';

/** Which phone calendar holds which SOGo calendar: SOGo calendar id to phone calendar id. */
export interface CalendarMapping {
  read(): Record<string, string>;
  write(mapping: Record<string, string>): void;
  clear(): void;
}

export interface NativeDeps {
  store: CalendarStore;
  /** The SOGo time zone. */
  zone: string;
  window: SyncWindow;
  mapping: CalendarMapping;
  /**
   * The phone events the id map already links to server items. They are read even when they lie outside the synced
   * window, so an event the person moves out of it, or one on the edge of it, is never taken for a deleted one.
   */
  known: () => ReadonlySet<string>;
}

/** Colors this close count as equal: the phone may store them a little differently. */
const COLOR_TOLERANCE = 2;

function sameColor(a: string | null, b: string): boolean {
  if (a === null) return false;
  const channels = (hex: string): number[] =>
    [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
  const left = channels(normalizeColor(a));
  const right = channels(b);
  return left.every((value, index) => Math.abs(value - (right[index] ?? 0)) <= COLOR_TOLERANCE);
}

/** Rejects with a SyncError 'permission' unless the app has full calendar access on the phone. */
export async function requireAccess(store: CalendarStore): Promise<void> {
  if ((await store.permission()) !== 'granted') {
    throw new SyncError(
      'permission',
      'Astral Mail has no access to the calendar on this phone. Allow it in Settings and try again.',
    );
  }
}

const titleOf = (collection: RemoteCollection): string => `${collection.name}${CALENDAR_SUFFIX}`;

/** Deletes every calendar this app made: the mapped ones and any local calendar with our title. */
export async function removeManagedCalendars(store: CalendarStore, mapping: CalendarMapping): Promise<void> {
  const mapped = new Set(Object.values(mapping.read()));
  for (const calendar of await store.listCalendars()) {
    if (calendar.local && (mapped.has(calendar.id) || calendar.title.endsWith(CALENDAR_SUFFIX))) {
      await store.deleteCalendar(calendar.id);
    }
  }
  mapping.clear();
}

export function createNativeAdapter(deps: NativeDeps): NativeAdapter<CanonEvent> {
  const { store, mapping, window } = deps;
  const ctx: MapContext = { zone: deps.zone, platform: store.platform, deviceZone: store.deviceTimeZone() };
  let byRemote: Record<string, string> = mapping.read();

  const calendarOf = (collection: string): string => {
    const id = byRemote[collection];
    if (id === undefined) throw new SyncError('unavailable', 'This calendar is not on the phone yet.');
    return id;
  };

  /** The calendar with this id when it exists on the phone in a local source; the person's own calendars never qualify. */
  const ours = (calendars: ReadonlyMap<string, StoreCalendar>, id: string | undefined): StoreCalendar | undefined => {
    const found = id === undefined ? undefined : calendars.get(id);
    return found?.local === true ? found : undefined;
  };

  return {
    async prepare(collections: readonly RemoteCollection[]): Promise<void> {
      await requireAccess(store);
      const calendars = await store.listCalendars();
      const byId = new Map(calendars.map((calendar) => [calendar.id, calendar]));
      const saved = mapping.read();
      const next: Record<string, string> = {};
      const claimed = new Set<string>();
      const claim = (collection: RemoteCollection, calendar: StoreCalendar): void => {
        next[collection.id] = calendar.id;
        claimed.add(calendar.id);
      };

      for (const collection of collections) {
        const found = ours(byId, saved[collection.id]);
        if (found && !claimed.has(found.id)) claim(collection, found);
      }
      // Rediscovery after the mapping was lost: the title says whose calendar it is.
      for (const collection of collections) {
        if (next[collection.id] !== undefined) continue;
        const found = calendars.find(
          (calendar) => calendar.local && calendar.title === titleOf(collection) && !claimed.has(calendar.id),
        );
        if (found) claim(collection, found);
      }
      for (const collection of collections) {
        const color = normalizeColor(collection.color);
        const existing = ours(byId, next[collection.id]);
        if (existing === undefined) {
          next[collection.id] = await store.createCalendar({ title: titleOf(collection), color });
          continue;
        }
        const patch: { title?: string; color?: string } = {};
        if (existing.title !== titleOf(collection)) patch.title = titleOf(collection);
        if (!sameColor(existing.color, color)) patch.color = color;
        if (Object.keys(patch).length > 0) await store.updateCalendar(existing.id, patch);
      }
      // A calendar the server no longer lists (deleted, or hidden by the person) leaves the phone too.
      const wanted = new Set(collections.map((collection) => collection.id));
      for (const [remote, id] of Object.entries(saved)) {
        const found = ours(byId, id);
        if (!wanted.has(remote) && found && !claimed.has(found.id)) await store.deleteCalendar(found.id);
      }
      mapping.write(next);
      byRemote = next;
    },

    async list(): Promise<NativeListed<CanonEvent>[]> {
      const remoteOf = new Map(Object.entries(byRemote).map(([remote, native]) => [native, remote]));
      if (remoteOf.size === 0) return [];
      const instances = await store.listEvents([...remoteOf.keys()], window.from, window.to);
      const known = deps.known();
      // A repeating event comes back once per occurrence, all with one id: the first one stands for it.
      const events = new Map<string, StoreEvent>();
      for (const event of [...instances].sort((a, b) => a.start.getTime() - b.start.getTime())) {
        if (!events.has(event.id)) events.set(event.id, event);
      }
      for (const id of known) {
        if (events.has(id)) continue;
        const event = await store.getEvent(id);
        if (event !== null) events.set(id, event);
      }
      const listed: NativeListed<CanonEvent>[] = [];
      for (const event of events.values()) {
        const collection = remoteOf.get(event.calendarId);
        const item = collection === undefined ? null : canonFromStoreEvent(event, ctx, known.has(event.id));
        if (collection !== undefined && item !== null) listed.push({ nativeId: event.id, collection, item });
      }
      return listed;
    },

    async create(collection: string, item: CanonEvent): Promise<string> {
      return store.createEvent(calendarOf(collection), storeDataFromCanon(item, [], ctx));
    },

    async update(nativeId: string, item: CanonEvent): Promise<void> {
      const existing = await store.getEvent(nativeId);
      if (existing === null) throw new SyncError('unavailable', 'This event is no longer on the phone.');
      const patch = storePatch(existing, item, ctx);
      if (Object.keys(patch).length > 0) await store.updateEvent(nativeId, patch);
    },

    remove(nativeId: string): Promise<void> {
      return store.deleteEvent(nativeId);
    },

    async removeCollection(collection: string): Promise<void> {
      const saved = mapping.read();
      const id = saved[collection];
      if (id === undefined) return;
      const found = ours(new Map((await store.listCalendars()).map((calendar) => [calendar.id, calendar])), id);
      if (found) await store.deleteCalendar(found.id);
      const rest = Object.fromEntries(Object.entries(saved).filter(([remote]) => remote !== collection));
      mapping.write(rest);
      byRemote = rest;
    },
  };
}
