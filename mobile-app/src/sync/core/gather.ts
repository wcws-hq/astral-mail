/**
 * The reading half of a run on the server side: load the items whose listing signature moved, then ask about the mapped
 * keys the listing did not contain (false: deleted, true: outside the synced window). A failed read of one item leaves
 * that item out of the plan for this run; the next run asks again.
 */
import type { SyncProblem } from '../feature';
import { failureMessage, isSessionFailure } from './failure';
import type { MapRecord } from './id-map';
import { forEachLimited } from './pool';
import type { RemoteAdapter, RemoteListed, RemoteRow } from './types';

interface Gathered<T> {
  /** Listed rows; `item` is set for the ones that were loaded. A row whose load failed or found nothing is left out. */
  remote: RemoteListed<T>[];
  gone: Set<string>;
  outside: Set<string>;
  errors: SyncProblem[];
}

interface GatherOptions {
  concurrency: number;
  stop: () => boolean;
}

export async function gather<T extends object>(
  remote: RemoteAdapter<T>,
  rows: readonly RemoteRow[],
  records: readonly MapRecord<T>[],
  options: GatherOptions,
): Promise<Gathered<T>> {
  const known = new Map(records.map((record) => [record.key, record]));
  const listed: RemoteListed<T>[] = rows.map((row) => ({ ...row, item: null }));
  const gone = new Set<string>();
  const outside = new Set<string>();
  const failed = new Set<string>();
  const errors: SyncProblem[] = [];
  const session: { lost: boolean; error: unknown } = { lost: false, error: null };
  const halted = (): boolean => session.lost || options.stop();

  const attempt = async (key: string, label: string, work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (error) {
      failed.add(key);
      if (isSessionFailure(error)) {
        session.lost = true;
        session.error = error;
      } else {
        errors.push({ key, message: `${label} ${failureMessage(error)}` });
      }
    }
  };

  const changed = listed.filter((row) => known.get(row.key)?.remoteSig !== row.sig);
  await forEachLimited(
    changed,
    options.concurrency,
    (row) =>
      attempt(row.key, 'Could not read an item from the server.', async () => {
        row.item = await remote.load(row.key);
        if (row.item === null) gone.add(row.key);
      }),
    halted,
  );

  const listedKeys = new Set(listed.map((row) => row.key));
  // A key tombstoned as deleted on the server earlier is known to be gone: the planner reads the tombstone.
  const missing = records.filter((record) => !listedKeys.has(record.key) && record.tombstone !== 'remote-deleted');
  await forEachLimited(
    missing,
    options.concurrency,
    (record) =>
      attempt(record.key, 'Could not check an item on the server.', async () => {
        const exists = await remote.exists(record.key);
        (exists ? outside : gone).add(record.key);
      }),
    halted,
  );

  if (session.lost) throw session.error;
  return { remote: listed.filter((row) => !failed.has(row.key) && !gone.has(row.key)), gone, outside, errors };
}
