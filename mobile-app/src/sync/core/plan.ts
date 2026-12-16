/**
 * The planner: from what both stores hold now and what the id map remembers, the list of actions that bring them
 * together. It is pure (no I/O, no clock); the engine gathers the input and executes the output.
 *
 * Vocabulary. A mapped record links a server key to a native item and keeps `base`, the content both sides held after
 * the last successful sync. "Remote changed" (rc) and "native changed" (nc) mean the content differs from `base` by
 * fingerprint, never by listing signature alone. A server row that was not loaded because its signature equals the
 * record's is unchanged (rc is false).
 *
 * Both present (R and N):
 *   - nothing changed: nothing (a record is refreshed when the signature moved or a tombstone is still on it)
 *   - rc only: update-native; nc only: update-remote
 *   - both changed: three-way merge. The sides that differ from the merged value are updated (merge when both are,
 *     one write when one is, only the record when neither). Fields both sides changed differently keep the server value
 *     and are reported as a conflict.
 * Present on the server only (R, N missing: deleted on the phone):
 *   - not rc: delete-remote. It is marked with a durable tombstone 'native-deleted' first, so a failed server deletion
 *     is planned again as the same deletion.
 *   - rc: the edit wins, the item is created on the phone again.
 * Present on the phone only (N, R missing from the listing):
 *   - the server says it is gone (remoteGone, or a 'remote-deleted' tombstone from an earlier failed run): not nc is
 *     delete-native; nc is an edit that wins and the item is created on the server again (new key).
 *   - the server says it exists but is outside the synced window (remoteOutside): nc pushes the edit and keeps the
 *     item; otherwise delete-native. The server is never asked to delete it.
 *   - not verified either way (a failed lookup): nothing happens, the next run asks again.
 * Neither side has it: forget the record (when the server side is verified gone or outside, or tombstoned).
 * Unmapped server item: create-native. Unmapped phone item: create-remote. Before that, an unmapped server item and an
 * unmapped phone item of the same collection with the same fingerprint are linked instead of duplicated: this is what
 * saves the user after a lost id map. Content that differs even slightly is not matched, so it is duplicated.
 *
 * Read-only collections (their id is in `readOnly`) are never written to. Native edits there are reverted from the
 * server copy: update-native for an edited item, create-native for an item deleted on the phone, delete-native for an
 * item that only exists on the phone. These actions carry `reverted: true`. A server deletion never plans a write
 * to the server in such a collection.
 *
 * Mass delete guard. When the delete-remote actions of one collection number at least `massDelete.min` and at least
 * `massDelete.ratio` of that collection's mapped records, none of them is sent. Each becomes a create-native (the item
 * is restored from the server copy) and a `guarded` marker with the count is added. A user who deletes a whole
 * calendar on the phone must never wipe it on the server.
 *
 * Order of the output: markers (conflict, guarded), record-only actions (link, refresh, forget), writes (create,
 * update, merge), then deletions, so an aborted run has done the least destructive work first.
 */
import { fingerprint } from './canon';
import type { MapRecord } from './id-map';
import type { MergeFn, NativeListed, RemoteListed } from './types';

export interface PlanOptions {
  massDelete: { min: number; ratio: number };
}

export const DEFAULT_PLAN_OPTIONS: PlanOptions = { massDelete: { min: 5, ratio: 0.5 } };

export type Action<T> =
  | { type: 'create-native'; key: string; collection: string; item: T; remoteSig: string; reverted?: boolean }
  | { type: 'update-native'; key: string; nativeId: string; item: T; remoteSig: string; reverted?: boolean }
  /** Without a key for a phone item that has no server counterpart. Removes the record too. */
  | { type: 'delete-native'; key?: string; nativeId: string; reverted?: boolean }
  | { type: 'create-remote'; nativeId: string; collection: string; item: T }
  | { type: 'update-remote'; key: string; nativeId: string; item: T }
  /** Removes the record too. */
  | { type: 'delete-remote'; key: string }
  /** Both sides get the merged item. */
  | { type: 'merge'; key: string; nativeId: string; item: T }
  | { type: 'link'; key: string; nativeId: string; collection: string; item: T; remoteSig: string }
  /** Only the record changes: a new base and signature. */
  | { type: 'refresh'; key: string; item: T; remoteSig: string }
  | { type: 'forget'; key: string }
  | { type: 'conflict'; key: string; fields: string[] }
  | { type: 'guarded'; collection: string; count: number };

export interface PlanInput<T> {
  records: readonly MapRecord<T>[];
  remote: readonly RemoteListed<T>[];
  native: readonly NativeListed<T>[];
  /** Keys the engine verified no longer exist on the server. */
  remoteGone: ReadonlySet<string>;
  /** Keys that exist on the server but are outside the synced window. */
  remoteOutside: ReadonlySet<string>;
  readOnly: ReadonlySet<string>;
  merge: MergeFn<T>;
  options: PlanOptions;
}

interface HeldDelete<T> {
  key: string;
  collection: string;
  item: T;
  remoteSig: string;
}

class Planner<T extends object> {
  private readonly input: PlanInput<T>;
  private readonly markers: Action<T>[] = [];
  private readonly records: Action<T>[] = [];
  private readonly writes: Action<T>[] = [];
  private readonly deletes: Action<T>[] = [];
  private readonly held = new Map<string, HeldDelete<T>[]>();

  constructor(input: PlanInput<T>) {
    this.input = input;
  }

  run(): Action<T>[] {
    const remoteByKey = new Map(this.input.remote.map((row) => [row.key, row]));
    const nativeById = new Map(this.input.native.map((item) => [item.nativeId, item]));
    const mappedPerCollection = new Map<string, number>();
    for (const record of this.input.records) {
      mappedPerCollection.set(record.collection, (mappedPerCollection.get(record.collection) ?? 0) + 1);
      const row = remoteByKey.get(record.key);
      const native = nativeById.get(record.nativeId);
      if (row && native) this.both(record, row, native);
      else if (row) this.nativeMissing(record, row);
      else if (native) this.remoteMissing(record, native);
      else this.neitherListed(record);
    }
    this.unmapped();
    this.guard(mappedPerCollection);
    return [...this.markers, ...this.records, ...this.writes, ...this.deletes];
  }

  private writable(collection: string): boolean {
    return !this.input.readOnly.has(collection);
  }

  private isGone(record: MapRecord<T>): boolean {
    return this.input.remoteGone.has(record.key) || record.tombstone === 'remote-deleted';
  }

  /** The loaded server item when it differs from the base, else null. */
  private remoteEdit(record: MapRecord<T>, row: RemoteListed<T>): T | null {
    return row.item !== null && fingerprint(row.item) !== record.baseHash ? row.item : null;
  }

  private both(record: MapRecord<T>, row: RemoteListed<T>, native: NativeListed<T>): void {
    const { key, nativeId } = record;
    const nativeHash = fingerprint(native.item);
    const nativeEdited = nativeHash !== record.baseHash;
    if (!this.writable(record.collection)) {
      const copy = row.item ?? record.base;
      if (nativeHash === fingerprint(copy)) {
        this.touch(record, row);
      } else {
        this.writes.push({
          type: 'update-native',
          key,
          nativeId,
          item: copy,
          remoteSig: row.sig,
          reverted: nativeEdited,
        });
      }
      return;
    }
    const remoteEdit = this.remoteEdit(record, row);
    if (remoteEdit !== null && nativeEdited) {
      this.merged(record, row, remoteEdit, native, nativeHash);
    } else if (remoteEdit !== null) {
      this.writes.push({ type: 'update-native', key, nativeId, item: remoteEdit, remoteSig: row.sig });
    } else if (nativeEdited) {
      this.writes.push({ type: 'update-remote', key, nativeId, item: native.item });
    } else {
      this.touch(record, row);
    }
  }

  private merged(
    record: MapRecord<T>,
    row: RemoteListed<T>,
    remoteEdit: T,
    native: NativeListed<T>,
    nativeHash: string,
  ): void {
    const { key, nativeId } = record;
    const { value, conflicts } = this.input.merge(record.base, remoteEdit, native.item);
    if (conflicts.length > 0) this.markers.push({ type: 'conflict', key, fields: conflicts.map(String) });
    const valueHash = fingerprint(value);
    const nativeDiffers = valueHash !== nativeHash;
    const remoteDiffers = valueHash !== fingerprint(remoteEdit);
    if (nativeDiffers && remoteDiffers) {
      this.writes.push({ type: 'merge', key, nativeId, item: value });
    } else if (nativeDiffers) {
      this.writes.push({ type: 'update-native', key, nativeId, item: value, remoteSig: row.sig });
    } else if (remoteDiffers) {
      this.writes.push({ type: 'update-remote', key, nativeId, item: value });
    } else {
      this.records.push({ type: 'refresh', key, item: value, remoteSig: row.sig });
    }
  }

  /** Nothing changed on either side; the record only follows a moved signature or drops an old tombstone. */
  private touch(record: MapRecord<T>, row: RemoteListed<T>): void {
    if (row.sig !== record.remoteSig || record.tombstone) {
      this.records.push({ type: 'refresh', key: record.key, item: record.base, remoteSig: row.sig });
    }
  }

  /** On the server, gone from the phone. */
  private nativeMissing(record: MapRecord<T>, row: RemoteListed<T>): void {
    const item = row.item ?? record.base;
    const writable = this.writable(record.collection);
    if (!writable || this.remoteEdit(record, row) !== null) {
      this.writes.push({
        type: 'create-native',
        key: record.key,
        collection: row.collection,
        item,
        remoteSig: row.sig,
        reverted: !writable,
      });
      return;
    }
    const held = this.held.get(record.collection) ?? [];
    held.push({ key: record.key, collection: row.collection, item, remoteSig: row.sig });
    this.held.set(record.collection, held);
  }

  /** On the phone, missing from the server listing. */
  private remoteMissing(record: MapRecord<T>, native: NativeListed<T>): void {
    const { key } = record;
    const outside = this.input.remoteOutside.has(key);
    if (!outside && !this.isGone(record)) return;
    const edited = fingerprint(native.item) !== record.baseHash && this.writable(record.collection);
    if (edited && outside) {
      this.writes.push({ type: 'update-remote', key, nativeId: record.nativeId, item: native.item });
    } else if (edited) {
      this.writes.push({
        type: 'create-remote',
        nativeId: record.nativeId,
        collection: record.collection,
        item: native.item,
      });
    } else {
      this.deletes.push({ type: 'delete-native', key, nativeId: record.nativeId });
    }
  }

  private neitherListed(record: MapRecord<T>): void {
    if (this.input.remoteOutside.has(record.key) || this.isGone(record)) {
      this.records.push({ type: 'forget', key: record.key });
    }
  }

  private unmapped(): void {
    const mappedKeys = new Set(this.input.records.map((record) => record.key));
    const mappedNative = new Set(this.input.records.map((record) => record.nativeId));
    const orphans = this.input.native.filter((item) => !mappedNative.has(item.nativeId));
    const candidates = new Map<string, NativeListed<T>[]>();
    for (const orphan of orphans) {
      const id = adoptionId(orphan.collection, orphan.item);
      candidates.set(id, [...(candidates.get(id) ?? []), orphan]);
    }
    const adopted = new Set<string>();
    for (const row of this.input.remote) {
      if (mappedKeys.has(row.key) || row.item === null) continue;
      const match = candidates.get(adoptionId(row.collection, row.item))?.shift();
      if (match) {
        adopted.add(match.nativeId);
        const { key, collection, sig: remoteSig } = row;
        this.records.push({ type: 'link', key, nativeId: match.nativeId, collection, item: row.item, remoteSig });
      } else {
        this.writes.push({
          type: 'create-native',
          key: row.key,
          collection: row.collection,
          item: row.item,
          remoteSig: row.sig,
        });
      }
    }
    for (const orphan of orphans) {
      if (adopted.has(orphan.nativeId)) continue;
      if (this.writable(orphan.collection)) {
        this.writes.push({
          type: 'create-remote',
          nativeId: orphan.nativeId,
          collection: orphan.collection,
          item: orphan.item,
        });
      } else {
        this.deletes.push({ type: 'delete-native', nativeId: orphan.nativeId, reverted: true });
      }
    }
  }

  private guard(mappedPerCollection: ReadonlyMap<string, number>): void {
    const { min, ratio } = this.input.options.massDelete;
    for (const [collection, held] of this.held) {
      const mapped = mappedPerCollection.get(collection) ?? 0;
      if (held.length >= min && held.length >= ratio * mapped) {
        this.markers.push({ type: 'guarded', collection, count: held.length });
        for (const { key, item, remoteSig, collection: where } of held) {
          this.writes.push({ type: 'create-native', key, collection: where, item, remoteSig });
        }
      } else {
        for (const { key } of held) this.deletes.push({ type: 'delete-remote', key });
      }
    }
  }
}

const adoptionId = (collection: string, item: unknown): string => `${collection}\u0000${fingerprint(item)}`;

export function planSync<T extends object>(input: PlanInput<T>): Action<T>[] {
  return new Planner(input).run();
}
