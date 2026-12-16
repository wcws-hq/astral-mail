/**
 * Server state (TanStack Query) with an on-device copy so lists open at once and can be read offline. Only queries marked
 * `meta: { persist: true }` are saved: folder lists, message lists, opened messages. The copy lives in the app's private
 * key-value store, is dropped on sign-out and when another mailbox signs in, and never holds a credential.
 */
import { QueryClient } from '@tanstack/react-query';
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import type { Query } from '@tanstack/react-query';
import { ApiError, SessionEndedError } from './errors';
import { KV_KEYS, kv } from './kv';

export const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function retryable(failureCount: number, error: unknown): boolean {
  if (error instanceof SessionEndedError) return false;
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 2;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: CACHE_MAX_AGE_MS,
      retry: retryable,
      networkMode: 'offlineFirst',
      refetchOnWindowFocus: false,
    },
    mutations: { networkMode: 'online' },
  },
});

export const persister = createAsyncStoragePersister({
  storage: {
    getItem: (key) => kv.getAsync(key),
    setItem: (key, value) => kv.setAsync(key, value),
    removeItem: (key) => kv.removeAsync(key),
  },
  key: KV_KEYS.queryCache,
  throttleTime: 3_000,
});

export const persistOptions = {
  persister,
  maxAge: CACHE_MAX_AGE_MS,
  buster: '1',
  dehydrateOptions: {
    shouldDehydrateQuery: (query: Query): boolean => query.state.status === 'success' && query.meta?.persist === true,
  },
};

/** Forgets everything cached in memory and on disk. */
export async function clearQueryCache(): Promise<void> {
  queryClient.clear();
  await persister.removeClient();
}
