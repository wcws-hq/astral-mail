/**
 * Loads the card list and the open card into the state, ignoring answers that arrive after a newer request started.
 * `paint` is the set of functions that redraw one region of the page (see index.js).
 */
import { ApiError } from '../../core/api.js';
import { errorMessage } from '../../core/ui.js';
import { CATEGORY_SEARCH_FIELD, buildViewQuery, classifySearch, filterByCategory, nextPageIds, placeCards } from './cards.js';
import { certificateRows } from './card-form.js';
import { fetchCertificate, fetchEntry, fetchGroupMembers, fetchHeaders, queryBook } from './requests.js';
import { preferenceCategories } from './state.js';

const HTTP_NOT_FOUND = 404;
const NO_CARDS = { cards: [], ids: null, total: 0, error: null, loadingMore: false };

/** The search scope to send: the chosen fields, or none (the server then uses its own scope) when all or none are chosen. */
function scopeFor(book, fields) {
  const chosen = fields.filter((field) => book.searchFields.includes(field));
  return chosen.length === book.searchFields.length ? book.searchFields : chosen;
}

/**
 * @param {{state: ReturnType<typeof import('./state.js').createState>, paint: Record<string, () => void>, toast: (message: string, type?: string) => void}} app
 */
export function createLoader(app) {
  const { state, paint } = app;
  async function loadEverything(book, query, first, text) {
    let { ids, cards } = first;
    while (ids && ids.length > cards.length) {
      const pageIds = nextPageIds(ids, cards);
      const more = await fetchHeaders(book.id, pageIds, text);
      if (more.length === 0) break;
      cards = placeCards(ids, [...cards, ...more]);
    }
    return query.category === '' ? cards : filterByCategory(cards, query.category);
  }

  /** (Re)loads the card list for the current book and search. */
  async function loadList() {
    const { book, query } = state;
    state.listVersion += 1;
    const version = state.listVersion;
    const search = classifySearch(query.text, book);
    if (query.category === '' && (search.mode === 'browse' || search.mode === 'short')) {
      state.list = { ...NO_CARDS, status: search.mode === 'browse' ? 'prompt' : 'short' };
      state.selected = new Set();
      paint.list();
      return;
    }
    state.list = { ...state.list, status: state.list.cards.length > 0 && state.list.status === 'ready' ? 'ready' : 'loading', error: null };
    paint.list();
    const byCategory = query.category !== '';
    const body = buildViewQuery({
      value: byCategory ? query.category : search.text,
      fields: byCategory ? [CATEGORY_SEARCH_FIELD] : scopeFor(book, query.fields),
      sort: query.sort,
      partial: !book.isRemote,
    });
    try {
      const first = await queryBook(book, body, search.text);
      if (version !== state.listVersion) return;
      let { cards, ids, total } = first;
      if (byCategory) {
        cards = await loadEverything(book, query, first, search.text);
        if (version !== state.listVersion) return;
        ids = null;
        total = cards.length;
      }
      state.list = { status: 'ready', cards, ids, total, error: null, loadingMore: false };
      const keys = new Set(cards.map((card) => card.key));
      state.selected = new Set([...state.selected].filter((key) => keys.has(key)));
    } catch (error) {
      if (version !== state.listVersion) return;
      state.list = { ...NO_CARDS, status: 'error', error };
    }
    paint.list();
  }

  /** Loads the next page of a partial listing. */
  async function loadMore() {
    const { book, list } = state;
    if (!list.ids || list.loadingMore) return;
    const version = state.listVersion;
    state.list = { ...list, loadingMore: true };
    paint.footer();
    try {
      const more = await fetchHeaders(book.id, nextPageIds(list.ids, list.cards), state.query.text);
      if (version !== state.listVersion) return;
      state.list = { ...state.list, cards: placeCards(list.ids, [...list.cards, ...more]), loadingMore: false };
      paint.list();
    } catch (error) {
      if (version !== state.listVersion) return;
      state.list = { ...state.list, loadingMore: false };
      app.toast(errorMessage(error), 'error');
      paint.footer();
    }
  }

  function loadCertificate(version, bookId, card) {
    state.detail.certificate = { status: 'loading' };
    fetchCertificate(bookId, card.id).then(
      (data) => {
        if (version !== state.entryVersion) return;
        state.detail.certificate = { status: 'ready', emails: Array.isArray(data?.emails) ? data.emails : [], subject: certificateRows(data?.subject), issuer: certificateRows(data?.issuer) };
        paint.detail();
      },
      () => {
        if (version !== state.entryVersion) return;
        state.detail.certificate = { status: 'error' };
        paint.detail();
      },
    );
  }

  async function loadGroup(version, bookId, summary) {
    const expandable = Boolean(state.preferences.defaults.SOGoLDAPGroupExpansionEnabled);
    const list = { name: summary.name, nickname: '', description: summary.info, members: [] };
    const detail = { status: 'ready', bookId, canEdit: false, canErase: false, isGroup: true, list, groupAddress: summary.email ? [summary.email] : [], groupNote: 'The members of this group are not shown by the server.', raw: { open: false, status: 'idle', text: '' }, categoryChoices: [] };
    if (expandable) {
      try {
        list.members = await fetchGroupMembers(bookId, summary.id);
        detail.groupNote = 'This group has no members.';
      } catch {
        detail.groupNote = 'The members of this group could not be loaded.';
      }
    }
    if (version === state.entryVersion) state.detail = detail;
  }

  /**
   * Opens a card or list in the side panel, or closes the panel when no id is given.
   * @param {string} bookId
   * @param {string} entryId
   */
  async function openEntry(bookId, entryId) {
    state.entryVersion += 1;
    const version = state.entryVersion;
    if (!entryId) {
      state.activeKey = '';
      state.detail = null;
      paint.detail();
      return;
    }
    state.activeKey = `${bookId}/${entryId}`;
    state.detail = { status: 'loading', bookId, key: state.activeKey };
    paint.detail();
    const summary = state.list.cards.find((card) => card.key === state.activeKey);
    try {
      if (summary?.isGroup) {
        await loadGroup(version, bookId, summary);
      } else {
        const entry = await fetchEntry(bookId, entryId);
        if (version !== state.entryVersion) return;
        const base = { status: 'ready', bookId, key: state.activeKey, canEdit: state.book.can.edit, canErase: state.book.can.erase, isGroup: false, certificate: null, raw: { open: false, status: 'idle', text: '' } };
        state.detail = entry.kind === 'card' ? { ...base, card: entry.card, categoryChoices: [...new Set([...preferenceCategories(state), ...entry.card.allCategories])] } : { ...base, list: entry.list, categoryChoices: [] };
        if (entry.kind === 'card' && entry.card.hasCertificate) loadCertificate(version, bookId, entry.card);
      }
    } catch (error) {
      if (version !== state.entryVersion) return;
      const missing = error instanceof ApiError && error.status === HTTP_NOT_FOUND;
      state.detail = { status: 'error', bookId, key: state.activeKey, message: missing ? 'This contact could not be found. It may have been deleted.' : errorMessage(error) };
    }
    paint.detail();
  }

  return { loadList, loadMore, openEntry };
}
