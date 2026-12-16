/**
 * The writing half of a run: executes the planner's actions one at a time. One failed action never stops the run: it is
 * reported and tried again next run, because a failed write leaves the id map as it was. The map follows every
 * successful action and is saved to disk every PERSIST_EVERY actions and by the engine at the end.
 *
 * A write to the server that is refused with SyncError 'forbidden' is not an error. The phone's copy is put back from
 * the server's copy (and counted as reverted), so the two sides agree again.
 */
import { FATAL_CANCELLED, type FeatureCounts, type FeatureId, type FeatureReport } from '../feature';
import { fingerprint } from './canon';
import { failureMessage, isForbidden, isSessionFailure } from './failure';
import { saveMap, type IdMap, type Tombstone } from './id-map';
import type { Action } from './plan';
import type { NativeAdapter, RemoteAdapter } from './types';

const PERSIST_EVERY = 50;

export interface ExecContext<T extends object> {
  feature: FeatureId;
  idMap: IdMap<T>;
  remote: RemoteAdapter<T>;
  native: NativeAdapter<T>;
  now: () => number;
  stop: () => boolean;
  report: FeatureReport;
  /** Keys verified deleted on the server. */
  gone: ReadonlySet<string>;
  /** Listing signature per server key, for the records written when a refused change is undone. */
  sigs: ReadonlyMap<string, string>;
}

type RemoteWrite<T> = Extract<Action<T>, { type: 'create-remote' | 'update-remote' | 'delete-remote' | 'merge' }>;

const FAILURE_LABEL: Partial<Record<Action<object>['type'], string>> = {
  'create-native': 'Could not add an item to this phone.',
  'update-native': 'Could not update an item on this phone.',
  'delete-native': 'Could not remove an item from this phone.',
  'create-remote': 'Could not add an item to the server.',
  'update-remote': 'Could not update an item on the server.',
  'delete-remote': 'Could not delete an item on the server.',
  merge: 'Could not combine the changes to an item.',
};

function isRemoteWrite<T>(action: Action<T>): action is RemoteWrite<T> {
  return (
    action.type === 'create-remote' ||
    action.type === 'update-remote' ||
    action.type === 'delete-remote' ||
    action.type === 'merge'
  );
}

class Executor<T extends object> {
  private readonly ctx: ExecContext<T>;

  constructor(ctx: ExecContext<T>) {
    this.ctx = ctx;
  }

  async run(actions: readonly Action<T>[]): Promise<void> {
    this.markDeletions(actions);
    let sinceSave = 0;
    for (const action of actions) {
      if (this.ctx.stop()) {
        this.ctx.report.fatal = FATAL_CANCELLED;
        return;
      }
      await this.attempt(action);
      sinceSave += 1;
      if (sinceSave >= PERSIST_EVERY) {
        saveMap(this.ctx.feature, this.ctx.idMap);
        sinceSave = 0;
      }
    }
  }

  /** Writes the durable tombstones of every planned deletion before the first one is tried. */
  private markDeletions(actions: readonly Action<T>[]): void {
    let marked = false;
    for (const action of actions) {
      if (action.type === 'delete-remote') marked = this.mark(action.key, 'native-deleted') || marked;
      else if (action.type === 'delete-native' && action.key !== undefined && this.ctx.gone.has(action.key)) {
        marked = this.mark(action.key, 'remote-deleted') || marked;
      }
    }
    if (marked) saveMap(this.ctx.feature, this.ctx.idMap);
  }

  private mark(key: string, tombstone: Tombstone): boolean {
    const record = this.ctx.idMap.get(key);
    if (!record || record.tombstone === tombstone) return false;
    this.ctx.idMap.upsert({ ...record, tombstone, tombstoneAt: this.ctx.now() });
    return true;
  }

  private async attempt(action: Action<T>): Promise<void> {
    try {
      await this.apply(action);
    } catch (error) {
      if (isSessionFailure(error)) throw error;
      if (isRemoteWrite(action) && isForbidden(error)) await this.revert(action);
      else this.fail(action, error);
    }
  }

  private fail(action: Action<T>, error: unknown): void {
    const label = FAILURE_LABEL[action.type] ?? 'Could not sync an item.';
    const key = 'key' in action ? action.key : undefined;
    this.ctx.report.errors.push({
      ...(key === undefined ? {} : { key }),
      message: `${label} ${failureMessage(error)}`,
    });
  }

  private count(field: keyof FeatureCounts, reverted?: boolean): void {
    this.ctx.report.counts[reverted === true ? 'reverted' : field] += 1;
  }

  private remember(key: string, collection: string, nativeId: string, item: T, remoteSig: string): void {
    this.ctx.idMap.upsert({ key, collection, nativeId, base: item, baseHash: fingerprint(item), remoteSig });
  }

  private recordFor(key: string) {
    const record = this.ctx.idMap.get(key);
    if (!record) throw new Error(`The sync map has no record for ${key}.`);
    return record;
  }

  /** The server returned a different item than it was given: the phone gets the server's form too. */
  private async writeBack(nativeId: string, sent: T, returned: T): Promise<void> {
    if (fingerprint(sent) !== fingerprint(returned)) await this.ctx.native.update(nativeId, returned);
  }

  private async apply(action: Action<T>): Promise<void> {
    const { idMap, remote, native, report } = this.ctx;
    switch (action.type) {
      case 'create-native': {
        const nativeId = await native.create(action.collection, action.item);
        this.remember(action.key, action.collection, nativeId, action.item, action.remoteSig);
        this.count('createdNative', action.reverted);
        return;
      }
      case 'update-native': {
        await native.update(action.nativeId, action.item);
        this.remember(
          action.key,
          this.recordFor(action.key).collection,
          action.nativeId,
          action.item,
          action.remoteSig,
        );
        this.count('updatedNative', action.reverted);
        return;
      }
      case 'delete-native': {
        await native.remove(action.nativeId);
        if (action.key !== undefined) idMap.remove(action.key);
        this.count('deletedNative', action.reverted);
        return;
      }
      case 'create-remote': {
        const created = await remote.create(action.collection, action.item);
        this.remember(created.key, action.collection, action.nativeId, created.item, created.sig);
        this.count('createdRemote');
        await this.writeBack(action.nativeId, action.item, created.item);
        return;
      }
      case 'update-remote': {
        const updated = await remote.update(action.key, action.item);
        this.remember(action.key, this.recordFor(action.key).collection, action.nativeId, updated.item, updated.sig);
        this.count('updatedRemote');
        await this.writeBack(action.nativeId, action.item, updated.item);
        return;
      }
      case 'delete-remote': {
        await remote.remove(action.key);
        idMap.remove(action.key);
        this.count('deletedRemote');
        return;
      }
      case 'merge': {
        const updated = await remote.update(action.key, action.item);
        await native.update(action.nativeId, updated.item);
        this.remember(action.key, this.recordFor(action.key).collection, action.nativeId, updated.item, updated.sig);
        this.count('updatedRemote');
        this.count('updatedNative');
        return;
      }
      case 'link': {
        this.remember(action.key, action.collection, action.nativeId, action.item, action.remoteSig);
        this.count('linked');
        return;
      }
      case 'refresh': {
        const record = this.recordFor(action.key);
        this.remember(action.key, record.collection, record.nativeId, action.item, action.remoteSig);
        return;
      }
      case 'forget':
        idMap.remove(action.key);
        return;
      case 'conflict':
        report.conflicts += 1;
        return;
      case 'guarded':
        report.guarded += action.count;
        return;
    }
  }

  /** The server refused the write: the phone goes back to what the server holds. */
  private async revert(action: RemoteWrite<T>): Promise<void> {
    const { idMap, remote, native } = this.ctx;
    try {
      if (action.type === 'create-remote') {
        await native.remove(action.nativeId);
        const record = idMap.getByNativeId(action.nativeId);
        if (record) idMap.remove(record.key);
        this.count('reverted', true);
        return;
      }
      const record = this.recordFor(action.key);
      const copy = await remote.load(action.key);
      if (copy === null) {
        if (action.type !== 'delete-remote') await native.remove(record.nativeId);
        idMap.remove(action.key);
        if (action.type !== 'delete-remote') this.count('deletedNative');
        return;
      }
      const sig = this.ctx.sigs.get(action.key) ?? '';
      if (action.type === 'delete-remote') {
        const nativeId = await native.create(record.collection, copy);
        this.remember(action.key, record.collection, nativeId, copy, sig);
      } else {
        await native.update(record.nativeId, copy);
        this.remember(action.key, record.collection, record.nativeId, copy, sig);
      }
      this.count('reverted', true);
    } catch (error) {
      if (isSessionFailure(error)) throw error;
      this.fail(action, error);
    }
  }
}

export async function executeActions<T extends object>(
  ctx: ExecContext<T>,
  actions: readonly Action<T>[],
): Promise<void> {
  await new Executor(ctx).run(actions);
}
