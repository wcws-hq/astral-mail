/** Markup of the page heading, the metrics row and the address book bar. */
import { html } from '../../core/dom.js';
import { groupBooks } from './books.js';

const BOOK_GROUPS = [
  { key: 'own', label: 'Your address books', icon: 'book' },
  { key: 'shared', label: 'Shared with you', icon: 'users' },
  { key: 'global', label: 'Global', icon: 'globe' },
];

/** Page heading with the primary actions for the open book. */
export function headingMarkup({ book }) {
  const canCreate = Boolean(book?.can.create);
  return html`<div>
      <div class="heading-title"><h1>Contacts</h1></div>
      <p>Address books and contact lists</p>
    </div>
    <div class="heading-actions">
      ${canCreate ? html`<button class="btn" type="button" data-action="new-list"><span data-icon="users"></span> New list</button>` : ''}
      ${canCreate ? html`<button class="btn primary" type="button" data-action="new-card"><span data-icon="plus"></span> Add contact</button>` : ''}
    </div>`;
}

/**
 * Three summary figures, all taken from data already loaded.
 * @param {{books: object[], book: object|null, total: number, categories: string[]}} state
 */
export function metricsMarkup({ books, book, total, categories }) {
  const scope = book ? (book.listRequiresDot && total === 0 ? 'search to browse' : `in ${book.name}`) : '';
  return html`<div class="metric"><div class="metric-icon"><span data-icon="book"></span></div><div><p>Address books</p><strong>${books.length}</strong><small>available to you</small></div></div>
    <div class="metric"><div class="metric-icon pink"><span data-icon="users"></span></div><div><p>Contacts</p><strong>${total}</strong><small>${scope}</small></div></div>
    <div class="metric"><div class="metric-icon cyan"><span data-icon="tag"></span></div><div><p>Categories</p><strong>${categories.length}</strong><small>to group people</small></div></div>`;
}

function chipMarkup(book, currentId, icon, href) {
  const active = book.id === currentId;
  return html`<a class="filter-chip book-chip ${active ? 'active' : ''}" href="${href(book.id)}" ${active ? html`aria-current="page"` : ''} title="${book.name}"><span data-icon="${icon}" class="sm"></span><span class="book-chip-name">${book.name}</span></a>`;
}

/**
 * The bar of address books with the actions that apply to the whole book.
 * @param {{books: object[], book: object|null, href: (id: string) => string}} state
 */
export function booksMarkup({ books, book, href }) {
  const groups = groupBooks(books);
  return html`<div class="books-bar">
    <nav class="books-groups" aria-label="Address books">
      ${BOOK_GROUPS.filter((group) => groups[group.key].length > 0).map(
        (group) => html`<div class="books-group"><span class="books-label">${group.label}</span>${groups[group.key].map((entry) => chipMarkup(entry, book?.id, group.icon, href))}</div>`,
      )}
    </nav>
    <div class="books-actions">
      <button type="button" class="icon-button outlined" data-action="new-book" aria-label="New address book" title="New address book"><span data-icon="folder-plus"></span></button>
      <button type="button" class="icon-button outlined" data-action="subscribe" aria-label="Subscribe to a shared address book" title="Subscribe to a shared address book"><span data-icon="users"></span></button>
      ${book && !book.isRemote ? html`<button type="button" class="icon-button outlined" data-action="book-menu" aria-label="Options for ${book.name}" aria-haspopup="menu" title="Address book options"><span data-icon="more"></span></button>` : ''}
    </div>
  </div>`;
}
