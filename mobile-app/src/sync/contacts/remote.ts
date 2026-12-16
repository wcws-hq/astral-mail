/**
 * The SOGo side of the contacts sync, as a RemoteAdapter over the app's own contacts API (src/contacts/api.ts, injected).
 *
 * Collections are the address books the person owns or has been given access to; the global directory (isRemote, for
 * example the company address list) is far too large and read only, so it is skipped. Contact lists and groups are
 * skipped too. A key is `<book id>/<card id>`.
 *
 * SOGo has no etag, so the listing signature is built from what the list rows carry (name parts, organisation, the main
 * email and phone, categories, all emails). Those fields do not cover addresses, urls or the birthday. Two signatures
 * make up for that:
 *
 *   sig = <header hash>|<content hash>
 *
 * - A light pass (`deep: false`) takes the content part from the record of the last sync: the signature only moves when
 *   the header moved, and a card whose header did not move is not read again.
 * - A deep pass reads every card in the listing and puts the hash of its canonical content there, so a change in any
 *   canonical field moves the signature. Only cards whose signature moved are then loaded by the engine, from the
 *   cards this pass already read.
 *
 * A signature that carries a '?' as content part says the content is unknown, which also differs from every known one.
 * After create and update the signature is '': the next pass loads the card once and compares by content.
 *
 * Because a light pass can miss a change of a card (an address, a url, the birthday), `update` compares the card it is
 * about to overwrite with the content both sides had after the last sync (the id map's base). When they differ, the item
 * is merged with the card as it is now before it is written, and the merged item is returned (so the engine passes it
 * on to the phone). A delete does not check: deleting a contact on the phone wins over such an unseen edit.
 */
import { DuplicateCardError, type Entry } from '@/contacts/api';
import type { Book } from '@/contacts/books';
import { buildCardPayload, emptyCard, type CardForm, type CardPayload } from '@/contacts/card-form';
import {
  buildViewQuery,
  DEFAULT_SORT,
  nextPageIds,
  type CardSummary,
  type ViewQuery,
  type ViewResult,
} from '@/contacts/cards';
import { ApiError } from '@/core/errors';
import { fingerprint } from '../core/canon';
import { isSessionFailure } from '../core/failure';
import { forEachLimited } from '../core/pool';
import type { RemoteAdapter, RemoteCollection, RemoteRow } from '../core/types';
import { SyncError } from '../feature';
import { mergeContacts, type CanonContact } from './canon';
import { applyCanon, cardToCanon } from './card-map';

/** The calls of src/contacts/api.ts this adapter makes. */
export interface ContactsApi {
  fetchBooks: (login: string) => Promise<Book[]>;
  queryBook: (book: { id: string }, query: ViewQuery) => Promise<ViewResult>;
  fetchHeaders: (bookId: string, ids: string[]) => Promise<CardSummary[]>;
  fetchEntry: (bookId: string, entryId: string) => Promise<Entry>;
  newCardId: (bookId: string) => Promise<{ id: string; pid: string }>;
  saveCard: (bookId: string, cardId: string, payload: CardPayload) => Promise<{ pid: string; id: string }>;
  deleteCards: (bookId: string, ids: string[]) => Promise<void>;
}

/** The part of an id map record the adapter reads. */
export interface KnownCard {
  remoteSig: string;
  base: CanonContact;
  baseHash: string;
}

export interface ContactsRemoteOptions {
  api: ContactsApi;
  /** The user name the address books are listed for. */
  login: string;
  /** Read every card of the listing and sign it by content. */
  deep: boolean;
  /** What the id map holds for a key (the last signature and the content both sides had after the last sync). */
  known: (key: string) => KnownCard | undefined;
  /** Cards read at once in a deep pass. */
  concurrency: number;
}

const HTTP_NOT_FOUND = 404;
const HTTP_FORBIDDEN = 403;
const UNKNOWN_CONTENT = '?';

export const cardKey = (bookId: string, cardId: string): string => `${bookId}/${cardId}`;

function splitKey(key: string): { bookId: string; cardId: string } {
  const slash = key.lastIndexOf('/');
  return { bookId: key.slice(0, slash), cardId: key.slice(slash + 1) };
}

const isNotFound = (error: unknown): boolean => error instanceof ApiError && error.status === HTTP_NOT_FOUND;

/** A refusal of the server to change a book the person only reads. */
async function allowed<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ApiError && error.status === HTTP_FORBIDDEN) {
      throw new SyncError('forbidden', 'You do not have permission to change this address book.');
    }
    throw error;
  }
}

function headerHash(card: CardSummary): string {
  return fingerprint([
    card.name,
    card.givenName,
    card.surname,
    card.org,
    card.email,
    card.phone,
    card.categories,
    card.emails.map((entry) => [entry.type, entry.value]),
  ]).slice(0, 16);
}

const contentHash = (item: CanonContact): string => fingerprint(item).slice(0, 16);

/** Every card header of a book: the first answer of the listing, then the pages of headers it names. */
async function listCards(api: ContactsApi, book: Book): Promise<CardSummary[]> {
  const first = await api.queryBook(book, buildViewQuery({ sort: DEFAULT_SORT, partial: true, excludeLists: true }));
  const cards = [...first.cards];
  const ids = first.ids;
  if (ids === null) return cards;
  const loaded = new Set(cards.map((card) => card.id));
  for (;;) {
    const next = nextPageIds(ids, cards);
    if (next.length === 0) return cards;
    const page = await api.fetchHeaders(book.id, next);
    const fresh = page.filter((card) => !loaded.has(card.id));
    if (fresh.length === 0) return cards;
    for (const card of fresh) loaded.add(card.id);
    cards.push(...fresh);
  }
}

export function createContactsRemote(options: ContactsRemoteOptions): RemoteAdapter<CanonContact> {
  const { api } = options;
  /** The cards a deep pass read and whose signature moved, until the engine asks for them. */
  const read = new Map<string, CanonContact>();

  const readCard = async (bookId: string, cardId: string): Promise<CanonContact | null> => {
    let entry: Entry;
    try {
      entry = await api.fetchEntry(bookId, cardId);
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
    return entry.kind === 'card' ? cardToCanon(entry.card) : null;
  };

  /** Reads the card back after a write, so the item returned is what the next read will give. */
  const readBack = async (bookId: string, cardId: string): Promise<CanonContact> => {
    const item = await readCard(bookId, cardId);
    if (item === null) throw new SyncError('unknown', 'The server did not return the contact it just saved.');
    return item;
  };

  const rowsOf = async (book: Book, cards: readonly CardSummary[]): Promise<RemoteRow[]> => {
    const rows: RemoteRow[] = [];
    const contacts = cards.filter((card) => !card.isList && !card.isGroup);
    if (!options.deep) {
      for (const card of contacts) {
        const key = cardKey(book.id, card.id);
        const header = headerHash(card);
        const known = options.known(key)?.remoteSig;
        const sig = known?.startsWith(`${header}|`) === true ? known : `${header}|${UNKNOWN_CONTENT}`;
        rows.push({ key, collection: book.id, sig });
      }
      return rows;
    }
    const sigs = new Map<string, string>();
    await forEachLimited(
      contacts,
      options.concurrency,
      async (card) => {
        const key = cardKey(book.id, card.id);
        const header = headerHash(card);
        try {
          const item = await readCard(book.id, card.id);
          if (item === null) return;
          const sig = `${header}|${contentHash(item)}`;
          sigs.set(key, sig);
          if (sig !== options.known(key)?.remoteSig) read.set(key, item);
        } catch (error) {
          if (isSessionFailure(error)) throw error;
          sigs.set(key, `${header}|${UNKNOWN_CONTENT}`);
        }
      },
      () => false,
    );
    for (const card of contacts) {
      const key = cardKey(book.id, card.id);
      const sig = sigs.get(key);
      if (sig !== undefined) rows.push({ key, collection: book.id, sig });
    }
    return rows;
  };

  const save = async (bookId: string, cardId: string, form: CardForm, checkDuplicates: boolean): Promise<void> => {
    await allowed(async () => {
      try {
        await api.saveCard(bookId, cardId, buildCardPayload(form, { ignoreDuplicate: !checkDuplicates }));
      } catch (error) {
        if (!(error instanceof DuplicateCardError)) throw error;
        await api.saveCard(bookId, cardId, buildCardPayload(form, { ignoreDuplicate: true }));
      }
    });
  };

  return {
    async list() {
      const books = (await api.fetchBooks(options.login)).filter((book) => !book.isRemote);
      const collections: RemoteCollection[] = books.map((book) => ({
        id: book.id,
        name: book.name,
        writable: book.can.create || book.can.edit || book.can.erase,
      }));
      const items: RemoteRow[] = [];
      for (const book of books) items.push(...(await rowsOf(book, await listCards(api, book))));
      return { items, collections };
    },

    async load(key) {
      const cached = read.get(key);
      if (cached) {
        read.delete(key);
        return cached;
      }
      const { bookId, cardId } = splitKey(key);
      return readCard(bookId, cardId);
    },

    async exists(key) {
      const { bookId, cardId } = splitKey(key);
      try {
        await api.fetchEntry(bookId, cardId);
        return true;
      } catch (error) {
        if (isNotFound(error)) return false;
        throw error;
      }
    },

    async create(collection, item) {
      const reserved = await allowed(() => api.newCardId(collection));
      if (reserved.pid !== collection) {
        throw new SyncError('forbidden', 'You do not have permission to add contacts to this address book.');
      }
      const form = { ...applyCanon(emptyCard(collection), item), id: reserved.id, pid: collection };
      await save(collection, reserved.id, form, true);
      return { key: cardKey(collection, reserved.id), sig: '', item: await readBack(collection, reserved.id) };
    },

    async update(key, item) {
      const { bookId, cardId } = splitKey(key);
      const entry = await api.fetchEntry(bookId, cardId);
      if (entry.kind !== 'card') throw new SyncError('unknown', 'This entry on the server is a list, not a contact.');
      // The listing may not have shown a change of the card (see the header comment): then the item is merged with
      // the card as it is now, as the engine would have done, instead of overwriting that change.
      const current = cardToCanon(entry.card);
      const record = options.known(key);
      const wanted =
        record !== undefined && fingerprint(current) !== record.baseHash
          ? mergeContacts(record.base, current, item).value
          : item;
      await save(bookId, cardId, { ...applyCanon(entry.card, wanted), id: cardId, pid: bookId }, false);
      return { sig: '', item: await readBack(bookId, cardId) };
    },

    async remove(key) {
      const { bookId, cardId } = splitKey(key);
      try {
        await allowed(() => api.deleteCards(bookId, [cardId]));
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    },
  };
}
