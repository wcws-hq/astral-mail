import { act, renderHook } from '@testing-library/react-native';
import { SessionEndedError } from '@/core/errors';
import { kv } from '@/core/kv';
import { IdMap, loadMap, saveMap } from './core/id-map';
import { useExchangeState } from './exchange/state';
import {
  SyncError,
  blankReport,
  type FeatureCounts,
  type FeatureId,
  type FeatureReport,
  type SyncFeature,
  type SyncReason,
} from './feature';
import { getFeatures, registerFeature, resetFeatures } from './registry';
import {
  QUERY_ROOTS,
  configureRunner,
  requestSync,
  resetRunner,
  stopSync,
  useSyncStatus,
  wipeSyncData,
} from './runner';
import { useSyncSettings } from './settings';

let mockStatus = 'signed-in';
const mockInvalidate = jest.fn();

jest.mock('@/auth/session-store', () => ({ useSession: { getState: () => ({ status: mockStatus }) } }));
jest.mock('@/core/query', () => ({
  queryClient: { invalidateQueries: (...args: unknown[]) => mockInvalidate(...args) as unknown },
}));

/** A clock the tests move by hand. */
let time = 0;
let timers: { at: number; callback: () => void; live: boolean }[] = [];

function useFakeClock(): void {
  time = 1_000_000;
  timers = [];
  configureRunner({
    now: () => time,
    after: (callback, ms) => {
      const timer = { at: time + ms, callback, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  });
}

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

async function advance(ms: number): Promise<void> {
  const until = time + ms;
  for (;;) {
    const next = timers.filter((timer) => timer.live && timer.at <= until).sort((a, b) => a.at - b.at)[0];
    if (!next) break;
    time = Math.max(time, next.at);
    next.live = false;
    next.callback();
    await flush();
  }
  time = until;
  await flush();
}

interface Gate {
  promise: Promise<undefined>;
  open: () => void;
}

function gate(): Gate {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  return {
    promise,
    open: () => {
      resolve(undefined);
    },
  };
}

interface FakeFeature extends SyncFeature {
  runs: { reason: SyncReason; signal: AbortSignal | undefined }[];
  cleared: number;
  result: (reason: SyncReason) => Partial<FeatureReport>;
  hold: Gate | null;
  failClear: boolean;
  throwOnRun: Error | undefined;
}

function makeFeature(id: FeatureId): FakeFeature {
  const feature: FakeFeature = {
    id,
    label: id,
    runs: [],
    cleared: 0,
    result: () => ({}),
    hold: null,
    failClear: false,
    throwOnRun: undefined,
    isEnabled: () => true,
    permission: () => Promise.resolve('granted'),
    requestPermission: () => Promise.resolve(true),
    run: async ({ reason, signal }) => {
      feature.runs.push({ reason, signal });
      if (feature.hold) await feature.hold.promise;
      if (feature.throwOnRun !== undefined) throw feature.throwOnRun;
      return { ...blankReport(id, reason, time), finishedAt: time, ...feature.result(reason) };
    },
    clear: () => {
      feature.cleared += 1;
      return feature.failClear ? Promise.reject(new Error('cannot clear')) : Promise.resolve();
    },
  };
  return feature;
}

const counts = (over: Partial<FeatureCounts>): FeatureCounts => ({
  ...blankReport('calendar', 'manual', 0).counts,
  ...over,
});

let calendar: FakeFeature;
let contacts: FakeFeature;

beforeEach(() => {
  resetRunner();
  resetFeatures();
  kv.clearAll();
  useSyncSettings.getState().reset();
  useExchangeState.getState().reset();
  mockStatus = 'signed-in';
  mockInvalidate.mockClear();
  useFakeClock();
  calendar = makeFeature('calendar');
  contacts = makeFeature('contacts');
  registerFeature(calendar);
  registerFeature(contacts);
  useSyncSettings.getState().set({ calendar: true, contacts: true });
});

describe('which features run', () => {
  it('runs every registered and enabled feature, calendar first, with the reason and a signal', async () => {
    const order: string[] = [];
    calendar.result = () => (order.push('calendar'), {});
    contacts.result = () => (order.push('contacts'), {});
    await requestSync('manual');
    expect(order).toEqual(['calendar', 'contacts']);
    expect(calendar.runs).toHaveLength(1);
    expect(calendar.runs[0]?.reason).toBe('manual');
    expect(calendar.runs[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('skips a feature that is switched off or not registered', async () => {
    useSyncSettings.getState().set({ contacts: false });
    await requestSync('manual');
    expect(calendar.runs).toHaveLength(1);
    expect(contacts.runs).toHaveLength(0);
    resetFeatures();
    registerFeature(contacts);
    useSyncSettings.getState().set({ contacts: true });
    await requestSync('manual');
    expect(calendar.runs).toHaveLength(1);
    expect(contacts.runs).toHaveLength(1);
  });

  it('only runs the features it is asked for', async () => {
    await requestSync('manual', ['contacts']);
    expect(calendar.runs).toHaveLength(0);
    expect(contacts.runs).toHaveLength(1);
  });

  it('does nothing while nobody is signed in', async () => {
    for (const status of ['signed-out', 'booting', 'needs-server']) {
      mockStatus = status;
      await requestSync('manual');
    }
    expect(calendar.runs).toHaveLength(0);
    expect(contacts.runs).toHaveLength(0);
  });

  it('stops a run when the person signs out in the middle of it', async () => {
    calendar.hold = gate();
    const pending = requestSync('manual');
    await flush();
    mockStatus = 'signed-out';
    calendar.hold.open();
    await pending;
    expect(contacts.runs).toHaveLength(0);
  });

  it('never throws, even when the settings store cannot be written', async () => {
    const spy = jest.spyOn(kv, 'setJson').mockImplementation(() => {
      throw new Error('disk full');
    });
    await expect(requestSync('manual')).resolves.toBeUndefined();
    spy.mockRestore();
  });
});

describe('reports', () => {
  it('keeps the last report of each feature in the settings, on the device too', async () => {
    calendar.result = () => ({ counts: counts({ createdNative: 2 }), conflicts: 1 });
    await requestSync('manual');
    const { lastReports } = useSyncSettings.getState();
    expect(lastReports.calendar).toMatchObject({ feature: 'calendar', ok: true, conflicts: 1 });
    expect(lastReports.calendar?.counts.createdNative).toBe(2);
    expect(lastReports.contacts?.feature).toBe('contacts');
    expect(kv.get('sync.settings.v1')).toContain('"createdNative":2');
  });

  it('turns a feature that throws into a failed report and still runs the others', async () => {
    calendar.throwOnRun = new Error('boom');
    await requestSync('manual');
    expect(useSyncSettings.getState().lastReports.calendar).toMatchObject({
      ok: false,
      fatal: 'Something went wrong. Try again.',
    });
    expect(contacts.runs).toHaveLength(1);
  });
});

describe('a phone with no On My iPhone account', () => {
  const noSource = (): Partial<FeatureReport> => ({
    ok: false,
    fatal: 'This phone keeps all its calendars in online accounts.',
    fatalCode: 'no-local-source',
  });

  it('turns the switch off, keeps no failed report and sets the neutral flag', async () => {
    calendar.result = noSource;
    await requestSync('enabled', ['calendar']);
    const settings = useSyncSettings.getState();
    expect(settings.calendar).toBe(false);
    expect(settings.contacts).toBe(true);
    expect(settings.lastReports.calendar).toBeUndefined();
    expect(useExchangeState.getState().noLocalSource).toBe(true);
    expect(kv.get('sync.exchange.v1')).toContain('"noLocalSource":true');
  });

  it('does not stop the other feature, and keeps its report', async () => {
    calendar.result = noSource;
    await requestSync('manual');
    expect(contacts.runs).toHaveLength(1);
    expect(useSyncSettings.getState().lastReports.contacts?.feature).toBe('contacts');
    expect(useSyncSettings.getState().contacts).toBe(true);
  });

  it('does the same when the feature throws the failure itself', async () => {
    contacts.throwOnRun = new SyncError('no-local-source', 'No account.');
    await requestSync('manual', ['contacts']);
    expect(useSyncSettings.getState().contacts).toBe(false);
    expect(useSyncSettings.getState().lastReports.contacts).toBeUndefined();
    expect(useExchangeState.getState().noLocalSource).toBe(true);
  });

  it('leaves every other failure as an error report with the switch on', async () => {
    calendar.throwOnRun = new SyncError('unavailable', 'The server returned an empty list.');
    await requestSync('manual', ['calendar']);
    expect(useSyncSettings.getState().calendar).toBe(true);
    expect(useSyncSettings.getState().lastReports.calendar).toMatchObject({
      ok: false,
      fatal: 'The server returned an empty list.',
      fatalCode: 'unavailable',
    });
    expect(useExchangeState.getState().noLocalSource).toBe(false);
  });
});

describe('a session error', () => {
  it('ends the run quietly when a feature reports it', async () => {
    calendar.result = () => ({ ok: false, fatal: 'session' });
    await expect(requestSync('manual')).resolves.toBeUndefined();
    expect(contacts.runs).toHaveLength(0);
    expect(useSyncSettings.getState().lastReports.calendar?.fatal).toBe('session');
  });

  it('ends the run quietly when a feature throws it', async () => {
    calendar.throwOnRun = new SessionEndedError();
    await expect(requestSync('manual')).resolves.toBeUndefined();
    expect(contacts.runs).toHaveLength(0);
    expect(useSyncSettings.getState().lastReports.calendar?.fatal).toBe('session');
  });

  it('runs again once the request comes again', async () => {
    calendar.result = () => ({ ok: false, fatal: 'session' });
    await requestSync('manual');
    calendar.result = () => ({});
    await requestSync('manual');
    expect(calendar.runs).toHaveLength(2);
    expect(contacts.runs).toHaveLength(1);
  });
});

describe('one run at a time', () => {
  it('gives requests during a run exactly one follow-up run', async () => {
    calendar.hold = gate();
    const first = requestSync('manual');
    await flush();
    expect(calendar.runs).toHaveLength(1);
    const second = requestSync('push');
    const third = requestSync('manual');
    const fourth = requestSync('enabled');
    await flush();
    expect(calendar.runs).toHaveLength(1);
    const held = calendar.hold;
    calendar.hold = null;
    held.open();
    await Promise.all([first, second, third, fourth]);
    expect(calendar.runs).toHaveLength(2);
    expect(contacts.runs).toHaveLength(2);
  });

  it('runs the follow-up for the features requested meanwhile, not for all of them', async () => {
    calendar.hold = gate();
    const first = requestSync('manual', ['calendar']);
    await flush();
    const second = requestSync('enabled', ['contacts']);
    const held = calendar.hold;
    calendar.hold = null;
    held.open();
    await Promise.all([first, second]);
    expect(calendar.runs).toHaveLength(1);
    expect(contacts.runs).toHaveLength(1);
    expect(contacts.runs[0]?.reason).toBe('enabled');
  });

  it('lets a foreground or pull-to-refresh request wait for the run that is going', async () => {
    calendar.hold = gate();
    const first = requestSync('manual');
    await flush();
    const waiting = [requestSync('foreground'), requestSync('pull-to-refresh')];
    const held = calendar.hold;
    calendar.hold = null;
    held.open();
    await Promise.all([first, ...waiting]);
    expect(calendar.runs).toHaveLength(1);
    expect(contacts.runs).toHaveLength(1);
  });

  it('can run again after a run ended', async () => {
    await requestSync('manual');
    await requestSync('manual');
    expect(calendar.runs).toHaveLength(2);
  });
});

describe('throttle', () => {
  it('skips foreground and pull-to-refresh within 20 seconds of the last run', async () => {
    await requestSync('foreground');
    await advance(10_000);
    await requestSync('foreground');
    await requestSync('pull-to-refresh');
    expect(calendar.runs).toHaveLength(1);
    await advance(10_001);
    await requestSync('pull-to-refresh');
    expect(calendar.runs).toHaveLength(2);
  });

  it('never throttles manual, push, enabled or background', async () => {
    await requestSync('manual');
    await requestSync('push');
    await requestSync('enabled');
    await requestSync('background');
    expect(calendar.runs.map((run) => run.reason)).toEqual(['manual', 'push', 'enabled', 'background']);
  });

  it('runs a feature that has not run yet, even inside the window of another', async () => {
    await requestSync('foreground', ['calendar']);
    await advance(5_000);
    await requestSync('foreground');
    expect(calendar.runs).toHaveLength(1);
    expect(contacts.runs).toHaveLength(1);
  });

  it('does not count a run that stopped on a fatal error', async () => {
    calendar.result = () => ({ ok: false, fatal: 'The server could not be reached. Check your connection.' });
    await requestSync('foreground');
    await requestSync('foreground');
    expect(calendar.runs).toHaveLength(2);
  });
});

describe('debounce', () => {
  it('waits two seconds for more app edits and then runs once', async () => {
    await expect(requestSync('app-edit')).resolves.toBeUndefined();
    expect(calendar.runs).toHaveLength(0);
    await advance(1_500);
    await requestSync('app-edit');
    await advance(1_999);
    expect(calendar.runs).toHaveLength(0);
    await advance(2);
    expect(calendar.runs).toHaveLength(1);
    expect(calendar.runs[0]?.reason).toBe('app-edit');
    await advance(10_000);
    expect(calendar.runs).toHaveLength(1);
  });

  it('waits three seconds for native changes', async () => {
    await requestSync('native-change', ['contacts']);
    await advance(2_999);
    expect(contacts.runs).toHaveLength(0);
    await advance(2);
    expect(contacts.runs).toHaveLength(1);
    expect(calendar.runs).toHaveLength(0);
  });

  it('runs the features of every request that was waiting', async () => {
    await requestSync('app-edit', ['calendar']);
    await requestSync('app-edit', ['contacts']);
    await advance(2_000);
    expect(calendar.runs).toHaveLength(1);
    expect(contacts.runs).toHaveLength(1);
  });

  it('is not held back by a throttle', async () => {
    await requestSync('manual');
    await requestSync('app-edit');
    await advance(2_000);
    expect(calendar.runs).toHaveLength(2);
  });
});

describe('queries', () => {
  it('invalidates the roots of a feature whose run changed something', async () => {
    calendar.result = () => ({ counts: counts({ updatedNative: 1 }) });
    await requestSync('manual');
    expect(mockInvalidate).toHaveBeenCalledTimes(1);
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ['calendar'] });
  });

  it('invalidates each feature on its own, for any kind of change', async () => {
    for (const field of [
      'createdNative',
      'deletedNative',
      'createdRemote',
      'updatedRemote',
      'deletedRemote',
      'linked',
    ] as const) {
      mockInvalidate.mockClear();
      contacts.result = () => ({ counts: counts({ [field]: 1 }) });
      await requestSync('manual', ['contacts']);
      expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ['contacts'] });
    }
  });

  it('leaves the queries alone after a run that changed nothing', async () => {
    await requestSync('manual');
    expect(mockInvalidate).not.toHaveBeenCalled();
  });

  it('names the roots in one place', () => {
    expect(QUERY_ROOTS).toEqual({ calendar: ['calendar'], contacts: ['contacts'] });
  });
});

describe('useSyncStatus', () => {
  it('follows a run and its report', async () => {
    const { result } = await renderHook(() => useSyncStatus());
    expect(result.current.running).toBe(false);
    expect(result.current.lastReports).toEqual({});
    calendar.hold = gate();
    let pending = Promise.resolve();
    await act(() => {
      pending = requestSync('manual', ['calendar']);
    });
    await act(flush);
    expect(result.current.running).toBe(true);
    const held = calendar.hold;
    calendar.hold = null;
    await act(async () => {
      held.open();
      await pending;
    });
    expect(result.current.running).toBe(false);
    expect(result.current.lastReports.calendar?.ok).toBe(true);
  });
});

describe('stopSync', () => {
  it('aborts the run in progress, resolves when it has ended and drops the waiting follow-up', async () => {
    calendar.hold = gate();
    const pending = requestSync('manual');
    await flush();
    const follow = requestSync('push');
    let stopped = false;
    const stopping = stopSync().then(() => {
      stopped = true;
    });
    await flush();
    expect(calendar.runs[0]?.signal?.aborted).toBe(true);
    expect(stopped).toBe(false);
    calendar.result = () => ({ ok: false, fatal: 'cancelled' });
    calendar.hold.open();
    await Promise.all([pending, follow, stopping]);
    expect(stopped).toBe(true);
    expect(calendar.runs).toHaveLength(1);
    expect(contacts.runs).toHaveLength(0);
  });

  it('resolves at once when nothing is running, and does not stop the next run', async () => {
    await expect(stopSync()).resolves.toBeUndefined();
    await requestSync('manual');
    expect(calendar.runs).toHaveLength(1);
    expect(calendar.runs[0]?.signal?.aborted).toBe(false);
  });

  it('keeps a debounced request', async () => {
    await requestSync('app-edit');
    await stopSync();
    await advance(2_000);
    expect(calendar.runs).toHaveLength(1);
  });
});

describe('wipeSyncData', () => {
  it('clears every feature, removes the maps and resets the settings', async () => {
    saveMap('calendar', new IdMap());
    saveMap('contacts', new IdMap());
    useSyncSettings.getState().set({ realtime: true, deviceId: 'abc' });
    useExchangeState.getState().set({
      started: { passwordId: 8, name: 'astral-mail phone sync 2026-11-16', startedAt: 1, done: true },
      noLocalSource: true,
    });
    await requestSync('manual');
    const failed = await wipeSyncData();
    expect(failed).toEqual([]);
    expect(calendar.cleared).toBe(1);
    expect(contacts.cleared).toBe(1);
    expect(kv.get('sync.map.calendar.v1')).toBeNull();
    expect(kv.get('sync.map.contacts.v1')).toBeNull();
    expect(loadMap('calendar').size).toBe(0);
    expect(kv.get('sync.settings.v1')).toBeNull();
    expect(kv.get('sync.exchange.v1')).toBeNull();
    expect(useExchangeState.getState()).toMatchObject({ started: null, noLocalSource: false });
    expect(useSyncSettings.getState()).toMatchObject({
      calendar: false,
      contacts: false,
      realtime: false,
      deviceId: null,
      lastReports: {},
    });
  });

  it('swallows a feature that cannot clear, reports it, and wipes the rest', async () => {
    calendar.failClear = true;
    saveMap('calendar', new IdMap());
    const failed = await wipeSyncData();
    expect(failed).toEqual(['calendar']);
    expect(contacts.cleared).toBe(1);
    expect(kv.get('sync.map.calendar.v1')).toBeNull();
    expect(useSyncSettings.getState().calendar).toBe(false);
  });

  it('wipes the maps of features that are not registered', async () => {
    resetFeatures();
    saveMap('contacts', new IdMap());
    expect(await wipeSyncData()).toEqual([]);
    expect(kv.get('sync.map.contacts.v1')).toBeNull();
  });

  it('stops a run in progress first and clears only after it has ended', async () => {
    calendar.hold = gate();
    const pending = requestSync('manual');
    await flush();
    const signal = calendar.runs[0]?.signal;
    const wiping = wipeSyncData();
    await flush();
    expect(signal?.aborted).toBe(true);
    expect(calendar.cleared).toBe(0);
    calendar.result = () => ({ ok: false, fatal: 'cancelled' });
    calendar.hold.open();
    await Promise.all([pending, wiping]);
    expect(calendar.cleared).toBe(1);
    expect(contacts.runs).toHaveLength(0);
    expect(useSyncSettings.getState().calendar).toBe(false);
  });

  it('forgets pending debounced requests', async () => {
    await requestSync('app-edit');
    await wipeSyncData();
    useSyncSettings.getState().set({ calendar: true });
    await advance(5_000);
    expect(calendar.runs).toHaveLength(0);
  });

  it('keeps the registered features', async () => {
    await wipeSyncData();
    expect(getFeatures()).toHaveLength(2);
  });
});
