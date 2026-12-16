/**
 * DOM-free model of the card's header: finding the address book card that belongs to an address and the lines the
 * header shows. The address book is searched book by book with the same request the Contacts page uses.
 */
import { buildViewQuery, DEFAULT_SORT } from '../cards.js';
import { emptyCard } from '../card-form.js';

/** The field SOGo's own address books search an address in (SoObjects/Contacts/SOGoContactGCSFolder.m searchFields). */
const MAIL_FIELD = 'c_mail';
/** Books searched at most. */
const MAX_BOOKS = 6;

/** Books worth searching: the user's own and shared ones, which list on request. Directories that need a search first are left out. */
export function searchableBooks(books) {
  return books.filter((book) => !book.isRemote && !book.listRequiresDot).slice(0, MAX_BOOKS);
}

/** Body of POST Contacts/<book>/view that finds cards by address. */
export function lookupQuery(book, email) {
  return buildViewQuery({ value: email, fields: book.searchFields.includes(MAIL_FIELD) ? [MAIL_FIELD] : book.searchFields, sort: DEFAULT_SORT, excludeLists: true });
}

/** The first card of a listing that has the address (a search matches parts of an address, so the exact one is picked). */
export function matchCard(cards, email) {
  return cards.find((card) => !card.isList && (card.email.toLowerCase() === email || card.emails.some((entry) => entry.value.toLowerCase() === email))) ?? null;
}

/**
 * What the header shows for a found card.
 * @param {object} card parsed card (card-form.js parseCard)
 * @param {{id: string, name: string, can: {edit: boolean}}} book
 */
export function describeContact(card, book) {
  return {
    cardId: card.id,
    bookId: book.id,
    bookName: book.name,
    canEdit: book.can.edit,
    name: card.name,
    work: [card.title, card.org].filter(Boolean).join(' at '),
    emails: card.emails.map((entry) => entry.value),
    phones: card.phones.map((entry) => entry.value),
    hasPhoto: card.hasPhoto,
  };
}

/** The book a new card goes in: the personal book when it accepts new cards, else the first book that does. */
export function pickWritableBook(books) {
  const writable = books.filter((book) => !book.isRemote && book.can.create);
  return writable.find((book) => book.id === 'personal') ?? writable[0] ?? null;
}

/** A blank card for "Add to contacts", with the name and address already filled in. */
export function seedCard(bookId, name, email) {
  const card = emptyCard(bookId);
  card.fullName = name && name.toLowerCase() !== email ? name : '';
  card.emails = [{ type: 'work', value: email }];
  return card;
}

/** The name to show before, or without, an address book card: the given name, else the address. */
export function shownName(name, email) {
  return name !== '' && name.toLowerCase() !== email ? name : email;
}

/** A tel: link target that keeps only characters a phone number can hold. */
export function telHref(phone) {
  const digits = String(phone).replace(/[^\d+*#,;]/g, '');
  return digits === '' ? '' : `tel:${digits}`;
}
