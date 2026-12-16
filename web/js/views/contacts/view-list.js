/** Markup of the filters, the selection bar, the card table and its footer. */
import { html } from '../../core/dom.js';
import { CATEGORY_SEARCH_FIELD, SORT_FIELDS, searchFieldLabel } from './cards.js';
import { avatarMarkup, categoryPills, composeHref } from './markup.js';

/**
 * Sort, search scope and category filters.
 * @param {{book: object, query: {text: string, category: string, fields: string[], sort: {field: string, ascending: boolean}}, categories: string[]}} state
 */
export function filtersMarkup({ book, query, categories }) {
  const canFilterByCategory = book.searchFields.includes(CATEGORY_SEARCH_FIELD);
  const scope = book.searchFields.length > 1 ? book.searchFields : [];
  return html`${
    canFilterByCategory && categories.length > 0
      ? html`<div class="filter-row" role="group" aria-label="Filter by category">
          <span class="filter-label">Category</span>
          <button type="button" class="filter-chip ${query.category === '' ? 'active' : ''}" data-category="" aria-pressed="${query.category === ''}">All</button>
          ${categories.map((name) => html`<button type="button" class="filter-chip ${query.category === name ? 'active' : ''}" data-category="${name}" aria-pressed="${query.category === name}">${name}</button>`)}
        </div>`
      : ''
  }
  <div class="filter-row filter-tools">
    ${
      scope.length > 0
        ? html`<div class="filter-group" role="group" aria-label="Search in"><span class="filter-label">Search in</span>${scope.map((field) => {
            const on = query.fields.includes(field);
            return html`<button type="button" class="filter-chip ${on ? 'active' : ''}" data-scope="${field}" aria-pressed="${on}">${searchFieldLabel(field)}</button>`;
          })}</div>`
        : ''
    }
    <div class="filter-group sort-group">
      <label class="filter-label" for="contactSort">Sort by</label>
      <select id="contactSort" class="text-field sort-select" data-sort-field>${SORT_FIELDS.map((entry) => html`<option value="${entry.key}" ${entry.key === query.sort.field ? html`selected` : ''}>${entry.label}</option>`)}</select>
      <button type="button" class="icon-button outlined" data-action="toggle-direction" aria-label="${query.sort.ascending ? 'Ascending, switch to descending' : 'Descending, switch to ascending'}" title="${query.sort.ascending ? 'Ascending' : 'Descending'}"><span data-icon="${query.sort.ascending ? 'chevron-up' : 'chevron-down'}"></span></button>
    </div>
  </div>`;
}

/**
 * The bar shown while cards are selected.
 * @param {{book: object, selected: object[]}} state
 */
export function bulkMarkup({ book, selected }) {
  if (selected.length === 0) return html``;
  const onlyCards = selected.every((card) => !card.isList);
  return html`<div class="bulk-bar" role="toolbar" aria-label="Selected contacts">
    <button type="button" class="icon-button" data-action="clear-selection" aria-label="Clear selection" title="Clear selection"><span data-icon="x"></span></button>
    <b>${selected.length} selected</b>
    <span class="bulk-spacer"></span>
    <button type="button" class="btn small" data-action="write-selected" aria-haspopup="menu"><span data-icon="mail"></span> Write</button>
    ${book.isRemote ? '' : html`<button type="button" class="btn small" data-action="list-from-selected"><span data-icon="users"></span> New list</button>`}
    ${onlyCards ? html`<button type="button" class="btn small" data-action="copy-selected" aria-haspopup="menu"><span data-icon="copy"></span> Copy to</button>` : ''}
    ${onlyCards && book.can.erase ? html`<button type="button" class="btn small" data-action="move-selected" aria-haspopup="menu"><span data-icon="folder"></span> Move to</button>` : ''}
    ${book.isRemote ? '' : html`<button type="button" class="btn small" data-action="export-selected"><span data-icon="download"></span> Export</button>`}
    ${book.can.erase ? html`<button type="button" class="btn small danger" data-action="delete-selected"><span data-icon="trash"></span> Delete</button>` : ''}
  </div>`;
}

function sortHeader(query, field, label) {
  const active = query.sort.field === field;
  const direction = active ? (query.sort.ascending ? 'ascending' : 'descending') : 'none';
  return html`<th aria-sort="${direction}"><button type="button" class="th-sort" data-sort="${field}">${label}${active ? html`<span data-icon="${query.sort.ascending ? 'chevron-up' : 'chevron-down'}" class="xs"></span>` : ''}</button></th>`;
}

function rowMarkup(card, { activeKey, selected, href }) {
  const isSelected = selected.has(card.key);
  const detail = card.org || card.info;
  return html`<tr data-key="${card.key}" class="${card.key === activeKey ? 'is-active' : ''} ${isSelected ? 'is-selected' : ''}">
    <td class="col-select"><input type="checkbox" class="row-check" data-select="${card.key}" aria-label="Select ${card.name}" ${isSelected ? html`checked` : ''}></td>
    <td><div class="contact-identity">${avatarMarkup(card)}<div><a class="contact-name" href="${href(card.bookId, card.id)}" ${card.key === activeKey ? html`aria-current="true"` : ''}>${card.name}</a><small>${card.email}</small></div></div></td>
    <td class="col-role">${detail}</td>
    <td class="col-category">${card.isList ? html`<span class="contact-pill team">List</span>` : categoryPills(card.categories)}</td>
    <td class="col-actions">${card.email && !card.isList ? html`<a class="icon-button" href="${composeHref([card.email])}" aria-label="Write to ${card.name}" title="Write an email"><span data-icon="mail"></span></a>` : ''}</td>
  </tr>`;
}

/**
 * The card table.
 * @param {{cards: object[], query: object, selected: Set<string>, activeKey: string, href: (bookId: string, cardId: string) => string}} state
 */
export function tableMarkup({ cards, query, selected, activeKey, href }) {
  const allSelected = cards.length > 0 && cards.every((card) => selected.has(card.key));
  return html`<div class="table-scroll"><table class="contacts-table">
    <thead><tr>
      <th class="col-select"><input type="checkbox" class="row-check" data-select-all aria-label="Select all contacts" ${allSelected ? html`checked` : ''}></th>
      ${sortHeader(query, 'c_cn', 'Name')}
      ${sortHeader(query, 'c_o', 'Company')}
      <th class="col-category">Category</th>
      <th class="col-actions"><span class="visually-hidden">Actions</span></th>
    </tr></thead>
    <tbody>${cards.map((card) => rowMarkup(card, { activeKey, selected, href }))}</tbody>
  </table></div>`;
}

/**
 * Footer text and the "show more" button of a partial listing.
 * @param {{book: object, shown: number, total: number, hasMore: boolean, loadingMore: boolean}} state
 */
export function footerMarkup({ book, shown, total, hasMore, loadingMore }) {
  const noun = total === 1 ? 'contact' : 'contacts';
  return html`<span>${shown === total ? `${total} ${noun}` : `Showing ${shown} of ${total} contacts`} in ${book.name}</span>${
    hasMore ? html` <button type="button" class="btn small" data-action="load-more" ${loadingMore ? html`disabled aria-busy="true"` : ''}>Show more</button>` : ''
  }`;
}

/**
 * A message with an icon, used when the list has nothing to show.
 * @param {{icon: string, title: string, text?: string, action?: {label: string, name: string}}} content
 */
export function emptyMarkup({ icon, title, text = '', action }) {
  return html`<div class="empty-state"><span class="empty-icon"><span data-icon="${icon}"></span></span><b>${title}</b>${text ? html`<p>${text}</p>` : ''}${action ? html`<button type="button" class="btn primary small empty-action" data-action="${action.name}">${action.label}</button>` : ''}</div>`;
}
