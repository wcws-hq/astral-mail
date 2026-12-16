/** The server state the contacts screens read, and the mutations that change it. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSession } from '@/auth/session-store';
import {
  createBook,
  deleteBook,
  deleteCards,
  fetchBooks,
  fetchEntry,
  fetchGroupMembers,
  fetchHeaders,
  newCardId,
  queryBook,
  saveBook,
  saveCard,
  searchAllContacts,
  unsubscribeBook,
} from './api';
import type { Book } from './books';
import { buildCardPayload, type CardForm } from './card-form';
import { buildViewQuery, classifySearch, nextPageIds, placeCards, type CardSummary, type SortState } from './cards';
import { PERSIST, contactsKeys } from './keys';
import { buildListPayload, type ListForm } from './lists';

const MIN_SEARCH_TERM = 2;
const STALE_MS = 60_000;

/** The signed-in user's address books. */
export function useBooks() {
  const login = useSession((state) => state.session?.username ?? '');
  return useQuery({
    queryKey: contactsKeys.books(),
    queryFn: () => fetchBooks(login),
    enabled: login !== '',
    meta: PERSIST,
    staleTime: STALE_MS,
  });
}

interface LoadedList {
  cards: CardSummary[];
  total: number;
}

const NO_CARDS: LoadedList = { cards: [], total: 0 };

/**
 * Loads every card of a book: the first view answer, then pages of headers until the id list is exhausted, so a
 * sectioned list with an A-Z rail knows all of them.
 */
async function loadAllCards(book: Book, search: string, sort: SortState): Promise<LoadedList> {
  const mode = classifySearch(search, book);
  if (mode.mode === 'browse' || mode.mode === 'short') return NO_CARDS;
  const first = await queryBook(
    book,
    buildViewQuery({ value: mode.text, fields: book.searchFields, sort, partial: !book.isRemote }),
    mode.text,
  );
  let cards = first.cards;
  const { ids } = first;
  while (ids && ids.length > cards.length) {
    const more = await fetchHeaders(book.id, nextPageIds(ids, cards), mode.text);
    if (more.length === 0) break;
    cards = placeCards(ids, [...cards, ...more]);
  }
  return { cards, total: cards.length };
}

/**
 * The cards of a book, all pages. An empty search lists the book; classifySearch decides when the text is too short to
 * send or the book wants a search first (both give an empty list).
 */
export function useCardList(book: Book | undefined, search: string, sort: SortState) {
  const query = useQuery({
    queryKey: contactsKeys.list(book?.id ?? '', `${search.trim()}|${sort.field}|${sort.ascending ? 1 : 0}`),
    queryFn: () => loadAllCards(book as Book, search, sort),
    enabled: book !== undefined,
    meta: PERSIST,
    staleTime: STALE_MS,
  });
  const data = query.data ?? NO_CARDS;
  return {
    cards: data.cards,
    total: data.total,
    isLoading: query.isLoading,
    isRefetching: query.isRefetching,
    isError: query.isError,
    error: query.error,
    refetch: (): Promise<unknown> => query.refetch(),
  };
}

/** A card or a list. */
export function useCard(bookId: string | undefined, id: string | undefined) {
  return useQuery({
    queryKey: contactsKeys.entry(bookId ?? '', id ?? ''),
    queryFn: () => fetchEntry(bookId ?? '', id ?? ''),
    enabled: Boolean(bookId) && Boolean(id),
    meta: PERSIST,
    staleTime: STALE_MS,
  });
}

/** Members of a directory group. */
export function useGroupMembers(bookId: string | undefined, groupId: string | undefined) {
  return useQuery({
    queryKey: contactsKeys.members(bookId ?? '', groupId ?? ''),
    queryFn: () => fetchGroupMembers(bookId ?? '', groupId ?? ''),
    enabled: Boolean(bookId) && Boolean(groupId),
    staleTime: STALE_MS,
  });
}

/** Search across every address book (the composer's recipient search). */
export function useContactSearch(term: string) {
  const clean = term.trim();
  return useQuery({
    queryKey: contactsKeys.search(clean),
    queryFn: () => searchAllContacts(clean),
    enabled: clean.length >= MIN_SEARCH_TERM,
    staleTime: STALE_MS,
  });
}

function useInvalidating<TVariables, TResult>(mutationFn: (variables: TVariables) => Promise<TResult>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => client.invalidateQueries({ queryKey: contactsKeys.all }),
  });
}

/**
 * Saves a card. A new card (no id yet) first reserves its id, as the web editor does. When the server finds a similar
 * card it rejects with DuplicateCardError; call again with `ignoreDuplicate: true` to save anyway.
 */
export function useSaveCard() {
  return useInvalidating(
    async ({ bookId, form, ignoreDuplicate }: { bookId: string; form: CardForm; ignoreDuplicate?: boolean }) => {
      let target = form;
      if (form.id === '') {
        const reserved = await newCardId(bookId);
        target = { ...form, id: reserved.id, pid: reserved.pid };
      }
      return saveCard(target.pid, target.id, buildCardPayload(target, { ignoreDuplicate }));
    },
  );
}

/** Saves a contact list. */
export function useSaveList() {
  return useInvalidating(async ({ bookId, form }: { bookId: string; form: ListForm }) => {
    let target = form;
    if (form.id === '') {
      const reserved = await newCardId(bookId);
      target = { ...form, id: reserved.id, pid: reserved.pid };
    }
    return saveCard(target.pid, target.id, buildListPayload(target));
  });
}

export function useDeleteCards() {
  return useInvalidating(({ bookId, ids }: { bookId: string; ids: string[] }) => deleteCards(bookId, ids));
}

export function useCreateBook() {
  return useInvalidating((name: string) => createBook(name));
}

export function useSaveBook() {
  return useInvalidating(({ id, name, synchronize }: { id: string; name: string; synchronize?: boolean }) =>
    saveBook(id, { name, synchronize }),
  );
}

/** Deletes an own book, or unsubscribes from a shared one. */
export function useDeleteBook() {
  return useInvalidating((book: Pick<Book, 'id' | 'isSubscription'>) =>
    book.isSubscription ? unsubscribeBook(book.id) : deleteBook(book.id),
  );
}
