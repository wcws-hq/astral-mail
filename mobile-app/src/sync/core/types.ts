/**
 * The two sides of the engine. An adapter turns one store (the SOGo server, the phone's Calendar or Contacts) into
 * items of a canonical content type `T`: a plain JSON object holding exactly the fields both stores can represent.
 *
 * "Collection" is always the remote collection id (a SOGo calendar or address book). The native adapter maps it to a
 * calendar or group on the phone and reports every native item back under the remote collection id it belongs to.
 */

/** A collection (calendar or address book) as it exists on the server right now. */
export interface RemoteCollection {
  id: string;
  name: string;
  color?: string;
  /** False for a read-only share: the phone never writes to it, and edits made there are undone. */
  writable: boolean;
}

/** One line of the server listing: enough to tell cheaply whether the item changed. */
export interface RemoteRow {
  /** Stable server key of the item, for example 'personal/abc.ics'. */
  key: string;
  collection: string;
  /** Derived from the listing fields (for example a hash of them). The same string means the item did not change. */
  sig: string;
}

export interface RemoteListing {
  items: RemoteRow[];
  /** Every collection that exists on the server, with or without items. */
  collections: RemoteCollection[];
}

export interface RemoteAdapter<T> {
  list(): Promise<RemoteListing>;
  /** The full item, or null when it no longer exists. */
  load(key: string): Promise<T | null>;
  /** Used for a key the listing did not contain: false means deleted, true means outside the synced window. */
  exists(key: string): Promise<boolean>;
  /**
   * `create` and `update` receive only the canonical item. The adapter patches it onto the full server record itself,
   * so fields the canonical type does not carry (attendees, notes, categories, photos and so on) are never lost.
   * They return the item as the server will read it back. A write the person may not make rejects with a SyncError
   * of code 'forbidden'; the engine then undoes the phone's copy.
   */
  create(collection: string, item: T): Promise<{ key: string; sig: string; item: T }>;
  update(key: string, item: T): Promise<{ sig: string; item: T }>;
  remove(key: string): Promise<void>;
}

/** An item on the phone. Only items in collections this app manages are listed. */
export interface NativeListed<T> {
  nativeId: string;
  collection: string;
  item: T;
}

/**
 * Items are stored so that `list()` reads back exactly the canonical item that was written: that is what lets the engine
 * keep the written item as the base of the next comparison.
 */
export interface NativeAdapter<T> {
  /** Checks permission (a SyncError 'permission' when missing) and creates or updates one native collection each. */
  prepare(collections: readonly RemoteCollection[]): Promise<void>;
  list(): Promise<NativeListed<T>[]>;
  /** Returns the id of the new native item. */
  create(collection: string, item: T): Promise<string>;
  update(nativeId: string, item: T): Promise<void>;
  remove(nativeId: string): Promise<void>;
  /** Removes the native collection and every item in it. */
  removeCollection(collection: string): Promise<void>;
}

/** A server row; `item` is null when it was not loaded because its sig matches the record. */
export interface RemoteListed<T> extends RemoteRow {
  item: T | null;
}

export interface MergeResult<T> {
  value: T;
  /** Top level fields that both sides changed differently; the server value was kept. */
  conflicts: (keyof T)[];
}

export type MergeFn<T> = (base: T, remote: T, native: T) => MergeResult<T>;
