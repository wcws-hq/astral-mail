/**
 * Saved searches in the interface. The list is stored by core/astral-settings.js (settings.AstralMail.savedSearches).
 * The search box and the "Search in" menu belong to the mail list, so a saved search is applied the way a person
 * would: open its folder, choose the scope, type the text in the shell's search box and press Enter (core/shell.js
 * onSearch).
 */
import { getAstralSetting, onAstralSettingChange, setAstralSetting } from '../../core/astral-settings.js';
import { $, html } from '../../core/dom.js';
import { href, navigate, parseHash } from '../../core/router.js';
import { openModal, toast } from '../../core/ui.js';
import { PRIMARY_ACCOUNT, folderSegments, parseMailRoute } from './route.js';
import { SAVED_SEARCHES_PATH, addSearch, isSearchable, normalizeSearches, removeSearch, renameSearch } from './saved-searches.js';
import { flattenTree } from './folders.js';
import { trees } from './store.js';

const MOUNT_WAIT_MS = 3000;
const POLL_MS = 50;

export const savedSearches = () => normalizeSearches(getAstralSetting(SAVED_SEARCHES_PATH, []));
const write = (list) => setAstralSetting(SAVED_SEARCHES_PATH, list);
const newId = () => (globalThis.crypto?.randomUUID?.() ?? `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);

export function onSavedSearchesChange(listener) {
  return onAstralSettingChange((segments) => {
    if (segments[0] === SAVED_SEARCHES_PATH) listener();
  });
}

/**
 * Where the mail list on screen searches ("Search in"), and how to choose it: the list registers itself here, because
 * only the classic layout has a scope select in the page (the Modern layout keeps the choice in its Filter menu).
 */
let listScope = null;

/**
 * Called by a mail list when it opens.
 * @param {{get: () => string, set: (scope: string) => void}} scope `set` ignores a scope the folder does not offer
 * @returns {() => void} unregisters it; the list calls it from its cleanup
 */
export function bindSearchScope(scope) {
  listScope = scope;
  return () => {
    if (listScope === scope) listScope = null;
  };
}

/** What the person is searching for right now, read from the search box and the list's scope; null when nothing searchable is typed. */
export function activeSearch() {
  const query = String($('#globalSearch')?.value ?? '').trim();
  if (!isSearchable(query)) return null;
  const route = parseHash();
  const target = route.area === 'mail'
    ? parseMailRoute(route.path, (accountId, path) => [...trees().values()].some((roots) => flattenTree(roots, true).some((node) => node.accountId === accountId && node.path === path)))
    : { kind: 'none' };
  const folder = target.kind === 'folder' || target.kind === 'message' ? { accountId: target.accountId, path: target.path } : { accountId: PRIMARY_ACCOUNT, path: 'INBOX' };
  const scope = listScope?.get();
  return { query, scope, ...folder };
}

function askName(title, value, confirm, onSubmit) {
  openModal({
    title,
    body: html`<label class="field-label" for="savedSearchName">Name</label><input id="savedSearchName" class="text-field" name="name" value="${value}" maxlength="60" autocomplete="off" required>`,
    actions: [
      { label: 'Cancel' },
      {
        label: confirm,
        kind: 'primary',
        onClick: (event, dialog) => {
          const name = String($('input[name="name"]', dialog.form).value).trim();
          if (name === '') throw new Error('Enter a name for this search.');
          onSubmit(name);
        },
      },
    ],
  });
}

/** Asks for a name and saves the search that is active now. */
export function promptSaveSearch() {
  const current = activeSearch();
  if (!current) {
    toast('Type a search first, then save it.', 'error');
    return;
  }
  askName('Save this search', current.query, 'Save search', (name) => {
    const result = addSearch(savedSearches(), { ...current, name }, newId);
    if (!result.ok) throw new Error(result.reason);
    write(result.list);
    toast('Search saved');
  });
}

export function promptRenameSearch(entry) {
  askName('Rename saved search', entry.name, 'Rename', (name) => write(renameSearch(savedSearches(), entry.id, name)));
}

export function deleteSearch(entry) {
  write(removeSearch(savedSearches(), entry.id));
  toast('Saved search deleted');
}

const sleep = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

/** Opens the entry's folder and runs the search in the mail list. */
export async function openSavedSearch(entry) {
  const target = href('mail', ...folderSegments(entry.accountId, entry.path));
  const previous = listScope;
  const navigating = window.location.hash !== target;
  if (navigating) navigate(target);
  const input = $('#globalSearch');
  // After a route change the list is rebuilt; wait for the new one. If it was never replaced, use the one on screen.
  for (let waited = 0; navigating && waited < MOUNT_WAIT_MS; waited += POLL_MS) {
    await sleep(POLL_MS);
    if (listScope && listScope !== previous) break;
  }
  if (!input || !listScope) {
    toast('The search could not be opened. Open the folder and search there.', 'error');
    return;
  }
  listScope.set(entry.scope);
  input.value = entry.query;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}

