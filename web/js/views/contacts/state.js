/** State of the Contacts area and the selectors over it. */
import { parseCategories, sortFromSettings } from './cards.js';

/**
 * @param {{login: string, preferences: {defaults: object, settings: object}, sort?: {field: string, ascending: boolean}}} options
 *   `sort` is the order chosen earlier in this session; SOGo saves the same on its server, but the copy of the settings loaded
 *   at sign-in does not change.
 */
export function createState({ login, preferences, sort }) {
  return {
    login,
    preferences,
    books: [],
    book: null,
    query: { text: '', category: '', fields: [], sort: sort ?? sortFromSettings(preferences.settings) },
    list: { status: 'loading', cards: [], ids: null, total: 0, error: null, loadingMore: false },
    selected: new Set(),
    anchorKey: '',
    activeKey: '',
    detail: null,
    /** Whether the server offers the synchronize flag, per book id (read from the properties template). */
    syncOffered: new Map(),
    listVersion: 0,
    entryVersion: 0,
  };
}

/** Cards of the list that are selected. */
export function selectedCards(state) {
  return state.list.cards.filter((card) => state.selected.has(card.key));
}

/** Category names from the user's preferences, plus any seen on the cards loaded now. */
export function filterCategories(state) {
  const fromPreferences = state.preferences.defaults.SOGoContactsCategories;
  const configured = Array.isArray(fromPreferences) ? fromPreferences : [];
  return parseCategories([...configured, ...state.list.cards.flatMap((card) => card.categories)]);
}

/** Category names SOGo lets the user pick from (the preference only). */
export function preferenceCategories(state) {
  return parseCategories(state.preferences.defaults.SOGoContactsCategories ?? []);
}
