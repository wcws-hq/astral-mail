/**
 * Three-way merge of two edits of one item, field by field (top level fields of the canonical type).
 *
 * - Both sides hold the same value: that value.
 * - Only one side differs from the base: that side's value (the last writer of the field wins).
 * - Both differ from the base and from each other: the server value, and the field is listed in `conflicts`.
 * - A list field named in `options.sets` merges as a set instead (it never conflicts): the result is
 *   (base + added on the server + added on the phone) minus (removed on the server + removed on the phone). The order
 *   follows the server list, then the entries added on the phone. An entry's identity is its key function.
 */
import { stableStringify } from './canon';
import type { MergeResult } from './types';

export interface MergeOptions<T> {
  sets?: Partial<Record<keyof T, (entry: unknown) => string>>;
}

type KeyOf = (entry: unknown) => string;

const same = (a: unknown, b: unknown): boolean => stableStringify(a) === stableStringify(b);

const asList = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);

function indexByKey(list: unknown[], keyOf: KeyOf): Map<string, unknown> {
  const entries = new Map<string, unknown>();
  for (const entry of list) {
    const key = keyOf(entry);
    if (!entries.has(key)) entries.set(key, entry);
  }
  return entries;
}

function mergeSet(base: unknown, remote: unknown, native: unknown, keyOf: KeyOf): unknown[] {
  const inBase = indexByKey(asList(base), keyOf);
  const inRemote = indexByKey(asList(remote), keyOf);
  const inNative = indexByKey(asList(native), keyOf);
  const merged: unknown[] = [];
  for (const [key, entry] of inRemote) {
    // Removed on the phone: it was in the base and is gone there.
    if (inBase.has(key) && !inNative.has(key)) continue;
    const phoneEntry = inNative.get(key);
    // The same entry on both sides: an edit made on only one side survives, the server's edit wins otherwise.
    merged.push(phoneEntry !== undefined && same(entry, inBase.get(key)) ? phoneEntry : entry);
  }
  for (const [key, entry] of inNative) {
    if (!inRemote.has(key) && !inBase.has(key)) merged.push(entry);
  }
  return merged;
}

export function mergeFields<T extends object>(
  base: T,
  remote: T,
  native: T,
  options: MergeOptions<T> = {},
): MergeResult<T> {
  const value: Record<string, unknown> = {};
  const conflicts: (keyof T)[] = [];
  const fields = new Set<string>([...Object.keys(base), ...Object.keys(remote), ...Object.keys(native)]);
  for (const field of fields) {
    const name = field as keyof T;
    const b: unknown = base[name];
    const r: unknown = remote[name];
    const n: unknown = native[name];
    const keyOf = options.sets?.[name];
    let merged: unknown;
    if (keyOf) {
      merged = mergeSet(b, r, n, keyOf);
    } else if (same(r, n)) {
      merged = r;
    } else if (same(r, b)) {
      merged = n;
    } else {
      merged = r;
      if (!same(n, b)) conflicts.push(name);
    }
    if (merged !== undefined) value[field] = merged;
  }
  return { value: value as T, conflicts };
}
