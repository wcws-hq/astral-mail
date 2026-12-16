/**
 * Logic for the card list: sort and search state, parsing of the "view"/"headers" responses and the summaries the list
 * shows. Derived from SOGo 5.12.13 UI/Contacts/UIxContactsListActions.m (contactsListAction, sortKey, contactInfos),
 * SoObjects/Contacts/SOGoContactGCSFolder.m (fixupContactRecord) and js/Contacts/Card.service.js ($fullname,
 * $preferredEmail, init). A port of web/js/views/contacts/cards.js.
 */
import { asRecord, trimmed, type Raw } from './raw';

/** Keys UIxContactsListActions.m accepts for "sort", with the labels of SOGo's sort menu. */
export const SORT_FIELDS = [
  { key: 'c_cn', label: 'Name' },
  { key: 'c_sn', label: 'Last name' },
  { key: 'c_givenname', label: 'First name' },
  { key: 'c_mail', label: 'Email' },
  { key: 'c_screenname', label: 'Screen name' },
  { key: 'c_o', label: 'Organization' },
  { key: 'c_telephonenumber', label: 'Phone' },
] as const;

export interface SortState {
  field: string;
  ascending: boolean;
}

export const DEFAULT_SORT: SortState = { field: 'c_cn', ascending: true };

/** SOGoSearchMinimumWordLength default (SoObjects/SOGo/SOGoDefaults.plist); the server value is not exposed as JSON. */
const MIN_SEARCH_LENGTH = 2;

/** sgSearch.directive.js: a lone "." lists everything in address books that otherwise require a search. */
export const BROWSE_ALL_QUERY = '.';

export interface Typed {
  type: string;
  value: string;
}

export interface CardSummary {
  id: string;
  bookId: string;
  sourceId: string;
  component: 'vcard' | 'vlist';
  isList: boolean;
  isGroup: boolean;
  name: string;
  givenName: string;
  surname: string;
  org: string;
  email: string;
  emails: Typed[];
  phone: string;
  categories: string[];
  hasPhoto: boolean;
  info: string;
  key: string;
}

export type SearchMode = 'all' | 'short' | 'search' | 'browse';

/**
 * Classifies what the search box holds for an address book.
 * - 'all': nothing typed; list the book
 * - 'browse': nothing typed in a book that requires a search first
 * - 'short': too short to send (SOGo's input has a minlength)
 * - 'search': send it
 */
export function classifySearch(text: string, book: { listRequiresDot: boolean }): { mode: SearchMode; text: string } {
  const clean = text.trim();
  if (clean === '') return { mode: book.listRequiresDot ? 'browse' : 'all', text: '' };
  if (clean === BROWSE_ALL_QUERY && book.listRequiresDot) return { mode: 'search', text: clean };
  if (clean.length < MIN_SEARCH_LENGTH) return { mode: 'short', text: clean };
  return { mode: 'search', text: clean };
}

export interface ViewQuery {
  value: string;
  sort: string;
  asc: number;
  search?: string[];
  partial?: number;
  excludeLists?: number;
}

/**
 * Body of POST Contacts/<book>/view (UIxContactsListActions.m reads value, search, sort, asc, partial, excludeLists;
 * AddressBook.prototype.$filter builds the same object).
 */
export function buildViewQuery({
  value = '',
  fields = [],
  sort,
  partial = false,
  excludeLists = false,
}: {
  value?: string;
  fields?: string[];
  sort: SortState;
  partial?: boolean;
  excludeLists?: boolean;
}): ViewQuery {
  const query: ViewQuery = { value, sort: sort.field, asc: sort.ascending ? 1 : 0 };
  if (fields.length > 0) query.search = fields;
  if (partial) query.partial = 1;
  if (excludeLists) query.excludeLists = 1;
  return query;
}

/**
 * Turns the compact "headers" form into records with lower-case keys, like AddressBook.$unwrap does: the first row
 * holds the field names, every other row the values in the same order.
 */
export function parseHeaders(headers: unknown): Raw[] {
  if (!Array.isArray(headers) || headers.length < 2 || !Array.isArray(headers[0])) return [];
  const keys = (headers[0] as unknown[]).map((key) => String(key).toLowerCase());
  return (headers.slice(1) as unknown[])
    .filter(Array.isArray)
    .map((row: unknown[]) => Object.fromEntries(keys.map((key, index) => [key, row[index] ?? null])));
}

/** Normalises a list of {type, value} entries (emails, phones, urls). Types become lower case, entries without a value are dropped. */
export function normalizeTyped(list: unknown): Typed[] {
  if (!Array.isArray(list)) return [];
  return (list as unknown[])
    .filter((entry) => entry !== null && typeof entry === 'object')
    .map((entry) => {
      const record = asRecord(entry);
      return { type: trimmed(record['type']).toLowerCase(), value: trimmed(record['value']) };
    })
    .filter((entry) => entry.value !== '');
}

/**
 * Category names from either form SOGo uses: a comma separated string (quick table, c_categories) or an array of
 * {value} objects (card view). Blank and duplicate names are dropped.
 */
export function parseCategories(value: unknown): string[] {
  let names: unknown[] = [];
  if (typeof value === 'string') names = value.split(',');
  else if (Array.isArray(value)) {
    names = (value as unknown[]).map((entry) => (typeof entry === 'string' ? entry : asRecord(entry)['value']));
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const name of names) {
    const clean = trimmed(name);
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      result.push(clean);
    }
  }
  return result;
}

/**
 * The email to show: the first one matching what was searched, then the preferred one, then the first
 * (Card.prototype.$preferredEmail).
 * @param fallback c_mail
 * @param partial search text
 */
export function preferredEmail(emails: Typed[], fallback: unknown = '', partial = ''): string {
  const needle = partial.trim().toLowerCase();
  const found = needle ? emails.find((entry) => entry.value.toLowerCase().includes(needle)) : undefined;
  if (found) return found.value;
  const preferred = emails.find((entry) => entry.type === 'pref') ?? emails[0];
  if (preferred) return preferred.value;
  return trimmed(fallback).split(',')[0]?.trim() ?? '';
}

export interface NameParts {
  fullName?: unknown;
  givenName?: unknown;
  nickname?: unknown;
  surname?: unknown;
  org?: unknown;
  emails?: { value: string }[];
}

/**
 * Display name following Card.prototype.$fullname: the full name, else first name, nickname and last name, else the
 * organization, else the first email address.
 */
export function displayName({ fullName, givenName, nickname, surname, org, emails }: NameParts): string {
  if (trimmed(fullName)) return trimmed(fullName);
  const names = [trimmed(givenName), trimmed(nickname), trimmed(surname)].filter(Boolean);
  if (names.length > 0) return names.join(' ');
  if (trimmed(org)) return trimmed(org);
  return emails?.[0]?.value ?? '';
}

/**
 * One row of the card list, built from a header record (keys in lower case).
 * @param bookId book the record was listed from
 * @param searchText used to pick the matching email address
 */
export function toSummary(record: Raw, bookId: string, searchText = ''): CardSummary {
  const id = trimmed(record['id']) || trimmed(record['c_name']);
  const emails = normalizeTyped(record['emails']);
  const isGroup = Boolean(record['isgroup']);
  const component = trimmed(record['c_component']) === 'vlist' || isGroup ? 'vlist' : 'vcard';
  const email = preferredEmail(emails, record['c_mail'], searchText);
  const org = trimmed(record['c_o'] ?? record['org']);
  const name = displayName({
    fullName: record['c_cn'] ?? record['fn'],
    givenName: record['c_givenname'],
    surname: record['c_sn'],
    org,
    emails: emails.length > 0 ? emails : email ? [{ value: email }] : [],
  });
  return {
    id,
    bookId,
    sourceId: trimmed(record['sourceid']),
    component,
    isList: component === 'vlist',
    isGroup,
    name: name || 'Unnamed contact',
    givenName: trimmed(record['c_givenname']),
    surname: trimmed(record['c_sn']),
    org,
    email,
    emails,
    phone: trimmed(record['c_telephonenumber']) || normalizeTyped(record['phones'])[0]?.value || '',
    categories: parseCategories(record['c_categories'] ?? record['categories']),
    hasPhoto: Boolean(record['hasphoto']),
    info: trimmed(record['contactinfo']),
    key: `${bookId}/${id}`,
  };
}

/**
 * The address to put in a message for a card: "Name <email>", the bare address when the name is the address, and
 * quotes around names that contain characters special in address lists.
 */
export function formatAddress(name: string, email: string): string {
  if (!email) return '';
  if (!name || name === email) return email;
  const quoted = /[",;<>()@[\]\\:]/.test(name) ? `"${name.replace(/(["\\])/g, '\\$1')}"` : name;
  return `${quoted} <${email}>`;
}

/** Addresses of several cards for a message: one per card, cards without an email or lists skipped, duplicates dropped. */
export function recipientsOf(cards: { name: string; email: string; isList: boolean }[]): string[] {
  const seen = new Set<string>();
  const addresses: string[] = [];
  for (const card of cards) {
    if (card.isList || !card.email) continue;
    const key = card.email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    addresses.push(formatAddress(card.name, card.email));
  }
  return addresses;
}

/** Headers SOGo sends with the first response and per "headers" request for a partial listing (UIxContactsListActions.m headersPrefetchMaxSize). */
export const PAGE_SIZE = 100;

/**
 * Puts cards in the order of the sorted id list. The "headers" responses come back in database order, so the position
 * of every card is taken from `ids` (AddressBook.$unwrapHeaders uses idsMap for the same reason).
 */
export function placeCards<T extends { id: string }>(ids: string[], cards: T[]): T[] {
  const position = new Map(ids.map((id, index) => [id, index]));
  const rank = (card: T): number => position.get(card.id) ?? ids.length;
  return [...cards].sort((a, b) => rank(a) - rank(b));
}

export interface ViewResult {
  ids: string[] | null;
  cards: CardSummary[];
  total: number;
}

/**
 * Parses a response of POST Contacts/<book>/view. Partial listings of SOGo's own books carry `ids` (every match,
 * sorted) and `headers` for the first page; other books carry `headers` for all matches.
 */
export function parseViewResponse(response: unknown, bookId: string, searchText = ''): ViewResult {
  const body = asRecord(response);
  const parsed = parseHeaders(body['headers']).map((record) => toSummary(record, bookId, searchText));
  const ids = Array.isArray(body['ids'])
    ? (body['ids'] as unknown[]).filter((id): id is string => typeof id === 'string')
    : null;
  const cards = ids ? placeCards(ids, parsed) : parsed;
  return { ids, cards, total: ids ? ids.length : cards.length };
}

/** The next ids to ask headers for: the ones after the cards already loaded, at most PAGE_SIZE. */
export function nextPageIds(ids: string[], cards: { id: string }[]): string[] {
  const loaded = new Set(cards.map((card) => card.id));
  return ids.filter((id) => !loaded.has(id)).slice(0, PAGE_SIZE);
}

/**
 * Parses GET Contacts/allContactSearch (UIxContactFoldersView.m allContactSearchAction: {searchText, contacts: [...]}).
 * Entries get the lower-case keys the other listings use.
 */
export function parseSearchResults(response: unknown, searchText = ''): CardSummary[] {
  const contacts = asRecord(response)['contacts'];
  return (Array.isArray(contacts) ? (contacts as unknown[]) : [])
    .filter((entry) => entry !== null && typeof entry === 'object')
    .map((entry) =>
      toSummary(
        Object.fromEntries(Object.entries(asRecord(entry)).map(([key, value]) => [key.toLowerCase(), value])),
        '',
        searchText,
      ),
    );
}
