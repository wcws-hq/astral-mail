import { MAX_SUGGESTIONS, suggestionsFrom } from './recipients';

describe('suggestionsFrom', () => {
  it('makes one suggestion per address of each contact', () => {
    const answer = {
      contacts: [
        { c_cn: 'Ana Lopez', emails: [{ value: 'ana@x.com' }, { value: 'ana.work@y.com' }] },
        { c_givenname: 'Ben', c_sn: 'Ray', emails: [{ value: 'ben@x.com' }] },
        { fn: 'Old Entry', c_mail: 'old@x.com' },
      ],
    };
    expect(suggestionsFrom(answer)).toEqual([
      { name: 'Ana Lopez', email: 'ana@x.com', text: 'Ana Lopez <ana@x.com>' },
      { name: 'Ana Lopez', email: 'ana.work@y.com', text: 'Ana Lopez <ana.work@y.com>' },
      { name: 'Ben Ray', email: 'ben@x.com', text: 'Ben Ray <ben@x.com>' },
      { name: 'Old Entry', email: 'old@x.com', text: 'Old Entry <old@x.com>' },
    ]);
  });

  it('quotes names that hold specials and shows a bare address for a nameless contact', () => {
    const [first, second] = suggestionsFrom({
      contacts: [{ c_cn: 'Lopez, Ana', emails: [{ value: 'ana@x.com' }] }, { emails: [{ value: 'who@x.com' }] }],
    });
    expect(first?.text).toBe('"Lopez, Ana" <ana@x.com>');
    expect(second?.text).toBe('who@x.com');
  });

  it('skips repeated and empty addresses', () => {
    const result = suggestionsFrom({
      contacts: [
        { c_cn: 'A', emails: [{ value: 'a@x.com' }, { value: '  ' }, {}] },
        { c_cn: 'B', emails: [{ value: 'A@X.com' }] },
        { c_cn: 'No address', emails: [] },
      ],
    });
    expect(result.map((item) => item.email)).toEqual(['a@x.com']);
  });

  it('accepts a plain list and an empty answer', () => {
    expect(suggestionsFrom([{ c_cn: 'A', emails: [{ value: 'a@x.com' }] }])).toHaveLength(1);
    expect(suggestionsFrom(null)).toEqual([]);
    expect(suggestionsFrom({})).toEqual([]);
  });

  it('stops at the most suggestions the list shows', () => {
    const contacts = Array.from({ length: 20 }, (_, index) => ({
      c_cn: `P${index}`,
      emails: [{ value: `p${index}@x.com` }],
    }));
    expect(suggestionsFrom({ contacts })).toHaveLength(MAX_SUGGESTIONS);
  });
});
