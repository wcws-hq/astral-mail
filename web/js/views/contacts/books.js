/**
 * DOM-free logic for the address book list. Shapes derived from SOGo 5.12.13:
 * UI/Contacts/UIxContactFoldersView.m (contactFolders, addressbooksListAction) and
 * js/Contacts/AddressBook.service.js (init, $add, $findAll).
 */

const PERSONAL_BOOK_ID = 'personal';

/** Search scope SOGo offers for its own (GCS) address books: SoObjects/Contacts/SOGoContactGCSFolder.m searchFields. */
const DEFAULT_SEARCH_FIELDS = ['name', 'c_mail', 'c_categories', 'c_o'];

export const BOOK_KINDS = { own: 'own', shared: 'shared', global: 'global' };

const MAX_BOOK_NAME_LENGTH = 255;

function asFlag(value) {
  return value === true || value === 1 || value === '1';
}

function normalizeUrls(urls) {
  if (!urls || typeof urls !== 'object') return {};
  const clean = {};
  if (typeof urls.cardDavURL === 'string' && urls.cardDavURL) clean.cardDavURL = urls.cardDavURL;
  if (typeof urls.publicCardDavURL === 'string' && urls.publicCardDavURL) clean.publicCardDavURL = urls.publicCardDavURL;
  return clean;
}

/**
 * Normalises one entry of addressbooksList. A book owned by someone else is a subscription unless it is a global
 * (remote) source, exactly as AddressBook.init decides it.
 * @param {object} entry
 * @param {string} login the signed-in user's SOGo login
 */
function normalizeBook(entry, login) {
  const isRemote = asFlag(entry.isRemote);
  const owner = typeof entry.owner === 'string' ? entry.owner : '';
  const isSubscription = !isRemote && owner !== login;
  const acls = entry.acls ?? {};
  const isOwned = !isRemote && !isSubscription;
  const editable = asFlag(entry.isEditable);
  const searchFields = Array.isArray(entry.searchFields) ? entry.searchFields.filter((field) => typeof field === 'string') : [];
  return {
    id: String(entry.id),
    name: typeof entry.name === 'string' && entry.name ? entry.name : String(entry.id),
    owner,
    kind: isRemote ? BOOK_KINDS.global : isSubscription ? BOOK_KINDS.shared : BOOK_KINDS.own,
    isRemote,
    isSubscription,
    isOwned,
    isEditable: editable,
    listRequiresDot: asFlag(entry.listRequiresDot),
    synchronize: asFlag(entry.synchronize),
    searchFields: searchFields.length > 0 ? searchFields : editable ? DEFAULT_SEARCH_FIELDS : [],
    urls: normalizeUrls(entry.urls),
    can: {
      create: editable && (isOwned || asFlag(acls.objectCreator)),
      edit: editable && (isOwned || asFlag(acls.objectEditor)),
      erase: editable && (isOwned || asFlag(acls.objectEraser)),
    },
  };
}

/**
 * Parses the addressbooksList response into books ordered like SOGo's side bar: the personal book first,
 * then the rest by name, own books before shared ones before global ones.
 * @param {unknown} payload
 * @param {string} login
 */
export function parseBooks(payload, login) {
  const entries = Array.isArray(payload?.addressbooks) ? payload.addressbooks : [];
  const order = [BOOK_KINDS.own, BOOK_KINDS.shared, BOOK_KINDS.global];
  return entries
    .filter((entry) => entry && entry.id !== undefined && entry.id !== null && entry.id !== '')
    .map((entry) => normalizeBook(entry, login))
    .sort((a, b) => {
      if (a.kind !== b.kind) return order.indexOf(a.kind) - order.indexOf(b.kind);
      if (a.id === PERSONAL_BOOK_ID) return -1;
      if (b.id === PERSONAL_BOOK_ID) return 1;
      return a.name.localeCompare(b.name);
    });
}

/**
 * Groups books for display.
 * @param {ReturnType<typeof parseBooks>} books
 */
export function groupBooks(books) {
  return {
    own: books.filter((book) => book.kind === BOOK_KINDS.own),
    shared: books.filter((book) => book.kind === BOOK_KINDS.shared),
    global: books.filter((book) => book.kind === BOOK_KINDS.global),
  };
}

/**
 * Chooses the book to open. An id in the URL wins. Otherwise the user's SOGoSelectedAddressBook preference is used when
 * that book exists (SOGo's own UI always opens "personal"; the preference is the closest thing it has to a default
 * book), then the personal book, then the first book.
 * @param {ReturnType<typeof parseBooks>} books
 * @param {string|undefined} requestedId
 * @param {string|undefined} preferredId
 */
export function pickBook(books, requestedId, preferredId) {
  const byId = (id) => (id ? books.find((book) => book.id === id) : undefined);
  return byId(requestedId) ?? byId(preferredId) ?? byId(PERSONAL_BOOK_ID) ?? books[0];
}

/**
 * Books a card can be copied into. SOGo offers every own book and every subscription where the user may create cards,
 * except the current one (UIxContactFoldersView.wox, "Copy To").
 */
export function copyTargets(books, source) {
  return books.filter((book) => book.id !== source.id && !book.isRemote && book.can.create);
}

/** Books a card can be moved into: same candidates as copying, and only when the user may delete in the source. */
export function moveTargets(books, source) {
  return source.can.erase ? copyTargets(books, source) : [];
}

/**
 * Checks the name of a book being created or renamed. Returns an error message, or '' when the name is fine.
 * @param {string} name
 * @param {ReturnType<typeof parseBooks>} books
 * @param {string} [ignoreId] book being renamed
 */
export function validateBookName(name, books, ignoreId) {
  const clean = name.trim();
  if (clean === '') return 'Enter a name for the address book.';
  if (clean.length > MAX_BOOK_NAME_LENGTH) return `Use at most ${MAX_BOOK_NAME_LENGTH} characters.`;
  const taken = books.some((book) => book.isOwned && book.id !== ignoreId && book.name.toLowerCase() === clean.toLowerCase());
  return taken ? 'You already have an address book with that name.' : '';
}

/**
 * Where the Apple configuration profile of a book lives. Derived from AddressBook.prototype.downloadProvisioningProfile:
 * own books use Contacts/<id>/mobileconfig, subscriptions use the owner's folder taken from the CardDAV URL
 * (".../dav/<owner>/Contacts/<name>/").
 * @returns {{owner?: string, path: string[]}|null} null when a subscription has no usable CardDAV URL
 */
export function profileTarget(book) {
  if (!book.isSubscription) return { path: ['Contacts', book.id, 'mobileconfig'] };
  const url = book.urls.cardDavURL;
  const marker = '/dav/';
  const index = url ? url.indexOf(marker) : -1;
  if (!url || index < 0) return null;
  const [owner, module, name] = url.slice(index + marker.length).split('/');
  if (!owner || !module || !name) return null;
  return { owner: decodeURIComponent(owner), path: [module, decodeURIComponent(name), 'mobileconfig'] };
}

/** Own books can be deleted except the personal one; subscriptions can always be unsubscribed from (UIxContactFoldersView.wox). */
export function canDeleteBook(book) {
  return book.isSubscription || (book.isOwned && book.id !== PERSONAL_BOOK_ID);
}
