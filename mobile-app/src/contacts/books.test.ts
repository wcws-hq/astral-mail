import { must } from '@/mail/test-support';
import {
  BOOK_KINDS,
  canDeleteBook,
  copyTargets,
  groupBooks,
  moveTargets,
  parseBooks,
  pickBook,
  validateBookName,
} from './books';

const LOGIN = 'demo@example.test';

const BOOK_LIST = {
  addressbooks: [
    {
      id: 'work',
      name: 'Work',
      owner: LOGIN,
      isEditable: 1,
      isRemote: 0,
      acls: { objectCreator: 1, objectEditor: 1, objectEraser: 1 },
      urls: { cardDavURL: 'https://m/SOGo/dav/demo@example.test/Contacts/work/' },
    },
    {
      id: 'personal',
      name: 'Personal Address Book',
      owner: LOGIN,
      isEditable: 1,
      isRemote: 0,
      synchronize: 1,
      acls: { objectCreator: 1, objectEditor: 1, objectEraser: 1 },
    },
    {
      id: 'alice_shared',
      name: 'Team',
      owner: 'alice@example.test',
      isEditable: 1,
      isRemote: 0,
      acls: { objectCreator: 0, objectEditor: 1, objectEraser: 0 },
      urls: { cardDavURL: 'https://m/SOGo/dav/alice@example.test/Contacts/shared/' },
    },
    {
      id: 'gal',
      name: 'Directory',
      owner: 'nobody',
      isEditable: 0,
      isRemote: 1,
      listRequiresDot: 1,
      acls: {},
      searchFields: ['name', 'mail'],
    },
  ],
};

describe('address books', () => {
  const books = parseBooks(BOOK_LIST, LOGIN);
  const byId = (id: string) =>
    must(
      books.find((book) => book.id === id),
      id,
    );

  it('orders own books (personal first), then shared, then global', () => {
    expect(books.map((book) => book.id)).toEqual(['personal', 'work', 'alice_shared', 'gal']);
    expect(books.map((book) => book.kind)).toEqual([
      BOOK_KINDS.own,
      BOOK_KINDS.own,
      BOOK_KINDS.shared,
      BOOK_KINDS.global,
    ]);
  });

  it('derives rights from ownership and ACLs, and read-only for global sources', () => {
    expect(byId('alice_shared').can).toEqual({ create: false, edit: true, erase: false });
    expect(byId('alice_shared').isSubscription).toBe(true);
    expect(byId('gal').can).toEqual({ create: false, edit: false, erase: false });
    expect(byId('gal').listRequiresDot).toBe(true);
    expect(byId('gal').searchFields).toEqual(['name', 'mail']);
    expect(byId('personal').can).toEqual({ create: true, edit: true, erase: true });
    expect(byId('personal').synchronize).toBe(true);
  });

  it('keeps the CardDAV url for the native accounts screen', () => {
    expect(byId('work').urls.cardDavURL).toBe('https://m/SOGo/dav/demo@example.test/Contacts/work/');
    expect(byId('personal').urls).toEqual({});
  });

  it('uses SOGo default search scope for own books and ignores malformed entries', () => {
    expect(byId('personal').searchFields).toEqual(['name', 'c_mail', 'c_categories', 'c_o']);
    expect(parseBooks({ addressbooks: [null, { name: 'x' }, { id: '' }] }, LOGIN)).toEqual([]);
    expect(parseBooks(undefined, LOGIN)).toEqual([]);
  });

  it('groups books for the side lists', () => {
    const groups = groupBooks(books);
    expect(groups.own).toHaveLength(2);
    expect(groups.shared).toHaveLength(1);
    expect(groups.global).toHaveLength(1);
  });

  it('picks the requested book, then the preferred one, then personal', () => {
    expect(pickBook(books, 'work', 'personal')?.id).toBe('work');
    expect(pickBook(books, 'missing', 'work')?.id).toBe('work');
    expect(pickBook(books, undefined, 'missing')?.id).toBe('personal');
    expect(pickBook([], undefined, undefined)).toBeUndefined();
  });

  it('offers copy targets with create rights and move targets only when erasing is allowed', () => {
    expect(copyTargets(books, byId('personal')).map((book) => book.id)).toEqual(['work']);
    expect(moveTargets(books, byId('personal')).map((book) => book.id)).toEqual(['work']);
    expect(moveTargets(books, byId('alice_shared'))).toEqual([]);
    expect(copyTargets(books, byId('alice_shared')).map((book) => book.id)).toEqual(['personal', 'work']);
    expect(copyTargets(books, byId('gal')).map((book) => book.id)).toEqual(['personal', 'work']);
  });

  it('validates book names', () => {
    expect(validateBookName('  ', books)).toMatch(/name/);
    expect(validateBookName('work', books)).toMatch(/already/);
    expect(validateBookName('work', books, 'work')).toBe('');
    expect(validateBookName('Clients', books)).toBe('');
    expect(validateBookName('x'.repeat(256), books)).toMatch(/at most/);
  });

  it('tells which books can be deleted', () => {
    expect(canDeleteBook(byId('personal'))).toBe(false);
    expect(canDeleteBook(byId('work'))).toBe(true);
    expect(canDeleteBook(byId('alice_shared'))).toBe(true);
    expect(canDeleteBook(byId('gal'))).toBe(false);
  });
});
