/**
 * One sync run of one feature, generic over the canonical item type `T`:
 *
 * 1. list the server (items and collections), let the phone adapter prepare its collections and list its items;
 * 2. retire collections that no longer exist on the server: the native collection is removed and its records are
 *    forgotten, the server is never touched;
 * 3. load the server items whose signature moved (bounded concurrency), and ask the server about mapped keys the
 *    listing did not contain before treating them as deleted;
 * 4. plan (see plan.ts for the exact rules) and execute action by action (see execute.ts);
 * 5. save the id map and return a report.
 *
 * A second run with nothing changed does nothing: the stored base is exactly what the next read computes.
 */
import {
  FATAL_CANCELLED,
  FATAL_SESSION,
  SyncError,
  blankReport,
  type FeatureId,
  type FeatureReport,
  type SyncReason,
} from '../feature';
import { executeActions } from './execute';
import { failureCode, failureMessage, isSessionFailure } from './failure';
import { gather } from './gather';
import { saveMap, type IdMap } from './id-map';
import { planSync, type PlanOptions } from './plan';
import type { MergeFn, NativeAdapter, NativeListed, RemoteAdapter } from './types';

export interface SyncDeps<T extends object> {
  feature: FeatureId;
  reason: SyncReason;
  idMap: IdMap<T>;
  remote: RemoteAdapter<T>;
  native: NativeAdapter<T>;
  merge: MergeFn<T>;
  mapOptions: PlanOptions;
  now: () => number;
  /** Most server loads or checks in flight at once. */
  concurrency: number;
  signal?: AbortSignal;
}

/** Removes the native collections the server no longer has and forgets their records. */
async function retireCollections<T extends object>(
  deps: SyncDeps<T>,
  known: ReadonlySet<string>,
  report: FeatureReport,
): Promise<void> {
  const { idMap, native, signal } = deps;
  const stale = new Set(
    idMap
      .records()
      .filter((record) => !known.has(record.collection))
      .map((record) => record.collection),
  );
  for (const collection of stale) {
    if (signal?.aborted === true) return;
    try {
      await native.removeCollection(collection);
      for (const record of idMap.records()) {
        if (record.collection !== collection) continue;
        idMap.remove(record.key);
        report.counts.deletedNative += 1;
      }
    } catch (error) {
      report.errors.push({ message: `Could not remove a collection from this phone. ${failureMessage(error)}` });
    }
  }
}

async function syncOnce<T extends object>(deps: SyncDeps<T>, report: FeatureReport): Promise<void> {
  const { idMap, remote, native } = deps;
  const stop = (): boolean => deps.signal?.aborted === true;
  const listing = await remote.list();
  const known = new Set(listing.collections.map((collection) => collection.id));
  if (known.size === 0 && idMap.size > 0) {
    throw new SyncError('unavailable', 'The server returned an empty list, so nothing was changed.');
  }
  await native.prepare(listing.collections);
  const nativeItems = await native.list();
  await retireCollections(deps, known, report);

  const records = idMap.records().filter((record) => known.has(record.collection));
  const gathered = await gather(remote, listing.items, records, { concurrency: deps.concurrency, stop });
  report.errors.push(...gathered.errors);
  if (stop()) {
    report.fatal = FATAL_CANCELLED;
    return;
  }

  const actions = planSync({
    records,
    remote: gathered.remote,
    native: nativeItems.filter((item: NativeListed<T>) => known.has(item.collection)),
    remoteGone: gathered.gone,
    remoteOutside: gathered.outside,
    readOnly: new Set(
      listing.collections.filter((collection) => !collection.writable).map((collection) => collection.id),
    ),
    merge: deps.merge,
    options: deps.mapOptions,
  });
  await executeActions(
    {
      feature: deps.feature,
      idMap,
      remote,
      native,
      now: deps.now,
      stop,
      report,
      gone: gathered.gone,
      sigs: new Map(gathered.remote.map((row) => [row.key, row.sig])),
    },
    actions,
  );
}

export async function runSync<T extends object>(deps: SyncDeps<T>): Promise<FeatureReport> {
  const report = blankReport(deps.feature, deps.reason, deps.now());
  try {
    await syncOnce(deps, report);
  } catch (error) {
    report.fatal = isSessionFailure(error) ? FATAL_SESSION : failureMessage(error);
    const code = failureCode(error);
    if (code !== undefined) report.fatalCode = code;
  } finally {
    saveMap(deps.feature, deps.idMap);
  }
  report.finishedAt = deps.now();
  report.ok = report.errors.length === 0 && report.fatal === undefined;
  return report;
}
