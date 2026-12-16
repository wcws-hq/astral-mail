/**
 * The contacts feature: the generic engine run over the SOGo address books (remote.ts) and the phone's Contacts
 * (native.ts). Everything real (the contacts API, the phone store, the signed-in user) is injected; register.ts supplies
 * the real ones.
 *
 * Two kinds of pass over the server (see remote.ts): a light one that only reads the cards whose list row changed, and
 * a deep one that reads every card and compares the content. The deep one runs for the reasons where the person is
 * waiting for a complete result (push, manual, enabled) and otherwise at most every six hours.
 */
import { kv } from '@/core/kv';
import { runSync } from '../core/engine';
import { clearMap, loadMap, type IdMap } from '../core/id-map';
import { DEFAULT_PLAN_OPTIONS } from '../core/plan';
import { SyncError, type PermissionState, type SyncFeature, type SyncReason } from '../feature';
import { mergeContacts, type CanonContact } from './canon';
import { createContactsNative, type TrackedContact } from './native';
import { createContactsRemote, type ContactsApi } from './remote';
import type { ContactStore } from './store';

export const DEEP_PASS_KEY = 'sync.contacts.deep.v1';
export const DEEP_PASS_INTERVAL_MS = 6 * 60 * 60 * 1000;
const SERVER_CONCURRENCY = 4;
const ALWAYS_DEEP: readonly SyncReason[] = ['push', 'manual', 'enabled'];

interface ContactsFeatureDeps {
  store: ContactStore;
  api: ContactsApi;
  /** The signed-in user name, or undefined when nobody is signed in. */
  login: () => string | undefined;
  isEnabled: () => boolean;
  now: () => number;
}

function trackedOf(idMap: IdMap<CanonContact>): TrackedContact[] {
  return idMap.records().map(({ nativeId, collection, base }) => ({ nativeId, collection, base }));
}

function isDeepPass(reason: SyncReason, now: number): boolean {
  if (ALWAYS_DEEP.includes(reason)) return true;
  const last = Number(kv.get(DEEP_PASS_KEY));
  return !Number.isFinite(last) || last <= 0 || now < last || now - last >= DEEP_PASS_INTERVAL_MS;
}

export function createContactsFeature(deps: ContactsFeatureDeps): SyncFeature {
  const { store, api, now } = deps;

  return {
    id: 'contacts',
    label: 'Contacts',
    isEnabled: deps.isEnabled,

    async permission(): Promise<PermissionState> {
      const state = await store.permission();
      return state === 'limited' ? 'denied' : state;
    },

    async requestPermission() {
      return (await store.requestPermission()) === 'granted';
    },

    async run({ reason, signal }) {
      const login = deps.login();
      if (login === undefined || login === '') throw new SyncError('session', 'Sign in again to sync your contacts.');
      const idMap = loadMap<CanonContact>('contacts');
      const deep = isDeepPass(reason, now());
      const report = await runSync({
        feature: 'contacts',
        reason,
        idMap,
        remote: createContactsRemote({
          api,
          login,
          deep,
          known: (key) => idMap.get(key),
          concurrency: SERVER_CONCURRENCY,
        }),
        native: createContactsNative({ store, tracked: () => trackedOf(idMap) }),
        merge: mergeContacts,
        mapOptions: DEFAULT_PLAN_OPTIONS,
        now,
        concurrency: SERVER_CONCURRENCY,
        ...(signal ? { signal } : {}),
      });
      if (deep && report.fatal === undefined) kv.set(DEEP_PASS_KEY, String(now()));
      return report;
    },

    async clear() {
      const idMap = loadMap<CanonContact>('contacts');
      await createContactsNative({ store, tracked: () => trackedOf(idMap) }).clearAll();
      kv.remove(DEEP_PASS_KEY);
      clearMap('contacts');
    },
  };
}
