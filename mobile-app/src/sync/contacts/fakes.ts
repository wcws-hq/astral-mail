/**
 * In-memory stand-ins for the SOGo contacts API and the phone's Contacts, for the tests of this folder. They answer in the
 * real shapes (the SOGo answers go through the app's own parsers) and behave like the real stores where it matters:
 * the phone replaces a list by "kept entries first, new ones after" and keeps every field the sync does not write.
 */
import { DuplicateCardError } from '@/contacts/api';
import { parseBooks, type Book } from '@/contacts/books';
import { parseCard, type Address } from '@/contacts/card-form';
import { parseViewResponse, type CardSummary, type Typed, type ViewQuery, type ViewResult } from '@/contacts/cards';
import { parseList } from '@/contacts/lists';
import { ApiError } from '@/core/errors';
import type { Entry } from '@/contacts/api';
import type { CardPayload } from '@/contacts/card-form';
import type { ContactsApi } from './remote';
import type {
  AddressWrite,
  ContactGroups,
  ContactStore,
  LabeledWrite,
  NativeAddress,
  NativeBirthday,
  NativeChange,
  NativeContact,
  NativeDraft,
  NativeGroup,
  NativeLabeled,
  Placement,
  StorePermission,
} from './store';

/** A card as the SOGo server holds it: the fields the sync carries and the ones it must never lose. */
interface ServerCard {
  id: string;
  component: 'vcard' | 'vlist';
  fullName: string;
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
  hasPhoto: boolean;
}

interface BookRights {
  create: boolean;
  edit: boolean;
  erase: boolean;
}

interface ServerBook {
  id: string;
  name: string;
  owner: string;
  isRemote: boolean;
  rights: BookRights;
  cards: Map<string, ServerCard>;
}

const blankCard = (id: string, over: Partial<ServerCard> = {}): ServerCard => ({
  id,
  component: 'vcard',
  fullName: '',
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
  hasPhoto: false,
  ...over,
});

export const address = (over: Partial<Address> = {}): Address => ({
  type: 'work',
  postoffice: '',
  street: '',
  street2: '',
  locality: '',
  region: '',
  postalcode: '',
  country: '',
  ...over,
});

const NOT_FOUND = new ApiError(404, 'not_found', 'Not found');

/** The SOGo address books of one user. */
export class FakeContactsApi implements ContactsApi {
  readonly login = 'ada';
  readonly books: ServerBook[] = [];
  /** Cards in the answer of the first listing; the rest comes through fetchHeaders. */
  firstPage = 2;
  /** The server answers 409 for a new card with the same display name as another, unless told to ignore it. */
  detectDuplicates = false;
  readonly calls = {
    fetchBooks: 0,
    queryBook: 0,
    fetchHeaders: 0,
    fetchEntry: [] as string[],
    saveCard: [] as { bookId: string; cardId: string; payload: CardPayload }[],
    deleteCards: [] as string[],
  };
  private counter = 0;

  addBook(id: string, name: string, over: Partial<Omit<ServerBook, 'id' | 'name' | 'cards'>> = {}): ServerBook {
    const book: ServerBook = {
      id,
      name,
      owner: this.login,
      isRemote: false,
      rights: { create: true, edit: true, erase: true },
      cards: new Map(),
      ...over,
    };
    this.books.push(book);
    return book;
  }

  book(id: string): ServerBook {
    const found = this.books.find((book) => book.id === id);
    if (!found) throw new Error(`No book ${id}`);
    return found;
  }

  /** Another client adds a card. Returns its key. */
  add(bookId: string, over: Partial<ServerCard> = {}): string {
    this.counter += 1;
    const id = over.id ?? `card${this.counter}.vcf`;
    this.book(bookId).cards.set(id, blankCard(id, over));
    return `${bookId}/${id}`;
  }

  card(key: string): ServerCard {
    const [bookId = '', id = ''] = key.split('/');
    const found = this.book(bookId).cards.get(id);
    if (!found) throw new Error(`No card ${key}`);
    return found;
  }

  /** Another client edits a card. */
  edit(key: string, over: Partial<ServerCard>): void {
    Object.assign(this.card(key), over);
  }

  /** Another client deletes a card. */
  delete(key: string): void {
    const [bookId = '', id = ''] = key.split('/');
    this.book(bookId).cards.delete(id);
  }

  private writable(book: ServerBook, right: keyof BookRights): boolean {
    return book.owner === this.login || book.rights[right];
  }

  private rawBooks(): unknown {
    return {
      addressbooks: this.books.map((book) => ({
        id: book.id,
        name: book.name,
        owner: book.owner,
        isRemote: book.isRemote ? 1 : 0,
        isEditable: book.isRemote ? 0 : 1,
        acls: { objectCreator: book.rights.create, objectEditor: book.rights.edit, objectEraser: book.rights.erase },
      })),
    };
  }

  fetchBooks(login: string): Promise<Book[]> {
    this.calls.fetchBooks += 1;
    return Promise.resolve(parseBooks(this.rawBooks(), login));
  }

  private header(card: ServerCard): Record<string, unknown> {
    return {
      c_name: card.id,
      id: card.id,
      c_cn: card.fullName,
      c_givenname: card.givenName,
      c_sn: card.surname,
      c_screenname: card.screenName,
      c_o: card.org,
      c_mail: card.emails.map((email) => email.value).join(','),
      c_telephonenumber: card.phones[0]?.value ?? '',
      c_categories: card.categories.length > 0 ? card.categories.join(',') : null,
      c_component: card.component,
      emails: card.emails,
    };
  }

  private compact(cards: readonly ServerCard[]): unknown[] {
    const rows = cards.map((card) => this.header(card));
    const keys = Object.keys(rows[0] ?? this.header(blankCard('x')));
    return [keys, ...rows.map((row) => keys.map((key) => row[key]))];
  }

  queryBook(book: { id: string }, query: ViewQuery): Promise<ViewResult> {
    this.calls.queryBook += 1;
    const found = this.book(book.id);
    const cards = [...found.cards.values()].filter((card) => query.excludeLists !== 1 || card.component === 'vcard');
    const ids = cards.map((card) => card.id);
    const first = cards.slice(0, this.firstPage);
    return Promise.resolve(parseViewResponse({ ids, headers: this.compact(first) }, book.id));
  }

  fetchHeaders(bookId: string, ids: string[]): Promise<CardSummary[]> {
    this.calls.fetchHeaders += 1;
    const cards = ids.flatMap((id) => this.book(bookId).cards.get(id) ?? []);
    return Promise.resolve(parseViewResponse({ headers: this.compact(cards) }, bookId).cards);
  }

  fetchEntry(bookId: string, entryId: string): Promise<Entry> {
    this.calls.fetchEntry.push(`${bookId}/${entryId}`);
    const card = this.book(bookId).cards.get(entryId);
    if (!card) return Promise.reject(NOT_FOUND);
    if (card.component === 'vlist') {
      return Promise.resolve({
        kind: 'list',
        list: parseList({ pid: bookId, id: card.id, c_component: 'vlist', c_cn: card.fullName, refs: [] }),
      });
    }
    return Promise.resolve({
      kind: 'card',
      card: parseCard({
        pid: bookId,
        id: card.id,
        c_component: 'vcard',
        c_cn: card.fullName,
        c_givenname: card.givenName,
        c_sn: card.surname,
        c_screenname: card.screenName,
        nickname: card.nickname,
        title: card.title,
        role: card.role,
        org: card.org,
        orgs: card.orgs,
        birthday: card.birthday,
        emails: card.emails,
        phones: card.phones,
        urls: card.urls,
        addresses: card.addresses,
        notes: card.notes,
        categories: card.categories.map((value) => ({ value })),
        allCategories: card.categories,
        customFields: card.customFields,
        photoURL: card.hasPhoto ? `/photo/${card.id}` : undefined,
      }),
    });
  }

  newCardId(bookId: string): Promise<{ id: string; pid: string }> {
    this.counter += 1;
    return Promise.resolve({
      id: `new${this.counter}.vcf`,
      pid: this.writable(this.book(bookId), 'create') ? bookId : 'personal',
    });
  }

  saveCard(bookId: string, cardId: string, payload: CardPayload): Promise<{ pid: string; id: string }> {
    this.calls.saveCard.push({ bookId, cardId, payload });
    const book = this.book(bookId);
    const existing = book.cards.get(cardId);
    if (!this.writable(book, existing ? 'edit' : 'create')) {
      return Promise.reject(new ApiError(403, 'forbidden', 'Access denied'));
    }
    if (this.detectDuplicates && !existing && payload.ignoreDuplicate !== 1) {
      const similar = [...book.cards.values()].find((card) => card.fullName !== '' && card.fullName === payload.c_cn);
      if (similar) {
        return Promise.reject(
          new DuplicateCardError(
            new ApiError(409, 'duplicate', 'Duplicate', undefined, { c_name: similar.id, c_cn: similar.fullName }),
            bookId,
          ),
        );
      }
    }
    const card = existing ?? blankCard(cardId);
    Object.assign(card, {
      fullName: payload.c_cn,
      givenName: payload.c_givenname,
      surname: payload.c_sn,
      nickname: payload.nickname,
      org: payload.org,
      orgs: payload.orgs,
      title: payload.title,
      role: payload.role,
      screenName: payload.c_screenname,
      birthday: payload.birthday,
      emails: payload.emails,
      phones: payload.phones,
      urls: payload.urls,
      addresses: payload.addresses,
      notes: payload.notes,
      categories: payload.categories.map((entry) => entry.value),
      customFields: Object.fromEntries(Object.entries(payload.customFields).filter(([, value]) => value !== '')),
    });
    book.cards.set(cardId, card);
    return Promise.resolve({ pid: bookId, id: cardId });
  }

  deleteCards(bookId: string, ids: string[]): Promise<void> {
    this.calls.deleteCards.push(...ids.map((id) => `${bookId}/${id}`));
    const book = this.book(bookId);
    if (!this.writable(book, 'erase')) return Promise.reject(new ApiError(403, 'forbidden', 'Access denied'));
    for (const id of ids) book.cards.delete(id);
    return Promise.resolve();
  }
}

/** A phone contact with the fields the sync never touches next to the ones it does. */
interface StoredContact extends Omit<NativeContact, 'birthday'> {
  containerId: string;
  birthday: NativeBirthday | null;
  middleName: string;
  note: string;
  photo: string;
  relations: string[];
}

interface FakeStoreOptions {
  /** False behaves like Android: no groups. */
  groups?: boolean;
  /** The id of the local container, or null for a phone without one. */
  localContainer?: string | null;
  /** Fields the phone cannot carry; by default none, and nickname and birthday without groups (Android). */
  unsupported?: readonly ('nickname' | 'birthday')[];
}

interface StoredGroup {
  name: string;
  containerId: string;
  members: Set<string>;
}

const namedIds = (writes: readonly (LabeledWrite | AddressWrite)[]): Set<string> =>
  new Set(writes.flatMap((write) => ('id' in write ? [write.id] : [])));

export class FakeContactStore implements ContactStore {
  access: StorePermission = 'granted';
  readonly contacts = new Map<string, StoredContact>();
  readonly storedGroups = new Map<string, StoredGroup>();
  readonly groups: ContactGroups | null;
  readonly unsupported: readonly ('nickname' | 'birthday')[];
  readonly calls = { read: 0, create: 0, patch: [] as { id: string; change: NativeChange }[], remove: [] as string[] };
  private localContainer: string | null;
  private counter = 0;

  constructor(options: FakeStoreOptions = {}) {
    this.localContainer = options.localContainer === undefined ? 'local' : options.localContainer;
    this.groups = options.groups === false ? null : this.makeGroups();
    this.unsupported = options.unsupported ?? (options.groups === false ? ['nickname', 'birthday'] : []);
  }

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}${this.counter}`;
  }

  setLocalContainer(id: string | null): void {
    this.localContainer = id;
  }

  private makeGroups(): ContactGroups {
    return {
      localContainer: () => Promise.resolve(this.localContainer),
      list: (containerId) =>
        Promise.resolve(
          [...this.storedGroups]
            .filter(([, group]) => group.containerId === containerId)
            .map(([id, group]): NativeGroup => ({ id, name: group.name })),
        ),
      create: (name, containerId) => {
        const id = this.nextId('g');
        this.storedGroups.set(id, { name, containerId, members: new Set() });
        return Promise.resolve(id);
      },
      rename: (id, name) => {
        const group = this.storedGroups.get(id);
        if (!group) return Promise.reject(new Error(`No group ${id}`));
        group.name = name;
        return Promise.resolve();
      },
      remove: (id) => {
        this.storedGroups.delete(id);
        return Promise.resolve();
      },
      members: (id) => Promise.resolve([...(this.storedGroups.get(id)?.members ?? [])]),
      addMember: (id, contactId) => {
        const group = this.storedGroups.get(id);
        if (!group) return Promise.reject(new Error(`No group ${id}`));
        group.members.add(contactId);
        return Promise.resolve();
      },
    };
  }

  groupId(name: string): string {
    const found = [...this.storedGroups].find(([, group]) => group.name === name);
    if (!found) throw new Error(`No group ${name}`);
    return found[0];
  }

  groupNames(): string[] {
    return [...this.storedGroups.values()].map((group) => group.name);
  }

  members(groupId: string): StoredContact[] {
    return [...(this.storedGroups.get(groupId)?.members ?? [])].flatMap((id) => this.contacts.get(id) ?? []);
  }

  /** The person adds a contact in the Contacts app (in the local container), optionally into a group. */
  addByUser(over: Partial<StoredContact> = {}, groupId?: string): string {
    const id = this.nextId('c');
    this.contacts.set(id, {
      id,
      containerId: this.localContainer ?? 'local',
      givenName: '',
      familyName: '',
      nickname: '',
      company: '',
      jobTitle: '',
      emails: [],
      phones: [],
      urls: [],
      addresses: [],
      birthday: null,
      middleName: '',
      note: '',
      photo: '',
      relations: [],
      ...over,
    });
    if (groupId !== undefined) this.storedGroups.get(groupId)?.members.add(id);
    return id;
  }

  /** The person edits a contact in the Contacts app. */
  editByUser(id: string, over: Partial<StoredContact>): void {
    const contact = this.contacts.get(id);
    if (!contact) throw new Error(`No contact ${id}`);
    Object.assign(contact, over);
  }

  /** The person deletes a contact in the Contacts app. */
  deleteByUser(id: string): void {
    this.contacts.delete(id);
    for (const group of this.storedGroups.values()) group.members.delete(id);
  }

  labeled(label: string, value: string): NativeLabeled {
    return { id: this.nextId('v'), label, value };
  }

  nativeAddress(over: Partial<NativeAddress> = {}): NativeAddress {
    return {
      id: this.nextId('a'),
      label: 'work',
      street: '',
      city: '',
      region: '',
      postalCode: '',
      country: '',
      ...over,
    };
  }

  permission(): Promise<StorePermission> {
    return Promise.resolve(this.access);
  }

  requestPermission(): Promise<StorePermission> {
    return Promise.resolve(this.access);
  }

  read(id: string): Promise<NativeContact | null> {
    this.calls.read += 1;
    const stored = this.contacts.get(id);
    if (!stored) return Promise.resolve(null);
    const {
      containerId: _container,
      middleName: _middle,
      note: _note,
      photo: _photo,
      relations: _relations,
      ...contact
    } = stored;
    const read = structuredClone(contact);
    if (this.unsupported.includes('nickname')) read.nickname = '';
    if (this.unsupported.includes('birthday')) read.birthday = null;
    return Promise.resolve(read);
  }

  create(draft: NativeDraft, placement: Placement | null): Promise<string> {
    this.calls.create += 1;
    const id = this.addByUser(
      {
        givenName: draft.givenName,
        familyName: draft.familyName,
        nickname: draft.nickname,
        company: draft.company,
        jobTitle: draft.jobTitle,
        emails: draft.emails.map((entry) => this.labeled(entry.label, entry.value)),
        phones: draft.phones.map((entry) => this.labeled(entry.label, entry.value)),
        urls: draft.urls.map((entry) => this.labeled(entry.label, entry.value)),
        addresses: draft.addresses.map((entry) => this.nativeAddress(entry)),
        birthday: draft.birthday,
      },
      placement?.groupId,
    );
    const stored = this.contacts.get(id);
    if (stored && placement) stored.containerId = placement.containerId;
    if (stored && this.unsupported.includes('nickname')) stored.nickname = '';
    if (stored && this.unsupported.includes('birthday')) stored.birthday = null;
    return Promise.resolve(id);
  }

  patch(id: string, change: NativeChange): Promise<void> {
    this.calls.patch.push({ id, change: structuredClone(change) });
    const contact = this.contacts.get(id);
    if (!contact) return Promise.reject(new Error(`No contact ${id}`));
    const { emails, phones, urls, addresses, ...scalars } = change;
    const unsupported: readonly string[] = this.unsupported;
    Object.assign(
      contact,
      Object.fromEntries(Object.entries(scalars).filter(([field]) => !unsupported.includes(field))),
    );
    if (emails) contact.emails = this.replaceLabeled(contact.emails, emails);
    if (phones) contact.phones = this.replaceLabeled(contact.phones, phones);
    if (urls) contact.urls = this.replaceLabeled(contact.urls, urls);
    if (addresses) {
      const named = namedIds(addresses);
      const added = addresses.flatMap((write) => ('id' in write ? [] : [this.nativeAddress(write)]));
      contact.addresses = [...contact.addresses.filter((entry) => named.has(entry.id)), ...added];
    }
    return Promise.resolve();
  }

  /** What the phone does with a patched list: the entries named by id stay in their order, the new ones follow. */
  private replaceLabeled(existing: readonly NativeLabeled[], writes: readonly LabeledWrite[]): NativeLabeled[] {
    const named = namedIds(writes);
    const added = writes.flatMap((write) => ('id' in write ? [] : [this.labeled(write.label, write.value)]));
    return [...existing.filter((entry) => named.has(entry.id)), ...added];
  }

  remove(id: string): Promise<void> {
    this.calls.remove.push(id);
    this.deleteByUser(id);
    return Promise.resolve();
  }
}
