/**
 * Keyboard shortcuts and the command palette, wired to the page. app.js calls initProductivity(ctx) once at startup.
 *
 * Ctrl or Cmd K is caught in the capture phase and stopped there, so the palette wins over the search-box shortcut in
 * shell.js without that file changing. Single-key shortcuts ignore typing in fields, open dialogs and menus, and
 * anything with Ctrl, Cmd or Alt held, so they never fight the browser.
 */
import { displayName, findByType, flattenTree, folderTrail, isSelectable } from '../views/mail/folders.js';
import { runMailCommand } from '../views/mail/list-commands.js';
import { STARRED, folderSegments } from '../views/mail/route.js';
import { accounts, trees } from '../views/mail/store.js';
import { $ } from './dom.js';
import { iconize } from './icons.js';
import { SEARCH_ID, closePalette, isPaletteOpen, openPalette } from './palette.js';
import { parseHash } from './router.js';
import { logout } from './session.js';
import { setTheme } from './shell.js';
import { createSequenceMatcher, eventKey, isAlwaysOn, isTypingTarget, readShortcutsEnabled, writeShortcutsEnabled } from './shortcuts.js';
import { openShortcutsHelp } from './shortcuts-help.js';

const SEARCH_WAIT_MS = 4000;
const POLL_MS = 50;
const GO_TYPES = { 'go-inbox': 'inbox', 'go-drafts': 'draft', 'go-trash': 'trash' };
const GO_ITEMS = [
  { type: 'inbox', label: 'Inbox', icon: 'inbox' },
  { type: 'sent', label: 'Sent', icon: 'send' },
  { type: 'draft', label: 'Drafts', icon: 'pen-line' },
];
const ROUTES = [
  { area: 'calendar', label: 'Calendar', icon: 'calendar' },
  { area: 'contacts', label: 'Contacts', icon: 'users' },
  { area: 'settings', label: 'Settings', icon: 'settings' },
  { area: 'overview', label: 'Overview', icon: 'grid' },
];
/** Folders that already have a "Go to" entry of their own. */
const LISTED_TYPES = new Set(GO_ITEMS.map((item) => item.type));

const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '');
const modalOpen = () => document.querySelector('#modalRoot > *, #mailMenu, #profileMenu') !== null;

/** Polls until `test()` gives something, or gives up. */
function waitFor(test) {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      const found = test();
      if (found || Date.now() - started > SEARCH_WAIT_MS) resolve(found);
      else window.setTimeout(check, POLL_MS);
    };
    check();
  });
}

/**
 * @param {{navigate: (target: string) => void, href: (area: string, ...segments: (string|number)[]) => string, toast: Function}} ctx
 */
export function initProductivity(ctx) {
  let enabled = readShortcutsEnabled();
  const matcher = createSequenceMatcher();
  /** Sections are fetched once, after startup, so the palette can list every Settings section. */
  let settingsSections = [];
  void import('../views/settings/sections.js').then((module) => {
    settingsSections = module.GROUPS.flatMap((group) => group.sections.map((section) => ({ id: section.id, title: section.title, icon: section.icon })));
  }, () => undefined);

  const primaryRoots = () => trees().get('0') ?? [];

  function folderTarget(type) {
    const folder = findByType(primaryRoots(), type);
    if (folder) return ctx.href('mail', ...folderSegments(folder.accountId, folder.path));
    return type === 'inbox' ? ctx.href('mail', 'INBOX') : null;
  }

  function goToType(type) {
    const target = folderTarget(type);
    if (!target) {
      ctx.toast('That folder is not available.', 'error');
      return;
    }
    ctx.navigate(target);
  }

  function focusSearch() {
    const input = $('#globalSearch');
    if (!input) return false;
    if (getComputedStyle(input).display === 'none') input.closest('.search-box')?.click();
    input.focus();
    input.select();
    return true;
  }

  async function searchMail(text) {
    if (!$('#view #mailList')) {
      ctx.navigate(folderTarget('inbox') ?? ctx.href('mail', 'INBOX'));
      if (!(await waitFor(() => $('#view #mailList')))) return;
    }
    const input = $('#globalSearch');
    if (!input) return;
    input.value = text;
    // shell.js searches on Enter, so the palette goes through the same door as typing in the box.
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }

  function showHelp() {
    openShortcutsHelp({
      enabled,
      onToggle: (value) => {
        enabled = value;
        writeShortcutsEnabled(value);
      },
    });
  }

  /** Runs a shortcut action. Returns true when it did something. */
  function dispatch(action) {
    switch (action) {
      case 'compose':
        ctx.navigate(ctx.href('compose'));
        return true;
      case 'search': return focusSearch();
      case 'help':
        showHelp();
        return true;
      case 'go-starred':
        ctx.navigate(ctx.href('mail', STARRED));
        return true;
      case 'go-inbox':
      case 'go-drafts':
      case 'go-trash':
        goToType(GO_TYPES[action]);
        return true;
      default: return runMailCommand(action, { navigate: ctx.navigate });
    }
  }

  function paletteItems() {
    const dark = document.documentElement.dataset.theme === 'dark';
    const items = [
      { id: 'action:compose', label: 'Compose a new message', group: 'Actions', icon: 'pen-line', keywords: ['write', 'new', 'email'], run: () => dispatch('compose') },
    ];
    if ($('[data-tool="mark-all"]')) {
      items.push({ id: 'action:mark-all-read', label: 'Mark all as read', group: 'Actions', icon: 'check-circle', keywords: ['unread', 'folder'], run: () => $('[data-tool="mark-all"]')?.click() });
    }
    items.push(
      { id: 'action:theme', label: `Switch to ${dark ? 'light' : 'dark'} theme`, group: 'Actions', icon: dark ? 'sun' : 'moon', keywords: ['toggle', 'appearance', 'dark', 'light', 'mode'], run: () => setTheme(dark ? 'light' : 'dark') },
      { id: 'action:shortcuts', label: 'Keyboard shortcuts', group: 'Actions', icon: 'zap', keywords: ['keys', 'help', 'hotkeys'], run: showHelp },
      { id: 'action:signout', label: 'Sign out', group: 'Actions', icon: 'log-out', keywords: ['log out', 'logout', 'exit'], run: () => void logout() },
    );
    for (const entry of GO_ITEMS) {
      const target = folderTarget(entry.type);
      if (target) items.push({ id: `go:${entry.type}`, label: entry.label, group: 'Go to', icon: entry.icon, keywords: ['open', 'go to'], run: () => ctx.navigate(target) });
    }
    items.push({ id: 'go:starred', label: 'Starred', group: 'Go to', icon: 'star', keywords: ['open', 'go to', 'flagged'], run: () => dispatch('go-starred') });
    for (const entry of ROUTES) items.push({ id: `go:${entry.area}`, label: entry.label, group: 'Go to', icon: entry.icon, keywords: ['open', 'go to'], run: () => ctx.navigate(ctx.href(entry.area)) });
    const many = accounts().length > 1;
    for (const account of accounts()) {
      for (const node of flattenTree(trees().get(account.id) ?? [], true)) {
        if (!isSelectable(node) || (account.id === '0' && LISTED_TYPES.has(node.type))) continue;
        const parent = node.parent ? folderTrail(node.parent) : '';
        items.push({
          id: `folder:${node.id}`,
          label: displayName(node),
          group: 'Folders',
          icon: 'folder',
          hint: many ? `${account.name}${parent ? ` / ${parent}` : ''}` : parent,
          keywords: ['folder', 'mailbox'],
          run: () => ctx.navigate(ctx.href('mail', ...folderSegments(node.accountId, node.path))),
        });
      }
    }
    for (const section of settingsSections) {
      items.push({ id: `settings:${section.id}`, label: section.title, group: 'Settings', icon: section.icon, hint: 'Settings', keywords: ['settings', 'preferences'], run: () => ctx.navigate(ctx.href('settings', section.id)) });
    }
    return items;
  }

  const searchItem = (text) => ({ id: SEARCH_ID, label: `Search mail for "${text}"`, group: 'Search', icon: 'search', run: () => void searchMail(text) });
  const showPalette = () => openPalette({ getItems: paletteItems, searchItem });

  // Capture phase, first on the document: the palette replaces shell.js's Ctrl or Cmd K.
  document.addEventListener('keydown', (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return;
    if (isPaletteOpen()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      closePalette();
    } else if (!modalOpen()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      showPalette();
    }
  }, true);

  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return;
    const key = eventKey(event);
    if (key === null) return;
    if (isTypingTarget(event.target instanceof Element ? event.target : document.activeElement) || modalOpen()) {
      matcher.reset();
      return;
    }
    const result = matcher.feed(key, event.timeStamp);
    if (result.status === 'pending') {
      event.preventDefault();
      return;
    }
    if (result.status !== 'match') return;
    if (!enabled && !isAlwaysOn(result.action)) return;
    // The composer is for typing: only the help key works there.
    if (parseHash().area === 'compose' && result.action !== 'help') return;
    if (dispatch(result.action)) event.preventDefault();
  });

  // A visible way in for touch screens and for people who do not know the key.
  const toggle = $('[data-theme-toggle]');
  if (toggle?.parentElement && !$('[data-palette-open]')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon-button outlined';
    button.dataset.paletteOpen = '';
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-label', 'Quick actions');
    button.title = `Quick actions (${isMac() ? 'Cmd' : 'Ctrl'} K)`;
    button.innerHTML = '<span data-icon="zap"></span>';
    toggle.parentElement.insertBefore(button, toggle);
    iconize(button);
    button.addEventListener('click', showPalette);
  }
}
