import { mergeFields } from './merge';

interface Doc {
  title: string;
  notes?: string;
  phones: string[];
  tags: { id: string; label: string }[];
}

const doc = (over: Partial<Doc> = {}): Doc => ({ title: 'T', notes: 'N', phones: ['1', '2'], tags: [], ...over });
const OPTIONS = {
  sets: { phones: (entry: unknown) => String(entry), tags: (entry: unknown) => (entry as { id: string }).id },
};

describe('mergeFields: scalar fields', () => {
  const cases: [string, Partial<Doc>, Partial<Doc>, Partial<Doc>, Partial<Doc>, (keyof Doc)[]][] = [
    ['nobody changed', {}, {}, {}, {}, []],
    ['only the server changed', {}, { title: 'S' }, {}, { title: 'S' }, []],
    ['only the phone changed', {}, {}, { title: 'P' }, { title: 'P' }, []],
    ['both changed to the same value', {}, { title: 'X' }, { title: 'X' }, { title: 'X' }, []],
    ['both changed differently: the server wins', {}, { title: 'S' }, { title: 'P' }, { title: 'S' }, ['title']],
    ['different fields changed', {}, { title: 'S' }, { notes: 'P' }, { title: 'S', notes: 'P' }, []],
    [
      'one conflict and one clean change',
      {},
      { title: 'S', notes: 'S2' },
      { title: 'P' },
      { title: 'S', notes: 'S2' },
      ['title'],
    ],
  ];

  it.each(cases)('%s', (_name, baseOver, remoteOver, nativeOver, expected, conflicts) => {
    const base = doc(baseOver);
    const result = mergeFields(base, doc(remoteOver), doc(nativeOver), OPTIONS);
    expect(result.value).toEqual({ ...base, ...expected });
    expect(result.conflicts).toEqual(conflicts);
  });

  it('removes a field that one side cleared and the other left alone', () => {
    const base = doc();
    const result = mergeFields(base, doc({ notes: undefined }), doc(), OPTIONS);
    expect(result.value).toEqual({ title: 'T', phones: ['1', '2'], tags: [] });
    expect(Object.keys(result.value)).not.toContain('notes');
  });

  it('adds a field that appeared on one side', () => {
    const { notes: _notes, ...bare } = doc();
    const result = mergeFields(bare as Doc, bare as Doc, doc({ notes: 'new' }), OPTIONS);
    expect(result.value.notes).toBe('new');
  });

  it('treats a changed list as one value when it is not a set', () => {
    const base = doc();
    const result = mergeFields(base, doc({ phones: ['1'] }), doc({ phones: ['2'] }));
    expect(result.value.phones).toEqual(['1']);
    expect(result.conflicts).toEqual(['phones']);
  });
});

describe('mergeFields: set fields', () => {
  const merge = (base: string[], remote: string[], native: string[]): string[] =>
    mergeFields(doc({ phones: base }), doc({ phones: remote }), doc({ phones: native }), OPTIONS).value.phones;

  it('keeps entries nobody touched', () => {
    expect(merge(['1', '2'], ['1', '2'], ['1', '2'])).toEqual(['1', '2']);
  });

  it('adds what either side added, the server list first', () => {
    expect(merge(['1'], ['1', 'r'], ['1', 'p'])).toEqual(['1', 'r', 'p']);
  });

  it('drops what either side removed', () => {
    expect(merge(['1', '2', '3'], ['1', '3'], ['2', '3'])).toEqual(['3']);
  });

  it('adds an entry both sides added only once', () => {
    expect(merge([], ['a', 'b'], ['b', 'c'])).toEqual(['a', 'b', 'c']);
  });

  it('lets a removal on the phone win over a server edit of the same entry', () => {
    const base = doc({ tags: [{ id: 'x', label: 'old' }] });
    const result = mergeFields(base, doc({ tags: [{ id: 'x', label: 'server' }] }), doc({ tags: [] }), OPTIONS);
    expect(result.value.tags).toEqual([]);
  });

  it('keeps an edit of one entry made on one side only', () => {
    const base = doc({ tags: [{ id: 'x', label: 'old' }] });
    const phoneEdit = doc({ tags: [{ id: 'x', label: 'phone' }] });
    expect(mergeFields(base, base, phoneEdit, OPTIONS).value.tags).toEqual([{ id: 'x', label: 'phone' }]);
    const serverEdit = doc({ tags: [{ id: 'x', label: 'server' }] });
    expect(mergeFields(base, serverEdit, base, OPTIONS).value.tags).toEqual([{ id: 'x', label: 'server' }]);
  });

  it('prefers the server version when both edited the same entry', () => {
    const base = doc({ tags: [{ id: 'x', label: 'old' }] });
    const result = mergeFields(
      base,
      doc({ tags: [{ id: 'x', label: 'server' }] }),
      doc({ tags: [{ id: 'x', label: 'phone' }] }),
      OPTIONS,
    );
    expect(result.value.tags).toEqual([{ id: 'x', label: 'server' }]);
    expect(result.conflicts).toEqual([]);
  });

  it('never reports a conflict for a set', () => {
    expect(mergeFields(doc(), doc({ phones: ['a'] }), doc({ phones: ['b'] }), OPTIONS).conflicts).toEqual([]);
  });

  it('is stable when applied again to its own result', () => {
    const base = doc({ phones: ['1', '2'] });
    const remote = doc({ phones: ['1', 'r'] });
    const native = doc({ phones: ['2', 'p'] });
    const first = mergeFields(base, remote, native, OPTIONS).value;
    expect(mergeFields(base, first, native, OPTIONS).value).toEqual(first);
    expect(mergeFields(base, remote, first, OPTIONS).value).toEqual(first);
  });
});
