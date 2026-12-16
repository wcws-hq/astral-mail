/**
 * Keyboard commands for the mail list and the message view. They drive the screens the way a pointer would: they move
 * focus between the list rows and click the buttons that list.js and message-view.js already render, so every command
 * goes through the same code (confirmations, optimistic updates, unread counts) as the buttons.
 *
 * DOM hooks relied on (all rendered by list.js and message-view.js):
 *   #mailList .mail-row[data-key] with a [data-select] button inside, and a row click that opens the message;
 *   #listToolbar [data-bulk="archive|delete|star|read|unread|clear"] once something is selected;
 *   #mailPreview and .message-layout, each with a toolbar of [data-act="reply|replyall|forward|star|archive|delete|more"];
 *   .back-link on the full message page; [data-sentinel] at the end of a partly loaded list.
 */
import { $, $$ } from '../../core/dom.js';
import { flattenTree } from './folders.js';
import { trees } from './store.js';

const KEY_SPLIT = ':';
/** How long after a command the list is watched for redraws that drop keyboard focus. */
const WATCH_MS = 4000;
const MENU = '#mailMenu';

/** Index after moving `delta` rows from `current` (-1 when no row is current), clamped to the list. -1 for an empty list. */
export function stepIndex(current, length, delta) {
  if (length <= 0) return -1;
  if (current < 0) return 0;
  return Math.min(length - 1, Math.max(0, current + delta));
}

/** Splits a row key ("<folder id>:<uid>") from list.js into its folder id and uid. */
export function parseRowKey(key) {
  const at = String(key).lastIndexOf(KEY_SPLIT);
  const uid = Number(String(key).slice(at + 1));
  if (at <= 0 || !Number.isInteger(uid)) return null;
  return { folderId: String(key).slice(0, at), uid };
}

/** The composer route for answering a message (same address message-view.js builds). */
export function replyRoute(kind, folder, uid) {
  return `#/compose?action=${kind}&account=${encodeURIComponent(folder.accountId)}&folder=${encodeURIComponent(folder.path)}&uid=${uid}`;
}

let cursorKey = '';
let cursorIndex = 0;
let watcher = null;

const listElement = () => $('#view #mailList');
const pageElement = () => $('#view .message-layout');
const rowsOf = (list) => $$('.mail-row[data-key]:not(.skeleton)', list);

function rowForKey(list, key) {
  return rowsOf(list).find((row) => row.dataset.key === key) ?? null;
}

/**
 * The row commands act on: the focused one, else the one open in the reading pane, else the one last used. The open
 * message comes before the remembered row because a message opened with the pointer is newer than the last key command.
 */
function currentRow(list) {
  const focused = document.activeElement instanceof Element ? document.activeElement.closest('.mail-row[data-key]') : null;
  if (focused && list.contains(focused)) return focused;
  return $('.mail-row.selected[data-key]', list) ?? rowForKey(list, cursorKey);
}

function setCursor(list, row) {
  cursorKey = row.dataset.key ?? '';
  cursorIndex = rowsOf(list).indexOf(row);
}

/** Puts focus back on the cursor row (or the row now at its place when it is gone, after an archive or delete). */
function restoreCursor() {
  const list = listElement();
  if (!list) return;
  const rows = rowsOf(list);
  const row = rowForKey(list, cursorKey) ?? rows[Math.min(cursorIndex, rows.length - 1)];
  if (row) {
    setCursor(list, row);
    row.focus({ preventScroll: false });
  }
}

/**
 * For a few seconds, whenever a redraw drops focus to the page body, move it back to the cursor row. A press of the
 * pointer ends the watch: the person has taken over with it, and a message they open must keep the next key command.
 */
function watchFocus(list) {
  stopWatching();
  const observer = new MutationObserver(() => {
    if (document.activeElement === document.body || document.activeElement === null) restoreCursor();
  });
  observer.observe(list, { childList: true, subtree: true });
  watcher = { observer, timer: window.setTimeout(stopWatching, WATCH_MS) };
  document.addEventListener('pointerdown', stopWatching, true);
}

function stopWatching() {
  if (!watcher) return;
  watcher.observer.disconnect();
  window.clearTimeout(watcher.timer);
  document.removeEventListener('pointerdown', stopWatching, true);
  watcher = null;
}

function folderOfKey(key) {
  const parsed = parseRowKey(key);
  if (!parsed) return null;
  for (const roots of trees().values()) {
    const folder = flattenTree(roots, true).find((node) => node.id === parsed.folderId);
    if (folder) return { folder, uid: parsed.uid };
  }
  return null;
}

function move(delta) {
  const list = listElement();
  if (!list) return false;
  const rows = rowsOf(list);
  const current = currentRow(list);
  const index = stepIndex(current ? rows.indexOf(current) : -1, rows.length, delta);
  const next = rows[index];
  if (!next) return true;
  const previewOpen = Boolean($('#mailPreview .msg')) && Boolean($('.mail-row.selected', list));
  setCursor(list, next);
  next.focus();
  // Reaching the end of a partly loaded list asks for the next page.
  if (index === rows.length - 1) $('[data-sentinel]', list)?.scrollIntoView({ block: 'nearest' });
  // With a message already open beside the list, j and k read through the list.
  if (previewOpen && delta !== 0) next.click();
  return true;
}

function open() {
  const list = listElement();
  const row = list ? currentRow(list) : null;
  if (!row) return false;
  row.click();
  return true;
}

function back() {
  const link = $('.back-link', pageElement() ?? document.body);
  if (link && pageElement()) {
    link.click();
    return true;
  }
  const list = listElement();
  if (!list) return false;
  const row = currentRow(list) ?? rowsOf(list)[0];
  if (!row) return false;
  setCursor(list, row);
  row.focus();
  return true;
}

function toggleSelect() {
  const list = listElement();
  const row = list ? currentRow(list) : null;
  const button = row ? $('[data-select]', row) : null;
  if (!list || !row || !button) return false;
  setCursor(list, row);
  button.click();
  restoreCursor();
  return true;
}

function clearSelection() {
  const button = $('#listToolbar [data-bulk="clear"]');
  if (!button) return false;
  button.click();
  restoreCursor();
  return true;
}

/**
 * Runs a bulk toolbar action on the selected rows, or on the cursor row when nothing is selected. A row selected only
 * for this command is deselected again as soon as the request is under way (or the confirmation is answered).
 */
function bulkAction(kind) {
  const list = listElement();
  if (!list) return false;
  let temporary = '';
  if (!$('#listToolbar [data-bulk="clear"]')) {
    const row = currentRow(list);
    const select = row ? $('[data-select]', row) : null;
    if (!row || !select) return false;
    setCursor(list, row);
    temporary = row.dataset.key ?? '';
    select.click();
  }
  const button = $(`#listToolbar [data-bulk="${kind}"]`);
  if (!button) {
    if (temporary) deselect(temporary);
    return false;
  }
  watchFocus(list);
  button.click();
  const dialog = $('#modalRoot .modal-backdrop');
  if (dialog) {
    // The delete confirmation opens with Cancel focused; the command's key should lead to the answer in one more press.
    $('button.danger', dialog)?.focus();
    if (temporary) {
      new MutationObserver((records, observer) => {
        if (dialog.isConnected) return;
        observer.disconnect();
        deselect(temporary);
        restoreCursor();
      }).observe($('#modalRoot'), { childList: true });
    }
  } else {
    if (temporary) deselect(temporary);
    restoreCursor();
  }
  return true;
}

function deselect(key) {
  const list = listElement();
  const row = list ? rowForKey(list, key) : null;
  const selected = row?.getAttribute('aria-selected') === 'true';
  if (selected) $('[data-select]', row)?.click();
}

function answer(kind, navigate) {
  const page = pageElement();
  if (page) {
    const button = $(`[data-act="${kind}"]`, page);
    if (!button) return false;
    button.click();
    return true;
  }
  const list = listElement();
  const row = list ? currentRow(list) : null;
  const target = row ? folderOfKey(row.dataset.key ?? '') : null;
  if (!target) return false;
  navigate(replyRoute(kind, target.folder, target.uid));
  return true;
}

/** Click a message toolbar button in the full message page. Returns null when there is no such page or button. */
function pageButton(act) {
  const page = pageElement();
  if (!page) return null;
  const button = $(`[data-act="${act}"]`, page);
  return button && !button.hidden ? button : undefined;
}

function pageAct(act) {
  const button = pageButton(act);
  if (button === null) return null;
  if (!button) return false;
  button.click();
  return true;
}

/** Mark as read or unread from the full page: the toolbar's More menu holds the toggle, so open it and pick the entry. */
function pageRead(read) {
  const more = pageButton('more');
  if (!more) return more === null ? null : false;
  more.click();
  const menu = $(MENU);
  const entry = menu ? $$('button', menu).find((button) => button.textContent?.trim() === (read ? 'Mark as read' : 'Mark as unread')) : null;
  if (entry) entry.click();
  else menu?.remove();
  return true;
}

/**
 * Runs one mail command. Returns true when something handled it, so the caller can stop the key from doing anything else.
 * @param {string} action an action name from core/shortcuts.js
 * @param {{navigate: (target: string) => void}} env
 */
export function runMailCommand(action, env) {
  switch (action) {
    case 'next': return move(1);
    case 'previous': return move(-1);
    case 'open': return open();
    case 'back': return back();
    case 'select': return toggleSelect();
    case 'clear': return clearSelection();
    case 'reply':
    case 'replyall':
    case 'forward': return answer(action, env.navigate);
    case 'archive': return pageAct('archive') ?? bulkAction('archive');
    case 'delete': return pageAct('delete') ?? bulkAction('delete');
    case 'star': return pageAct('star') ?? bulkAction('star');
    case 'read': return pageRead(true) ?? bulkAction('read');
    case 'unread': return pageRead(false) ?? bulkAction('unread');
    default: return false;
  }
}
