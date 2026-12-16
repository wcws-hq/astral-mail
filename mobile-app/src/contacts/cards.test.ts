import {
  BROWSE_ALL_QUERY,
  DEFAULT_SORT,
  PAGE_SIZE,
  SORT_FIELDS,
  buildViewQuery,
  classifySearch,
  displayName,
  formatAddress,
  nextPageIds,
  normalizeTyped,
  parseCategories,
  parseHeaders,
  parseSearchResults,
  parseViewResponse,
  placeCards,
  preferredEmail,
  recipientsOf,
  toSummary,
} from './cards';
import { must } from '@/mail/test-support';

describe('listing and searching', () => {
  it('lists the sort fields SOGo accepts', () => {
    expect(SORT_FIELDS.map((entry) => entry.key)).toContain(DEFAULT_SORT.field);
  });

  it('classifies search text for normal and search-only books', () => {
    const normal = { listRequiresDot: false };
    const searchOnly = { listRequiresDot: true };
    expect(classifySearch('', normal)).toEqual({ mode: 'all', text: '' });
    expect(classifySearch('  ', searchOnly)).toEqual({ mode: 'browse', text: '' });
    expect(classifySearch('a', normal)).toEqual({ mode: 'short', text: 'a' });
    expect(classifySearch(' bob ', normal)).toEqual({ mode: 'search', text: 'bob' });
    expect(classifySearch(BROWSE_ALL_QUERY, searchOnly)).toEqual({ mode: 'search', text: '.' });
    expect(classifySearch(BROWSE_ALL_QUERY, normal)).toEqual({ mode: 'short', text: '.' });
  });

  it('builds the view query SOGo reads', () => {
    expect(buildViewQuery({ sort: DEFAULT_SORT, partial: true })).toEqual({
      value: '',
      sort: 'c_cn',
      asc: 1,
      partial: 1,
    });
    expect(
      buildViewQuery({
        value: 'bob',
        fields: ['name', 'c_mail'],
        sort: { field: 'c_o', ascending: false },
        excludeLists: true,
      }),
    ).toEqual({
      value: 'bob',
      sort: 'c_o',
      asc: 0,
      search: ['name', 'c_mail'],
      excludeLists: 1,
    });
  });

  it('turns the compact headers form into records with lower-case keys', () => {
    expect(
      parseHeaders([
        ['c_name', 'c_cn', 'containerName'],
        ['a.vcf', 'Ann', 'Personal'],
        ['b.vcf', null],
      ]),
    ).toEqual([
      { c_name: 'a.vcf', c_cn: 'Ann', containername: 'Personal' },
      { c_name: 'b.vcf', c_cn: null, containername: null },
    ]);
    expect(parseHeaders([])).toEqual([]);
    expect(parseHeaders(undefined)).toEqual([]);
    expect(parseHeaders([['c_name']])).toEqual([]);
  });

  it('builds a list row from a header record', () => {
    const row = toSummary(
      {
        id: 'x.vcf',
        c_name: 'x.vcf',
        c_cn: 'Ann Lee',
        c_sn: 'Lee',
        c_givenname: 'Ann',
        c_o: 'Acme',
        c_mail: 'ann@acme.test,ann@home.test',
        emails: [
          { type: 'home', value: 'ann@home.test' },
          { type: 'pref', value: 'ann@acme.test' },
        ],
        c_telephonenumber: '555',
        c_categories: 'Client, Friend',
        c_component: 'vcard',
      },
      'personal',
    );
    expect(row.name).toBe('Ann Lee');
    expect(row.surname).toBe('Lee');
    expect(row.givenName).toBe('Ann');
    expect(row.email).toBe('ann@acme.test');
    expect(row.categories).toEqual(['Client', 'Friend']);
    expect(row.key).toBe('personal/x.vcf');
    expect(row.isList).toBe(false);
    expect(row.phone).toBe('555');
  });

  it('never shows undefined for sparse records and recognises lists and groups', () => {
    const empty = toSummary({ c_name: 'e.vcf', c_cn: null, emails: null }, 'personal');
    expect(empty.name).toBe('Unnamed contact');
    expect(empty.email).toBe('');
    expect(toSummary({ c_name: 'l.vlf', c_cn: 'Team', c_component: 'vlist' }, 'personal').isList).toBe(true);
    const group = toSummary({ id: 'g', c_cn: 'Staff', isgroup: 1, c_component: 'vcard', sourceid: 'gal' }, 'gal');
    expect(group.isList).toBe(true);
    expect(group.isGroup).toBe(true);
    expect(group.sourceId).toBe('gal');
  });

  it('follows the Card $fullname fallbacks', () => {
    expect(displayName({ fullName: 'A B' })).toBe('A B');
    expect(displayName({ givenName: 'Ann', nickname: 'Annie', surname: 'Lee' })).toBe('Ann Annie Lee');
    expect(displayName({ org: 'Acme' })).toBe('Acme');
    expect(displayName({ emails: [{ value: 'x@y.z' }] })).toBe('x@y.z');
    expect(displayName({})).toBe('');
  });

  it('normalizes typed values', () => {
    expect(normalizeTyped([{ type: 'WORK', value: ' a@b.test ' }, { type: 'home', value: '' }, null])).toEqual([
      { type: 'work', value: 'a@b.test' },
    ]);
    expect(normalizeTyped(undefined)).toEqual([]);
  });

  it('picks the preferred email, preferring a match with the search text', () => {
    const emails = [
      { type: 'work', value: 'work@x.test' },
      { type: 'pref', value: 'main@x.test' },
    ];
    expect(preferredEmail(emails)).toBe('main@x.test');
    expect(preferredEmail(emails, '', 'work@')).toBe('work@x.test');
    expect(preferredEmail([], 'a@b.test,c@d.test')).toBe('a@b.test');
    expect(preferredEmail([], '')).toBe('');
  });

  it("parses categories from both of SOGo's forms", () => {
    expect(parseCategories('a, b,,A')).toEqual(['a', 'b']);
    expect(parseCategories([{ value: 'x' }, { value: ' ' }, 'y'])).toEqual(['x', 'y']);
    expect(parseCategories(undefined)).toEqual([]);
  });

  it('places cards in the order of the sorted id list', () => {
    const cards = [{ id: 'c' }, { id: 'a' }, { id: 'b' }];
    expect(placeCards(['a', 'b', 'c'], cards).map((card) => card.id)).toEqual(['a', 'b', 'c']);
    expect(placeCards(['b'], cards).map((card) => card.id)).toEqual(['b', 'c', 'a']);
  });

  it('parses partial and complete view responses and pages through the rest', () => {
    const ids = Array.from({ length: PAGE_SIZE + 5 }, (_unused, index) => `c${index}.vcf`);
    const partial = parseViewResponse(
      {
        ids,
        headers: [
          ['c_name', 'c_cn', 'c_component'],
          ['c1.vcf', 'One', 'vcard'],
          ['c0.vcf', 'Zero', 'vcard'],
        ],
      },
      'personal',
    );
    expect(partial.total).toBe(ids.length);
    expect(partial.cards.map((card) => card.id)).toEqual(['c0.vcf', 'c1.vcf']);
    expect(nextPageIds(ids, partial.cards)).toHaveLength(PAGE_SIZE);
    expect(nextPageIds(ids, partial.cards)[0]).toBe('c2.vcf');
    const full = parseViewResponse(
      {
        headers: [
          ['c_name', 'c_cn'],
          ['g1', 'Gus'],
        ],
      },
      'gal',
    );
    expect(full.ids).toBeNull();
    expect(full.total).toBe(1);
    expect(parseViewResponse({}, 'x')).toEqual({ ids: null, cards: [], total: 0 });
  });

  it('parses allContactSearch results', () => {
    const cards = parseSearchResults(
      {
        searchText: 'an',
        contacts: [
          {
            id: 'a.vcf',
            c_cn: 'Ann',
            emails: [{ type: 'pref', value: 'a@x.test' }],
            containerName: 'Personal',
            c_component: 'vcard',
          },
        ],
      },
      'an',
    );
    expect(must(cards[0]).name).toBe('Ann');
    expect(must(cards[0]).email).toBe('a@x.test');
    expect(parseSearchResults({ contacts: null })).toEqual([]);
  });

  it('formats addresses for messages and skips lists and duplicates', () => {
    expect(formatAddress('Ann Lee', 'ann@x.test')).toBe('Ann Lee <ann@x.test>');
    expect(formatAddress('Lee, Ann', 'ann@x.test')).toBe('"Lee, Ann" <ann@x.test>');
    expect(formatAddress('ann@x.test', 'ann@x.test')).toBe('ann@x.test');
    expect(formatAddress('Ann', '')).toBe('');
    expect(
      recipientsOf([
        { name: 'Ann', email: 'ann@x.test', isList: false },
        { name: 'Ann again', email: 'ANN@x.test', isList: false },
        { name: 'Team', email: 'team@x.test', isList: true },
        { name: 'No mail', email: '', isList: false },
      ]),
    ).toEqual(['Ann <ann@x.test>']);
  });
});
