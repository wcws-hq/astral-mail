import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BOOK_KINDS,
  canDeleteBook,
  copyTargets,
  groupBooks,
  moveTargets,
  parseBooks,
  pickBook,
  profileTarget,
  validateBookName,
} from '../../web/js/views/contacts/books.js';
import {
  addCategory,
  addressLines,
  buildCardPayload,
  categoryChoices,
  certificateRows,
  emptyAddress,
  emptyCard,
  isValidDate,
  isValidEmail,
  parseCard,
  safeHref,
  setFieldValue,
  typeLabel,
  validateCard,
} from '../../web/js/views/contacts/card-form.js';
import {
  BROWSE_ALL_QUERY,
  DEFAULT_SORT,
  PAGE_SIZE,
  buildViewQuery,
  classifySearch,
  displayName,
  filterByCategory,
  formatAddress,
  nextPageIds,
  nextSort,
  parseCategories,
  parseHeaders,
  parseSearchResults,
  parseViewResponse,
  placeCards,
  preferredEmail,
  rangeKeys,
  recipientsOf,
  sortFromSettings,
  toSummary,
  toggleSelectAll,
  toggleSelection,
} from '../../web/js/views/contacts/cards.js';
import {
  decodeRawSource,
  exportFileName,
  importMessage,
  isImportableFile,
  offersSynchronize,
  parseImportResult,
} from '../../web/js/views/contacts/files.js';
import {
  addMember,
  buildListPayload,
  dedupeMembers,
  emptyList,
  listRecipients,
  memberFromSummary,
  memberFromText,
  parseGroupMembers,
  parseList,
  removeMember,
  validateList,
} from '../../web/js/views/contacts/lists.js';

const LOGIN = 'demo@example.test';

const BOOK_LIST = {
  addressbooks: [
    { id: 'work', name: 'Work', owner: LOGIN, isEditable: 1, isRemote: 0, acls: { objectCreator: 1, objectEditor: 1, objectEraser: 1 }, urls: { cardDavURL: 'https://m/SOGo/dav/demo@example.test/Contacts/work/' } },
    { id: 'personal', name: 'Personal Address Book', owner: LOGIN, isEditable: 1, isRemote: 0, synchronize: 1, acls: { objectCreator: 1, objectEditor: 1, objectEraser: 1 } },
    {
      id: 'alice_shared',
      name: 'Team',
      owner: 'alice@example.test',
      isEditable: 1,
      isRemote: 0,
      acls: { objectCreator: 0, objectEditor: 1, objectEraser: 0 },
      urls: { cardDavURL: 'https://m/SOGo/dav/alice@example.test/Contacts/shared/' },
    },
    { id: 'gal', name: 'Directory', owner: 'nobody', isEditable: 0, isRemote: 1, listRequiresDot: 1, acls: {}, searchFields: ['name', 'mail'] },
  ],
};

describe('address books', () => {
  const books = parseBooks(BOOK_LIST, LOGIN);

  it('orders own books (personal first), then shared, then global', () => {
    assert.deepEqual(
      books.map((book) => book.id),
      ['personal', 'work', 'alice_shared', 'gal'],
    );
    assert.deepEqual(
      books.map((book) => book.kind),
      [BOOK_KINDS.own, BOOK_KINDS.own, BOOK_KINDS.shared, BOOK_KINDS.global],
    );
  });

  it('derives rights from ownership and ACLs, and read-only for global sources', () => {
    const shared = books.find((book) => book.id === 'alice_shared');
    assert.deepEqual(shared.can, { create: false, edit: true, erase: false });
    assert.equal(shared.isSubscription, true);
    const gal = books.find((book) => book.id === 'gal');
    assert.deepEqual(gal.can, { create: false, edit: false, erase: false });
    assert.equal(gal.listRequiresDot, true);
    assert.deepEqual(gal.searchFields, ['name', 'mail']);
    assert.deepEqual(books[0].can, { create: true, edit: true, erase: true });
  });

  it('uses SOGo default search scope for own books and ignores malformed entries', () => {
    assert.deepEqual(books[0].searchFields, ['name', 'c_mail', 'c_categories', 'c_o']);
    assert.deepEqual(parseBooks({ addressbooks: [null, { name: 'x' }, { id: '' }] }, LOGIN), []);
    assert.deepEqual(parseBooks(undefined, LOGIN), []);
  });

  it('groups books for the side lists', () => {
    const groups = groupBooks(books);
    assert.equal(groups.own.length, 2);
    assert.equal(groups.shared.length, 1);
    assert.equal(groups.global.length, 1);
  });

  it('picks the requested book, then the preferred one, then personal', () => {
    assert.equal(pickBook(books, 'work', 'personal').id, 'work');
    assert.equal(pickBook(books, 'missing', 'work').id, 'work');
    assert.equal(pickBook(books, undefined, 'missing').id, 'personal');
    assert.equal(pickBook([], undefined, undefined), undefined);
  });

  it('offers copy targets with create rights and move targets only when erasing is allowed', () => {
    const personal = books[0];
    assert.deepEqual(copyTargets(books, personal).map((book) => book.id), ['work']);
    assert.deepEqual(moveTargets(books, personal).map((book) => book.id), ['work']);
    const shared = books.find((book) => book.id === 'alice_shared');
    assert.deepEqual(moveTargets(books, shared), []);
    assert.deepEqual(copyTargets(books, shared).map((book) => book.id), ['personal', 'work']);
    const gal = books.find((book) => book.id === 'gal');
    assert.deepEqual(copyTargets(books, gal).map((book) => book.id), ['personal', 'work']);
  });

  it('validates book names', () => {
    assert.match(validateBookName('  ', books), /name/);
    assert.match(validateBookName('work', books), /already/);
    assert.equal(validateBookName('work', books, 'work'), '');
    assert.equal(validateBookName('Clients', books), '');
    assert.match(validateBookName('x'.repeat(256), books), /at most/);
  });

  it('tells which books can be deleted', () => {
    assert.equal(canDeleteBook(books[0]), false);
    assert.equal(canDeleteBook(books[1]), true);
    assert.equal(canDeleteBook(books[2]), true);
    assert.equal(canDeleteBook(books[3]), false);
  });

  it('locates the configuration profile of own and subscribed books', () => {
    assert.deepEqual(profileTarget(books[1]), { path: ['Contacts', 'work', 'mobileconfig'] });
    assert.deepEqual(profileTarget(books[2]), { owner: 'alice@example.test', path: ['Contacts', 'shared', 'mobileconfig'] });
    assert.equal(profileTarget({ isSubscription: true, urls: {} }), null);
  });
});

describe('listing and searching', () => {
  it('reads the saved sort order and falls back to the default', () => {
    assert.deepEqual(sortFromSettings({ Contact: { SortingState: ['c_sn', '0'] } }), { field: 'c_sn', ascending: false });
    assert.deepEqual(sortFromSettings({ Contact: { SortingState: ['c_sn', '1'] } }), { field: 'c_sn', ascending: true });
    assert.deepEqual(sortFromSettings({ Contact: { SortingState: ['evil', '1'] } }), DEFAULT_SORT);
    assert.deepEqual(sortFromSettings({}), DEFAULT_SORT);
    assert.deepEqual(sortFromSettings(undefined), DEFAULT_SORT);
  });

  it('flips direction on the same column and starts ascending on a new one', () => {
    assert.deepEqual(nextSort({ field: 'c_cn', ascending: true }, 'c_cn'), { field: 'c_cn', ascending: false });
    assert.deepEqual(nextSort({ field: 'c_cn', ascending: false }, 'c_o'), { field: 'c_o', ascending: true });
  });

  it('classifies search text for normal and search-only books', () => {
    const normal = { listRequiresDot: false };
    const searchOnly = { listRequiresDot: true };
    assert.deepEqual(classifySearch('', normal), { mode: 'all', text: '' });
    assert.deepEqual(classifySearch('  ', searchOnly), { mode: 'browse', text: '' });
    assert.deepEqual(classifySearch('a', normal), { mode: 'short', text: 'a' });
    assert.deepEqual(classifySearch(' bob ', normal), { mode: 'search', text: 'bob' });
    assert.deepEqual(classifySearch(BROWSE_ALL_QUERY, searchOnly), { mode: 'search', text: '.' });
    assert.deepEqual(classifySearch(BROWSE_ALL_QUERY, normal), { mode: 'short', text: '.' });
  });

  it('builds the view query SOGo reads', () => {
    assert.deepEqual(buildViewQuery({ sort: DEFAULT_SORT, partial: true }), { value: '', sort: 'c_cn', asc: 1, partial: 1 });
    assert.deepEqual(
      buildViewQuery({ value: 'bob', fields: ['name', 'c_mail'], sort: { field: 'c_o', ascending: false }, excludeLists: true }),
      { value: 'bob', sort: 'c_o', asc: 0, search: ['name', 'c_mail'], excludeLists: 1 },
    );
  });

  it('turns the compact headers form into records with lower-case keys', () => {
    const records = parseHeaders([
      ['c_name', 'c_cn', 'containerName'],
      ['a.vcf', 'Ann', 'Personal'],
      ['b.vcf', null],
    ]);
    assert.deepEqual(records, [
      { c_name: 'a.vcf', c_cn: 'Ann', containername: 'Personal' },
      { c_name: 'b.vcf', c_cn: null, containername: null },
    ]);
    assert.deepEqual(parseHeaders([]), []);
    assert.deepEqual(parseHeaders(undefined), []);
    assert.deepEqual(parseHeaders([['c_name']]), []);
  });

  it('builds a table row from a header record', () => {
    const row = toSummary(
      {
        id: 'x.vcf',
        c_name: 'x.vcf',
        c_cn: 'Ann Lee',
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
    assert.equal(row.name, 'Ann Lee');
    assert.equal(row.email, 'ann@acme.test');
    assert.deepEqual(row.categories, ['Client', 'Friend']);
    assert.equal(row.key, 'personal/x.vcf');
    assert.equal(row.isList, false);
    assert.equal(row.phone, '555');
  });

  it('never shows undefined for sparse records and recognises lists and groups', () => {
    const empty = toSummary({ c_name: 'e.vcf', c_cn: null, emails: null }, 'personal');
    assert.equal(empty.name, 'Unnamed contact');
    assert.equal(empty.email, '');
    const list = toSummary({ c_name: 'l.vlf', c_cn: 'Team', c_component: 'vlist' }, 'personal');
    assert.equal(list.isList, true);
    const group = toSummary({ id: 'g', c_cn: 'Staff', isgroup: 1, c_component: 'vcard', sourceid: 'gal' }, 'gal');
    assert.equal(group.isList, true);
    assert.equal(group.isGroup, true);
    assert.equal(group.sourceId, 'gal');
  });

  it('follows the Card $fullname fallbacks', () => {
    assert.equal(displayName({ fullName: 'A B' }), 'A B');
    assert.equal(displayName({ givenName: 'Ann', nickname: 'Annie', surname: 'Lee' }), 'Ann Annie Lee');
    assert.equal(displayName({ org: 'Acme' }), 'Acme');
    assert.equal(displayName({ emails: [{ value: 'x@y.z' }] }), 'x@y.z');
    assert.equal(displayName({}), '');
  });

  it('picks the preferred email, preferring a match with the search text', () => {
    const emails = [
      { type: 'work', value: 'work@x.test' },
      { type: 'pref', value: 'main@x.test' },
    ];
    assert.equal(preferredEmail(emails), 'main@x.test');
    assert.equal(preferredEmail(emails, '', 'work@'), 'work@x.test');
    assert.equal(preferredEmail([], 'a@b.test,c@d.test'), 'a@b.test');
    assert.equal(preferredEmail([], ''), '');
  });

  it('parses categories from both of SOGo\'s forms', () => {
    assert.deepEqual(parseCategories('a, b,,A'), ['a', 'b']);
    assert.deepEqual(parseCategories([{ value: 'x' }, { value: ' ' }, 'y']), ['x', 'y']);
    assert.deepEqual(parseCategories(undefined), []);
  });

  it('filters cards by category case-insensitively', () => {
    const cards = [{ categories: ['Client'] }, { categories: [] }, { categories: ['friend', 'client'] }];
    assert.equal(filterByCategory(cards, 'CLIENT').length, 2);
    assert.equal(filterByCategory(cards, '').length, 3);
  });

  it('places cards in the order of the sorted id list', () => {
    const cards = [{ id: 'c' }, { id: 'a' }, { id: 'b' }];
    assert.deepEqual(placeCards(['a', 'b', 'c'], cards).map((card) => card.id), ['a', 'b', 'c']);
    assert.deepEqual(placeCards(['b'], cards).map((card) => card.id), ['b', 'c', 'a']);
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
    assert.equal(partial.total, ids.length);
    assert.deepEqual(partial.cards.map((card) => card.id), ['c0.vcf', 'c1.vcf']);
    assert.equal(nextPageIds(ids, partial.cards).length, PAGE_SIZE);
    assert.equal(nextPageIds(ids, partial.cards)[0], 'c2.vcf');
    const full = parseViewResponse({ headers: [['c_name', 'c_cn'], ['g1', 'Gus']] }, 'gal');
    assert.equal(full.ids, null);
    assert.equal(full.total, 1);
    assert.deepEqual(parseViewResponse({}, 'x'), { ids: null, cards: [], total: 0 });
  });

  it('parses allContactSearch results', () => {
    const cards = parseSearchResults(
      { searchText: 'an', contacts: [{ id: 'a.vcf', c_cn: 'Ann', emails: [{ type: 'pref', value: 'a@x.test' }], containerName: 'Personal', c_component: 'vcard' }] },
      'an',
    );
    assert.equal(cards[0].name, 'Ann');
    assert.equal(cards[0].email, 'a@x.test');
    assert.deepEqual(parseSearchResults({ contacts: null }), []);
  });

  it('manages selection', () => {
    const cards = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
    let selected = toggleSelection(new Set(), 'b');
    assert.deepEqual([...selected], ['b']);
    selected = toggleSelection(selected, 'b');
    assert.equal(selected.size, 0);
    assert.equal(toggleSelectAll(new Set(), cards).size, 3);
    assert.equal(toggleSelectAll(new Set(['a', 'b', 'c']), cards).size, 0);
    assert.deepEqual(rangeKeys(cards, 'a', 'c'), ['a', 'b', 'c']);
    assert.deepEqual(rangeKeys(cards, 'c', 'b'), ['b', 'c']);
    assert.deepEqual(rangeKeys(cards, 'zz', 'b'), ['b']);
    assert.deepEqual(rangeKeys(cards, 'a', 'zz'), []);
  });

  it('formats addresses for messages and skips lists and duplicates', () => {
    assert.equal(formatAddress('Ann Lee', 'ann@x.test'), 'Ann Lee <ann@x.test>');
    assert.equal(formatAddress('Lee, Ann', 'ann@x.test'), '"Lee, Ann" <ann@x.test>');
    assert.equal(formatAddress('ann@x.test', 'ann@x.test'), 'ann@x.test');
    assert.equal(formatAddress('Ann', ''), '');
    const addresses = recipientsOf([
      { name: 'Ann', email: 'ann@x.test', isList: false },
      { name: 'Ann again', email: 'ANN@x.test', isList: false },
      { name: 'Team', email: 'team@x.test', isList: true },
      { name: 'No mail', email: '', isList: false },
    ]);
    assert.deepEqual(addresses, ['Ann <ann@x.test>']);
  });
});

describe('card form', () => {
  const payload = {
    id: 'a.vcf',
    pid: 'personal',
    c_component: 'vcard',
    c_cn: 'Ann Lee',
    c_givenname: 'Ann',
    c_sn: 'Lee',
    org: 'Acme',
    orgs: ['Sales', ''],
    title: 'Director',
    birthday: '1990-02-03',
    emails: [{ type: 'WORK', value: 'ann@acme.test' }],
    phones: [{ type: 'cell', value: '555 0100' }],
    urls: [{ type: 'home', value: 'https://ann.test' }],
    addresses: [{ type: 'WORK', street: '1 Main St', locality: 'Springfield', postalcode: '12345', country: 'US' }, { type: 'home' }],
    notes: ['Met at the fair'],
    categories: [{ value: 'Client' }],
    allCategories: ['Client', 'Family'],
    customFields: { 2: 'Badge 7' },
    hasCertificate: 1,
    photoURL: '/photo',
  };

  it('parses a card view response without leaving gaps', () => {
    const card = parseCard(payload);
    assert.equal(card.name, 'Ann Lee');
    assert.equal(card.email, 'ann@acme.test');
    assert.deepEqual(card.emails, [{ type: 'work', value: 'ann@acme.test' }]);
    assert.deepEqual(card.orgUnits, ['Sales']);
    assert.equal(card.addresses.length, 1);
    assert.equal(card.addresses[0].type, 'work');
    assert.deepEqual(card.categories, ['Client']);
    assert.deepEqual(card.customFields, { 1: '', 2: 'Badge 7', 3: '', 4: '' });
    assert.equal(card.hasPhoto, true);
    assert.equal(card.hasCertificate, true);
    const bare = parseCard({ id: 'b.vcf', pid: 'personal', c_component: 'vcard', birthday: 'nonsense' });
    assert.equal(bare.name, 'Unnamed contact');
    assert.deepEqual(bare.notes, ['']);
    assert.equal(bare.birthday, '');
    assert.deepEqual(bare.phones, []);
  });

  it('builds the payload SOGo saves, clearing optional values explicitly', () => {
    const form = parseCard(payload);
    form.emails.push({ type: 'home', value: '   ' });
    form.screenName = '';
    form.notes = ['  Met at the fair ', ''];
    form.customFields[3] = '';
    const body = buildCardPayload(form);
    assert.equal(body.c_component, 'vcard');
    assert.equal(body.c_cn, 'Ann Lee');
    assert.deepEqual(body.emails, [{ type: 'work', value: 'ann@acme.test' }]);
    assert.deepEqual(body.orgs, ['Sales']);
    assert.equal(body.c_screenname, '');
    assert.deepEqual(body.notes, ['Met at the fair']);
    assert.deepEqual(body.categories, [{ value: 'Client' }]);
    assert.deepEqual(body.customFields, { 1: '', 2: 'Badge 7', 3: '', 4: '' });
    assert.equal(body.hasCertificate, 1);
    assert.equal(body.birthday, '1990-02-03');
    assert.equal('ignoreDuplicate' in body, false);
    assert.equal(buildCardPayload(form, { ignoreDuplicate: true }).ignoreDuplicate, 1);
    assert.equal(buildCardPayload(emptyCard('personal')).hasCertificate, 0);
  });

  it('drops empty address rows when saving', () => {
    const form = emptyCard('personal');
    form.fullName = 'X';
    form.addresses = [emptyAddress(), { ...emptyAddress(), city: 'ignored', locality: 'Paris' }];
    assert.equal(buildCardPayload(form).addresses.length, 1);
  });

  it('validates cards', () => {
    const form = emptyCard('personal');
    assert.equal(validateCard(form).valid, false);
    assert.match(validateCard(form).errors.fullName, /Add a name/);
    form.org = 'Acme';
    assert.equal(validateCard(form).valid, true);
    form.emails = [{ type: 'work', value: 'not-an-address' }];
    const result = validateCard(form);
    assert.equal(result.valid, false);
    assert.match(result.errors['emails.0'], /valid email/);
    form.emails = [{ type: 'work', value: '' }];
    form.birthday = '2023-02-30';
    assert.match(validateCard(form).errors.birthday, /valid date/);
    form.birthday = '';
    form.givenName = 'x'.repeat(256);
    assert.match(validateCard(form).errors.givenName, /at most/);
  });

  it('checks emails and dates', () => {
    assert.equal(isValidEmail('a@b.co'), true);
    assert.equal(isValidEmail('a@b'), false);
    assert.equal(isValidEmail('a b@c.de'), false);
    assert.equal(isValidDate('2024-02-29'), true);
    assert.equal(isValidDate('2023-02-29'), false);
    assert.equal(isValidDate('24-02-29'), false);
  });

  it('only links http, https and ftp addresses and adds http to bare hosts', () => {
    assert.equal(safeHref('example.test/x'), 'http://example.test/x');
    assert.equal(safeHref('https://example.test'), 'https://example.test/');
    assert.equal(safeHref('javascript:alert(1)'), '');
    assert.equal(safeHref('data:text/html,x'), '');
    assert.equal(safeHref('   '), '');
  });

  it('labels types and address lines', () => {
    assert.equal(typeLabel('cell'), 'Mobile');
    assert.equal(typeLabel('pref'), 'Preferred');
    assert.equal(typeLabel('assistant'), 'Assistant');
    assert.equal(typeLabel(''), '');
    assert.deepEqual(addressLines({ street: '1 Main', postalcode: '123', locality: 'Town', country: 'US' }), ['1 Main', '123 Town', 'US']);
  });

  it('handles categories in the editor', () => {
    assert.deepEqual(addCategory(['A'], ' b '), ['A', 'b']);
    assert.deepEqual(addCategory(['A'], 'a'), ['A']);
    assert.deepEqual(addCategory(['A'], '  '), ['A']);
    const card = parseCard(payload);
    assert.deepEqual(categoryChoices(['Friend'], card), ['Friend', 'Client', 'Family']);
  });

  it('reads certificate rows defensively', () => {
    assert.deepEqual(certificateRows([['CN', 'Ann'], ['bad'], null]), [{ label: 'CN', value: 'Ann' }]);
    assert.deepEqual(certificateRows(undefined), []);
  });
});

describe('contact lists', () => {
  it('parses a list view response', () => {
    const list = parseList({
      id: 'l.vlf',
      pid: 'personal',
      c_cn: 'Team',
      description: 'Everyone',
      refs: [
        { reference: 'a.vcf', c_cn: 'Ann', email: 'ann@x.test' },
        { reference: 'b.vcf', c_cn: null, email: null },
      ],
    });
    assert.equal(list.name, 'Team');
    assert.equal(list.members.length, 2);
    assert.deepEqual(list.members[1], { id: 'b.vcf', name: '', email: '', sourceId: '' });
    assert.equal(parseList({ id: 'x' }).name, 'Unnamed list');
  });

  it('parses typed member addresses', () => {
    assert.deepEqual(memberFromText('bob@x.test'), { id: '', name: 'bob@x.test', email: 'bob@x.test', sourceId: '' });
    assert.deepEqual(memberFromText('"Bob Roe" <bob@x.test>'), { id: '', name: 'Bob Roe', email: 'bob@x.test', sourceId: '' });
    assert.equal(memberFromText('Bob'), null);
    assert.equal(memberFromText('<nobody>'), null);
  });

  it('adds members once and removes by index', () => {
    const ann = { id: 'a.vcf', name: 'Ann', email: 'ann@x.test', sourceId: '' };
    const typed = { id: '', name: 'ann@x.test', email: 'ANN@x.test', sourceId: '' };
    let members = addMember([], ann);
    members = addMember(members, typed);
    assert.equal(members.length, 1);
    members = addMember(members, { id: '', name: 'Bob', email: 'bob@x.test', sourceId: '' });
    assert.equal(members.length, 2);
    assert.deepEqual(removeMember(members, 0).map((member) => member.name), ['Bob']);
    assert.equal(dedupeMembers([ann, ann, typed]).length, 1);
    assert.deepEqual(memberFromSummary({ id: 'g1', name: 'Gus', email: 'g@x.test', sourceId: 'gal' }), { id: 'g1', name: 'Gus', email: 'g@x.test', sourceId: 'gal' });
  });

  it('builds the list payload with only what the server reads', () => {
    const form = emptyList('personal', [
      { id: 'a.vcf', name: 'Ann', email: 'ann@x.test', sourceId: '' },
      { id: '', name: 'Bob', email: 'bob@x.test', sourceId: '' },
      { id: 'g1', name: 'Gus', email: 'g@x.test', sourceId: 'gal' },
    ]);
    form.name = ' Team ';
    const body = buildListPayload(form);
    assert.equal(body.c_component, 'vlist');
    assert.equal(body.c_cn, 'Team');
    assert.deepEqual(body.refs[0], { id: 'a.vcf', c_cn: 'Ann', email: 'ann@x.test', c_mail: 'ann@x.test' });
    assert.equal('id' in body.refs[1], false);
    assert.equal(body.refs[2].sourceid, 'gal');
  });

  it('validates lists and collects recipients', () => {
    const form = emptyList('personal');
    assert.equal(validateList(form).valid, false);
    form.name = 'Team';
    assert.equal(validateList(form).valid, true);
    form.name = 'x'.repeat(256);
    assert.match(validateList(form).errors.name, /at most/);
    assert.deepEqual(
      listRecipients([
        { id: '', name: 'Ann', email: 'ann@x.test' },
        { id: '', name: 'Ann', email: 'ANN@x.test' },
        { id: '', name: 'No mail', email: '' },
      ]),
      ['Ann <ann@x.test>'],
    );
  });

  it('parses the members of a directory group', () => {
    const members = parseGroupMembers({ members: [{ c_uid: 'u1', c_cn: 'Una', emails: [{ value: 'una@x.test', type: 'work' }] }, { c_uid: 'u2', c_cn: 'Two', emails: [] }] });
    assert.deepEqual(members.map((member) => member.email), ['una@x.test', '']);
    assert.deepEqual(parseGroupMembers(null), []);
  });
});

describe('import and export files', () => {
  it('accepts the files SOGo accepts', () => {
    assert.equal(isImportableFile({ name: 'contacts.VCF', type: '' }), true);
    assert.equal(isImportableFile({ name: 'book.ldif', type: 'application/octet-stream' }), true);
    assert.equal(isImportableFile({ name: 'x.bin', type: 'text/plain' }), true);
    assert.equal(isImportableFile({ name: 'photo.png', type: 'image/png' }), false);
  });

  it('reads the import result and words it', () => {
    assert.equal(parseImportResult('{"imported": 3}'), 3);
    assert.equal(parseImportResult('<html>'), null);
    assert.equal(parseImportResult('{"imported": -1}'), null);
    assert.equal(importMessage(0), 'No card was imported.');
    assert.match(importMessage(1), /1 card was/);
    assert.match(importMessage(4), /4 cards were/);
  });

  it('builds export file names', () => {
    assert.equal(exportFileName('Personal Address Book'), 'Personal Address Book.ldif');
    assert.equal(exportFileName('A/B: "x"'), 'A B x.ldif');
    assert.equal(exportFileName('   '), 'contacts.ldif');
  });

  it('decodes the escaped raw source', () => {
    assert.equal(decodeRawSource('FN:Ann &amp; Bob &lt;x&gt; &quot;q&quot; &#39;s&#x27;'), 'FN:Ann & Bob <x> "q" \'s\'');
    assert.equal(decodeRawSource('&unknown; &amp;amp;'), '&unknown; &amp;');
  });

  it('detects the synchronize option in the properties template', () => {
    assert.equal(offersSynchronize('<md-checkbox ng-model="properties.addressbook.synchronize">'), true);
    assert.equal(offersSynchronize('<md-dialog></md-dialog>'), false);
  });
});

describe('editor form paths', () => {
  it('sets nested values and ignores unknown or unsafe paths', () => {
    const form = emptyCard('personal');
    form.emails = [{ type: 'work', value: '' }];
    setFieldValue(form, 'emails.0.value', 'a@b.co');
    setFieldValue(form, 'customFields.2', 'x');
    setFieldValue(form, 'givenName', 'Ann');
    setFieldValue(form, 'nothing.here', 'x');
    setFieldValue(form, '__proto__.polluted', 'x');
    setFieldValue(form, 'emails.5.value', 'x');
    assert.equal(form.emails[0].value, 'a@b.co');
    assert.equal(form.customFields['2'], 'x');
    assert.equal(form.givenName, 'Ann');
    assert.equal({}.polluted, undefined);
    assert.equal(form.emails.length, 1);
  });
});
