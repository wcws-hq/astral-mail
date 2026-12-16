/**
 * DOM-free logic for the card list: sort and search state, parsing of the "view"/"headers" responses and the
 * summaries the table shows. Derived from SOGo 5.12.13 UI/Contacts/UIxContactsListActions.m (contactsListAction,
 * sortKey, contactInfos), SoObjects/Contacts/SOGoContactGCSFolder.m (fixupContactRecord) and
 * js/Contacts/Card.service.js ($fullname, $preferredEmail, init).
 */

/** Keys UIxContactsListActions.m accepts for "sort", with the labels of SOGo's sort menu. */
export const SORT_FIELDS = [
  { key: 'c_cn', label: 'Name' },
  { key: 'c_sn', label: 'Last name' },
  { key: 'c_givenname', label: 'First name' },
  { key: 'c_mail', label: 'Email' },
  { key: 'c_screenname', label: 'Screen name' },
  { key: 'c_o', label: 'Organization' },
  { key: 'c_telephonenumber', label: 'Phone' },
];

export const DEFAULT_SORT = { field: 'c_cn', ascending: true };

/** SOGoSearchMinimumWordLength default (SoObjects/SOGo/SOGoDefaults.plist); the server value is not exposed as JSON. */
export const MIN_SEARCH_LENGTH = 2;

/** sgSearch.directive.js: a lone "." lists everything in address books that otherwise require a search. */
export const BROWSE_ALL_QUERY = '.';

const SEARCH_FIELD_LABELS = {
  name: 'Name',
  c_mail: 'Email',
  mail: 'Email',
  c_categories: 'Category',
  c_o: 'Organization',
  o: 'Organization',
  telephonenumber: 'Phone',
  cn: 'Name',
  sn: 'Last name',
  givenname: 'First name',
  displayname: 'Display name',
  uid: 'User name',
};

export const CATEGORY_SEARCH_FIELD = 'c_categories';

/** Label for a search scope entry reported by the address book (unknown source fields are shown as they are). */
export function searchFieldLabel(field) {
  return SEARCH_FIELD_LABELS[field] ?? field;
}

/**
 * Reads the sort order SOGo stores in the user's settings (Contact.SortingState = [field, "1"|"0"], written by
 * UIxContactsListActions.m saveSortValue).
 * @param {object} [settings] jsonSettings
 */
export function sortFromSettings(settings) {
  const state = settings?.Contact?.SortingState;
  if (!Array.isArray(state)) return { ...DEFAULT_SORT };
  const [field, direction] = state;
  const known = SORT_FIELDS.some((entry) => entry.key === field);
  return known ? { field, ascending: Number.parseInt(direction, 10) !== 0 } : { ...DEFAULT_SORT };
}

/** The sort after choosing a column: the same column flips the direction, another column starts ascending. */
export function nextSort(current, field) {
  return current.field === field ? { field, ascending: !current.ascending } : { field, ascending: true };
}

/**
 * Classifies what the search box holds for an address book.
 * - 'all': nothing typed; list the book (or ask for a search when the book requires one)
 * - 'short': too short to send (SOGo's input has a minlength)
 * - 'search': send it
 * @returns {{mode: 'all'|'short'|'search'|'browse', text: string}}
 */
export function classifySearch(text, book) {
  const clean = text.trim();
  if (clean === '') return { mode: book.listRequiresDot ? 'browse' : 'all', text: '' };
  if (clean === BROWSE_ALL_QUERY && book.listRequiresDot) return { mode: 'search', text: clean };
  if (clean.length < MIN_SEARCH_LENGTH) return { mode: 'short', text: clean };
  return { mode: 'search', text: clean };
}

/**
 * Body of POST Contacts/<book>/view (UIxContactsListActions.m reads value, search, sort, asc, partial, excludeLists;
 * AddressBook.prototype.$filter builds the same object).
 * @param {{value?: string, fields?: string[], sort: {field: string, ascending: boolean}, partial?: boolean, excludeLists?: boolean}} options
 */
export function buildViewQuery({ value = '', fields = [], sort, partial = false, excludeLists = false }) {
  const query = { value, sort: sort.field, asc: sort.ascending ? 1 : 0 };
  if (fields.length > 0) query.search = fields;
  if (partial) query.partial = 1;
  if (excludeLists) query.excludeLists = 1;
  return query;
}

/**
 * Turns the compact "headers" form into records with lower-case keys, like AddressBook.$unwrap does: the first row
 * holds the field names, every other row the values in the same order.
 * @param {unknown} headers
 * @returns {object[]}
 */
export function parseHeaders(headers) {
  if (!Array.isArray(headers) || headers.length < 2 || !Array.isArray(headers[0])) return [];
  const keys = headers[0].map((key) => String(key).toLowerCase());
  return headers
    .slice(1)
    .filter(Array.isArray)
    .map((row) => Object.fromEntries(keys.map((key, index) => [key, row[index] ?? null])));
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Normalises a list of {type, value} entries (emails, phones, urls). Types become lower case, entries without a value are dropped.
 * @param {unknown} list
 * @returns {Array<{type: string, value: string}>}
 */
export function normalizeTyped(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({ type: text(entry.type).toLowerCase(), value: text(entry.value) }))
    .filter((entry) => entry.value !== '');
}

/**
 * Category names from either form SOGo uses: a comma separated string (quick table, c_categories) or
 * an array of {value} objects (card view). Blank and duplicate names are dropped.
 * @param {unknown} value
 * @returns {string[]}
 */
export function parseCategories(value) {
  let names = [];
  if (typeof value === 'string') names = value.split(',');
  else if (Array.isArray(value)) names = value.map((entry) => (typeof entry === 'string' ? entry : entry?.value));
  const seen = new Set();
  const result = [];
  for (const name of names) {
    const clean = text(name);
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
 * @param {Array<{type: string, value: string}>} emails
 * @param {string} [fallback] c_mail
 * @param {string} [partial] search text
 */
export function preferredEmail(emails, fallback = '', partial = '') {
  const needle = partial.trim().toLowerCase();
  const found = needle ? emails.find((entry) => entry.value.toLowerCase().includes(needle)) : undefined;
  if (found) return found.value;
  const preferred = emails.find((entry) => entry.type === 'pref') ?? emails[0];
  if (preferred) return preferred.value;
  return text(fallback).split(',')[0]?.trim() ?? '';
}

/**
 * Display name following Card.prototype.$fullname: the full name, else first name, nickname and last name,
 * else the organization, else the first email address.
 */
export function displayName({ fullName, givenName, nickname, surname, org, emails }) {
  if (text(fullName)) return text(fullName);
  const names = [text(givenName), text(nickname), text(surname)].filter(Boolean);
  if (names.length > 0) return names.join(' ');
  if (text(org)) return text(org);
  return emails?.[0]?.value ?? '';
}

/**
 * One row of the card table, built from a header record (keys in lower case).
 * @param {object} record
 * @param {string} bookId book the record was listed from
 * @param {string} [searchText] used to pick the matching email address
 */
export function toSummary(record, bookId, searchText = '') {
  const id = text(record.id) || text(record.c_name);
  const emails = normalizeTyped(record.emails);
  const isGroup = Boolean(record.isgroup);
  const component = text(record.c_component) === 'vlist' || isGroup ? 'vlist' : 'vcard';
  const email = preferredEmail(emails, record.c_mail, searchText);
  const name = displayName({
    fullName: record.c_cn ?? record.fn,
    givenName: record.c_givenname,
    surname: record.c_sn,
    org: record.c_o ?? record.org,
    emails: emails.length > 0 ? emails : email ? [{ value: email }] : [],
  });
  return {
    id,
    bookId,
    sourceId: text(record.sourceid),
    component,
    isList: component === 'vlist',
    isGroup,
    name: name || 'Unnamed contact',
    org: text(record.c_o ?? record.org),
    email,
    emails,
    phone: text(record.c_telephonenumber) || normalizeTyped(record.phones)[0]?.value || '',
    categories: parseCategories(record.c_categories ?? record.categories),
    hasPhoto: Boolean(record.hasphoto),
    info: text(record.contactinfo),
    key: `${bookId}/${id}`,
  };
}

/** Keeps the cards that carry a category (case-insensitive). An empty category keeps everything. */
export function filterByCategory(cards, category) {
  const wanted = category.trim().toLowerCase();
  if (wanted === '') return cards;
  return cards.filter((card) => card.categories.some((name) => name.toLowerCase() === wanted));
}

/**
 * The address to put in a message for a card: "Name <email>", the bare address when the name is the address, and
 * quotes around names that contain characters special in address lists.
 */
export function formatAddress(name, email) {
  if (!email) return '';
  if (!name || name === email) return email;
  const quoted = /[",;<>()@[\]\\:]/.test(name) ? `"${name.replace(/(["\\])/g, '\\$1')}"` : name;
  return `${quoted} <${email}>`;
}

/** Addresses of several cards for a message: one per card, cards without an email or lists skipped, duplicates dropped. */
export function recipientsOf(cards) {
  const seen = new Set();
  const addresses = [];
  for (const card of cards) {
    if (card.isList || !card.email) continue;
    const key = card.email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    addresses.push(formatAddress(card.name, card.email));
  }
  return addresses;
}

/** Selection toggled for one key. Returns a new Set. */
export function toggleSelection(selected, key) {
  const next = new Set(selected);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/** Selects everything, or clears the selection when everything is already selected (AddressBookController.selectAll). */
export function toggleSelectAll(selected, cards) {
  const allSelected = cards.length > 0 && cards.every((card) => selected.has(card.key));
  return allSelected ? new Set() : new Set(cards.map((card) => card.key));
}

/** Headers SOGo sends with the first response and per "headers" request for a partial listing (UIxContactsListActions.m headersPrefetchMaxSize). */
export const PAGE_SIZE = 100;

/**
 * Puts cards in the order of the sorted id list. The "headers" responses come back in database order, so the position
 * of every card is taken from `ids` (AddressBook.$unwrapHeaders uses idsMap for the same reason).
 * @param {string[]} ids
 * @param {ReturnType<typeof toSummary>[]} cards
 */
export function placeCards(ids, cards) {
  const position = new Map(ids.map((id, index) => [id, index]));
  const rank = (card) => position.get(card.id) ?? ids.length;
  return [...cards].sort((a, b) => rank(a) - rank(b));
}

/**
 * Parses a response of POST Contacts/<book>/view. Partial listings of SOGo's own books carry `ids` (every match, sorted)
 * and `headers` for the first page; other books carry `headers` for all matches.
 * @param {object} response
 * @param {string} bookId
 * @param {string} [searchText]
 */
export function parseViewResponse(response, bookId, searchText = '') {
  const parsed = parseHeaders(response?.headers).map((record) => toSummary(record, bookId, searchText));
  const ids = Array.isArray(response?.ids) ? response.ids.filter((id) => typeof id === 'string') : null;
  const cards = ids ? placeCards(ids, parsed) : parsed;
  return { ids, cards, total: ids ? ids.length : cards.length };
}

/** The next ids to ask headers for: the ones after the cards already loaded, at most PAGE_SIZE. */
export function nextPageIds(ids, cards) {
  const loaded = new Set(cards.map((card) => card.id));
  return ids.filter((id) => !loaded.has(id)).slice(0, PAGE_SIZE);
}

/** Shift-click range: the keys of the cards between two keys, both included. */
export function rangeKeys(cards, fromKey, toKey) {
  const from = cards.findIndex((card) => card.key === fromKey);
  const to = cards.findIndex((card) => card.key === toKey);
  if (from < 0 || to < 0) return to < 0 ? [] : [toKey];
  const [start, end] = from < to ? [from, to] : [to, from];
  return cards.slice(start, end + 1).map((card) => card.key);
}

/**
 * Parses GET Contacts/allContactSearch (UIxContactFoldersView.m allContactSearchAction: {searchText, contacts: [...]}).
 * Entries get the lower-case keys the other listings use.
 * @param {object} response
 * @param {string} searchText
 */
export function parseSearchResults(response, searchText = '') {
  const contacts = Array.isArray(response?.contacts) ? response.contacts : [];
  return contacts
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => toSummary(Object.fromEntries(Object.entries(entry).map(([key, value]) => [key.toLowerCase(), value])), '', searchText));
}
