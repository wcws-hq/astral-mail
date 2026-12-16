/**
 * Decides when features sync and runs them. Everything that wants a sync calls requestSync(); it never throws.
 *
 * - Only registered and enabled features run, and only while someone is signed in.
 * - One run at a time. A request that arrives during a run marks it dirty and gets exactly one follow-up run; the
 *   follow-up covers every feature requested meanwhile. Foreground and pull-to-refresh requests just wait for the run
 *   that is already going.
 * - Throttle: foreground and pull-to-refresh skip a feature that finished a run in the last 20 seconds, unless it has
 *   not run since the app started. A run that stopped on a fatal error does not count as finished.
 * - Debounce: app-edit waits 2 seconds and native-change 3 seconds for more of the same, then runs. Manual, push,
 *   background and enabled run at once. The promise of a debounced request resolves at once.
 * - A session error ends the run quietly (`fatal: 'session'`); signing in again starts the next one.
 * - After a run that changed anything the matching query roots are invalidated, so the screens read the new data.
 * - A phone with no On My iPhone account cannot take the copy at all. That is not an error to keep showing: the switch is
 *   turned off, nothing is recorded as a failed run, and a neutral flag tells the settings screen to explain it calmly.
 */
import { create } from 'zustand';
import { useSession } from '@/auth/session-store';
import { queryClient } from '@/core/query';
import { failureCode, failureMessage, isSessionFailure } from './core/failure';
import { clearMap } from './core/id-map';
import {
  FATAL_CANCELLED,
  FATAL_SESSION,
  FEATURE_IDS,
  blankReport,
  type FeatureId,
  type FeatureReport,
  type SyncFeature,
  type SyncReason,
} from './feature';
import { useExchangeState } from './exchange/state';
import { getFeature, getFeatures } from './registry';
import { isFeatureEnabled, useSyncSettings, type SyncSettings } from './settings';

/** The query key roots each feature's screens read from. */
export const QUERY_ROOTS: Record<FeatureId, readonly string[]> = { calendar: ['calendar'], contacts: ['contacts'] };

const THROTTLE_MS = 20_000;
const DEBOUNCE_MS: Partial<Record<SyncReason, number>> = { 'app-edit': 2_000, 'native-change': 3_000 };
/** Reasons that fire often and carry no new information: the throttle applies to them. */
const isThrottled = (reason: SyncReason): boolean => reason === 'foreground' || reason === 'pull-to-refresh';

/** Time, injectable for tests. `after` returns a function that cancels the call. */
export interface RunnerClock {
  now: () => number;
  after: (callback: () => void, ms: number) => () => void;
}

const realClock: RunnerClock = {
  now: () => Date.now(),
  after: (callback, ms) => {
    const handle = setTimeout(callback, ms);
    return () => {
      clearTimeout(handle);
    };
  },
};

interface Job {
  reason: SyncReason;
  features: Set<FeatureId>;
}

let clock: RunnerClock = realClock;
let draining: Promise<void> | null = null;
let controller: AbortController | null = null;
let dirty: Job | null = null;
let debounced: Job | null = null;
let cancelDebounce: (() => void) | null = null;
const finishedAt = new Map<FeatureId, number>();

const useRunState = create<{ running: boolean }>(() => ({ running: false }));

/** What the settings screens show: a run is going, and how the last run of each feature ended. */
export function useSyncStatus(): { running: boolean; lastReports: Partial<Record<FeatureId, FeatureReport>> } {
  const running = useRunState((state) => state.running);
  const lastReports = useSyncSettings((state) => state.lastReports);
  return { running, lastReports };
}

export function configureRunner(overrides: Partial<RunnerClock>): void {
  clock = { ...clock, ...overrides };
}

/** For tests: forgets every pending request and the last run times, and puts the real clock back. */
export function resetRunner(): void {
  cancelDebounce?.();
  cancelDebounce = null;
  debounced = null;
  dirty = null;
  draining = null;
  controller = null;
  finishedAt.clear();
  clock = realClock;
  useRunState.setState({ running: false });
}

const signedIn = (): boolean => useSession.getState().status === 'signed-in';

let booting: Promise<void> | null = null;

/**
 * A silent push or the background task can start the app with no screen at all, so nothing has read the session yet.
 * Reading it here is what lets a headless run sync with the session cookie that is already on the phone.
 */
async function sessionReady(): Promise<boolean> {
  if (useSession.getState().status === 'booting') {
    booting ??= useSession
      .getState()
      .boot()
      .finally(() => {
        booting = null;
      });
    await booting;
  }
  return signedIn();
}

const mergeJobs = (first: Job | null, next: Job): Job => ({
  reason: next.reason,
  features: new Set([...(first?.features ?? []), ...next.features]),
});

function changedAnything(report: FeatureReport): boolean {
  return Object.values(report.counts).some((count) => count > 0);
}

async function runFeature(feature: SyncFeature, reason: SyncReason, signal: AbortSignal): Promise<FeatureReport> {
  const startedAt = clock.now();
  try {
    return await feature.run({ reason, signal });
  } catch (error) {
    const fatal = isSessionFailure(error) ? FATAL_SESSION : failureMessage(error);
    const code = failureCode(error);
    return {
      ...blankReport(feature.id, reason, startedAt),
      finishedAt: clock.now(),
      ok: false,
      fatal,
      ...(code === undefined ? {} : { fatalCode: code }),
    };
  }
}

function recentlyFinished(id: FeatureId): boolean {
  const last = finishedAt.get(id);
  return last !== undefined && clock.now() - last < THROTTLE_MS;
}

/** The phone has nowhere to put the copy: the switch goes off and the last report of the feature is forgotten. */
function giveUpWithoutLocalSource(feature: FeatureId): void {
  const { lastReports, set } = useSyncSettings.getState();
  const kept: SyncSettings['lastReports'] = {};
  for (const id of FEATURE_IDS) {
    const last = lastReports[id];
    if (id !== feature && last) kept[id] = last;
  }
  set({ ...(feature === 'calendar' ? { calendar: false } : { contacts: false }), lastReports: kept });
  useExchangeState.getState().set({ noLocalSource: true });
}

function record(report: FeatureReport): void {
  if (report.fatalCode === 'no-local-source') {
    giveUpWithoutLocalSource(report.feature);
    return;
  }
  const { lastReports, set } = useSyncSettings.getState();
  set({ lastReports: { ...lastReports, [report.feature]: report } });
  if (report.fatal === undefined) finishedAt.set(report.feature, clock.now());
  if (changedAnything(report)) void queryClient.invalidateQueries({ queryKey: [...QUERY_ROOTS[report.feature]] });
}

async function runJob(job: Job, signal: AbortSignal): Promise<void> {
  for (const id of FEATURE_IDS) {
    if (signal.aborted || !signedIn()) return;
    const feature = getFeature(id);
    if (!job.features.has(id) || !feature || !isFeatureEnabled(id)) continue;
    if (isThrottled(job.reason) && recentlyFinished(id)) continue;
    useRunState.setState({ running: true });
    const report = await runFeature(feature, job.reason, signal);
    if (report.fatal === FATAL_CANCELLED) return;
    record(report);
    if (report.fatal === FATAL_SESSION) return;
  }
}

async function drain(first: Job): Promise<void> {
  const own = new AbortController();
  controller = own;
  try {
    for (let job: Job | null = first; job; job = takeDirty()) await runJob(job, own.signal);
  } finally {
    controller = null;
    useRunState.setState({ running: false });
  }
}

function takeDirty(): Job | null {
  const job = dirty;
  dirty = null;
  return job;
}

async function dispatch(job: Job): Promise<void> {
  if (!(await sessionReady())) return;
  if (draining) {
    if (!isThrottled(job.reason)) dirty = mergeJobs(dirty, job);
    await draining;
    return;
  }
  const run = drain(job).finally(() => {
    draining = null;
  });
  draining = run;
  await run;
}

/** Never rejects: a failure that reaches here (for example the key-value store refusing a write) must not break a caller. */
async function submit(job: Job): Promise<void> {
  try {
    await dispatch(job);
  } catch {
    // The run records its own failures per feature; nothing here is worth showing.
  }
}

function debounce(job: Job, ms: number): void {
  debounced = mergeJobs(debounced, job);
  cancelDebounce?.();
  cancelDebounce = clock.after(() => {
    const ready = debounced;
    debounced = null;
    cancelDebounce = null;
    if (ready) void submit(ready);
  }, ms);
}

/**
 * Asks for a sync of the given features (all of them by default). Resolves when the run that covers the request has
 * finished, or at once when the request is skipped, throttled or debounced.
 */
export async function requestSync(reason: SyncReason, features: readonly FeatureId[] = FEATURE_IDS): Promise<void> {
  const wanted = features.filter((id) => getFeature(id) !== undefined && isFeatureEnabled(id));
  if (wanted.length === 0) return;
  const job: Job = { reason, features: new Set(wanted) };
  const delay = DEBOUNCE_MS[reason];
  if (delay === undefined) await submit(job);
  else debounce(job, delay);
}

/**
 * Aborts the run in progress and resolves once it has ended, so nothing is still writing to the phone afterwards. Call
 * it before clearing a feature that is switched off. A request waiting for the follow-up run is dropped with the run.
 */
export async function stopSync(): Promise<void> {
  dirty = null;
  controller?.abort();
  try {
    await draining;
  } catch {
    // The run is being thrown away.
  }
}

/**
 * Sign-out and a server change: stops a run in progress, removes everything the features put on the phone, forgets the
 * id maps and the settings, including what was remembered about the Exchange account. Resolves with the features that
 * could not be cleared; the rest is wiped regardless.
 */
export async function wipeSyncData(): Promise<FeatureId[]> {
  cancelDebounce?.();
  cancelDebounce = null;
  debounced = null;
  await stopSync();
  const failed: FeatureId[] = [];
  for (const feature of getFeatures()) {
    try {
      await feature.clear();
    } catch {
      failed.push(feature.id);
    }
  }
  for (const id of FEATURE_IDS) clearMap(id);
  useSyncSettings.getState().reset();
  useExchangeState.getState().reset();
  finishedAt.clear();
  return failed;
}
