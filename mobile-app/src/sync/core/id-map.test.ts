import { kv } from '@/core/kv';
import { fingerprint } from './canon';
import { IdMap, clearMap, loadMap, saveMap, type MapRecord } from './id-map';

interface Item {
  title: string;
}

const record = (key: string, nativeId: string, over: Partial<MapRecord<Item>> = {}): MapRecord<Item> => {
  const base = { title: key };
  return { key, collection: 'main', nativeId, base, baseHash: fingerprint(base), remoteSig: 'r1', ...over };
};

beforeEach(() => {
  kv.clearAll();
});

describe('IdMap', () => {
  it('finds a record by key and by native id', () => {
    const map = new IdMap<Item>();
    map.upsert(record('a', 'n1'));
    map.upsert(record('b', 'n2'));
    expect(map.size).toBe(2);
    expect(map.get('a')?.nativeId).toBe('n1');
    expect(map.getByNativeId('n2')?.key).toBe('b');
    expect(map.get('zzz')).toBeUndefined();
    expect(map.getByNativeId('zzz')).toBeUndefined();
  });

  it('replaces a record and moves its native id index', () => {
    const map = new IdMap<Item>();
    map.upsert(record('a', 'n1'));
    map.upsert(record('a', 'n9', { remoteSig: 'r2' }));
    expect(map.size).toBe(1);
    expect(map.getByNativeId('n1')).toBeUndefined();
    expect(map.getByNativeId('n9')?.remoteSig).toBe('r2');
  });

  it('keeps one record per native item: the older key is dropped', () => {
    const map = new IdMap<Item>();
    map.upsert(record('old', 'n1'));
    map.upsert(record('new', 'n1'));
    expect(map.get('old')).toBeUndefined();
    expect(map.getByNativeId('n1')?.key).toBe('new');
    expect(map.size).toBe(1);
  });

  it('removes a record from both indexes', () => {
    const map = new IdMap<Item>();
    map.upsert(record('a', 'n1'));
    expect(map.remove('a')).toBe(true);
    expect(map.remove('a')).toBe(false);
    expect(map.getByNativeId('n1')).toBeUndefined();
  });

  it('groups records by collection', () => {
    const map = new IdMap<Item>();
    map.upsert(record('a', 'n1'));
    map.upsert(record('b', 'n2', { collection: 'other' }));
    map.upsert(record('c', 'n3'));
    const groups = map.byCollection();
    expect(groups.get('main')?.map((entry) => entry.key)).toEqual(['a', 'c']);
    expect(groups.get('other')?.map((entry) => entry.key)).toEqual(['b']);
    expect(groups.size).toBe(2);
  });

  it('round trips through JSON, tombstones included', () => {
    const map = new IdMap<Item>();
    map.upsert(record('a', 'n1'));
    map.upsert(record('b', 'n2', { tombstone: 'native-deleted', tombstoneAt: 1234 }));
    const copy = IdMap.fromJSON<Item>(JSON.parse(JSON.stringify(map)));
    expect(copy.records()).toEqual(map.records());
    expect(copy.get('b')).toMatchObject({ tombstone: 'native-deleted', tombstoneAt: 1234 });
    expect(copy.getByNativeId('n2')?.key).toBe('b');
  });

  it('writes a version', () => {
    expect(new IdMap<Item>().toJSON()).toEqual({ version: 1, records: [] });
  });
});

describe('damaged blobs', () => {
  const good = record('good', 'n1');

  it.each([
    ['null', null],
    ['a number', 7],
    ['an array', []],
    ['another version', { version: 2, records: [good] }],
    ['no records', { version: 1 }],
    ['records that are not a list', { version: 1, records: 'x' }],
  ])('gives an empty map for %s', (_name, blob) => {
    expect(IdMap.fromJSON<Item>(blob).size).toBe(0);
  });

  it('skips a bad record and keeps the good ones', () => {
    const blob = {
      version: 1,
      records: [
        good,
        null,
        'text',
        { ...good, key: 7 },
        { ...good, key: 'no-base', base: null },
        { ...good, key: 'array-base', base: [] },
        { ...good, key: 'no-hash', baseHash: undefined },
        { ...good, key: 'no-sig', remoteSig: 3 },
        record('also-good', 'n2'),
      ],
    };
    expect(
      IdMap.fromJSON<Item>(blob)
        .records()
        .map((entry) => entry.key),
    ).toEqual(['good', 'also-good']);
  });

  it('drops a tombstone it does not know', () => {
    const map = IdMap.fromJSON<Item>({ version: 1, records: [{ ...good, tombstone: 'weird', tombstoneAt: 1 }] });
    expect(map.get('good')?.tombstone).toBeUndefined();
    expect(map.get('good')?.tombstoneAt).toBeUndefined();
  });
});

describe('persistence', () => {
  it('saves and loads under a key per feature', () => {
    const map = new IdMap<Item>();
    map.upsert(record('a', 'n1'));
    saveMap('contacts', map);
    expect(kv.get('sync.map.contacts.v1')).not.toBeNull();
    expect(kv.get('sync.map.calendar.v1')).toBeNull();
    expect(loadMap<Item>('contacts').records()).toEqual(map.records());
    expect(loadMap<Item>('calendar').size).toBe(0);
  });

  it('loads an empty map when nothing was saved or the saved text is not JSON', () => {
    expect(loadMap<Item>('contacts').size).toBe(0);
    kv.set('sync.map.contacts.v1', '{"version":1,"records":[');
    expect(loadMap<Item>('contacts').size).toBe(0);
  });

  it('clears one feature', () => {
    const map = new IdMap<Item>();
    map.upsert(record('a', 'n1'));
    saveMap('contacts', map);
    saveMap('calendar', map);
    clearMap('contacts');
    expect(loadMap<Item>('contacts').size).toBe(0);
    expect(loadMap<Item>('calendar').size).toBe(1);
  });
});
