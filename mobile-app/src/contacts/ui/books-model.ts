/** What the address book sheet and the new-contact picker show about the books. */
import { canDeleteBook, groupBooks, pickBook, type Book } from '../books';

export interface BookGroup {
  title: string;
  books: Book[];
}

/** The books in the sheet: own, shared and global ones, each group named, empty groups left out. */
export function bookGroups(books: Book[]): BookGroup[] {
  const { own, shared, global } = groupBooks(books);
  return [
    { title: 'My address books', books: own },
    { title: 'Shared with me', books: shared },
    { title: 'Directories', books: global },
  ].filter((group) => group.books.length > 0);
}

/** One line under a book's name: who shared it, whether it can be changed, whether it needs a search. */
export function bookSubtitle(book: Book): string {
  if (book.isRemote) return book.listRequiresDot ? 'Directory, search to see people' : 'Directory';
  if (book.isSubscription) return book.can.edit ? `Shared by ${book.owner}` : `Shared by ${book.owner}, read only`;
  return '';
}

export interface BookActions {
  rename: boolean;
  /** Own books are deleted, a shared book is only left. */
  remove: 'delete' | 'unsubscribe' | null;
}

/** What can be done to a book: the personal one stays, own books are renamed and deleted, shared ones are left. */
export function bookActions(book: Book): BookActions {
  if (!canDeleteBook(book)) return { rename: false, remove: null };
  return { rename: book.isOwned, remove: book.isSubscription ? 'unsubscribe' : 'delete' };
}

/** Books a new contact can be saved in. */
export function writableBooks(books: Book[]): Book[] {
  return books.filter((book) => !book.isRemote && book.can.create);
}

/** The book a new contact goes to: the one on screen when it takes new contacts, else the first book that does. */
export function pickWritableBook(books: Book[], preferredId?: string): Book | undefined {
  const writable = writableBooks(books);
  return pickBook(writable, preferredId);
}
