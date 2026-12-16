/** The last searches, kept on this device only (the key-value store). They are texts the person typed, never mail. */
import { kv } from '@/core/kv';

export const MAX_RECENT = 8;
const KEY = 'search.recent.v1';

/**
 * Puts a search first and keeps the newest MAX_RECENT. An earlier copy of it (ignoring case) goes, and so does an earlier
 * search that this one only extends ("inv" when "invoice" is typed), which is the same search half typed.
 */
export function addRecent(list: readonly string[], text: string): string[] {
  const clean = text.trim();
  if (clean === '') return [...list];
  const wanted = clean.toLowerCase();
  const rest = list.filter((entry) => !wanted.startsWith(entry.toLowerCase()));
  return [clean, ...rest].slice(0, MAX_RECENT);
}

export function loadRecent(): string[] {
  const saved = kv.getJson<unknown>(KEY, []);
  return Array.isArray(saved)
    ? saved.filter((entry): entry is string => typeof entry === 'string').slice(0, MAX_RECENT)
    : [];
}

export function saveRecent(list: readonly string[]): void {
  kv.setJson(KEY, list);
}

export function clearRecent(): void {
  kv.remove(KEY);
}
