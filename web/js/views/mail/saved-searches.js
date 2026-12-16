/**
 * Saved searches. Kept in settings.AstralMail.savedSearches because SOGo has no saved searches. An entry is
 * {id, name, query, scope, accountId, path}: the text typed in the search box, the "Search in" scope of the mail list
 * (query.js SEARCH_SCOPES) and the folder the list was showing. Pure and DOM-free.
 */
import { SEARCH_SCOPES, MIN_SEARCH_LENGTH } from './query.js';

export const SAVED_SEARCHES_PATH = 'savedSearches';
export const MAX_SAVED_SEARCHES = 25;
const MAX_NAME = 60;
const MAX_QUERY = 200;
const SCOPE_IDS = new Set(SEARCH_SCOPES.map((scope) => scope.id));
const DEFAULT_SCOPE = 'subject_or_from';

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** True when the search box text is long enough for the list to search with it. */
export const isSearchable = (query) => String(query).trim().length >= MIN_SEARCH_LENGTH;

/** Readable "Subject or sender" for a scope id. */
export function scopeLabel(scope) {
  return SEARCH_SCOPES.find((entry) => entry.id === scope)?.label ?? SEARCH_SCOPES[0].label;
}

function normalizeEntry(raw) {
  if (!isRecord(raw)) return null;
  const id = text(raw.id, 64);
  const query = text(raw.query, MAX_QUERY);
  if (id === '' || !isSearchable(query)) return null;
  return {
    id,
    name: text(raw.name, MAX_NAME) || query.slice(0, MAX_NAME),
    query,
    scope: SCOPE_IDS.has(raw.scope) ? raw.scope : DEFAULT_SCOPE,
    accountId: text(String(raw.accountId ?? '0'), 12) || '0',
    path: text(raw.path, 500) || 'INBOX',
  };
}

/** Clean list: invalid entries and repeated ids dropped, at most MAX_SAVED_SEARCHES. */
export function normalizeSearches(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const entry = normalizeEntry(item);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry);
    if (out.length === MAX_SAVED_SEARCHES) break;
  }
  return out;
}

/**
 * @returns {{ok: true, list: object[], entry: object} | {ok: false, reason: string}}
 * Saving the same query, scope and folder again renames the existing entry instead of adding a duplicate.
 */
export function addSearch(list, input, makeId) {
  const entry = normalizeEntry({ ...input, id: 'pending' });
  if (!entry) return { ok: false, reason: `Type at least ${MIN_SEARCH_LENGTH} characters to save a search.` };
  const same = list.find((item) => item.query === entry.query && item.scope === entry.scope && item.accountId === entry.accountId && item.path === entry.path);
  if (same) {
    const renamed = { ...same, name: entry.name };
    return { ok: true, list: list.map((item) => (item.id === same.id ? renamed : item)), entry: renamed };
  }
  if (list.length >= MAX_SAVED_SEARCHES) return { ok: false, reason: `You can keep up to ${MAX_SAVED_SEARCHES} saved searches. Delete one first.` };
  const added = { ...entry, id: makeId() };
  return { ok: true, list: [...list, added], entry: added };
}

/** List with the entry renamed; a blank name keeps the old one. */
export function renameSearch(list, id, name) {
  const clean = text(name, MAX_NAME);
  if (clean === '') return list;
  return list.map((item) => (item.id === id ? { ...item, name: clean } : item));
}

export function removeSearch(list, id) {
  return list.filter((item) => item.id !== id);
}

/** One line for a list row: the query and where it searches. */
export function describeSearch(entry) {
  return `${entry.query} in ${scopeLabel(entry.scope).toLowerCase()}`;
}
