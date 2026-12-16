/**
 * The phone side of the contacts sync, as a NativeAdapter over a ContactStore.
 *
 * iOS (the store has groups): every address book gets a group named `<book name> (Astral Mail)` in the phone's own
 * (local) container, never in iCloud or another account. A contact belongs to the sync when it is a member of such a
 * group; contacts the person adds to the group in the Contacts app are uploaded to the matching address book, and
 * everything else on the phone is never listed, read or touched. Taking a contact out of the group is the same as
 * deleting it: it is deleted on the server too. Deleting a group in the Contacts app does not delete its contacts; the
 * group is created again and the contacts of the id map that still exist are put back into it.
 * The group of each address book is remembered in the key-value store (id by book), and found again by its name when
 * that is lost. Removing an address book from the sync deletes its group and the contacts in it from this phone only.
 *
 * Android (no groups in expo-contacts): contacts are created in the phone's own storage and are only known through the
 * id map. Edits and deletions of the synced contacts are noticed; a contact added natively is not discovered.
 */
import { asRecord } from '@/contacts/raw';
import { kv } from '@/core/kv';
import { forEachLimited } from '../core/pool';
import type { NativeAdapter, NativeListed, RemoteCollection } from '../core/types';
import { SyncError } from '../feature';
import type { CanonContact } from './canon';
import { canonToChange, canonToDraft, nativeToCanon } from './native-map';
import type { ContactStore, NativeChange, Placement } from './store';

export const GROUP_SUFFIX = ' (Astral Mail)';
export const NATIVE_MAPPING_KEY = 'sync.contacts.native.v1';

const MAPPING_VERSION = 1;
const READ_CONCURRENCY = 8;

/** A phone contact the id map links to the server. */
export interface TrackedContact {
  nativeId: string;
  collection: string;
  /** What both sides held after the last sync; keeps the fields the phone cannot carry (ContactStore.unsupported). */
  base?: CanonContact;
}

interface ContactsNativeOptions {
  store: ContactStore;
  /** The contacts of the id map (they are all the Android side can know). */
  tracked: () => TrackedContact[];
}

interface ContactsNative extends NativeAdapter<CanonContact> {
  /** Removes every group this sync made and every contact it created or was given. */
  clearAll: () => Promise<void>;
}

/** Group id by address book id. */
function loadMapping(): Map<string, string> {
  const saved = asRecord(kv.getJson<unknown>(NATIVE_MAPPING_KEY, null));
  const mapping = new Map<string, string>();
  if (saved['version'] !== MAPPING_VERSION) return mapping;
  for (const [collection, id] of Object.entries(asRecord(saved['groups'])))
    if (typeof id === 'string') mapping.set(collection, id);
  return mapping;
}

function saveMapping(mapping: ReadonlyMap<string, string>): void {
  kv.setJson(NATIVE_MAPPING_KEY, { version: MAPPING_VERSION, groups: Object.fromEntries(mapping) });
}

async function requirePermission(store: ContactStore): Promise<void> {
  const state = await store.permission();
  if (state === 'granted') return;
  if (state === 'limited') {
    throw new SyncError(
      'permission',
      'Astral Mail can only see some of your contacts. Allow access to all contacts in Settings so it can use its own group.',
    );
  }
  throw new SyncError('permission', 'Allow Astral Mail to use your contacts in Settings to sync them.');
}

export function createContactsNative(options: ContactsNativeOptions): ContactsNative {
  const { store, tracked } = options;
  const { groups } = store;
  const mapping = loadMapping();
  let prepared: readonly RemoteCollection[] = [];
  let containerId: string | null = null;

  /** Deletes contacts from the phone; one that is gone already does not matter. */
  const purge = async (ids: Iterable<string>): Promise<void> => {
    for (const id of new Set(ids)) await store.remove(id);
  };

  const trackedIn = (collection: string): string[] =>
    tracked()
      .filter((contact) => contact.collection === collection)
      .map((contact) => contact.nativeId);

  const restoreMembers = async (groupId: string, collection: string): Promise<void> => {
    for (const id of trackedIn(collection)) {
      if ((await store.read(id)) !== null) await groups?.addMember(groupId, id);
    }
  };

  const deleteGroup = async (groupId: string, collection: string | null): Promise<void> => {
    if (!groups) return;
    const members = await groups.members(groupId);
    await purge([...members, ...(collection === null ? [] : trackedIn(collection))]);
    await groups.remove(groupId);
  };

  const prepareGroups = async (collections: readonly RemoteCollection[]): Promise<void> => {
    if (!groups) return;
    const container = await groups.localContainer();
    if (container === null) {
      throw new SyncError(
        'no-local-source',
        'Contacts sync keeps the contacts in the On My iPhone account of the Contacts app, and this phone does not have one.',
      );
    }
    containerId = container;
    const existing = await groups.list(container);
    const byId = new Map(existing.map((group) => [group.id, group]));
    const claimed = new Set<string>();
    for (const collection of collections) {
      const mapped = mapping.get(collection.id);
      if (mapped !== undefined && byId.has(mapped)) claimed.add(mapped);
    }
    for (const collection of collections) {
      const wanted = `${collection.name}${GROUP_SUFFIX}`;
      const mapped = mapping.get(collection.id);
      const known = mapped === undefined ? undefined : byId.get(mapped);
      if (known) {
        if (known.name !== wanted) await groups.rename(known.id, wanted);
        continue;
      }
      const found = existing.find((group) => group.name === wanted && !claimed.has(group.id));
      if (found) {
        claimed.add(found.id);
        mapping.set(collection.id, found.id);
        saveMapping(mapping);
        continue;
      }
      const created = await groups.create(wanted, container);
      mapping.set(collection.id, created);
      saveMapping(mapping);
      if (mapped !== undefined) await restoreMembers(created, collection.id);
    }
  };

  /** The contacts to read: the members of each prepared group on iOS, the contacts of the id map on Android. */
  const toRead = async (): Promise<{ id: string; collection: string }[]> => {
    if (!groups) return tracked().map((contact) => ({ id: contact.nativeId, collection: contact.collection }));
    const found: { id: string; collection: string }[] = [];
    for (const collection of prepared) {
      const groupId = mapping.get(collection.id);
      if (groupId === undefined) continue;
      for (const id of await groups.members(groupId)) found.push({ id, collection: collection.id });
    }
    return found;
  };

  return {
    async prepare(collections) {
      await requirePermission(store);
      await prepareGroups(collections);
      prepared = collections;
    },

    async list() {
      const seen = new Set<string>();
      const wanted = (await toRead()).filter(({ id }) => {
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      const bases = new Map(tracked().map((contact) => [contact.nativeId, contact.base]));
      const slots: (NativeListed<CanonContact> | null)[] = wanted.map(() => null);
      await forEachLimited(
        wanted.map((entry, index) => ({ ...entry, index })),
        READ_CONCURRENCY,
        async ({ id, collection, index }) => {
          const contact = await store.read(id);
          if (!contact) return;
          const read = nativeToCanon(contact);
          const base = bases.get(id);
          for (const field of store.unsupported) if (base) read[field] = base[field];
          slots[index] = { nativeId: id, collection, item: read };
        },
        () => false,
      );
      return slots.filter((slot) => slot !== null);
    },

    async create(collection, item) {
      let placement: Placement | null = null;
      if (groups) {
        const groupId = mapping.get(collection);
        if (containerId === null || groupId === undefined) {
          throw new SyncError('unknown', 'The group for this address book is not ready on the phone.');
        }
        placement = { containerId, groupId };
      }
      return await store.create(canonToDraft(item), placement);
    },

    async update(nativeId, item) {
      const existing = await store.read(nativeId);
      if (existing === null) throw new SyncError('unknown', 'This contact is no longer on the phone.');
      const change = canonToChange(existing, item);
      if (!change) return;
      const unsupported: readonly string[] = store.unsupported;
      const kept = Object.fromEntries(
        Object.entries(change).filter(([field]) => !unsupported.includes(field)),
      ) as NativeChange;
      if (Object.keys(kept).length > 0) await store.patch(nativeId, kept);
    },

    remove: (nativeId) => store.remove(nativeId),

    async removeCollection(collection) {
      const groupId = mapping.get(collection);
      if (groups) {
        if (groupId !== undefined) await deleteGroup(groupId, collection);
        mapping.delete(collection);
        saveMapping(mapping);
      } else {
        await purge(trackedIn(collection));
      }
    },

    async clearAll() {
      if ((await store.permission()) !== 'granted') {
        if (mapping.size === 0 && tracked().length === 0) return;
        await requirePermission(store);
      }
      if (groups) {
        const container = await groups.localContainer();
        if (container !== null) {
          for (const group of await groups.list(container)) {
            if (group.name.endsWith(GROUP_SUFFIX)) await deleteGroup(group.id, null);
          }
        }
      }
      await purge(tracked().map((contact) => contact.nativeId));
      mapping.clear();
      kv.remove(NATIVE_MAPPING_KEY);
    },
  };
}
