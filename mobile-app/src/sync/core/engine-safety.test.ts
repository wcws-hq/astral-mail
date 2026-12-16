import { ApiError, SessionEndedError } from '@/core/errors';
import { kv } from '@/core/kv';
import { SyncError, emptyCounts } from '../feature';
import { card, FakeRemote, World, type Card } from './fakes';
import { loadMap } from './id-map';

let world: World;

beforeEach(() => {
  kv.clearAll();
  world = new World();
});

async function seed(count: number): Promise<string[]> {
  const keys = Array.from({ length: count }, (_, index) => world.remote.add(card(`P${index}`, `note ${index}`)));
  await world.sync();
  return keys;
}

describe('a failed deletion is planned again', () => {
  it('keeps a tombstone for a server deletion that failed and finishes it next run', async () => {
    const [a, b] = await seed(2);
    world.native.delete(world.nativeIdOf(a!));
    world.remote.faults.set('remove', new Error('offline'), a);
    const failed = await world.sync();
    expect(failed.ok).toBe(false);
    expect(failed.counts).toEqual(emptyCounts());
    expect(failed.errors).toHaveLength(1);
    expect(failed.errors[0]?.key).toBe(a);
    expect(failed.errors[0]?.message).toContain('Could not delete an item on the server.');
    expect(world.remote.items.has(a!)).toBe(true);
    const saved = loadMap<Card>('contacts').get(a!);
    expect(saved?.tombstone).toBe('native-deleted');
    expect(saved?.tombstoneAt).toEqual(expect.any(Number));

    world.remote.faults.clear();
    const retried = await world.sync();
    expect(retried).toMatchObject({ ok: true, errors: [] });
    expect(retried.counts).toEqual({ ...emptyCounts(), deletedRemote: 1 });
    expect(world.remote.items.has(a!)).toBe(false);
    expect(world.remote.items.has(b!)).toBe(true);
    expect(loadMap<Card>('contacts').get(a!)).toBeUndefined();
  });

  it('keeps a tombstone for a phone deletion that failed, and does not ask the server again', async () => {
    const [a] = await seed(2);
    world.remote.delete(a!);
    world.native.faults.set('remove', new Error('locked'), world.nativeIdOf(a!));
    const failed = await world.sync();
    expect(failed.errors[0]?.message).toContain('Could not remove an item from this phone.');
    expect(loadMap<Card>('contacts').get(a!)?.tombstone).toBe('remote-deleted');

    world.native.faults.clear();
    // The server cannot be asked now; the tombstone already says the item is gone.
    world.remote.faults.set('exists', new Error('offline'));
    const existsCalls = world.remote.calls.exists.length;
    const retried = await world.sync();
    expect(retried).toMatchObject({ ok: true, errors: [] });
    expect(retried.counts).toEqual({ ...emptyCounts(), deletedNative: 1 });
    expect(world.remote.calls.exists.length).toBe(existsCalls);
  });

  it('lets an item that came back on the phone cancel its tombstone', async () => {
    const [a] = await seed(1);
    const nativeId = world.nativeIdOf(a!);
    const original = world.native.item(nativeId)!;
    world.native.delete(nativeId);
    world.remote.faults.set('remove', new Error('offline'));
    await world.sync();
    expect(world.idMap.get(a!)?.tombstone).toBe('native-deleted');
    world.native.items.set(nativeId, { collection: 'main', item: original });
    world.remote.faults.clear();
    const report = await world.sync();
    expect(report.counts).toEqual(emptyCounts());
    expect(world.idMap.get(a!)?.tombstone).toBeUndefined();
    expect(world.remote.items.has(a!)).toBe(true);
  });
});

describe('mass delete guard', () => {
  it('restores everything when a whole collection is deleted on the phone', async () => {
    const keys = await seed(10);
    for (const key of keys) world.native.delete(world.nativeIdOf(key));
    const report = await world.sync();
    expect(report.guarded).toBe(10);
    expect(report.counts).toEqual({ ...emptyCounts(), createdNative: 10 });
    expect(world.remote.calls.remove).toBe(0);
    expect(world.remote.items.size).toBe(10);
    expect(world.native.contents()).toHaveLength(10);
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });

  it('restores everything when the phone collection itself is removed', async () => {
    await seed(8);
    await world.native.removeCollection('main');
    const report = await world.sync();
    expect(report.guarded).toBe(8);
    expect(world.remote.items.size).toBe(8);
    expect(world.native.contents()).toHaveLength(8);
  });

  it('still deletes a few items', async () => {
    const keys = await seed(10);
    world.native.delete(world.nativeIdOf(keys[0]!));
    world.native.delete(world.nativeIdOf(keys[1]!));
    const report = await world.sync();
    expect(report.guarded).toBe(0);
    expect(report.counts).toEqual({ ...emptyCounts(), deletedRemote: 2 });
    expect(world.remote.items.size).toBe(8);
  });

  it('leaves no tombstone behind on restored items', async () => {
    const keys = await seed(6);
    for (const key of keys) world.native.delete(world.nativeIdOf(key));
    await world.sync();
    expect(
      loadMap<Card>('contacts')
        .records()
        .every((record) => record.tombstone === undefined),
    ).toBe(true);
  });
});

describe('one bad item never stops the run', () => {
  it('creates the others, reports the failure with its key, and retries next run', async () => {
    world.remote.add(card('Ann'));
    const bad = world.remote.add(card('Bob'));
    world.remote.add(card('Cy'));
    world.native.faults.set('create', new Error('disk full'), 'Bob');
    const first = await world.sync();
    expect(first.ok).toBe(false);
    expect(first.fatal).toBeUndefined();
    expect(first.counts).toEqual({ ...emptyCounts(), createdNative: 2 });
    expect(first.errors).toEqual([
      { key: bad, message: 'Could not add an item to this phone. Something went wrong. Try again.' },
    ]);
    expect(world.idMap.get(bad)).toBeUndefined();

    world.native.faults.clear();
    const second = await world.sync();
    expect(second).toMatchObject({ ok: true, errors: [] });
    expect(second.counts).toEqual({ ...emptyCounts(), createdNative: 1 });
    expect(world.native.contents().map((item) => item.title)).toEqual(['Ann', 'Cy', 'Bob']);
  });

  it('keeps going after a failed server write and retries it', async () => {
    const [a, b] = await seed(2);
    world.native.edit(world.nativeIdOf(a!), { notes: 'one' });
    world.native.edit(world.nativeIdOf(b!), { notes: 'two' });
    world.remote.faults.set('update', new SyncError('unavailable', 'The server is busy.'), a);
    const first = await world.sync();
    expect(first.counts).toEqual({ ...emptyCounts(), updatedRemote: 1 });
    expect(first.errors).toEqual([{ key: a, message: 'Could not update an item on the server. The server is busy.' }]);
    expect(world.remote.item(b!)?.notes).toBe('two');
    world.remote.faults.clear();
    const second = await world.sync();
    expect(second.counts).toEqual({ ...emptyCounts(), updatedRemote: 1 });
    expect(world.remote.item(a!)?.notes).toBe('one');
  });

  it('leaves the item alone when it cannot be read, and does not touch the phone copy', async () => {
    const [a, b] = await seed(2);
    world.remote.edit(a!, { notes: 'new' });
    world.remote.faults.set('load', new Error('timeout'), a);
    const report = await world.sync();
    expect(report.errors).toEqual([
      { key: a, message: 'Could not read an item from the server. Something went wrong. Try again.' },
    ]);
    expect(world.native.contents()).toHaveLength(2);
    expect(world.native.item(world.nativeIdOf(a!))?.notes).toBe('note 0');
    expect(world.remote.items.has(b!)).toBe(true);
    world.remote.faults.clear();
    expect((await world.sync()).counts).toEqual({ ...emptyCounts(), updatedNative: 1 });
  });

  it('does not delete an item the server could not vouch for', async () => {
    const [a] = await seed(2);
    world.remote.delete(a!);
    world.remote.faults.set('exists', new Error('offline'), a);
    const report = await world.sync();
    expect(report.errors[0]).toEqual({
      key: a,
      message: 'Could not check an item on the server. Something went wrong. Try again.',
    });
    expect(world.native.contents()).toHaveLength(2);
    expect(world.idMap.get(a!)).toBeDefined();
    world.remote.faults.clear();
    expect((await world.sync()).counts).toEqual({ ...emptyCounts(), deletedNative: 1 });
  });

  it('does not treat an unreadable item as a phone deletion later', async () => {
    const [a] = await seed(1);
    world.remote.edit(a!, { notes: 'new' });
    world.native.delete(world.nativeIdOf(a!));
    world.remote.faults.set('load', new Error('timeout'));
    const report = await world.sync();
    expect(report.counts).toEqual(emptyCounts());
    expect(world.remote.calls.remove).toBe(0);
    expect(world.idMap.get(a!)).toBeDefined();
  });
});

describe('abort', () => {
  it('does nothing when the signal is already aborted', async () => {
    world.remote.add(card('Ann'));
    const controller = new AbortController();
    controller.abort();
    const report = await world.sync({ signal: controller.signal });
    expect(report).toMatchObject({ ok: false, fatal: 'cancelled' });
    expect(report.counts).toEqual(emptyCounts());
    expect(world.native.contents()).toHaveLength(0);
  });

  it('stops between actions, keeps what was done, and finishes next run', async () => {
    for (let index = 0; index < 4; index += 1) world.remote.add(card(`P${index}`));
    const controller = new AbortController();
    const create = world.native.create.bind(world.native);
    world.native.create = async (collection, item) => {
      const id = await create(collection, item);
      if (world.native.items.size === 2) controller.abort();
      return id;
    };
    const first = await world.sync({ signal: controller.signal });
    expect(first).toMatchObject({ ok: false, fatal: 'cancelled' });
    expect(first.counts).toEqual({ ...emptyCounts(), createdNative: 2 });
    expect(loadMap<Card>('contacts').size).toBe(2);

    world.native.create = create;
    const second = await world.sync();
    expect(second).toMatchObject({ ok: true });
    expect(second.counts).toEqual({ ...emptyCounts(), createdNative: 2 });
    expect(world.native.contents()).toHaveLength(4);
  });

  it('stops loading when aborted during the reads', async () => {
    const keys = Array.from({ length: 6 }, (_, index) => world.remote.add(card(`P${index}`)));
    const controller = new AbortController();
    const load = world.remote.load.bind(world.remote);
    world.remote.load = (key) => {
      controller.abort();
      return load(key);
    };
    const report = await world.sync({ signal: controller.signal, concurrency: 1 });
    expect(report.fatal).toBe('cancelled');
    expect(world.remote.calls.load.length).toBeLessThan(keys.length);
    expect(world.native.contents()).toHaveLength(0);
  });
});

describe('fatal failures', () => {
  it('ends quietly with "session" when the server list is refused', async () => {
    world.remote.faults.set('list', new SessionEndedError());
    const report = await world.sync();
    expect(report).toMatchObject({ ok: false, fatal: 'session', errors: [] });
  });

  it('ends with "session" on a 401 while loading, whatever else was queued', async () => {
    world.remote.add(card('Ann'));
    world.remote.add(card('Bob'));
    world.remote.faults.set('load', new ApiError(401, 'unauthorized', 'Sign in again.'));
    const report = await world.sync();
    expect(report).toMatchObject({ ok: false, fatal: 'session' });
    expect(world.native.contents()).toHaveLength(0);
  });

  it('keeps the work done before a session error and stops there', async () => {
    const [a, b] = await seed(2);
    world.native.edit(world.nativeIdOf(a!), { notes: 'one' });
    world.native.edit(world.nativeIdOf(b!), { notes: 'two' });
    world.remote.faults.set('update', new ApiError(401, 'unauthorized', 'Sign in again.'));
    const updates = world.remote.calls.update;
    const report = await world.sync();
    expect(report.fatal).toBe('session');
    expect(world.remote.calls.update - updates).toBe(1);
    expect(loadMap<Card>('contacts').size).toBe(2);
  });

  it('reports a missing permission in plain words', async () => {
    world.remote.add(card('Ann'));
    // The fake native adapter checks its permission when it prepares; that is the 'list' fault.
    world.native.faults.set('list', new SyncError('permission', 'Allow Astral Mail to use your contacts in Settings.'));
    const report = await world.sync();
    expect(report).toMatchObject({ ok: false, fatal: 'Allow Astral Mail to use your contacts in Settings.' });
    expect(report.counts).toEqual(emptyCounts());
    expect(world.remote.calls.load).toEqual([]);
  });

  it('reports an unexpected failure of the server listing', async () => {
    world.remote.faults.set('list', new Error('boom'));
    const report = await world.sync();
    expect(report).toMatchObject({ ok: false, fatal: 'Something went wrong. Try again.' });
  });
});

describe('saving the map', () => {
  it('saves after a run that ended in a fatal error', async () => {
    const [a] = await seed(1);
    world.native.edit(world.nativeIdOf(a!), { notes: 'x' });
    world.remote.faults.set('update', new SessionEndedError());
    await world.sync();
    expect(loadMap<Card>('contacts').records()).toEqual(world.idMap.records());
  });

  it('saves every fifty actions while a long run is going', async () => {
    for (let index = 0; index < 120; index += 1) world.remote.add(card(`P${index}`));
    const create = world.native.create.bind(world.native);
    const savedAt: number[] = [];
    world.native.create = (collection, item) => {
      if (world.native.calls.create % 25 === 0) savedAt.push(loadMap<Card>('contacts').size);
      return create(collection, item);
    };
    await world.sync();
    // The saved map as seen before the 1st, 26th, 51st, 76th and 101st creation: saved after the 50th and the 100th.
    expect(savedAt).toEqual([0, 0, 50, 50, 100]);
    expect(loadMap<Card>('contacts').size).toBe(120);
  });
});

describe('loading', () => {
  class CountingRemote extends FakeRemote {
    active = 0;
    peak = 0;

    override async load(key: string): Promise<Card | null> {
      this.active += 1;
      this.peak = Math.max(this.peak, this.active);
      for (let turn = 0; turn < 3; turn += 1) await Promise.resolve();
      this.active -= 1;
      return super.load(key);
    }
  }

  it('loads with the concurrency it was given, and only what changed', async () => {
    const remote = new CountingRemote();
    world = new World(remote);
    for (let index = 0; index < 12; index += 1) remote.add(card(`P${index}`));
    await world.sync({ concurrency: 3 });
    expect(remote.peak).toBe(3);
    expect(remote.calls.load).toHaveLength(12);
    remote.calls.load.length = 0;
    remote.edit([...remote.items.keys()][4]!, { notes: 'x' });
    await world.sync({ concurrency: 3 });
    expect(remote.calls.load).toHaveLength(1);
  });

  it('checks missing keys with the same limit', async () => {
    const keys = await seed(9);
    const exists = world.remote.exists.bind(world.remote);
    let active = 0;
    let peak = 0;
    world.remote.exists = async (key) => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      await Promise.resolve();
      active -= 1;
      return exists(key);
    };
    for (const key of keys) world.remote.delete(key);
    const report = await world.sync({ concurrency: 2 });
    expect(peak).toBe(2);
    expect(report.counts.deletedNative).toBe(9);
  });
});
