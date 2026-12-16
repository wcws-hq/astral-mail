import { kv } from '@/core/kv';
import { SyncError, emptyCounts } from '../feature';
import { card, World, type Card } from './fakes';
import { IdMap, loadMap } from './id-map';

let world: World;

beforeEach(() => {
  kv.clearAll();
  world = new World();
});

const titles = (items: Card[]): string[] => items.map((item) => item.title);

/** What has been written to either store so far. */
const writes = (w: World) => ({
  load: w.remote.calls.load.length,
  exists: w.remote.calls.exists.length,
  createRemote: w.remote.calls.create,
  updateRemote: w.remote.calls.update,
  removeRemote: w.remote.calls.remove,
  createNative: w.native.calls.create,
  updateNative: w.native.calls.update,
  removeNative: w.native.calls.remove,
});

async function seeded(): Promise<{ a: string; b: string; c: string }> {
  const a = world.remote.add(card('Ann', 'note', ['1']));
  const b = world.remote.add(card('Bob'));
  const c = world.remote.add(card('Cy', 'x', ['7', '8']));
  await world.sync();
  return { a, b, c };
}

describe('initial pull', () => {
  it('copies every server item to the phone and remembers the pairs', async () => {
    const a = world.remote.add(card('Ann', 'note', ['1']));
    world.remote.add(card('Bob'));
    world.remote.add(card('Cy'));
    const report = await world.sync({ reason: 'enabled' });
    expect(report).toMatchObject({
      feature: 'contacts',
      reason: 'enabled',
      ok: true,
      conflicts: 0,
      guarded: 0,
      errors: [],
    });
    expect(report.fatal).toBeUndefined();
    expect(report.finishedAt).toBeGreaterThan(report.startedAt);
    expect(report.counts).toEqual({ ...emptyCounts(), createdNative: 3 });
    expect(titles(world.native.contents())).toEqual(['Ann', 'Bob', 'Cy']);
    expect(world.idMap.size).toBe(3);
    expect(world.idMap.get(a)).toMatchObject({
      collection: 'main',
      remoteSig: 'r1',
      base: card('Ann', 'note', ['1']),
    });
    expect(world.native.prepared).toEqual(world.remote.collections);
  });

  it('saves the map to the device', async () => {
    await seeded();
    expect(loadMap<Card>('contacts').records()).toEqual(world.idMap.records());
  });

  it('has nothing to do on an empty server and an empty phone', async () => {
    const report = await world.sync();
    expect(report.ok).toBe(true);
    expect(report.counts).toEqual(emptyCounts());
  });
});

describe('a second run', () => {
  it('does nothing and reads nothing it does not have to', async () => {
    await seeded();
    const before = writes(world);
    const report = await world.sync();
    expect(report).toMatchObject({ ok: true, errors: [], conflicts: 0, guarded: 0 });
    expect(report.counts).toEqual(emptyCounts());
    expect(writes(world)).toEqual(before);
  });

  it('stays quiet after changes have settled', async () => {
    const { a, b } = await seeded();
    world.remote.edit(a, { title: 'Ann B' });
    world.native.edit(world.nativeIdOf(b), { notes: 'mine' });
    await world.sync();
    const before = writes(world);
    const again = await world.sync();
    expect(again.counts).toEqual(emptyCounts());
    expect(writes(world)).toEqual(before);
  });
});

describe('changes on one side', () => {
  it('pulls a server edit, loading only that item', async () => {
    const { a } = await seeded();
    const loaded = world.remote.calls.load.length;
    world.remote.edit(a, { title: 'Ann B' });
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), updatedNative: 1 });
    expect(world.native.item(world.nativeIdOf(a))?.title).toBe('Ann B');
    expect(world.remote.calls.load.slice(loaded)).toEqual([a]);
    expect(world.idMap.get(a)).toMatchObject({ remoteSig: 'r2', base: card('Ann B', 'note', ['1']) });
  });

  it('pushes a phone edit and keeps the server form as the base', async () => {
    const { a } = await seeded();
    world.native.edit(world.nativeIdOf(a), { notes: 'edited on the phone' });
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), updatedRemote: 1 });
    expect(world.remote.item(a)?.notes).toBe('edited on the phone');
    expect(world.idMap.get(a)?.remoteSig).toBe('r2');
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });

  it('pushes an item added on the phone and pulls one added on the server', async () => {
    await seeded();
    const nativeId = world.native.add(card('Dee'));
    world.remote.add(card('Eve'));
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), createdRemote: 1, createdNative: 1 });
    expect(titles([...world.remote.items.values()].map((stored) => stored.item))).toContain('Dee');
    expect(titles(world.native.contents())).toContain('Eve');
    expect(world.idMap.getByNativeId(nativeId)?.key).toMatch(/^main\/item\d+\.vcf$/);
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });

  it('pulls a new item into the collection it belongs to', async () => {
    world.remote.collections = [
      { id: 'main', name: 'Main', writable: true },
      { id: 'work', name: 'Work', writable: true },
    ];
    world.remote.add(card('Wes'), 'work');
    await world.sync();
    expect(titles(world.native.contents('work'))).toEqual(['Wes']);
    expect(world.native.prepared.map((collection) => collection.id)).toEqual(['main', 'work']);
  });
});

describe('both sides edited', () => {
  it('merges different fields into both sides', async () => {
    const { a } = await seeded();
    world.remote.edit(a, { notes: 'server note' });
    world.native.edit(world.nativeIdOf(a), { title: 'Annie' });
    const report = await world.sync();
    const merged = card('Annie', 'server note', ['1']);
    expect(report).toMatchObject({ ok: true, conflicts: 0 });
    expect(report.counts).toEqual({ ...emptyCounts(), updatedRemote: 1, updatedNative: 1 });
    expect(world.remote.item(a)).toEqual(merged);
    expect(world.native.item(world.nativeIdOf(a))).toEqual(merged);
    expect(world.idMap.get(a)?.base).toEqual(merged);
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });

  it('keeps the server value of a field both changed and reports the conflict', async () => {
    const { a } = await seeded();
    world.remote.edit(a, { title: 'Server' });
    world.native.edit(world.nativeIdOf(a), { title: 'Phone' });
    const updates = world.remote.calls.update;
    const report = await world.sync();
    expect(report.conflicts).toBe(1);
    expect(report.ok).toBe(true);
    expect(report.counts).toEqual({ ...emptyCounts(), updatedNative: 1 });
    expect(world.native.item(world.nativeIdOf(a))).toEqual(card('Server', 'note', ['1']));
    expect(world.remote.calls.update).toBe(updates);
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });

  it('merges the rest of the item around a conflict', async () => {
    const { a } = await seeded();
    world.remote.edit(a, { title: 'Server' });
    world.native.edit(world.nativeIdOf(a), { title: 'Phone', notes: 'phone note' });
    const report = await world.sync();
    expect(report.conflicts).toBe(1);
    expect(report.counts).toEqual({ ...emptyCounts(), updatedRemote: 1, updatedNative: 1 });
    expect(world.remote.item(a)).toEqual(card('Server', 'phone note', ['1']));
    expect(world.native.item(world.nativeIdOf(a))).toEqual(card('Server', 'phone note', ['1']));
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });

  it('merges a list as a set', async () => {
    const { a } = await seeded();
    world.remote.edit(a, { phones: ['1', 'server'] });
    world.native.edit(world.nativeIdOf(a), { phones: ['1', 'phone'] });
    const report = await world.sync();
    expect(report.conflicts).toBe(0);
    expect(world.remote.item(a)?.phones).toEqual(['1', 'server', 'phone']);
    expect(world.native.item(world.nativeIdOf(a))?.phones).toEqual(['1', 'server', 'phone']);
  });

  it('drops an entry either side removed', async () => {
    const { c } = await seeded();
    world.remote.edit(c, { phones: ['7'] });
    world.native.edit(world.nativeIdOf(c), { phones: ['8', '9'] });
    await world.sync();
    expect(world.remote.item(c)?.phones).toEqual(['9']);
    expect(world.native.item(world.nativeIdOf(c))?.phones).toEqual(['9']);
  });
});

describe('deletions', () => {
  it('deletes on the server what was deleted on the phone', async () => {
    const { a, b } = await seeded();
    world.native.delete(world.nativeIdOf(a));
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), deletedRemote: 1 });
    expect(world.remote.items.has(a)).toBe(false);
    expect(world.remote.items.has(b)).toBe(true);
    expect(world.idMap.get(a)).toBeUndefined();
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });

  it('deletes on the phone what was deleted on the server, after asking the server', async () => {
    const { a } = await seeded();
    world.remote.delete(a);
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), deletedNative: 1 });
    expect(world.remote.calls.exists).toEqual([a]);
    expect(titles(world.native.contents())).toEqual(['Bob', 'Cy']);
    expect(world.idMap.get(a)).toBeUndefined();
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });

  it('keeps a server edit over a deletion on the phone', async () => {
    const { a } = await seeded();
    const oldNativeId = world.nativeIdOf(a);
    world.native.delete(oldNativeId);
    world.remote.edit(a, { notes: 'edited elsewhere' });
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), createdNative: 1 });
    expect(world.remote.items.has(a)).toBe(true);
    expect(world.native.item(world.nativeIdOf(a))).toEqual(card('Ann', 'edited elsewhere', ['1']));
    expect(world.nativeIdOf(a)).not.toBe(oldNativeId);
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });

  it('keeps a phone edit over a deletion on the server: it is created again under a new key', async () => {
    const { a } = await seeded();
    const nativeId = world.nativeIdOf(a);
    world.remote.delete(a);
    world.native.edit(nativeId, { notes: 'still needed' });
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), createdRemote: 1 });
    const record = world.idMap.getByNativeId(nativeId);
    expect(record?.key).not.toBe(a);
    expect(world.idMap.get(a)).toBeUndefined();
    expect(world.remote.item(record?.key ?? '')).toEqual(card('Ann', 'still needed', ['1']));
    expect(world.native.contents()).toHaveLength(3);
    expect(world.idMap.size).toBe(3);
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });

  it('forgets an item deleted on both sides', async () => {
    const { a } = await seeded();
    world.remote.delete(a);
    world.native.delete(world.nativeIdOf(a));
    const report = await world.sync();
    expect(report.counts).toEqual(emptyCounts());
    expect(world.idMap.get(a)).toBeUndefined();
    expect(world.remote.calls.remove).toBe(0);
  });
});

describe('the synced window', () => {
  it('removes the phone copy of an item that left the window and never deletes it on the server', async () => {
    const { a } = await seeded();
    world.remote.hidden.add(a);
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), deletedNative: 1 });
    expect(world.remote.items.has(a)).toBe(true);
    expect(world.remote.calls.remove).toBe(0);
    expect(world.idMap.get(a)).toBeUndefined();
    expect(titles(world.native.contents())).toEqual(['Bob', 'Cy']);
    expect(world.remote.calls.exists).toEqual([a]);
  });

  it('does not mark an evicted item as deleted on the server', async () => {
    const { a } = await seeded();
    world.remote.hidden.add(a);
    world.native.faults.set('remove', new Error('busy'), world.nativeIdOf(a));
    await world.sync();
    expect(loadMap<Card>('contacts').get(a)).toBeDefined();
    expect(loadMap<Card>('contacts').get(a)?.tombstone).toBeUndefined();
  });

  it('pushes a phone edit of an item outside the window first, and lets it go on the next run', async () => {
    const { a } = await seeded();
    world.remote.hidden.add(a);
    world.native.edit(world.nativeIdOf(a), { notes: 'last words' });
    const first = await world.sync();
    expect(first.counts).toEqual({ ...emptyCounts(), updatedRemote: 1 });
    expect(world.remote.item(a)?.notes).toBe('last words');
    expect(world.idMap.get(a)).toBeDefined();
    const second = await world.sync();
    expect(second.counts).toEqual({ ...emptyCounts(), deletedNative: 1 });
    expect(world.remote.item(a)?.notes).toBe('last words');
    expect(world.remote.calls.remove).toBe(0);
  });

  it('brings an item back when the window moves over it again', async () => {
    const { a } = await seeded();
    world.remote.hidden.add(a);
    await world.sync();
    world.remote.hidden.delete(a);
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), createdNative: 1 });
    expect(titles(world.native.contents())).toContain('Ann');
    expect(world.idMap.get(a)).toBeDefined();
  });
});

describe('a lost id map', () => {
  it('links identical items instead of duplicating them', async () => {
    await seeded();
    world.idMap = new IdMap<Card>();
    kv.clearAll();
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), linked: 3 });
    expect(world.native.contents()).toHaveLength(3);
    expect(world.remote.items.size).toBe(3);
    expect(world.idMap.size).toBe(3);
    expect(
      world.idMap
        .records()
        .map((record) => record.nativeId)
        .sort(),
    ).toEqual([...world.native.items.keys()].sort());
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });

  it('links twin items one to one', async () => {
    world.remote.add(card('Twin'));
    world.remote.add(card('Twin'));
    await world.sync();
    world.idMap = new IdMap<Card>();
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), linked: 2 });
    expect(world.native.contents()).toHaveLength(2);
  });

  it('can only match what is identical: an edit made while the map was lost is kept as a second item', async () => {
    const { a } = await seeded();
    const nativeId = world.nativeIdOf(a);
    world.idMap = new IdMap<Card>();
    world.native.edit(nativeId, { notes: 'changed' });
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), linked: 2, createdNative: 1, createdRemote: 1 });
  });
});

describe('the server rewrites what it is given', () => {
  it('writes the server form back to the phone and then settles', async () => {
    world.remote.normalize = (item) => ({ ...item, title: item.title.trim() });
    const nativeId = world.native.add(card('  Zed  '));
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), createdRemote: 1 });
    expect(world.native.item(nativeId)?.title).toBe('Zed');
    expect(world.idMap.getByNativeId(nativeId)?.base.title).toBe('Zed');
    const before = writes(world);
    expect((await world.sync()).counts).toEqual(emptyCounts());
    expect(writes(world)).toEqual(before);
  });

  it('does the same for an edit pushed to the server', async () => {
    const { a } = await seeded();
    world.remote.normalize = (item) => ({ ...item, notes: item.notes.toUpperCase() });
    world.native.edit(world.nativeIdOf(a), { notes: 'quiet' });
    await world.sync();
    expect(world.native.item(world.nativeIdOf(a))?.notes).toBe('QUIET');
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });
});

describe('collections', () => {
  const two = [
    { id: 'main', name: 'Main', writable: true },
    { id: 'work', name: 'Work', writable: true },
  ];

  it('removes the phone collection of one the server no longer has, and never touches the server', async () => {
    world.remote.collections = two;
    const keep = world.remote.add(card('Ann'));
    const w1 = world.remote.add(card('Wes'), 'work');
    const w2 = world.remote.add(card('Wen'), 'work');
    await world.sync();
    world.remote.collections = [two[0]!];
    world.remote.delete(w1);
    world.remote.delete(w2);
    const removes = world.remote.calls.remove;
    const report = await world.sync();
    expect(world.native.removedCollections).toEqual(['work']);
    expect(report.counts).toEqual({ ...emptyCounts(), deletedNative: 2 });
    expect(world.idMap.records().map((record) => record.key)).toEqual([keep]);
    expect(world.remote.calls.remove).toBe(removes);
    expect(world.native.prepared.map((collection) => collection.id)).toEqual(['main']);
  });

  it('does not change anything when the server lists no collection at all', async () => {
    await seeded();
    world.remote.collections = [];
    world.remote.items.clear();
    const before = writes(world);
    const report = await world.sync();
    expect(report.ok).toBe(false);
    expect(report.fatal).toBe('The server returned an empty list, so nothing was changed.');
    expect(world.native.contents()).toHaveLength(3);
    expect(world.idMap.size).toBe(3);
    expect(world.native.removedCollections).toEqual([]);
    expect(writes(world)).toEqual(before);
  });

  it('starts from nothing without complaint when there is no collection and no record yet', async () => {
    world.remote.collections = [];
    expect((await world.sync()).ok).toBe(true);
  });
});

describe('read-only collections', () => {
  const readOnly = { id: 'shared', name: 'Shared', writable: false };

  async function shared(): Promise<string> {
    world.remote.collections = [{ id: 'main', name: 'Main', writable: true }, readOnly];
    const key = world.remote.add(card('Team', 'lead'), 'shared');
    await world.sync();
    return key;
  }

  it('pulls into it like any other collection', async () => {
    await shared();
    expect(titles(world.native.contents('shared'))).toEqual(['Team']);
  });

  it('puts a phone edit back and does not write to the server', async () => {
    const key = await shared();
    const before = writes(world);
    world.native.edit(world.nativeIdOf(key), { notes: 'hacked' });
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), reverted: 1 });
    expect(world.native.item(world.nativeIdOf(key))).toEqual(card('Team', 'lead'));
    expect(world.remote.item(key)).toEqual(card('Team', 'lead'));
    expect(writes(world).updateRemote).toBe(before.updateRemote);
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });

  it('restores an item deleted on the phone and keeps it on the server', async () => {
    const key = await shared();
    world.native.delete(world.nativeIdOf(key));
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), reverted: 1 });
    expect(world.remote.items.has(key)).toBe(true);
    expect(world.remote.calls.remove).toBe(0);
    expect(world.native.item(world.nativeIdOf(key))).toEqual(card('Team', 'lead'));
  });

  it('removes an item created on the phone instead of sending it to the server', async () => {
    await shared();
    const nativeId = world.native.add(card('Intruder'), 'shared');
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), reverted: 1 });
    expect(world.native.items.has(nativeId)).toBe(false);
    expect(world.remote.calls.create).toBe(0);
  });

  it('still pulls a server edit as a normal update', async () => {
    const key = await shared();
    world.remote.edit(key, { notes: 'new lead' });
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), updatedNative: 1 });
  });
});

describe('writes the server refuses (forbidden)', () => {
  const forbidden = (): SyncError => new SyncError('forbidden', 'You cannot change this item.');

  it('undoes a phone edit and reports no error', async () => {
    const { a } = await seeded();
    world.native.edit(world.nativeIdOf(a), { notes: 'not allowed' });
    world.remote.faults.set('update', forbidden());
    const report = await world.sync();
    expect(report).toMatchObject({ ok: true, errors: [] });
    expect(report.counts).toEqual({ ...emptyCounts(), reverted: 1 });
    expect(world.native.item(world.nativeIdOf(a))).toEqual(card('Ann', 'note', ['1']));
    world.remote.faults.clear();
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });

  it('undoes a merge: the phone takes the server copy', async () => {
    const { a } = await seeded();
    world.remote.edit(a, { notes: 'server note' });
    world.native.edit(world.nativeIdOf(a), { title: 'Annie' });
    world.remote.faults.set('update', forbidden());
    const report = await world.sync();
    expect(report.counts).toEqual({ ...emptyCounts(), reverted: 1 });
    expect(world.native.item(world.nativeIdOf(a))).toEqual(card('Ann', 'server note', ['1']));
    expect(world.remote.item(a)).toEqual(card('Ann', 'server note', ['1']));
  });

  it('puts back an item whose deletion was refused', async () => {
    const { a } = await seeded();
    world.native.delete(world.nativeIdOf(a));
    world.remote.faults.set('remove', forbidden());
    const report = await world.sync();
    expect(report).toMatchObject({ ok: true, errors: [] });
    expect(report.counts).toEqual({ ...emptyCounts(), reverted: 1 });
    expect(world.remote.items.has(a)).toBe(true);
    expect(world.native.item(world.nativeIdOf(a))).toEqual(card('Ann', 'note', ['1']));
    expect(world.idMap.get(a)?.tombstone).toBeUndefined();
    world.remote.faults.clear();
    expect((await world.sync()).counts).toEqual(emptyCounts());
  });

  it('removes an item whose creation on the server was refused', async () => {
    await seeded();
    const nativeId = world.native.add(card('Invitation'));
    world.remote.faults.set('create', forbidden());
    const report = await world.sync();
    expect(report).toMatchObject({ ok: true, errors: [] });
    expect(report.counts).toEqual({ ...emptyCounts(), reverted: 1 });
    expect(world.native.items.has(nativeId)).toBe(false);
    expect(world.idMap.size).toBe(3);
  });

  it('drops the phone copy when the refused item turns out to be gone from the server', async () => {
    const { a } = await seeded();
    const nativeId = world.nativeIdOf(a);
    world.native.edit(nativeId, { notes: 'not allowed' });
    world.remote.update = (key) => {
      world.remote.delete(key);
      return Promise.reject(forbidden());
    };
    const report = await world.sync();
    expect(report).toMatchObject({ ok: true, errors: [] });
    expect(report.counts).toEqual({ ...emptyCounts(), deletedNative: 1 });
    expect(world.native.items.has(nativeId)).toBe(false);
    expect(world.idMap.get(a)).toBeUndefined();
  });
});
