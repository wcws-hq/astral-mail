import { kv } from '@/core/kv';
import { loadMap } from '../core/id-map';
import type { SyncReason } from '../feature';
import { FakeContactStore, FakeContactsApi } from './fakes';
import { DEEP_PASS_INTERVAL_MS, DEEP_PASS_KEY, createContactsFeature } from './feature';
import { GROUP_SUFFIX, NATIVE_MAPPING_KEY } from './native';

const HOUR = 60 * 60 * 1000;

function build() {
  const api = new FakeContactsApi();
  api.addBook('personal', 'Personal');
  api.add('personal', { id: 'a.vcf', fullName: 'Ada', givenName: 'Ada' });
  api.add('personal', { id: 'b.vcf', fullName: 'Bob', givenName: 'Bob' });
  const store = new FakeContactStore();
  const clock = { now: 10 * DEEP_PASS_INTERVAL_MS, login: 'ada' as string | undefined };
  const feature = createContactsFeature({
    store,
    api,
    login: () => clock.login,
    isEnabled: () => true,
    now: () => clock.now,
  });
  const readsOf = async (reason: SyncReason): Promise<number> => {
    api.calls.fetchEntry.length = 0;
    const report = await feature.run({ reason });
    expect(report.errors).toEqual([]);
    expect(report.fatal).toBeUndefined();
    return api.calls.fetchEntry.length;
  };
  return { api, store, clock, feature, readsOf };
}

beforeEach(() => {
  kv.clearAll();
});

describe('feature', () => {
  it('is the contacts feature', () => {
    const { feature } = build();
    expect(feature.id).toBe('contacts');
    expect(feature.label).toBe('Contacts');
    expect(feature.isEnabled()).toBe(true);
  });

  it('reports permission, and treats limited access as denied', async () => {
    const { feature, store } = build();
    const states = { granted: 'granted', limited: 'denied', denied: 'denied', undetermined: 'undetermined' } as const;
    for (const [access, expected] of Object.entries(states)) {
      store.access = access as keyof typeof states;
      expect(await feature.permission()).toBe(expected);
      expect(await feature.requestPermission()).toBe(access === 'granted');
    }
  });

  it('fails with a permission error when access is missing', async () => {
    const { feature, store } = build();
    store.access = 'denied';
    const report = await feature.run({ reason: 'manual' });
    expect(report.ok).toBe(false);
    expect(report.fatal).toContain('contacts');
    expect(kv.get(DEEP_PASS_KEY)).toBeNull();
  });

  it('asks for a new sign-in when nobody is signed in', async () => {
    const { feature, clock } = build();
    clock.login = undefined;
    await expect(feature.run({ reason: 'manual' })).rejects.toMatchObject({ code: 'session' });
  });
});

describe('light and deep passes', () => {
  it('reads every card the first time, and then only the cards whose list row changed', async () => {
    const { readsOf, clock, api } = build();
    expect(await readsOf('foreground')).toBe(2);
    expect(kv.get(DEEP_PASS_KEY)).toBe(String(clock.now));
    clock.now += HOUR;
    expect(await readsOf('foreground')).toBe(0);
    expect(await readsOf('pull-to-refresh')).toBe(0);
    expect(await readsOf('background')).toBe(0);
    expect(await readsOf('app-edit')).toBe(0);
    expect(await readsOf('native-change')).toBe(0);
    api.edit('personal/a.vcf', { surname: 'King' });
    expect(await readsOf('foreground')).toBe(1);
  });

  it('goes deep for push, manual and enabled, at any time', async () => {
    const { readsOf, clock } = build();
    await readsOf('foreground');
    clock.now += 1000;
    for (const reason of ['push', 'manual', 'enabled'] as const) expect(await readsOf(reason)).toBe(2);
  });

  it('goes deep again after six hours, and not before', async () => {
    const { readsOf, clock } = build();
    await readsOf('foreground');
    clock.now += DEEP_PASS_INTERVAL_MS - 1;
    expect(await readsOf('foreground')).toBe(0);
    clock.now += 1;
    expect(await readsOf('foreground')).toBe(2);
    expect(kv.get(DEEP_PASS_KEY)).toBe(String(clock.now));
    clock.now += HOUR;
    expect(await readsOf('foreground')).toBe(0);
  });

  it('goes deep when the clock went backwards', async () => {
    const { readsOf, clock } = build();
    await readsOf('foreground');
    clock.now -= HOUR;
    expect(await readsOf('foreground')).toBe(2);
  });
});

describe('clear', () => {
  it('removes the groups and contacts it made, the saved mapping, the id map and the deep pass time', async () => {
    const { feature, store, readsOf } = build();
    await readsOf('manual');
    expect(store.contacts.size).toBe(2);
    expect(loadMap('contacts').size).toBe(2);
    store.addByUser({ givenName: 'Private' });
    await feature.clear();
    expect(store.groupNames()).toEqual([]);
    expect([...store.contacts.values()].map((contact) => contact.givenName)).toEqual(['Private']);
    expect(loadMap('contacts').size).toBe(0);
    expect(kv.get(NATIVE_MAPPING_KEY)).toBeNull();
    expect(kv.get(DEEP_PASS_KEY)).toBeNull();
  });

  it('puts the group back under its name on the next run', async () => {
    const { feature, store, readsOf } = build();
    await readsOf('manual');
    await feature.clear();
    await readsOf('manual');
    expect(store.groupNames()).toEqual([`Personal${GROUP_SUFFIX}`]);
    expect(store.contacts.size).toBe(2);
  });
});
