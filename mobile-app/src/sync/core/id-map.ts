/**
 * The link between the two stores: which phone item belongs to which server item, and what both held after the last
 * successful sync (`base`). Every change of the next run is found by comparing against that base.
 *
 * The map holds personal content (the bases), so it lives in the private key-value store and is wiped with the rest of
 * the sync data (clearMap). A lost or damaged map is not fatal: the planner links identical items again instead of
 * duplicating them.
 */
import { kv } from '@/core/kv';
import type { FeatureId } from '../feature';

export type Tombstone = 'native-deleted' | 'remote-deleted';

export interface MapRecord<T> {
  /** Stable server key of the item, for example 'personal/abc.ics'. */
  key: string;
  /** Server collection id. */
  collection: string;
  nativeId: string;
  /** The canonical content both sides held after the last successful sync. */
  base: T;
  /** fingerprint(base). */
  baseHash: string;
  /** The listing signature of the server item at that moment. */
  remoteSig: string;
  /** A deletion decided but not finished: it is planned again until it succeeds. */
  tombstone?: Tombstone;
  tombstoneAt?: number;
}

interface SavedMap<T> {
  version: number;
  records: MapRecord<T>[];
}

const VERSION = 1;

const isText = (value: unknown): value is string => typeof value === 'string';
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function toRecord<T>(raw: unknown): MapRecord<T> | null {
  if (!isPlainObject(raw)) return null;
  const { key, collection, nativeId, base, baseHash, remoteSig, tombstone, tombstoneAt } = raw;
  if (!isText(key) || !isText(collection) || !isText(nativeId) || !isText(baseHash) || !isText(remoteSig)) return null;
  if (!isPlainObject(base)) return null;
  const record: MapRecord<T> = { key, collection, nativeId, base: base as T, baseHash, remoteSig };
  if (tombstone === 'native-deleted' || tombstone === 'remote-deleted') {
    record.tombstone = tombstone;
    if (typeof tombstoneAt === 'number') record.tombstoneAt = tombstoneAt;
  }
  return record;
}

export class IdMap<T> {
  private readonly byKey = new Map<string, MapRecord<T>>();
  private readonly byNative = new Map<string, string>();

  get size(): number {
    return this.byKey.size;
  }

  get(key: string): MapRecord<T> | undefined {
    return this.byKey.get(key);
  }

  getByNativeId(nativeId: string): MapRecord<T> | undefined {
    const key = this.byNative.get(nativeId);
    return key === undefined ? undefined : this.byKey.get(key);
  }

  /** A phone item belongs to exactly one server item: a record that held the same native id under another key is dropped. */
  upsert(record: MapRecord<T>): void {
    const previous = this.byKey.get(record.key);
    if (previous) this.byNative.delete(previous.nativeId);
    const holder = this.byNative.get(record.nativeId);
    if (holder !== undefined && holder !== record.key) this.byKey.delete(holder);
    this.byKey.set(record.key, record);
    this.byNative.set(record.nativeId, record.key);
  }

  remove(key: string): boolean {
    const record = this.byKey.get(key);
    if (!record) return false;
    this.byKey.delete(key);
    this.byNative.delete(record.nativeId);
    return true;
  }

  records(): MapRecord<T>[] {
    return [...this.byKey.values()];
  }

  byCollection(): Map<string, MapRecord<T>[]> {
    const groups = new Map<string, MapRecord<T>[]>();
    for (const record of this.byKey.values()) {
      const group = groups.get(record.collection);
      if (group) group.push(record);
      else groups.set(record.collection, [record]);
    }
    return groups;
  }

  toJSON(): SavedMap<T> {
    return { version: VERSION, records: this.records() };
  }

  /** Reads a saved map. Anything that is not a map of this version gives an empty one; a bad record is skipped. */
  static fromJSON<T>(raw: unknown): IdMap<T> {
    const map = new IdMap<T>();
    if (!isPlainObject(raw) || raw.version !== VERSION || !Array.isArray(raw.records)) return map;
    for (const entry of raw.records as unknown[]) {
      const record = toRecord<T>(entry);
      if (record) map.upsert(record);
    }
    return map;
  }
}

const mapKey = (feature: FeatureId): string => `sync.map.${feature}.v1`;

export function loadMap<T>(feature: FeatureId): IdMap<T> {
  return IdMap.fromJSON<T>(kv.getJson<unknown>(mapKey(feature), null));
}

export function saveMap<T>(feature: FeatureId, map: IdMap<T>): void {
  kv.setJson(mapKey(feature), map);
}

export function clearMap(feature: FeatureId): void {
  kv.remove(mapKey(feature));
}
