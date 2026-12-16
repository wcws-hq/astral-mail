/**
 * Contacts area: address books, cards and contact lists on top of SOGo's Contacts module.
 * Routes: #/contacts, #/contacts/<address book id>, #/contacts/<address book id>/<card id>.
 */
import { $, $$, debounce, html, on, render } from '../../core/dom.js';
import { languageTag } from '../../core/format.js';
import { iconize } from '../../core/icons.js';
import { getPreferences } from '../../core/prefs.js';
import { showError, showLoading, toast } from '../../core/ui.js';
import { widthQuery } from '../../core/ui-scale.js';
import { offersSynchronize } from './files.js';
import { createActions } from './actions.js';
import { pickBook } from './books.js';
import { MIN_SEARCH_LENGTH, nextSort, rangeKeys, toggleSelectAll, toggleSelection } from './cards.js';
import { createLoader } from './loader.js';
import { watchAvatarErrors } from './markup.js';
import { fetchBookProperties, fetchBooks } from './requests.js';
import { createState, filterCategories, selectedCards } from './state.js';
import { booksMarkup, headingMarkup, metricsMarkup } from './view-books.js';
import { detailMarkup, heroMarkup } from './view-detail.js';
import { bulkMarkup, emptyMarkup, filtersMarkup, footerMarkup, tableMarkup } from './view-list.js';

const SEARCH_DELAY_MS = 300;
const NARROW_QUERY = '(max-width: 1050px)';

const SCAFFOLD = html`<div class="page-heading" data-region="heading"></div>
  <div class="metrics-row" data-region="metrics"></div>
  <section class="surface-card contact-books" data-region="books" aria-label="Address books"></section>
  <div class="contact-layout">
    <section class="surface-card contact-main">
      <div class="contacts-toolbar">
        <h3 data-region="title">Contacts</h3>
        <label class="inline-search"><span data-icon="search" class="sm"></span><input type="search" id="contactSearch" placeholder="Find a contact..." aria-label="Search contacts" autocomplete="off"></label>
      </div>
      <div class="contact-filters" data-region="filters"></div>
      <div data-region="bulk"></div>
      <div data-region="list" aria-live="polite"></div>
      <div class="list-footer" data-region="footer"></div>
    </section>
    <aside class="surface-card contact-side-card" data-region="detail" aria-label="Contact details" tabindex="-1"></aside>
  </div>`;

/** Controller of the mounted area, and the sort chosen so far in this session. */
let active = null;
let rememberedSort;

function createController(container, ctx) {
  render(container, SCAFFOLD);
  iconize(container);
  const state = createState({ login: ctx.session.username, preferences: getPreferences(), sort: rememberedSort });
  const language = languageTag(state.preferences.defaults.SOGoLanguage);
  const region = (name) => $(`[data-region="${name}"]`, container);
  const search = () => $('#contactSearch', container);
  const href = (bookId, entryId) => (entryId ? ctx.href('contacts', bookId, entryId) : ctx.href('contacts', bookId));
  const draw = (name, markup) => {
    const host = region(name);
    render(host, markup);
    iconize(host);
  };

  const paint = {
    heading: () => {
      draw('heading', headingMarkup({ book: state.book }));
    },
    metrics: () => {
      draw('metrics', metricsMarkup({ books: state.books, book: state.book, total: state.list.total, categories: filterCategories(state) }));
    },
    books: () => {
      draw('books', booksMarkup({ books: state.books, book: state.book, href }));
      paint.heading();
      paint.metrics();
      region('title').textContent = state.book?.name ?? 'Contacts';
    },
    filters: () => {
      if (state.book) draw('filters', filtersMarkup({ book: state.book, query: state.query, categories: filterCategories(state) }));
    },
    bulk: () => {
      draw('bulk', bulkMarkup({ book: state.book, selected: selectedCards(state) }));
    },
    footer: () => {
      const { list, book } = state;
      const show = list.status === 'ready' && list.cards.length > 0;
      region('footer').hidden = !show;
      if (show) draw('footer', footerMarkup({ book, shown: list.cards.length, total: list.total, hasMore: Boolean(list.ids) && list.cards.length < list.ids.length, loadingMore: list.loadingMore }));
    },
    list: () => {
      const { list, book, query } = state;
      const host = region('list');
      const filtered = query.text !== '' || query.category !== '';
      if (list.status === 'loading') showLoading(host, 'Loading contacts');
      else if (list.status === 'error') showError(host, list.error, () => void loader.loadList());
      else if (list.status === 'prompt') draw('list', emptyMarkup({ icon: 'search', title: 'Search to browse this directory', text: `Type at least ${MIN_SEARCH_LENGTH} letters, or a single dot to list everyone.` }));
      else if (list.status === 'short') draw('list', emptyMarkup({ icon: 'search', title: 'Keep typing', text: `Enter at least ${MIN_SEARCH_LENGTH} characters to search.` }));
      else if (list.cards.length === 0) {
        draw(
          'list',
          filtered
            ? emptyMarkup({ icon: 'search', title: 'No matching contacts', text: 'Try a different search or clear the filters.' })
            : emptyMarkup({
                icon: 'users',
                title: 'No contacts here yet',
                text: book.can.create ? 'Add your first contact, or import a file from the address book menu.' : 'Nothing has been added to this address book yet.',
                action: book.can.create ? { label: 'Add contact', name: 'new-card' } : undefined,
              }),
        );
      } else {
        draw('list', tableMarkup({ cards: list.cards, query, selected: state.selected, activeKey: state.activeKey, href }));
      }
      paint.footer();
      paint.filters();
      paint.metrics();
      paint.bulk();
      if (!state.detail) paint.detail();
    },
    detail: () => {
      const side = region('detail');
      const opened = state.activeKey !== '';
      side.classList.toggle('is-open', opened);
      draw('detail', state.detail ? detailMarkup(state.detail, language) : heroMarkup({ book: state.book, total: state.list.total }));
      for (const row of $$('tr[data-key]', container)) row.classList.toggle('is-active', row.dataset.key === state.activeKey);
      if (opened && state.detail?.status !== 'loading' && widthQuery(NARROW_QUERY).matches) side.focus();
    },
  };

  const loader = createLoader({ state, paint, toast });
  const { handlers, changeCategory } = createActions({ state, ctx, paint, loader });

  /** Redraws everything that depends on the open book. */
  function paintBook() {
    paint.books();
    paint.filters();
    paint.bulk();
    paint.list();
    paint.detail();
  }

  async function openBook(book) {
    state.book = book;
    state.query = { ...state.query, text: '', category: '', fields: [...book.searchFields] };
    state.selected = new Set();
    state.activeKey = '';
    state.detail = null;
    state.list = { status: 'loading', cards: [], ids: null, total: 0, error: null, loadingMore: false };
    search().value = '';
    ctx.shell.clearSearch();
    paintBook();
    if (!book.isRemote && !state.syncOffered.has(book.id)) {
      fetchBookProperties(book.id).then(
        (template) => state.syncOffered.set(book.id, offersSynchronize(template)),
        () => state.syncOffered.set(book.id, false),
      );
    }
    await loader.loadList();
  }

  /** Brings the screen in line with the URL. */
  async function applyRoute(route) {
    const [bookId, entryId] = route.path;
    const target = pickBook(state.books, bookId, state.preferences.defaults.SOGoSelectedAddressBook);
    if (!target) return;
    if (bookId && bookId !== target.id) window.history.replaceState(null, '', href(target.id));
    if (state.book?.id !== target.id) await openBook(target);
    const wanted = entryId && bookId === target.id ? entryId : '';
    if (wanted && `${target.id}/${wanted}` !== state.activeKey) await loader.openEntry(target.id, wanted);
    else if (!wanted && state.activeKey) await loader.openEntry(target.id, '');
  }

  /* ----- search, filters and sorting ----- */

  const setText = (text) => {
    state.query = { ...state.query, text, category: '' };
    state.selected = new Set();
    void loader.loadList();
  };
  const typing = debounce(() => {
    setText(search().value.trim());
  }, SEARCH_DELAY_MS);
  on(container, 'input', '#contactSearch', typing);
  on(container, 'keydown', '#contactSearch', (event) => {
    if (event.key === 'Enter') {
      typing.cancel();
      setText(search().value.trim());
    }
  });
  const stopSearchHook = ctx.shell.onSearch((text) => {
    search().value = text;
    typing.cancel();
    setText(text);
  });

  const resort = (sort) => {
    state.query = { ...state.query, sort };
    rememberedSort = sort;
    paint.filters();
    void loader.loadList();
  };

  /* ----- events ----- */

  const local = {
    'toggle-direction': () => {
      resort({ ...state.query.sort, ascending: !state.query.sort.ascending });
    },
    'clear-selection': () => {
      state.selected = new Set();
      syncSelection();
    },
    'load-more': () => loader.loadMore(),
    'close-detail': () => {
      ctx.navigate(href(state.book.id));
    },
    'retry-detail': () => loader.openEntry(state.book.id, state.activeKey.slice(state.book.id.length + 1)),
  };

  const guard = async (task) => {
    try {
      await task();
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Something went wrong. Try again.', 'error');
    }
  };

  on(container, 'click', '[data-action]', (event, element) => {
    const handler = local[element.dataset.action] ?? handlers[element.dataset.action];
    if (!handler) return;
    event.preventDefault();
    void guard(() => handler(element));
  });
  on(container, 'click', '[data-category]', (_event, element) => {
    const category = state.query.category === element.dataset.category ? '' : element.dataset.category;
    state.query = { ...state.query, category, text: '' };
    state.selected = new Set();
    search().value = '';
    paint.filters();
    void loader.loadList();
  });
  on(container, 'click', '[data-scope]', (_event, element) => {
    const field = element.dataset.scope;
    const has = state.query.fields.includes(field);
    if (has && state.query.fields.length === 1) return;
    state.query = { ...state.query, fields: has ? state.query.fields.filter((entry) => entry !== field) : [...state.query.fields, field] };
    paint.filters();
    if (state.query.text !== '') void loader.loadList();
  });
  on(container, 'click', '[data-sort]', (_event, element) => {
    resort(nextSort(state.query.sort, element.dataset.sort));
  });
  on(container, 'change', '[data-sort-field]', (_event, element) => {
    resort({ field: element.value, ascending: state.query.sort.ascending });
  });
  on(container, 'click', '[data-remove-category]', (_event, element) => {
    void guard(() => changeCategory(element.dataset.removeCategory, false));
  });

  /** Shows the selection on the rows without redrawing the table, so keyboard focus stays where it is. */
  function syncSelection() {
    for (const row of $$('tr[data-key]', container)) {
      const selected = state.selected.has(row.dataset.key);
      row.classList.toggle('is-selected', selected);
      $('[data-select]', row).checked = selected;
    }
    const all = $('[data-select-all]', container);
    if (all) all.checked = state.list.cards.length > 0 && state.list.cards.every((card) => state.selected.has(card.key));
    paint.bulk();
  }

  on(container, 'click', '[data-select]', (event, element) => {
    const key = element.dataset.select;
    if (event.shiftKey && state.anchorKey) {
      state.selected = new Set([...state.selected, ...rangeKeys(state.list.cards, state.anchorKey, key)]);
    } else {
      state.selected = toggleSelection(state.selected, key);
      state.anchorKey = key;
    }
    syncSelection();
  });
  on(container, 'click', '[data-select-all]', () => {
    state.selected = toggleSelectAll(state.selected, state.list.cards);
    syncSelection();
  });
  on(container, 'click', 'tr[data-key]', (event, row) => {
    if (event.target instanceof Element && event.target.closest('a, button, input, label')) return;
    const card = state.list.cards.find((entry) => entry.key === row.dataset.key);
    if (card) ctx.navigate(href(card.bookId, card.id));
  });
  watchAvatarErrors(container);

  /** Loads the address books, then shows the one the URL names. */
  async function start() {
    try {
      state.books = await fetchBooks(state.login);
    } catch (error) {
      showError(container, error, () => {
        render(container, SCAFFOLD);
        iconize(container);
        void start();
      });
      return;
    }
    await applyRoute(ctx.route);
  }

  return {
    start,
    applyRoute,
    destroy() {
      typing.cancel();
      stopSearchHook();
      ctx.shell.clearSearch();
      state.listVersion += 1;
      state.entryVersion += 1;
    },
  };
}

/**
 * Mounts the area.
 * @param {HTMLElement} container
 * @param {object} ctx
 */
export async function mount(container, ctx) {
  const controller = createController(container, ctx);
  active = controller;
  await controller.start();
  return () => {
    controller.destroy();
    active = null;
  };
}

/**
 * Called by the router when only the URL changed (another address book or card).
 * @param {object} ctx
 */
export function update(ctx) {
  void active?.applyRoute(ctx.route);
}
