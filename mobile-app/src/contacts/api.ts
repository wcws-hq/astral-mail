/**
 * Every request the Contacts area sends to SOGo, through the server's proxy. A port of
 * web/js/views/contacts/requests.js: the same paths and bodies. Each function names the SOGo 5.12.13 source it was
 * derived from (paths are relative to UI/WebServerResources/js and the SoObjects/UI folders of the SOGo source tree).
 * These are plain functions so the sync engine can call them outside React.
 */
import { getApi } from '@/core/runtime';
import { ApiError } from '@/core/errors';
import { parseBooks, type Book } from './books';
import { parseSearchResults, parseViewResponse, toSummary, type CardSummary, type ViewQuery } from './cards';
import { parseCard, type CardPayload, type ParsedCard } from './card-form';
import { parseGroupMembers, parseList, type ListForm, type ListMember, type ListPayload } from './lists';
import { asRecord, str } from './raw';

const CONTACTS = 'Contacts';
const HTTP_CONFLICT = 409;

const sogo = () => getApi().sogo;

/**
 * Lists the address books. UI/Contacts/UIxContactFoldersView.m addressbooksListAction.
 * The books keep their `urls` (the CardDAV address the native accounts screen shows).
 */
export async function fetchBooks(login: string): Promise<Book[]> {
  return parseBooks(await sogo().get([CONTACTS, 'addressbooksList']), login);
}

/**
 * Creates an address book. js/Common/Resource.service.js create() posts {name} to Contacts/createFolder;
 * UI/Common/UIxParentFolderActions.m createFolderAction answers 201 {id} or 409/400 {message}.
 * @returns id of the new book
 */
export async function createBook(name: string): Promise<string> {
  const response = await sogo().post([CONTACTS, 'createFolder'], { name });
  return str(asRecord(response)['id']);
}

/**
 * Saves the properties of a book. AddressBook.prototype.$save posts the book to Contacts/<id>/save;
 * UI/Contacts/UIxContactFolderProperties.m savePropertiesAction reads name and synchronize (renaming and the
 * synchronize flag are the only properties).
 */
export async function saveBook(
  id: string,
  { name, synchronize }: { name: string; synchronize?: boolean },
): Promise<void> {
  const body: { name: string; synchronize?: number } = { name };
  if (synchronize !== undefined) body.synchronize = synchronize ? 1 : 0;
  await sogo().post([CONTACTS, id, 'save'], body);
}

/** Deletes an address book. js/Common/Resource.service.js remove() is GET Contacts/<id>/delete. */
export async function deleteBook(id: string): Promise<void> {
  await sogo().text([CONTACTS, id, 'delete']);
}

/** Unsubscribes from a shared book. AddressBook.prototype.$delete: GET Contacts/<id>/unsubscribe (UI/Common/UIxFolderActions.m). */
export async function unsubscribeBook(id: string): Promise<void> {
  await sogo().text([CONTACTS, id, 'unsubscribe']);
}

/**
 * Lists or searches the cards of a book. AddressBook.prototype.$filter posts the query to Contacts/<id>/view;
 * UI/Contacts/UIxContactsListActions.m contactsListAction.
 * @param query see buildViewQuery
 * @param searchText only used to pick the matching email for display
 */
export async function queryBook(book: { id: string }, query: ViewQuery, searchText = '') {
  return parseViewResponse(await sogo().post([CONTACTS, book.id, 'view'], query), book.id, searchText);
}

/**
 * Loads the headers of more cards of a partial listing. AddressBook.prototype.$loadCard posts {ids} to
 * Contacts/<id>/headers; UIxContactsListActions.m getHeadersAction answers with the compact headers form.
 */
export async function fetchHeaders(bookId: string, ids: string[], searchText = ''): Promise<CardSummary[]> {
  const response = await sogo().post([CONTACTS, bookId, 'headers'], { ids });
  return parseViewResponse({ headers: response }, bookId, searchText).cards;
}

export type Entry = { kind: 'card'; card: ParsedCard } | { kind: 'list'; list: ListForm };

/**
 * Fetches a card or a list. Card.$reload is GET Contacts/<book>/<card>/view (UI/Contacts/UIxContactView.m dataAction
 * for a vcard, UIxListView.m dataAction for a vlist, chosen by the object type); the answer's c_component tells which
 * one it is.
 */
export async function fetchEntry(bookId: string, entryId: string): Promise<Entry> {
  const payload = await sogo().get([CONTACTS, bookId, entryId, 'view']);
  return asRecord(payload)['c_component'] === 'vlist'
    ? { kind: 'list', list: parseList(payload) }
    : { kind: 'card', card: parseCard(payload) };
}

/**
 * Members of a global-address-book group. Card.prototype.$members: GET Contacts/<book>/<group>/members;
 * UIxContactView.m membersAction (403 when the group is not expandable, 405 when it is not a group).
 */
export async function fetchGroupMembers(bookId: string, groupId: string): Promise<ListMember[]> {
  return parseGroupMembers(await sogo().get([CONTACTS, bookId, groupId, 'members']));
}

/**
 * Reserves an id for a new card. Card constructor calls Resource.newguid: GET Contacts/<book>/newguid;
 * UI/Common/UIxFolderActions.m newguidAction answers {id: "<guid>.vcf", pid}. pid differs from the book when the user
 * may not create cards there (the server then names "personal").
 */
export async function newCardId(bookId: string): Promise<{ id: string; pid: string }> {
  const response = asRecord(await sogo().get([CONTACTS, bookId, 'newguid']));
  return { id: str(response['id']), pid: str(response['pid']) || bookId };
}

/** Saving found a card with the same name and email: the server answered 409 with that card. */
export class DuplicateCardError extends ApiError {
  readonly similar: CardSummary;

  constructor(error: ApiError, bookId: string) {
    super(error.status, error.code, error.message, error.requestId, error.body);
    this.name = 'DuplicateCardError';
    const record = Object.fromEntries(
      Object.entries(asRecord(error.body)).map(([key, value]) => [key.toLowerCase(), value]),
    );
    this.similar = toSummary(record, bookId);
  }
}

/**
 * Saves a card or a list. Card.prototype.$save posts the card to Contacts/<book>/<id>/saveAsContact (saveAsList for
 * lists); a new card first gets its id from newCardId, as SOGo's Card constructor does. UIxContactEditor.m /
 * UIxListEditor.m saveAction answer {pid, id}, or 409 with a similar card when a duplicate exists and ignoreDuplicate
 * is not set (thrown here as DuplicateCardError).
 * @param payload from buildCardPayload / buildListPayload
 */
export async function saveCard(
  bookId: string,
  cardId: string,
  payload: CardPayload | ListPayload,
): Promise<{ pid: string; id: string }> {
  const action = payload.c_component === 'vlist' ? 'saveAsList' : 'saveAsContact';
  try {
    const response = asRecord(await sogo().post([CONTACTS, bookId, cardId, action], payload));
    return { pid: str(response['pid']) || bookId, id: str(response['id']) || cardId };
  } catch (error) {
    if (error instanceof ApiError && error.status === HTTP_CONFLICT && action === 'saveAsContact') {
      throw new DuplicateCardError(error, bookId);
    }
    throw error;
  }
}

/** Deletes cards. AddressBook.prototype.$deleteCards posts {uids} to Contacts/<book>/batchDelete (UIxFolderActions.m). */
export async function deleteCards(bookId: string, ids: string[]): Promise<void> {
  await sogo().post([CONTACTS, bookId, 'batchDelete'], { uids: ids });
}

/**
 * Searches every address book at once, as the composer does. AddressBook.$filterAll is GET Contacts/allContactSearch
 * with search, excludeGroups, excludeLists and priority; UIxContactFoldersView.m allContactSearchAction.
 */
export async function searchAllContacts(
  search: string,
  { excludeLists = false, excludeGroups = false }: { excludeLists?: boolean; excludeGroups?: boolean } = {},
): Promise<CardSummary[]> {
  const query: Record<string, string | number> = { search };
  if (excludeLists) query['excludeLists'] = 1;
  if (excludeGroups) query['excludeGroups'] = 1;
  return parseSearchResults(await sogo().get([CONTACTS, 'allContactSearch'], query), search);
}

/** Where a card's photo is served (web markup.js: Contacts/<book>/<card>/photo), as an absolute URL. */
export function photoUrl(bookId: string, cardId: string): string {
  const api = getApi();
  return api.url(api.sogo.url([CONTACTS, bookId, cardId, 'photo']));
}

/** The photo as an image source: the URL plus the headers that authenticate a request made outside the API client. */
export function photoSource(bookId: string, cardId: string): { uri: string; headers: Record<string, string> } {
  return { uri: photoUrl(bookId, cardId), headers: getApi().authHeaders() };
}
