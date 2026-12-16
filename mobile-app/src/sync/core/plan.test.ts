import { fingerprint } from './canon';
import { card, type Card } from './fakes';
import type { MapRecord } from './id-map';
import { mergeFields } from './merge';
import { DEFAULT_PLAN_OPTIONS, planSync, type Action, type PlanInput } from './plan';
import type { NativeListed, RemoteListed } from './types';

const NONE: ReadonlySet<string> = new Set();
const mergeCards = (base: Card, remote: Card, native: Card) =>
  mergeFields(base, remote, native, { sets: { phones: (entry: unknown) => String(entry) } });

const plan = (over: Partial<PlanInput<Card>>): Action<Card>[] =>
  planSync({
    records: [],
    remote: [],
    native: [],
    remoteGone: NONE,
    remoteOutside: NONE,
    readOnly: NONE,
    merge: mergeCards,
    options: DEFAULT_PLAN_OPTIONS,
    ...over,
  });

const rec = (key: string, nativeId: string, base: Card, over: Partial<MapRecord<Card>> = {}): MapRecord<Card> => ({
  key,
  collection: 'main',
  nativeId,
  base,
  baseHash: fingerprint(base),
  remoteSig: 'r1',
  ...over,
});
const row = (key: string, item: Card | null, sig = 'r1', collection = 'main'): RemoteListed<Card> => ({
  key,
  collection,
  sig,
  item,
});
const nat = (nativeId: string, item: Card, collection = 'main'): NativeListed<Card> => ({ nativeId, collection, item });

const BASE = card('Ann', 'note', ['1']);
const types = (actions: Action<Card>[]): string[] => actions.map((action) => action.type);

describe('unmapped items', () => {
  it('creates a server item on the phone and a phone item on the server', () => {
    const actions = plan({ remote: [row('main/a', BASE, 's1')], native: [nat('n1', card('Bob'))] });
    expect(actions).toEqual([
      { type: 'create-native', key: 'main/a', collection: 'main', item: BASE, remoteSig: 's1' },
      { type: 'create-remote', nativeId: 'n1', collection: 'main', item: card('Bob') },
    ]);
  });

  it('links an identical pair of the same collection instead of duplicating it', () => {
    const actions = plan({ remote: [row('main/a', BASE, 's1')], native: [nat('n1', card('Ann', 'note', ['1']))] });
    expect(actions).toEqual([
      { type: 'link', key: 'main/a', nativeId: 'n1', collection: 'main', item: BASE, remoteSig: 's1' },
    ]);
  });

  it('does not link across collections or when anything differs', () => {
    const otherCollection = plan({ remote: [row('main/a', BASE)], native: [nat('n1', BASE, 'work')] });
    expect(types(otherCollection)).toEqual(['create-native', 'create-remote']);
    const different = plan({ remote: [row('main/a', BASE)], native: [nat('n1', card('Ann', 'note', ['2']))] });
    expect(types(different)).toEqual(['create-native', 'create-remote']);
  });

  it('links identical items one to one', () => {
    const actions = plan({
      remote: [row('main/a', BASE), row('main/b', BASE), row('main/c', BASE)],
      native: [nat('n1', BASE), nat('n2', BASE)],
    });
    expect(actions.filter((action) => action.type === 'link')).toHaveLength(2);
    expect(actions.filter((action) => action.type === 'create-native')).toHaveLength(1);
    expect(actions.filter((action) => action.type === 'create-remote')).toHaveLength(0);
  });
});

describe('both sides present', () => {
  const records = [rec('main/a', 'n1', BASE)];

  it('does nothing when nothing changed, loaded or not', () => {
    expect(plan({ records, remote: [row('main/a', null)], native: [nat('n1', BASE)] })).toEqual([]);
    expect(plan({ records, remote: [row('main/a', { ...BASE })], native: [nat('n1', BASE)] })).toEqual([]);
  });

  it('refreshes the record when only the signature moved', () => {
    expect(plan({ records, remote: [row('main/a', { ...BASE }, 's2')], native: [nat('n1', BASE)] })).toEqual([
      { type: 'refresh', key: 'main/a', item: BASE, remoteSig: 's2' },
    ]);
  });

  it('refreshes a record that still carries a tombstone when both sides are back and unchanged', () => {
    const tombstoned = [rec('main/a', 'n1', BASE, { tombstone: 'native-deleted', tombstoneAt: 5 })];
    expect(types(plan({ records: tombstoned, remote: [row('main/a', null)], native: [nat('n1', BASE)] }))).toEqual([
      'refresh',
    ]);
  });

  it('pulls a server edit', () => {
    const edited = card('Ann B', 'note', ['1']);
    expect(plan({ records, remote: [row('main/a', edited, 's2')], native: [nat('n1', BASE)] })).toEqual([
      { type: 'update-native', key: 'main/a', nativeId: 'n1', item: edited, remoteSig: 's2' },
    ]);
  });

  it('pushes a phone edit, also when the server row was not loaded', () => {
    const edited = card('Ann', 'changed', ['1']);
    const expected = [{ type: 'update-remote', key: 'main/a', nativeId: 'n1', item: edited }];
    expect(plan({ records, remote: [row('main/a', null)], native: [nat('n1', edited)] })).toEqual(expected);
    expect(plan({ records, remote: [row('main/a', { ...BASE }, 's2')], native: [nat('n1', edited)] })).toEqual(
      expected,
    );
  });

  it('merges edits of different fields into both sides', () => {
    const remote = card('Ann B', 'note', ['1']);
    const native = card('Ann', 'phone note', ['1']);
    expect(plan({ records, remote: [row('main/a', remote, 's2')], native: [nat('n1', native)] })).toEqual([
      { type: 'merge', key: 'main/a', nativeId: 'n1', item: card('Ann B', 'phone note', ['1']) },
    ]);
  });

  it('keeps the server value of a field both sides changed and reports a conflict first', () => {
    const remote = card('Server', 'note', ['1']);
    const native = card('Phone', 'phone note', ['1']);
    const actions = plan({ records, remote: [row('main/a', remote, 's2')], native: [nat('n1', native)] });
    expect(actions).toEqual([
      { type: 'conflict', key: 'main/a', fields: ['title'] },
      { type: 'merge', key: 'main/a', nativeId: 'n1', item: card('Server', 'phone note', ['1']) },
    ]);
  });

  it('writes one side only when the merge equals the other side', () => {
    const toNative = plan({
      records,
      remote: [row('main/a', card('Ann B', 'note', ['1', '2']), 's2')],
      native: [nat('n1', card('Ann', 'note', ['1', '2']))],
    });
    expect(types(toNative)).toEqual(['update-native']);
    const toRemote = plan({
      records,
      remote: [row('main/a', card('Ann', 'note', ['1', '2']), 's2')],
      native: [nat('n1', card('Ann B', 'note', ['1', '2']))],
    });
    expect(types(toRemote)).toEqual(['update-remote']);
  });

  it('only refreshes the record when both sides made the same edit', () => {
    const edited = card('Ann B', 'note', ['1']);
    expect(plan({ records, remote: [row('main/a', edited, 's2')], native: [nat('n1', { ...edited })] })).toEqual([
      { type: 'refresh', key: 'main/a', item: edited, remoteSig: 's2' },
    ]);
  });
});

describe('deleted on the phone (server item present)', () => {
  const records = [rec('main/a', 'n1', BASE)];

  it('deletes on the server when the server item did not change', () => {
    expect(plan({ records, remote: [row('main/a', null)] })).toEqual([{ type: 'delete-remote', key: 'main/a' }]);
    expect(plan({ records, remote: [row('main/a', { ...BASE }, 's2')] })).toEqual([
      { type: 'delete-remote', key: 'main/a' },
    ]);
  });

  it('lets a server edit win: the item comes back on the phone', () => {
    const edited = card('Ann B', 'note', ['1']);
    expect(plan({ records, remote: [row('main/a', edited, 's2')] })).toEqual([
      { type: 'create-native', key: 'main/a', collection: 'main', item: edited, remoteSig: 's2', reverted: false },
    ]);
  });

  it('plans a deletion again when the record still carries its tombstone', () => {
    const tombstoned = [rec('main/a', 'n1', BASE, { tombstone: 'native-deleted', tombstoneAt: 5 })];
    expect(plan({ records: tombstoned, remote: [row('main/a', null)] })).toEqual([
      { type: 'delete-remote', key: 'main/a' },
    ]);
  });
});

describe('missing from the server listing (phone item present)', () => {
  const records = [rec('main/a', 'n1', BASE)];
  const edited = card('Ann', 'phone edit', ['1']);
  const gone = new Set(['main/a']);

  it('deletes the phone copy when the server item is gone and the phone copy is unchanged', () => {
    expect(plan({ records, native: [nat('n1', BASE)], remoteGone: gone })).toEqual([
      { type: 'delete-native', key: 'main/a', nativeId: 'n1' },
    ]);
  });

  it('keeps a phone edit when the server item is gone: it is created again under a new key', () => {
    expect(plan({ records, native: [nat('n1', edited)], remoteGone: gone })).toEqual([
      { type: 'create-remote', nativeId: 'n1', collection: 'main', item: edited },
    ]);
  });

  it('treats a remote-deleted tombstone as gone', () => {
    const tombstoned = [rec('main/a', 'n1', BASE, { tombstone: 'remote-deleted', tombstoneAt: 5 })];
    expect(types(plan({ records: tombstoned, native: [nat('n1', BASE)] }))).toEqual(['delete-native']);
  });

  it('removes only the phone copy of an item outside the window', () => {
    const actions = plan({ records, native: [nat('n1', BASE)], remoteOutside: gone });
    expect(actions).toEqual([{ type: 'delete-native', key: 'main/a', nativeId: 'n1' }]);
  });

  it('pushes a phone edit of an item outside the window before anything else', () => {
    expect(plan({ records, native: [nat('n1', edited)], remoteOutside: gone })).toEqual([
      { type: 'update-remote', key: 'main/a', nativeId: 'n1', item: edited },
    ]);
  });

  it('does nothing when the server was not asked or could not say', () => {
    expect(plan({ records, native: [nat('n1', BASE)] })).toEqual([]);
    expect(plan({ records, native: [nat('n1', edited)] })).toEqual([]);
  });
});

describe('neither side lists it', () => {
  const records = [rec('main/a', 'n1', BASE)];

  it('forgets a record whose server item is gone or outside the window', () => {
    expect(plan({ records, remoteGone: new Set(['main/a']) })).toEqual([{ type: 'forget', key: 'main/a' }]);
    expect(plan({ records, remoteOutside: new Set(['main/a']) })).toEqual([{ type: 'forget', key: 'main/a' }]);
  });

  it('keeps a record the server could not vouch for', () => {
    expect(plan({ records })).toEqual([]);
  });
});

describe('mass delete guard', () => {
  const many = (count: number, collection = 'main'): MapRecord<Card>[] =>
    Array.from({ length: count }, (_, index) =>
      rec(`${collection}/${index}`, `n${collection}${index}`, card(`P${index}`), { collection }),
    );
  const listed = (records: MapRecord<Card>[]): RemoteListed<Card>[] =>
    records.map((record) => row(record.key, null, 'r1', record.collection));
  const keep = (records: MapRecord<Card>[], from: number): NativeListed<Card>[] =>
    records.slice(from).map((record) => nat(record.nativeId, record.base, record.collection));

  it('sends deletions below the minimum', () => {
    const records = many(10);
    const actions = plan({ records, remote: listed(records), native: keep(records, 4) });
    expect(types(actions)).toEqual(['delete-remote', 'delete-remote', 'delete-remote', 'delete-remote']);
  });

  it('sends deletions below the ratio even when there are many', () => {
    const records = many(20);
    const actions = plan({ records, remote: listed(records), native: keep(records, 6) });
    expect(types(actions).filter((type) => type === 'delete-remote')).toHaveLength(6);
    expect(types(actions)).not.toContain('guarded');
  });

  it('restores instead of deleting at the minimum and the ratio, and says how many', () => {
    const records = many(10);
    const actions = plan({ records, remote: listed(records), native: keep(records, 5) });
    expect(actions[0]).toEqual({ type: 'guarded', collection: 'main', count: 5 });
    expect(types(actions).slice(1)).toEqual(Array<string>(5).fill('create-native'));
    expect(types(actions)).not.toContain('delete-remote');
    expect(actions[1]).toEqual({
      type: 'create-native',
      key: 'main/0',
      collection: 'main',
      item: card('P0'),
      remoteSig: 'r1',
    });
  });

  it('counts per collection', () => {
    const main = many(10, 'main');
    const work = many(10, 'work');
    const records = [...main, ...work];
    // Everything in "work" is deleted on the phone, one item in "main".
    const actions = plan({ records, remote: listed(records), native: keep(main, 1) });
    expect(actions.filter((action) => action.type === 'guarded')).toEqual([
      { type: 'guarded', collection: 'work', count: 10 },
    ]);
    expect(actions.filter((action) => action.type === 'delete-remote')).toEqual([
      { type: 'delete-remote', key: 'main/0' },
    ]);
    expect(actions.filter((action) => action.type === 'create-native')).toHaveLength(10);
  });

  it('honours other thresholds', () => {
    const records = many(3);
    const strict = plan({ records, remote: listed(records), options: { massDelete: { min: 2, ratio: 0.5 } } });
    expect(types(strict)).toEqual(['guarded', 'create-native', 'create-native', 'create-native']);
  });
});

describe('read-only collections', () => {
  const readOnly = new Set(['shared']);
  const records = [rec('shared/a', 'n1', BASE, { collection: 'shared' })];

  it('puts a phone edit back from the server copy', () => {
    const actions = plan({
      records,
      remote: [row('shared/a', null, 'r1', 'shared')],
      native: [nat('n1', card('Hacked'), 'shared')],
      readOnly,
    });
    expect(actions).toEqual([
      { type: 'update-native', key: 'shared/a', nativeId: 'n1', item: BASE, remoteSig: 'r1', reverted: true },
    ]);
  });

  it('keeps a plain server edit a normal pull, and a server edit over a phone edit a revert', () => {
    const remote = card('Server', 'note', ['1']);
    const pull = plan({
      records,
      remote: [row('shared/a', remote, 's2', 'shared')],
      native: [nat('n1', BASE, 'shared')],
      readOnly,
    });
    expect(pull).toEqual([
      { type: 'update-native', key: 'shared/a', nativeId: 'n1', item: remote, remoteSig: 's2', reverted: false },
    ]);
    const both = plan({
      records,
      remote: [row('shared/a', remote, 's2', 'shared')],
      native: [nat('n1', card('Phone'), 'shared')],
      readOnly,
    });
    expect(both).toEqual([
      { type: 'update-native', key: 'shared/a', nativeId: 'n1', item: remote, remoteSig: 's2', reverted: true },
    ]);
  });

  it('restores an item deleted on the phone and never deletes on the server', () => {
    const actions = plan({ records, remote: [row('shared/a', null, 'r1', 'shared')], readOnly });
    expect(actions).toEqual([
      { type: 'create-native', key: 'shared/a', collection: 'shared', item: BASE, remoteSig: 'r1', reverted: true },
    ]);
  });

  it('removes an item that only exists on the phone, instead of creating it on the server', () => {
    expect(plan({ native: [nat('n9', card('New'), 'shared')], readOnly })).toEqual([
      { type: 'delete-native', nativeId: 'n9', reverted: true },
    ]);
  });

  it('still links an identical pair, and removes a phone copy whose server item is gone', () => {
    expect(
      types(plan({ remote: [row('shared/b', BASE, 's1', 'shared')], native: [nat('n2', BASE, 'shared')], readOnly })),
    ).toEqual(['link']);
    const edited = card('Edited');
    const gone = plan({ records, native: [nat('n1', edited, 'shared')], remoteGone: new Set(['shared/a']), readOnly });
    expect(gone).toEqual([{ type: 'delete-native', key: 'shared/a', nativeId: 'n1' }]);
  });

  it('does nothing when the phone copy equals the server copy', () => {
    expect(
      plan({ records, remote: [row('shared/a', null, 'r1', 'shared')], native: [nat('n1', BASE, 'shared')], readOnly }),
    ).toEqual([]);
  });
});

describe('order of the output', () => {
  it('lists markers, then record-only actions, then writes, then deletions', () => {
    const records = [
      rec('main/del', 'n1', card('Del')),
      rec('main/conf', 'n2', BASE),
      rec('main/stale', 'n3', card('Stale')),
      rec('main/same', 'n4', card('Same')),
    ];
    const actions = plan({
      records,
      remote: [
        row('main/del', null),
        row('main/conf', card('Server', 'note', ['1']), 's2'),
        row('main/same', card('Same'), 's9'),
        row('main/new', card('New')),
      ],
      native: [nat('n2', card('Phone', 'phone note', ['1'])), nat('n4', card('Same')), nat('n5', card('Phone only'))],
      remoteGone: new Set(['main/stale']),
    });
    expect(types(actions)).toEqual([
      'conflict',
      'forget',
      'refresh',
      'merge',
      'create-native',
      'create-remote',
      'delete-remote',
    ]);
  });
});
