import { book, sampleBooks } from './fixtures';
import { bookActions, bookGroups, bookSubtitle, pickWritableBook, writableBooks } from './books-model';

describe('book groups', () => {
  it('names own, shared and global books and leaves empty groups out', () => {
    const groups = bookGroups(sampleBooks());
    expect(groups.map((group) => group.title)).toEqual(['My address books', 'Shared with me', 'Directories']);
    expect(groups[0]?.books.map((entry) => entry.id)).toEqual(['personal', 'clients']);
    expect(bookGroups(sampleBooks().filter((entry) => entry.id === 'personal')).map((group) => group.title)).toEqual([
      'My address books',
    ]);
  });

  it('describes books in a line', () => {
    expect(bookSubtitle(book('personal'))).toBe('');
    expect(bookSubtitle(book('team'))).toBe('Shared by sam@example.com');
    expect(bookSubtitle(book('partners'))).toBe('Shared by sam@example.com, read only');
    expect(bookSubtitle(book('directory'))).toBe('Directory, search to see people');
  });
});

describe('managing books', () => {
  it('keeps the personal book, renames and deletes own books, and only leaves shared ones', () => {
    expect(bookActions(book('personal'))).toEqual({ rename: false, remove: null });
    expect(bookActions(book('clients'))).toEqual({ rename: true, remove: 'delete' });
    expect(bookActions(book('team'))).toEqual({ rename: false, remove: 'unsubscribe' });
    expect(bookActions(book('directory'))).toEqual({ rename: false, remove: null });
  });
});

describe('where a new contact goes', () => {
  it('offers only books that take new contacts', () => {
    expect(writableBooks(sampleBooks()).map((entry) => entry.id)).toEqual(['personal', 'clients', 'team']);
  });

  it('prefers the book on screen when it is writable, else the personal book', () => {
    expect(pickWritableBook(sampleBooks(), 'clients')?.id).toBe('clients');
    expect(pickWritableBook(sampleBooks(), 'partners')?.id).toBe('personal');
    expect(pickWritableBook(sampleBooks().filter((entry) => entry.id === 'partners'))).toBeUndefined();
  });
});
