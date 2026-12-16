/**
 * Every request the Contacts area sends to SOGo. Each function names the SOGo 5.12.13 source it was derived from
 * (paths are relative to UI/WebServerResources/js and the SoObjects/UI folders of the SOGo source tree). Nothing here
 * has been compared with a live server.
 */
import { sogo } from '../../core/api.js';
import { subscribeToFolder } from '../dav/users.js';
import { parseBooks } from './books.js';
import { parseSearchResults, parseViewResponse } from './cards.js';
import { parseCard } from './card-form.js';
import { parseGroupMembers, parseList } from './lists.js';

/**
 * Lists the address books. UI/Contacts/UIxContactFoldersView.m addressbooksListAction.
 * @param {string} login
 */
export async function fetchBooks(login) {
  return parseBooks(await sogo.get(['Contacts', 'addressbooksList']), login);
}

/**
 * Creates an address book. js/Common/Resource.service.js create() posts {name} to Contacts/createFolder;
 * UI/Common/UIxParentFolderActions.m createFolderAction answers 201 {id} or 409/400 {message}.
 * @returns {Promise<string>} id of the new book
 */
export async function createBook(name) {
  const response = await sogo.post(['Contacts', 'createFolder'], { name });
  return String(response?.id ?? '');
}

/**
 * Saves the properties of a book. AddressBook.prototype.$save posts the book to Contacts/<id>/save;
 * UI/Contacts/UIxContactFolderProperties.m savePropertiesAction reads name and synchronize (renaming and the
 * synchronize flag are the only properties).
 * @param {string} id
 * @param {{name: string, synchronize?: boolean}} properties
 */
export function saveBook(id, { name, synchronize }) {
  const body = { name };
  if (synchronize !== undefined) body.synchronize = synchronize ? 1 : 0;
  return sogo.post(['Contacts', id, 'save'], body);
}

/**
 * Reads the properties dialog template, which only holds the synchronize checkbox when the server enables it.
 * UI/Templates/ContactsUI/UIxContactFolderProperties.wox, route "properties" in UI/Contacts/product.plist.
 * @returns {Promise<string>}
 */
export function fetchBookProperties(id) {
  return sogo.get(['Contacts', id, 'properties'], undefined, { expect: 'text' });
}

/** Deletes an address book. js/Common/Resource.service.js remove() is GET Contacts/<id>/delete. */
export function deleteBook(id) {
  return sogo.get(['Contacts', id, 'delete'], undefined, { expect: 'text' });
}

/** Unsubscribes from a shared book. AddressBook.prototype.$delete: GET Contacts/<id>/unsubscribe (UI/Common/UIxFolderActions.m). */
export function unsubscribeBook(id) {
  return sogo.get(['Contacts', id, 'unsubscribe'], undefined, { expect: 'text' });
}

/**
 * Subscribes to another user's book. AddressBook.$subscribe is GET <owner>/<folder path>/subscribe, which the shared
 * helper in dav/users.js sends; UI/Common/UIxFolderActions.m _subscribeAction answers with the book description.
 * @param {{name: string, owner: string}} folder
 */
export function subscribeBook(folder) {
  return subscribeToFolder(folder);
}

/**
 * Lists or searches the cards of a book. AddressBook.prototype.$filter posts the query to Contacts/<id>/view;
 * UI/Contacts/UIxContactsListActions.m contactsListAction.
 * @param {{id: string, isRemote: boolean}} book
 * @param {object} query see buildViewQuery
 * @param {string} searchText only used to pick the matching email for display
 */
export async function queryBook(book, query, searchText = '') {
  return parseViewResponse(await sogo.post(['Contacts', book.id, 'view'], query), book.id, searchText);
}

/**
 * Loads the headers of more cards of a partial listing. AddressBook.prototype.$loadCard posts {ids} to
 * Contacts/<id>/headers; UIxContactsListActions.m getHeadersAction answers with the compact headers form.
 */
export async function fetchHeaders(bookId, ids, searchText = '') {
  const response = await sogo.post(['Contacts', bookId, 'headers'], { ids });
  return parseViewResponse({ headers: response }, bookId, searchText).cards;
}

/**
 * Fetches a card or a list. Card.$reload is GET Contacts/<book>/<card>/view (UI/Contacts/UIxContactView.m dataAction for a
 * vcard, UIxListView.m dataAction for a vlist, chosen by the object type); the answer's c_component tells which one it is.
 * @returns {Promise<{kind: 'card', card: ReturnType<typeof parseCard>}|{kind: 'list', list: ReturnType<typeof parseList>}>}
 */
export async function fetchEntry(bookId, entryId) {
  const payload = await sogo.get(['Contacts', bookId, entryId, 'view']);
  return payload?.c_component === 'vlist' ? { kind: 'list', list: parseList(payload) } : { kind: 'card', card: parseCard(payload) };
}

/**
 * Members of a global-address-book group. Card.prototype.$members: GET Contacts/<book>/<group>/members;
 * UIxContactView.m membersAction (403 when the group is not expandable, 405 when it is not a group).
 */
export async function fetchGroupMembers(bookId, groupId) {
  return parseGroupMembers(await sogo.get(['Contacts', bookId, groupId, 'members']));
}

/**
 * Reserves an id for a new card. Card constructor calls Resource.newguid: GET Contacts/<book>/newguid;
 * UI/Common/UIxFolderActions.m newguidAction answers {id: "<guid>.vcf", pid}. pid differs from the book when the user
 * may not create cards there (the server then names "personal").
 * @returns {Promise<{id: string, pid: string}>}
 */
export async function newCardId(bookId) {
  const response = await sogo.get(['Contacts', bookId, 'newguid']);
  return { id: String(response?.id ?? ''), pid: String(response?.pid ?? bookId) };
}

/**
 * Saves a card or a list. Card.prototype.$save posts the card to Contacts/<book>/<id>/saveAsContact (saveAsList for
 * lists); a new card first gets its id from newCardId, as SOGo's Card constructor does. UIxContactEditor.m /
 * UIxListEditor.m saveAction answer {pid, id}, or 409 with a similar card when a duplicate exists and ignoreDuplicate
 * is not set.
 * @param {string} bookId
 * @param {string} cardId
 * @param {object} payload from buildCardPayload / buildListPayload
 * @returns {Promise<{pid: string, id: string}>}
 */
export async function saveCard(bookId, cardId, payload) {
  const action = payload.c_component === 'vlist' ? 'saveAsList' : 'saveAsContact';
  const response = await sogo.post(['Contacts', bookId, cardId, action], payload);
  return { pid: String(response?.pid ?? bookId), id: String(response?.id ?? cardId) };
}

/** Deletes cards. AddressBook.prototype.$deleteCards posts {uids} to Contacts/<book>/batchDelete (UIxFolderActions.m). */
export function deleteCards(bookId, ids) {
  return sogo.post(['Contacts', bookId, 'batchDelete'], { uids: ids }, { expect: 'text' });
}

/** Copies cards to another book. AddressBook.prototype.$copyCards posts {uids, folder} to Contacts/<book>/copy. */
export function copyCards(bookId, ids, targetId) {
  return sogo.post(['Contacts', bookId, 'copy'], { uids: ids, folder: targetId }, { expect: 'text' });
}

/** Moves cards to another book. AddressBook.prototype.$moveCards posts {uids, folder} to Contacts/<book>/move. */
export function moveCards(bookId, ids, targetId) {
  return sogo.post(['Contacts', bookId, 'move'], { uids: ids, folder: targetId }, { expect: 'text' });
}

/**
 * Adds or removes a category on one card. UI/Contacts/UIxContactActions.m setCategoryAction / unsetCategoryAction read
 * the "category" form value (query string works, see formValueForKey); routes in product.plist. SOGo's own web UI does
 * not call them; they exist for API clients, so this follows the source only.
 * @param {string} bookId
 * @param {string} cardId
 * @param {string} category
 * @param {boolean} set
 */
export function setCategory(bookId, cardId, category, set) {
  return sogo.post(['Contacts', bookId, cardId, set ? 'setCategory' : 'unsetCategory'], undefined, {
    query: { category },
    expect: 'text',
  });
}

/** Raw vCard text. CardController.toggleRawSource posts to Contacts/<book>/<card>/raw (UIxContactActions.m rawAction). */
export function fetchRawCard(bookId, cardId) {
  return sogo.post(['Contacts', bookId, cardId, 'raw'], undefined, { expect: 'text' });
}

/** S/MIME certificate details. Card.prototype.$certificate: GET Contacts/<book>/<card>/certificate (UIxContactActions.m). */
export function fetchCertificate(bookId, cardId) {
  return sogo.get(['Contacts', bookId, cardId, 'certificate']);
}

/** Removes the certificate. Card.prototype.$removeCertificate(true): GET Contacts/<book>/<card>/removeCertificate. */
export function removeCertificate(bookId, cardId) {
  return sogo.get(['Contacts', bookId, cardId, 'removeCertificate'], undefined, { expect: 'text' });
}

/**
 * Exports a whole book (GET Contacts/<book>/export, AddressBook.exportCards(false)) or chosen cards (POST {uids},
 * exportCards(true)) as LDIF. UIxContactFolderActions.m exportAction; answers 401 {message} when export is disabled.
 * @param {string} bookId
 * @param {string[]} [ids] omit for the whole book
 * @returns {Promise<Blob>}
 */
export function exportCards(bookId, ids) {
  const path = ['Contacts', bookId, 'export'];
  return ids ? sogo.post(path, { uids: ids }, { expect: 'blob' }) : sogo.get(path, undefined, { expect: 'blob' });
}

/**
 * Uploads a vCard or LDIF file. AddressBooksController.importCards uploads multipart to Contacts/<book>/import;
 * UIxContactFolderActions.m importAction answers {imported: n} (as text/html).
 * @param {string} bookId
 * @param {File} file
 * @returns {Promise<string>} response body
 */
export function importCards(bookId, file) {
  const form = new FormData();
  form.append('file', file, file.name);
  return sogo.upload(['Contacts', bookId, 'import'], form, { expect: 'text' });
}

/**
 * Searches every address book at once, as the composer does. AddressBook.$filterAll is GET Contacts/allContactSearch
 * with search, excludeGroups, excludeLists and priority; UIxContactFoldersView.m allContactSearchAction.
 * @param {string} search
 * @param {{excludeLists?: boolean, excludeGroups?: boolean}} [options]
 */
export async function searchAllContacts(search, { excludeLists = false, excludeGroups = false } = {}) {
  const query = { search };
  if (excludeLists) query.excludeLists = 1;
  if (excludeGroups) query.excludeGroups = 1;
  return parseSearchResults(await sogo.get(['Contacts', 'allContactSearch'], query), search);
}
