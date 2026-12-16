/**
 * Logic for the address book list. Shapes derived from SOGo 5.12.13: UI/Contacts/UIxContactFoldersView.m
 * (contactFolders, addressbooksListAction) and js/Contacts/AddressBook.service.js (init, $add, $findAll). A port of
 * web/js/views/contacts/books.js.
 */
import { asRecord, str, type Raw } from './raw';

const PERSONAL_BOOK_ID = 'personal';

/** Search scope SOGo offers for its own (GCS) address books: SoObjects/Contacts/SOGoContactGCSFolder.m searchFields. */
const DEFAULT_SEARCH_FIELDS = ['name', 'c_mail', 'c_categories', 'c_o'];

export const BOOK_KINDS = { own: 'own', shared: 'shared', global: 'global' } as const;
export type BookKind = (typeof BOOK_KINDS)[keyof typeof BOOK_KINDS];

const MAX_BOOK_NAME_LENGTH = 255;

export interface BookUrls {
  cardDavURL?: string;
  publicCardDavURL?: string;
}

export interface Book {
  id: string;
  name: string;
  owner: string;
  kind: BookKind;
  isRemote: boolean;
  isSubscription: boolean;
  isOwned: boolean;
  isEditable: boolean;
  listRequiresDot: boolean;
  synchronize: boolean;
  searchFields: string[];
  urls: BookUrls;
  can: { create: boolean; edit: boolean; erase: boolean };
}

function asFlag(value: unknown): boolean {
  return value === true || value === 1 || value === '1';
}

function normalizeUrls(urls: unknown): BookUrls {
  const source = asRecord(urls);
  const clean: BookUrls = {};
  if (typeof source['cardDavURL'] === 'string' && source['cardDavURL'] !== '') clean.cardDavURL = source['cardDavURL'];
  if (typeof source['publicCardDavURL'] === 'string' && source['publicCardDavURL'] !== '') {
    clean.publicCardDavURL = source['publicCardDavURL'];
  }
  return clean;
}

/**
 * Normalises one entry of addressbooksList. A book owned by someone else is a subscription unless it is a global
 * (remote) source, exactly as AddressBook.init decides it.
 */
function normalizeBook(entry: Raw, login: string): Book {
  const isRemote = asFlag(entry['isRemote']);
  const owner = str(entry['owner']);
  const isSubscription = !isRemote && owner !== login;
  const acls = asRecord(entry['acls']);
  const isOwned = !isRemote && !isSubscription;
  const editable = asFlag(entry['isEditable']);
  const fields = Array.isArray(entry['searchFields'])
    ? entry['searchFields'].filter((field): field is string => typeof field === 'string')
    : [];
  const name = str(entry['name']);
  return {
    id: String(entry['id']),
    name: name !== '' ? name : String(entry['id']),
    owner,
    kind: isRemote ? BOOK_KINDS.global : isSubscription ? BOOK_KINDS.shared : BOOK_KINDS.own,
    isRemote,
    isSubscription,
    isOwned,
    isEditable: editable,
    listRequiresDot: asFlag(entry['listRequiresDot']),
    synchronize: asFlag(entry['synchronize']),
    searchFields: fields.length > 0 ? fields : editable ? DEFAULT_SEARCH_FIELDS : [],
    urls: normalizeUrls(entry['urls']),
    can: {
      create: editable && (isOwned || asFlag(acls['objectCreator'])),
      edit: editable && (isOwned || asFlag(acls['objectEditor'])),
      erase: editable && (isOwned || asFlag(acls['objectEraser'])),
    },
  };
}

/**
 * Parses the addressbooksList response into books ordered like SOGo's side bar: the personal book first, then the
 * rest by name, own books before shared ones before global ones.
 */
export function parseBooks(payload: unknown, login: string): Book[] {
  const list = asRecord(payload)['addressbooks'];
  const entries = Array.isArray(list) ? list : [];
  const order: BookKind[] = [BOOK_KINDS.own, BOOK_KINDS.shared, BOOK_KINDS.global];
  return entries
    .map(asRecord)
    .filter((entry) => entry['id'] !== undefined && entry['id'] !== null && entry['id'] !== '')
    .map((entry) => normalizeBook(entry, login))
    .sort((a, b) => {
      if (a.kind !== b.kind) return order.indexOf(a.kind) - order.indexOf(b.kind);
      if (a.id === PERSONAL_BOOK_ID) return -1;
      if (b.id === PERSONAL_BOOK_ID) return 1;
      return a.name.localeCompare(b.name);
    });
}

/** Groups books for display. */
export function groupBooks(books: Book[]): { own: Book[]; shared: Book[]; global: Book[] } {
  return {
    own: books.filter((book) => book.kind === BOOK_KINDS.own),
    shared: books.filter((book) => book.kind === BOOK_KINDS.shared),
    global: books.filter((book) => book.kind === BOOK_KINDS.global),
  };
}

/**
 * Chooses the book to open. A requested id wins. Otherwise the user's SOGoSelectedAddressBook preference is used when
 * that book exists, then the personal book, then the first book.
 */
export function pickBook(books: Book[], requestedId?: string, preferredId?: string): Book | undefined {
  const byId = (id: string | undefined): Book | undefined => (id ? books.find((book) => book.id === id) : undefined);
  return byId(requestedId) ?? byId(preferredId) ?? byId(PERSONAL_BOOK_ID) ?? books[0];
}

/**
 * Books a card can be copied into. SOGo offers every own book and every subscription where the user may create cards,
 * except the current one (UIxContactFoldersView.wox, "Copy To").
 */
export function copyTargets(books: Book[], source: Book): Book[] {
  return books.filter((book) => book.id !== source.id && !book.isRemote && book.can.create);
}

/** Books a card can be moved into: same candidates as copying, and only when the user may delete in the source. */
export function moveTargets(books: Book[], source: Book): Book[] {
  return source.can.erase ? copyTargets(books, source) : [];
}

/**
 * Checks the name of a book being created or renamed. Returns an error message, or '' when the name is fine.
 * @param ignoreId book being renamed
 */
export function validateBookName(name: string, books: Book[], ignoreId?: string): string {
  const clean = name.trim();
  if (clean === '') return 'Enter a name for the address book.';
  if (clean.length > MAX_BOOK_NAME_LENGTH) return `Use at most ${MAX_BOOK_NAME_LENGTH} characters.`;
  const taken = books.some(
    (book) => book.isOwned && book.id !== ignoreId && book.name.toLowerCase() === clean.toLowerCase(),
  );
  return taken ? 'You already have an address book with that name.' : '';
}

/** Own books can be deleted except the personal one; subscriptions can always be unsubscribed from (UIxContactFoldersView.wox). */
export function canDeleteBook(book: Book): boolean {
  return book.isSubscription || (book.isOwned && book.id !== PERSONAL_BOOK_ID);
}
