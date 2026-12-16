import type { IncomingMessage, ServerResponse } from 'node:http';
import { exposeState } from '../mock-inspect.ts';
import type { MockContext, MockHandler } from '../mock-sogo.ts';
import { DEMO_UID, DIRECTORY, asCssIdentifier, findDirectoryUser, subscriptions, unsubscribe } from './dav-users.ts';

/**
 * In-memory Contacts module. Request and response shapes follow SOGo 5.12.13:
 * UI/Contacts/UIxContactFoldersView.m (addressbooksList, allContactSearch), UIxContactsListActions.m (view, headers),
 * UIxContactView.m / UIxListView.m (view), UIxContactEditor.m / UIxListEditor.m (save), UIxContactActions.m
 * (raw, setCategory, certificate), UIxContactFolderActions.m (export, import), UIxContactFolderProperties.m,
 * UI/Common/UIxFolderActions.m (newguid, batchDelete, copy, move, subscribe), UIxParentFolderActions.m (createFolder),
 * UIxAclEditor.m and UIxContactsUserRightsEditor.m (sharing). Not compared with a live server.
 */

type Json = Record<string, unknown>;

interface Typed {
  type: string;
  value: string;
}

interface Address {
  type: string;
  postoffice: string;
  street: string;
  street2: string;
  locality: string;
  region: string;
  postalcode: string;
  country: string;
}

interface Ref {
  reference: string;
  fn: string;
  email: string;
}

interface Card {
  id: string;
  component: 'vcard' | 'vlist';
  fn: string;
  givenName: string;
  surname: string;
  nickname: string;
  org: string;
  orgs: string[];
  title: string;
  role: string;
  screenName: string;
  birthday: string;
  emails: Typed[];
  phones: Typed[];
  urls: Typed[];
  addresses: Address[];
  notes: string[];
  categories: string[];
  customFields: Record<string, string>;
  hasCertificate: boolean;
  hasPhoto: boolean;
  isGroup: boolean;
  description: string;
  refs: Ref[];
}

interface Rights {
  canViewObjects: boolean;
  canCreateObjects: boolean;
  canEditObjects: boolean;
  canEraseObjects: boolean;
}

interface Book {
  id: string;
  name: string;
  owner: string;
  /** 'gcs' books hold stored cards; 'source' is the read-only global address book. */
  type: 'gcs' | 'source';
  synchronize: boolean;
  acls: { objectCreator: boolean; objectEditor: boolean; objectEraser: boolean };
  cards: Card[];
  /** Rights this book's owner gave to other users (own books only). */
  shares: Map<string, Rights>;
  subscribers: Set<string>;
}

const SORT_KEYS = ['c_cn', 'c_sn', 'c_givenname', 'c_mail', 'c_screenname', 'c_o', 'c_telephonenumber'] as const;
type SortKey = (typeof SORT_KEYS)[number];
const GCS_SEARCH_FIELDS = ['name', 'c_mail', 'c_categories', 'c_o'];
const SOURCE_SEARCH_FIELDS = ['name', 'mail'];
const PARTIAL_HEADERS = 100;
const MIN_SEARCH_LENGTH = 2;
const GAL_ID = 'example.test';
const ANY_AUTHENTICATED = '<default>';
const ANONYMOUS = 'anonymous';
const CONTACT_CATEGORIES = ['Colleague', 'Family', 'Friend'];
const NO_RIGHTS: Rights = { canViewObjects: false, canCreateObjects: false, canEditObjects: false, canEraseObjects: false };

let guidCounter = 0;
function guid(): string {
  guidCounter += 1;
  return `${(0x1000 + guidCounter).toString(16).toUpperCase()}-${Date.now().toString(16).toUpperCase()}-${guidCounter}-5C2A91E0`;
}

function card(id: string, fn: string, extra: Partial<Card> = {}): Card {
  return {
    id,
    component: 'vcard',
    fn,
    givenName: '',
    surname: '',
    nickname: '',
    org: '',
    orgs: [],
    title: '',
    role: '',
    screenName: '',
    birthday: '',
    emails: [],
    phones: [],
    urls: [],
    addresses: [],
    notes: [],
    categories: [],
    customFields: {},
    hasCertificate: false,
    hasPhoto: false,
    isGroup: false,
    description: '',
    refs: [],
    ...extra,
  };
}

function person(id: string, given: string, surname: string, extra: Partial<Card>): Card {
  return card(id, `${given} ${surname}`, { givenName: given, surname, ...extra });
}

function ownBook(id: string, name: string, cards: Card[], synchronize = false): Book {
  return {
    id,
    name,
    owner: DEMO_UID,
    type: 'gcs',
    synchronize,
    acls: { objectCreator: true, objectEditor: true, objectEraser: true },
    cards,
    shares: new Map(),
    subscribers: new Set(),
  };
}

const personalCards: Card[] = [
  person('1A01-6F2A5B10-1-4D2E8A01.vcf', 'Olivia', 'Rhye', {
    org: 'Layers Studio',
    title: 'Brand Director',
    emails: [
      { type: 'work', value: 'olivia@layers.test' },
      { type: 'home', value: 'olivia.rhye@example.org' },
    ],
    phones: [
      { type: 'work', value: '+1 415 555 0142' },
      { type: 'cell', value: '+1 415 555 0177' },
    ],
    addresses: [
      { type: 'work', postoffice: '', street: '480 Market Street', street2: 'Suite 12', locality: 'San Francisco', region: 'CA', postalcode: '94104', country: 'United States' },
    ],
    birthday: '1988-04-17',
    urls: [{ type: 'work', value: 'https://layers.test' }],
    notes: ['Leads the brand direction project. Prefers email before noon.'],
    categories: ['Colleague'],
    hasPhoto: true,
  }),
  person('1A02-6F2A5B10-2-4D2E8A02.vcf', 'Noah', 'Williams', {
    org: 'Northwind Traders',
    title: 'Buyer',
    emails: [{ type: 'work', value: 'noah@northwind.test' }],
    phones: [{ type: 'cell', value: '+44 20 7946 0123' }],
    categories: ['Friend'],
    notes: ['Catch up this week.'],
  }),
  person('1A03-6F2A5B10-3-4D2E8A03.vcf', 'Maya', 'Chen', {
    org: 'Brightside Co',
    title: 'Product Designer',
    role: 'Homepage redesign',
    emails: [{ type: 'pref', value: 'maya@brightside.test' }],
    screenName: 'mayachen',
    categories: ['Colleague'],
  }),
  person('1A04-6F2A5B10-4-4D2E8A04.vcf', 'Liam', 'Carter', {
    nickname: 'Lee',
    emails: [{ type: 'home', value: 'liam.carter@example.org' }],
    phones: [{ type: 'home', value: '+1 212 555 0108' }],
    addresses: [{ type: 'home', postoffice: '', street: '14 Elm Road', street2: '', locality: 'Brooklyn', region: 'NY', postalcode: '11201', country: 'United States' }],
    categories: ['Family'],
    birthday: '1991-11-30',
  }),
  person('1A05-6F2A5B10-5-4D2E8A05.vcf', 'Sofia', 'Rossi', {
    org: 'Studio Rossi',
    orgs: ['Interiors', 'Retail'],
    title: 'Founder',
    emails: [{ type: 'work', value: 'sofia@studiorossi.test' }],
    phones: [{ type: 'fax', value: '+39 06 5550 0199' }],
    urls: [
      { type: 'work', value: 'https://studiorossi.test' },
      { type: 'home', value: 'sofia-rossi.example.org' },
    ],
    customFields: { '1': 'Client number 4821', '3': 'Vegetarian' },
    categories: ['Friend', 'Colleague'],
  }),
  person('1A06-6F2A5B10-6-4D2E8A06.vcf', 'Ethan', 'Brooks', {
    org: 'Brooks & Daughters',
    emails: [{ type: 'work', value: 'ethan@brooksdaughters.test' }],
  }),
  person('1A07-6F2A5B10-7-4D2E8A07.vcf', 'Ava', 'Nguyen', {
    org: 'Lumen Health',
    title: 'Doctor',
    emails: [{ type: 'work', value: 'ava.nguyen@lumen.test' }],
    hasCertificate: true,
    categories: ['Colleague'],
  }),
  card('1A08-6F2A5B10-8-4D2E8A08.vcf', 'Jonas Weber', {
    givenName: 'Jonas',
    surname: 'Weber',
    emails: [
      { type: 'work', value: 'jonas@weber-bau.test' },
      { type: 'pref', value: 'jonas.weber@example.org' },
    ],
    phones: [{ type: 'pager', value: '+49 30 5550 0166' }],
  }),
  card('1A09-6F2A5B10-9-4D2E8A09.vlf', 'Design team', {
    component: 'vlist',
    description: 'Everyone on the brand direction project.',
    refs: [
      { reference: '1A01-6F2A5B10-1-4D2E8A01.vcf', fn: 'Olivia Rhye', email: 'olivia@layers.test' },
      { reference: '1A03-6F2A5B10-3-4D2E8A03.vcf', fn: 'Maya Chen', email: 'maya@brightside.test' },
    ],
  }),
];

const workCards: Card[] = [
  person('2B01-6F2A5B11-1-4D2E8B01.vcf', 'Priya', 'Nair', { org: 'Quill Analytics', title: 'Data Lead', emails: [{ type: 'work', value: 'priya.nair@quill.test' }], categories: ['Colleague'] }),
  person('2B02-6F2A5B11-2-4D2E8B02.vcf', 'Tom', 'Becker', { org: 'Quill Analytics', emails: [{ type: 'work', value: 'tom.becker@quill.test' }] }),
  person('2B03-6F2A5B11-3-4D2E8B03.vcf', 'Leila', 'Haddad', { org: 'Cedar Logistics', title: 'Operations', emails: [{ type: 'work', value: 'leila@cedar.test' }], phones: [{ type: 'work', value: '+971 4 555 0123' }] }),
];

const aliceCards: Card[] = [
  person('3C01-6F2A5B12-1-4D2E8C01.vcf', 'Hanna', 'Berg', { org: 'Alice Martin Consulting', emails: [{ type: 'work', value: 'hanna@alice-consulting.test' }] }),
  person('3C02-6F2A5B12-2-4D2E8C02.vcf', 'Diego', 'Lopez', { emails: [{ type: 'home', value: 'diego.lopez@example.org' }], categories: ['Friend'] }),
];

const galCards: Card[] = [
  ...DIRECTORY.filter((user) => !user.isGroup).map((user) =>
    card(user.uid, user.cn, { givenName: user.cn.split(' ')[0] ?? '', surname: user.cn.split(' ').slice(1).join(' '), emails: [{ type: 'pref', value: user.c_email }], org: 'Example Test' }),
  ),
  card('team@example.test', 'All staff', { component: 'vlist', isGroup: true, emails: [{ type: 'pref', value: 'team@example.test' }], description: 'Everyone at example.test' }),
];

const personal = ownBook('personal', 'Personal Address Book', personalCards, true);
const work = ownBook('work', 'Work contacts', workCards);
work.shares.set('alice@example.test', { canViewObjects: true, canCreateObjects: false, canEditObjects: false, canEraseObjects: false });
work.subscribers.add('alice@example.test');
const ownBooks: Book[] = [personal, work];

/** Subscribed books, kept between requests so edits to shared cards persist. Alice's personal book starts with some cards. */
const subscribedBooks = new Map<string, Book>();
const ALICE_PERSONAL_ID = `${asCssIdentifier('alice@example.test')}_personal`;

const gal: Book = {
  id: GAL_ID,
  name: 'GAL example.test',
  owner: 'nobody',
  type: 'source',
  synchronize: false,
  acls: { objectCreator: false, objectEditor: false, objectEraser: false },
  cards: galCards,
  shares: new Map(),
  subscribers: new Set(),
};

let bookCounter = 0;

/** Own books, subscriptions of the demo user, then the global address book. */
function allBooks(): Book[] {
  const subscribed: Book[] = subscriptions.contact.map((folder) => {
    let book = subscribedBooks.get(folder.id);
    if (!book) {
      book = {
        id: folder.id,
        name: folder.displayName,
        owner: folder.owner,
        type: 'gcs',
        synchronize: false,
        acls: { objectCreator: false, objectEditor: false, objectEraser: false },
        cards: folder.id === ALICE_PERSONAL_ID ? aliceCards : [],
        shares: new Map(),
        subscribers: new Set(),
      };
      subscribedBooks.set(folder.id, book);
    }
    book.name = folder.displayName;
    return book;
  });
  return [...ownBooks, ...subscribed, gal];
}

exposeState('contacts', () => ({ books: allBooks() }));

function findBook(id: string): Book | undefined {
  return allBooks().find((book) => book.id === id);
}

function findCard(book: Book, id: string): Card | undefined {
  return book.cards.find((entry) => entry.id === id);
}

/* ---------- small helpers for untyped JSON ---------- */

function asRecord(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? (value as unknown[]) : [];
}

function asStrings(value: unknown): string[] {
  return asArray(value).filter((entry): entry is string => typeof entry === 'string');
}

async function readJson(ctx: MockContext): Promise<Json> {
  const text = await ctx.readBody();
  if (text === '') return {};
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return {};
  }
}

function sendText(res: ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8', headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': type, ...headers });
  res.end(body);
}

/* ---------- records in the shapes SOGo builds ---------- */

function preferredPhone(entry: Card): string {
  return entry.phones[0]?.value ?? '';
}

/** SOGoContactGCSFolder.m fixupContactRecord output for a card of one of the user's own books. */
function gcsRecord(entry: Card, book: Book): Json {
  const mails = entry.emails.map((email) => email.value);
  return {
    c_name: entry.id,
    id: entry.id,
    c_cn: entry.fn,
    c_givenname: entry.givenName,
    c_sn: entry.surname,
    c_screenname: entry.screenName,
    c_o: entry.org,
    c_mail: mails.join(','),
    c_telephonenumber: preferredPhone(entry),
    c_categories: entry.categories.length > 0 ? entry.categories.join(',') : null,
    categories: entry.categories.length > 0 ? entry.categories.join(',') : undefined,
    c_component: entry.component,
    c_hascertificate: entry.hasCertificate ? 1 : 0,
    containerName: book.name,
    emails: mails.map((value, index) => ({ type: index === 0 ? 'pref' : 'home', value })),
    phones: preferredPhone(entry) ? [{ type: 'pref', value: preferredPhone(entry) }] : [],
  };
}

/** SOGoContactSourceFolder.m _flattenedRecord output for an entry of the global address book. */
function sourceRecord(entry: Card, book: Book): Json {
  const mails = entry.emails.map((email) => email.value);
  return {
    c_uid: entry.id,
    sourceID: book.id,
    containerName: book.name,
    c_name: entry.id,
    id: entry.id,
    fn: entry.fn,
    c_cn: entry.fn,
    c_sn: entry.surname,
    c_givenname: entry.givenName,
    emails: mails.map((value) => ({ type: 'pref', value })),
    c_mail: mails[0] ?? '',
    c_screenname: '',
    c_o: entry.org,
    org: entry.org,
    c_telephonenumber: '',
    c_component: entry.component,
    isGroup: entry.isGroup ? 1 : 0,
    hasPhoto: 0,
    contactInfo: entry.description,
  };
}

function recordOf(entry: Card, book: Book): Json {
  return book.type === 'source' ? sourceRecord(entry, book) : gcsRecord(entry, book);
}

function matchesFilter(entry: Card, value: string, fields: string[]): boolean {
  if (value === '' || value === '.') return true;
  const needle = value.toLowerCase();
  const wanted = fields.length > 0 ? fields : [...GCS_SEARCH_FIELDS, ...SOURCE_SEARCH_FIELDS];
  const haystacks: string[] = [];
  for (const field of wanted) {
    if (field === 'name') haystacks.push(entry.fn, entry.givenName, entry.surname);
    else if (field === 'c_mail' || field === 'mail') haystacks.push(...entry.emails.map((email) => email.value));
    else if (field === 'c_categories') haystacks.push(...entry.categories);
    else if (field === 'c_o') haystacks.push(entry.org);
    else if (field === 'telephonenumber') haystacks.push(...entry.phones.map((phone) => phone.value));
  }
  return haystacks.some((text) => text.toLowerCase().includes(needle));
}

function isSortKey(value: string): value is SortKey {
  return (SORT_KEYS as readonly string[]).includes(value);
}

/** The compact form of UIxContactsListActions.m: first row field names, then one row per record. */
function compactHeaders(records: Json[]): unknown[] {
  const first = records[0];
  if (!first) return [];
  const keys = Object.keys(first);
  return [keys, ...records.map((record) => keys.map((key) => record[key] ?? null))];
}

interface ViewQuery {
  value: string;
  fields: string[];
  sort: SortKey;
  ascending: boolean;
  partial: boolean;
  excludeLists: boolean;
}

function parseViewQuery(body: Json): ViewQuery {
  const sort = asString(body['sort']);
  return {
    value: asString(body['value']),
    fields: asStrings(body['search']),
    sort: isSortKey(sort) ? sort : 'c_cn',
    ascending: body['asc'] === undefined || Boolean(Number(body['asc'])),
    partial: Boolean(Number(body['partial'] ?? 0)),
    excludeLists: Boolean(Number(body['excludeLists'] ?? 0)),
  };
}

function viewMatches(book: Book, query: ViewQuery): { entry: Card; record: Json }[] {
  const matches = book.cards
    .filter((entry) => !(query.excludeLists && entry.component === 'vlist'))
    .filter((entry) => matchesFilter(entry, query.value, query.fields))
    .map((entry) => ({ entry, record: recordOf(entry, book) }));
  const key = (record: Json): string => asString(record[query.sort]).toLowerCase();
  matches.sort((a, b) => key(a.record).localeCompare(key(b.record)));
  if (!query.ascending) matches.reverse();
  return matches;
}

/* ---------- card data (UIxContactView.m dataAction, UIxListView.m dataAction) ---------- */

function allCategoriesFor(entry: Card): string[] {
  return [...new Set([...CONTACT_CATEGORIES, ...entry.categories])];
}

function viewData(entry: Card, bookId: string): Json {
  if (entry.component === 'vlist') {
    return {
      pid: bookId,
      id: entry.id,
      c_component: 'vlist',
      c_cn: entry.fn,
      nickname: entry.nickname,
      description: entry.description,
      refs: entry.refs.map((ref) => ({ reference: ref.reference, c_cn: ref.fn, email: ref.email })),
    };
  }
  const data: Json = { pid: bookId, id: entry.id, c_component: 'vcard' };
  if (entry.fn) data['c_cn'] = entry.fn;
  if (entry.surname) data['c_sn'] = entry.surname;
  if (entry.givenName) data['c_givenname'] = entry.givenName;
  if (entry.screenName) data['c_screenname'] = entry.screenName;
  if (entry.nickname) data['nickname'] = entry.nickname;
  if (entry.title) data['title'] = entry.title;
  if (entry.role) data['role'] = entry.role;
  if (entry.org) data['org'] = entry.org;
  if (entry.orgs.length > 0) data['orgs'] = entry.orgs;
  if (entry.hasCertificate) data['hasCertificate'] = true;
  if (entry.birthday) data['birthday'] = entry.birthday;
  if (entry.emails.length > 0) data['emails'] = entry.emails;
  if (entry.phones.length > 0) data['phones'] = entry.phones;
  if (entry.categories.length > 0) data['categories'] = entry.categories.map((value) => ({ value }));
  if (entry.addresses.length > 0) data['addresses'] = entry.addresses;
  if (entry.urls.length > 0) data['urls'] = entry.urls;
  if (entry.notes.length > 0) data['notes'] = entry.notes;
  data['allCategories'] = allCategoriesFor(entry);
  if (entry.hasPhoto) data['photoURL'] = `/SOGo/so/${DEMO_UID}/Contacts/${bookId}/${entry.id}/photo`;
  const custom = Object.fromEntries(Object.entries(entry.customFields).filter(([, value]) => value !== ''));
  if (Object.keys(custom).length > 0) data['customFields'] = custom;
  return data;
}

function rawVcard(entry: Card): string {
  if (entry.component === 'vlist') {
    return ['BEGIN:VLIST', 'VERSION:1.0', `UID:${entry.id}`, `FN:${entry.fn}`, ...entry.refs.map((ref) => `CARD;EMAIL=${ref.email};FN=${ref.fn}:${ref.reference}`), 'END:VLIST', ''].join('\r\n');
  }
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', 'PRODID:-//Inverse inc./SOGo 5.12.13//EN', `UID:${entry.id}`, `FN:${entry.fn}`, `N:${entry.surname};${entry.givenName};;;`];
  if (entry.nickname) lines.push(`NICKNAME:${entry.nickname}`);
  for (const email of entry.emails) lines.push(`EMAIL;TYPE=${email.type}:${email.value}`);
  for (const phone of entry.phones) lines.push(`TEL;TYPE=${phone.type}:${phone.value}`);
  if (entry.org) lines.push(`ORG:${[entry.org, ...entry.orgs].join(';')}`);
  if (entry.title) lines.push(`TITLE:${entry.title}`);
  if (entry.birthday) lines.push(`BDAY:${entry.birthday.replaceAll('-', '')}`);
  if (entry.categories.length > 0) lines.push(`CATEGORIES:${entry.categories.join(',')}`);
  for (const note of entry.notes) lines.push(`NOTE:${note}`);
  lines.push('END:VCARD', '');
  return lines.join('\r\n');
}

function ldifRecord(entry: Card): string {
  const lines = [`dn: cn=${entry.fn},mail=${entry.emails[0]?.value ?? ''}`, 'objectclass: top', 'objectclass: person', 'objectclass: inetOrgPerson', `cn: ${entry.fn}`];
  if (entry.surname) lines.push(`sn: ${entry.surname}`);
  if (entry.givenName) lines.push(`givenname: ${entry.givenName}`);
  for (const email of entry.emails.slice(0, 1)) lines.push(`mail: ${email.value}`);
  if (entry.org) lines.push(`o: ${entry.org}`);
  const phone = preferredPhone(entry);
  if (phone) lines.push(`telephonenumber: ${phone}`);
  return `${lines.join('\n')}\n\n`;
}

/* ---------- saving (UIxContactEditor.m setAttributes, UIxListEditor.m setReferences) ---------- */

function typedList(value: unknown): Typed[] {
  return asArray(value)
    .map(asRecord)
    .map((entry) => ({ type: asString(entry['type']), value: asString(entry['value']) }))
    .filter((entry) => entry.value !== '');
}

function applyCardAttributes(target: Card, body: Json): void {
  target.component = 'vcard';
  target.surname = asString(body['c_sn']);
  target.givenName = asString(body['c_givenname']);
  target.fn = asString(body['c_cn']);
  target.nickname = asString(body['nickname']);
  target.title = asString(body['title']);
  target.role = asString(body['role']);
  if (body['c_screenname'] !== undefined) target.screenName = asString(body['c_screenname']);
  target.birthday = asString(body['birthday']);
  target.addresses = asArray(body['addresses']).map(asRecord).map((entry) => ({
    type: asString(entry['type']),
    postoffice: asString(entry['postoffice']),
    street: asString(entry['street']),
    street2: asString(entry['street2']),
    locality: asString(entry['locality']),
    region: asString(entry['region']),
    postalcode: asString(entry['postalcode']),
    country: asString(entry['country']),
  }));
  target.org = asString(body['org']);
  target.orgs = asStrings(body['orgs']).filter((unit) => unit !== '');
  target.phones = typedList(body['phones']);
  target.emails = typedList(body['emails']);
  target.urls = typedList(body['urls']);
  target.notes = asStrings(body['notes']).filter((note) => note !== '');
  target.categories = asArray(body['categories']).map((entry) => asString(asRecord(entry)['value'])).filter((name) => name !== '');
  const custom = asRecord(body['customFields']);
  for (const key of ['1', '2', '3', '4']) {
    if (custom[key] !== undefined) target.customFields[key] = asString(custom[key]);
  }
  if (!body['hasCertificate']) target.hasCertificate = false;
  if (target.fn === '') target.fn = [target.givenName, target.surname].filter(Boolean).join(' ') || target.org || (target.emails[0]?.value ?? '');
}

function applyListAttributes(target: Card, body: Json, book: Book): void {
  target.component = 'vlist';
  target.fn = asString(body['c_cn']);
  target.nickname = asString(body['nickname']);
  target.description = asString(body['description']);
  const refs = asArray(body['refs']).map(asRecord);
  const kept: Ref[] = [];
  for (const ref of refs) {
    const id = asString(ref['id']);
    const existing = id ? findCard(book, id) : undefined;
    if (existing) {
      kept.push({ reference: existing.id, fn: existing.fn, email: existing.emails[0]?.value ?? '' });
      continue;
    }
    const sourceId = asString(ref['sourceid']);
    if (id && sourceId === GAL_ID) {
      kept.push({ reference: id, fn: asString(ref['c_cn']), email: asString(ref['c_mail']) });
      continue;
    }
    // UIxListEditor.m: an unknown reference creates a card in this book from email and c_cn.
    const email = asString(ref['email']);
    const created = card(`${guid()}.vcf`, asString(ref['c_cn']) || email, { emails: [{ type: 'work', value: email }] });
    book.cards.push(created);
    kept.push({ reference: created.id, fn: created.fn, email });
  }
  target.refs = kept;
}

/** UIxContactEditor.m saveAction duplicate check: same names, full name and preferred email in this book. */
function findSimilar(book: Book, candidate: Card): Card | undefined {
  const email = candidate.emails[0]?.value.toLowerCase() ?? '';
  return book.cards.find(
    (entry) =>
      entry.id !== candidate.id &&
      entry.component === 'vcard' &&
      entry.fn.toLowerCase() === candidate.fn.toLowerCase() &&
      entry.givenName.toLowerCase() === candidate.givenName.toLowerCase() &&
      entry.surname.toLowerCase() === candidate.surname.toLowerCase() &&
      (entry.emails[0]?.value.toLowerCase() ?? '') === email,
  );
}

/* ---------- address book lists ---------- */

function bookEntry(book: Book): Json {
  const entry: Json = {
    id: book.id,
    name: book.name,
    synchronize: book.type === 'gcs' && !book.owner.includes('@') ? Number(book.synchronize) : 0,
    owner: book.owner,
    isEditable: book.type === 'gcs' ? 1 : 0,
    isRemote: book.type === 'source' ? 1 : 0,
    listRequiresDot: 0,
    acls: {
      objectCreator: Number(book.acls.objectCreator),
      objectEditor: Number(book.acls.objectEditor),
      objectEraser: Number(book.acls.objectEraser),
    },
    searchFields: book.type === 'gcs' ? GCS_SEARCH_FIELDS : SOURCE_SEARCH_FIELDS,
  };
  if (book.type === 'gcs') {
    entry['urls'] = {
      cardDavURL: `https://mail.example.test/SOGo/dav/${book.owner}/Contacts/${book.id}/`,
      publicCardDavURL: `https://mail.example.test/SOGo/dav/public/${book.owner}/Contacts/${book.id}/`,
    };
  }
  return entry;
}

/* ---------- allContactSearch (UIxContactFoldersView.m) ---------- */

function allContactSearch(search: string, excludeLists: boolean, excludeGroups: boolean): Json[] {
  const unique = new Map<string, Json>();
  const books = allBooks();
  const ordered = [...books.filter((book) => book.type === 'source'), ...books.filter((book) => book.type !== 'source')];
  for (const book of ordered) {
    for (const entry of book.cards) {
      if (!matchesFilter(entry, search, [])) continue;
      const record: Json = { ...recordOf(entry, book), containerName: book.name };
      if (!excludeLists && entry.component === 'vlist') {
        record['container'] = book.id;
        unique.set(entry.id, record);
        continue;
      }
      const mail = entry.emails[0]?.value ?? '';
      if (mail === '' || unique.has(mail) || (excludeGroups && entry.isGroup)) continue;
      unique.set(mail, record);
    }
  }
  return [...unique.values()].sort((a, b) => asString(a['c_cn']).localeCompare(asString(b['c_cn'])));
}

/* ---------- import (UIxContactFolderActions.m importAction) ---------- */

/** Value of the first line that starts with `name` followed by ':' (or ';' for vCard parameters). */
function lineValue(block: string, name: string): string {
  const wanted = name.toLowerCase();
  for (const line of block.split(/\r?\n/)) {
    const lower = line.toLowerCase();
    if (lower.startsWith(`${wanted}:`) || lower.startsWith(`${wanted};`)) return line.slice(line.indexOf(':') + 1).trim();
  }
  return '';
}

function importedCards(text: string): Card[] {
  const found: Card[] = [];
  if (text.trimStart().startsWith('dn:')) {
    for (const block of text.split(/\n\s*\n/)) {
      const fn = lineValue(block, 'cn');
      if (fn === '') continue;
      const mail = lineValue(block, 'mail');
      found.push(card(`${guid()}.vcf`, fn, { givenName: lineValue(block, 'givenname'), surname: lineValue(block, 'sn'), org: lineValue(block, 'o'), emails: mail ? [{ type: 'work', value: mail }] : [] }));
    }
    return found;
  }
  for (const block of text.split(/BEGIN:VCARD/i).slice(1)) {
    const fn = lineValue(block, 'FN');
    if (fn === '') continue;
    const mail = lineValue(block, 'EMAIL');
    found.push(card(`${guid()}.vcf`, fn, { org: lineValue(block, 'ORG').split(';')[0] ?? '', emails: mail ? [{ type: 'work', value: mail }] : [] }));
  }
  return found;
}

async function readUpload(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks).toString('utf8');
  const start = body.indexOf('\r\n\r\n');
  const end = body.lastIndexOf('\r\n--');
  return start >= 0 && end > start ? body.slice(start + 4, end) : '';
}

/* ---------- sharing (UIxAclEditor.m, UIxContactsUserRightsEditor.m) ---------- */

function aclUsers(book: Book): Json {
  const users: Record<string, Json> = {};
  for (const uid of book.shares.keys()) {
    const info = findDirectoryUser(uid);
    users[uid] = {
      uid,
      userClass: 'normal-user',
      isSubscribed: Number(book.subscribers.has(uid)),
      ...(info ? { cn: info.cn, c_email: info.c_email } : { inactive: true }),
    };
  }
  users[ANY_AUTHENTICATED] = { uid: ANY_AUTHENTICATED, cn: 'Any Authenticated User', userClass: 'public-user' };
  users[ANONYMOUS] = { uid: ANONYMOUS, cn: 'Public Access', userClass: 'public-user' };
  return users;
}

function rightsFromBody(value: unknown): Rights {
  const body = asRecord(value);
  return {
    canViewObjects: Boolean(body['canViewObjects']),
    canCreateObjects: Boolean(body['canCreateObjects']),
    canEditObjects: Boolean(body['canEditObjects']),
    canEraseObjects: Boolean(body['canEraseObjects']),
  };
}

/** Handles Contacts/<own book>/acls, addUserInAcls, removeUserFromAcls, userRights, saveUserRights and subscribeUsers. */
async function handleAcl(book: Book, action: string, ctx: MockContext, url: URL, res: ServerResponse): Promise<boolean> {
  const uid = url.searchParams.get('uid') ?? '';
  switch (action) {
    case 'acls':
      ctx.json(200, { users: aclUsers(book) });
      return true;
    case 'addUserInAcls':
      if (!findDirectoryUser(uid)) {
        ctx.json(403, { message: 'No such user.' });
      } else {
        if (!book.shares.has(uid)) book.shares.set(uid, { ...NO_RIGHTS });
        ctx.empty(204);
      }
      return true;
    case 'removeUserFromAcls':
      book.shares.delete(uid);
      book.subscribers.delete(uid);
      ctx.empty(204);
      return true;
    case 'userRights':
      ctx.json(200, book.shares.get(uid) ?? NO_RIGHTS);
      return true;
    case 'saveUserRights': {
      for (const entry of asArray(JSON.parse((await ctx.readBody()) || '[]'))) {
        const record = asRecord(entry);
        const target = asString(record['uid']);
        if (target !== '') book.shares.set(target, rightsFromBody(record['rights']));
      }
      sendText(res, 200, '');
      return true;
    }
    case 'subscribeUsers':
      for (const target of (url.searchParams.get('uids') ?? '').split(',').filter(Boolean)) book.subscribers.add(target);
      ctx.empty(204);
      return true;
    default:
      return false;
  }
}

/* ---------- routes ---------- */

const PHOTO_COLORS = ['#7c6adc', '#2c8d8a', '#c46eb5'];

function photoSvg(entry: Card): string {
  const initials = entry.fn
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0] ?? '')
    .join('')
    .toUpperCase();
  const color = PHOTO_COLORS[entry.fn.length % PHOTO_COLORS.length] ?? '#7c6adc';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160"><rect width="160" height="160" fill="${color}"/><text x="80" y="98" font-family="sans-serif" font-size="56" fill="#fff" text-anchor="middle">${initials}</text></svg>`;
}

async function handleBookAction(book: Book, action: string, ctx: MockContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const method = req.method ?? 'GET';
  switch (action) {
    case 'view': {
      if (method !== 'POST') return false;
      const query = parseViewQuery(await readJson(ctx));
      const matches = viewMatches(book, query);
      const data: Json = { id: book.id, cardDavURL: `https://mail.example.test/SOGo/dav/${book.owner}/Contacts/${book.id}/`, publicCardDavURL: '' };
      if (query.partial && book.type === 'gcs') {
        data['ids'] = matches.map((match) => match.entry.id);
        const first = matches.slice(0, PARTIAL_HEADERS).map((match) => match.record);
        // The database returns these in no particular order; clients place them by the sorted ids.
        data['headers'] = compactHeaders(first.reverse());
      } else {
        data['headers'] = compactHeaders(matches.map((match) => match.record));
      }
      ctx.json(200, data);
      return true;
    }
    case 'headers': {
      const ids = asStrings((await readJson(ctx))['ids']);
      if (ids.length === 0) {
        ctx.json(404, { message: 'No ID specified' });
        return true;
      }
      const records = book.cards.filter((entry) => ids.includes(entry.id)).map((entry) => recordOf(entry, book));
      ctx.json(200, compactHeaders(records));
      return true;
    }
    case 'newguid':
      ctx.json(200, { id: `${guid()}.vcf`, pid: book.id });
      return true;
    case 'save': {
      const body = await readJson(ctx);
      const name = asString(body['name']).trim();
      if (name === '') {
        ctx.json(500, { message: 'Missing name parameter' });
        return true;
      }
      if (ownBooks.some((entry) => entry !== book && entry.name.toLowerCase() === name.toLowerCase())) {
        ctx.json(409, { message: 'That name already exists' });
        return true;
      }
      book.name = name;
      if (typeof body['synchronize'] === 'number' && book.id !== 'personal') book.synchronize = body['synchronize'] === 1;
      ctx.empty(204);
      return true;
    }
    case 'properties':
      sendText(res, 200, '<md-dialog><md-checkbox ng-model="properties.addressbook.synchronize" ng-disabled="properties.addressbook.id == \'personal\'">Synchronize</md-checkbox></md-dialog>', 'text/html; charset=utf-8');
      return true;
    case 'delete': {
      const index = ownBooks.indexOf(book);
      if (index < 1) {
        ctx.json(403, { message: 'The personal address book cannot be deleted.' });
        return true;
      }
      ownBooks.splice(index, 1);
      ctx.empty(204);
      return true;
    }
    case 'unsubscribe': {
      if (!unsubscribe('contact', book.id)) {
        ctx.empty(404);
        return true;
      }
      ctx.empty(204);
      return true;
    }
    case 'batchDelete': {
      const ids = asStrings((await readJson(ctx))['uids']);
      if (ids.length === 0) {
        ctx.json(400, { message: 'At least 1 id required.' });
        return true;
      }
      book.cards = book.cards.filter((entry) => !ids.includes(entry.id));
      ctx.empty(204);
      return true;
    }
    case 'copy':
    case 'move': {
      const body = await readJson(ctx);
      const ids = asStrings(body['uids']);
      const target = findBook(asString(body['folder']));
      if (!target || target.type !== 'gcs' || ids.length === 0) {
        ctx.json(target ? 400 : 403, { message: target ? 'Invalid Contact' : 'Unknown Destination Folder' });
        return true;
      }
      if (target !== book && !isWritable(target)) {
        ctx.json(403, { message: 'Access denied' });
        return true;
      }
      for (const id of ids) {
        const source = findCard(book, id);
        if (!source || source.component === 'vlist') continue;
        target.cards.push({ ...structuredClone(source), id: `${guid()}.vcf` });
      }
      if (action === 'move') {
        book.cards = book.cards.filter((entry) => !ids.includes(entry.id));
      }
      ctx.empty(204);
      return true;
    }
    case 'export': {
      const ids = method === 'POST' ? asStrings((await readJson(ctx))['uids']) : null;
      const entries = ids ? book.cards.filter((entry) => ids.includes(entry.id)) : book.cards;
      sendText(res, 200, entries.map(ldifRecord).join(''), 'application/directory; charset=utf-8', {
        'Content-Disposition': `attachment; filename="${book.name}.ldif"`,
      });
      return true;
    }
    case 'import': {
      if (method !== 'POST' || book.type !== 'gcs') return false;
      const added = importedCards(await readUpload(req));
      book.cards.push(...added);
      sendText(res, 200, JSON.stringify({ imported: added.length }), 'text/html; charset=utf-8');
      return true;
    }
    default:
      return handleAcl(book, action, ctx, url, res);
  }
}

function isWritable(book: Book): boolean {
  return book.type === 'gcs' && (book.owner === DEMO_UID || book.acls.objectCreator);
}

async function handleCardAction(book: Book, cardId: string, action: string, ctx: MockContext, res: ServerResponse, url: URL): Promise<boolean> {
  const entry = findCard(book, cardId);
  const isSave = action === 'saveAsContact' || action === 'saveAsList';
  if (!entry && !isSave) {
    ctx.empty(404);
    return true;
  }
  switch (action) {
    case 'view':
      ctx.json(200, viewData(entry ?? card(cardId, ''), book.id));
      return true;
    case 'saveAsContact':
    case 'saveAsList': {
      if (!isWritable(book)) {
        ctx.json(403, { message: 'Access denied' });
        return true;
      }
      const body = await readJson(ctx);
      const target = entry ?? card(cardId, '');
      if (action === 'saveAsList') applyListAttributes(target, body, book);
      else applyCardAttributes(target, body);
      if (action === 'saveAsContact' && !body['ignoreDuplicate']) {
        const similar = findSimilar(book, target);
        if (similar) {
          ctx.json(409, gcsRecord(similar, book));
          return true;
        }
      }
      if (!entry) book.cards.push(target);
      ctx.json(200, { pid: book.id, id: target.id });
      return true;
    }
    case 'raw':
      sendText(res, 200, rawVcard(entry ?? card(cardId, '')).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;'));
      return true;
    case 'setCategory':
    case 'unsetCategory': {
      const category = url.searchParams.get('category') ?? '';
      if (category === '' || !entry) {
        sendText(res, 403, "Missing 'category' parameter");
        return true;
      }
      entry.categories = action === 'setCategory' ? [...new Set([...entry.categories, category])] : entry.categories.filter((name) => name !== category);
      ctx.empty(204);
      return true;
    }
    case 'certificate':
      if (!entry?.hasCertificate) {
        ctx.json(404, { message: 'No certificate associated to card.' });
        return true;
      }
      ctx.json(200, {
        emails: entry.emails.map((email) => email.value.toLowerCase()),
        subject: [
          ['Common Name', entry.fn],
          ['Organization', entry.org],
        ],
        issuer: [
          ['Common Name', 'Example Test Certificate Authority'],
          ['Country', 'US'],
        ],
      });
      return true;
    case 'removeCertificate':
      if (entry) entry.hasCertificate = false;
      ctx.empty(204);
      return true;
    case 'members': {
      if (!entry?.isGroup) {
        sendText(res, 405, 'Contact is not a group');
        return true;
      }
      const members = DIRECTORY.filter((user) => !user.isGroup).map((user) => ({ c_uid: user.uid, c_cn: user.cn, emails: [{ value: user.c_email, type: 'work' }] }));
      ctx.json(200, { members });
      return true;
    }
    case 'photo':
      if (!entry?.hasPhoto) {
        ctx.empty(404);
        return true;
      }
      sendText(res, 200, photoSvg(entry), 'image/svg+xml');
      return true;
    default:
      return false;
  }
}

export const handle: MockHandler = async (req, res, ctx, url) => {
  const [module, first, second, third] = ctx.segments;
  if (module !== 'Contacts' || ctx.owner !== ctx.uid) return false;
  const method = req.method ?? 'GET';

  if (ctx.segments.length === 2 && first === 'addressbooksList' && method === 'GET') {
    ctx.json(200, { addressbooks: allBooks().map(bookEntry) });
    return true;
  }

  if (ctx.segments.length === 2 && first === 'createFolder' && method === 'POST') {
    const name = asString((await readJson(ctx))['name']).trim();
    if (name === '') {
      ctx.json(400, { message: 'The name is missing' });
    } else if (ownBooks.some((book) => book.name.toLowerCase() === name.toLowerCase())) {
      ctx.json(409, { message: 'That name already exists' });
    } else {
      bookCounter += 1;
      const created = ownBook(`book${bookCounter}`, name, []);
      ownBooks.push(created);
      ctx.json(201, { id: created.id });
    }
    return true;
  }

  // UIxContactFoldersView.m allContactSearchAction
  if (ctx.segments.length === 2 && first === 'allContactSearch' && method === 'GET') {
    const search = url.searchParams.get('search') ?? '';
    if (search.length < MIN_SEARCH_LENGTH) {
      ctx.json(400, { message: `'search' parameter must be at least ${MIN_SEARCH_LENGTH} characters` });
      return true;
    }
    const contacts = allContactSearch(search, url.searchParams.get('excludeLists') === '1', url.searchParams.get('excludeGroups') === '1');
    ctx.json(200, { searchText: search, contacts });
    return true;
  }

  const book = first ? findBook(first) : undefined;
  if (!book || !second) return false;
  if (ctx.segments.length === 3) return handleBookAction(book, second, ctx, req, res, url);
  if (ctx.segments.length === 4 && third) return handleCardAction(book, second, third, ctx, res, url);
  return false;
};

export const contactCategories: readonly string[] = CONTACT_CATEGORIES;
