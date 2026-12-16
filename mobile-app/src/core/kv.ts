/**
 * Small, non-secret settings and caches on the device (expo-sqlite key-value store). Nothing in here is a credential:
 * secrets go to the OS secure store (see auth/secure.ts).
 */
import Storage from 'expo-sqlite/kv-store';

export const kv = {
  get(key: string): string | null {
    return Storage.getItemSync(key);
  },
  set(key: string, value: string): void {
    Storage.setItemSync(key, value);
  },
  remove(key: string): void {
    Storage.removeItemSync(key);
  },
  getJson<T>(key: string, fallback: T): T {
    const raw = Storage.getItemSync(key);
    if (raw === null) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  },
  setJson(key: string, value: unknown): void {
    Storage.setItemSync(key, JSON.stringify(value));
  },
  /** Removes everything this app kept in the key-value store. */
  clearAll(): void {
    Storage.clearSync();
  },
  async getAsync(key: string): Promise<string | null> {
    return Storage.getItem(key);
  },
  async setAsync(key: string, value: string): Promise<void> {
    await Storage.setItem(key, value);
  },
  async removeAsync(key: string): Promise<void> {
    await Storage.removeItem(key);
  },
};

/** Keys used with kv. One place, so a wipe and a reader never disagree. */
export const KV_KEYS = {
  serverUrl: 'server.url',
  lastSession: 'session.last',
  preferences: 'preferences.v1',
  queryCache: 'query.cache.v1',
  vaultMeta: 'vault.meta',
  resumeMeta: 'resume.meta',
  appLock: 'applock.v1',
  outbox: 'outbox.v1',
  snippets: 'snippets.v1',
  draftIndex: 'drafts.local.v1',
} as const;
