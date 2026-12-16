/** Folder tree in the sidebar (#mailFolders) and the quota panel (#storagePanel). */
import { $, html, on, raw, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { href, navigate, parseHash } from '../../core/router.js';
import { accountById, accounts, ensureLoaded, isAccountExpanded, labels, quota, revealFolder, setAllFoldersExpanded, startPolling, stopPolling, subscribe, toggleExpanded, trees } from './store.js';
import { errorMessage } from '../../core/ui.js';
import { getPreferences } from '../../core/prefs.js';
import { FILTER_MIN_FOLDERS, displayName, filterFolders, findArchive, findByType, flattenTree, folderTrail, iconFor, isSelectable, matchRange } from './folders.js';
import { hiddenCount, subscribeHidden } from './hidden-folders.js';
import { pinnedFolders, separatorVisible } from './sidebar-pins.js';
import { PRIMARY_ACCOUNT, REMINDERS, SCHEDULED, STARRED, folderSegments, parseMailRoute } from './route.js';
import { colorDot, onFolderColorsChange, watchFolderColors } from './folder-color-ui.js';
import { confirmEmpty, openFolderMenu, openManageFolders, promptNewFolder } from './folder-dialogs.js';
import { WRITE_RULE_SEGMENT } from '../settings/model/nl-rules.js';
import { subscribedOnly } from '../settings/model/sharing.js';
import { checkSieveSupport, filtersHref, sieveSupport } from './filter-from-message.js';
import { openMenu } from './menu.js';
import { activeSearch, deleteSearch, onSavedSearchesChange, openSavedSearch, promptRenameSearch, promptSaveSearch, savedSearches } from './saved-search-ui.js';
import { describeSearch } from './saved-searches.js';
import { pendingScheduledCount, scheduledSendEnabled, startScheduledPolling, stopScheduledPolling, subscribeScheduled } from './scheduled-store.js';
import { reminderCount, startReminderWork, stopReminderWork, subscribeReminders } from './reminders-store.js';
import { labelDot } from './label-chips.js';
import { LABELS_CHANGED, requestLabelFilter } from './label-store.js';

const MAX_COUNT = 9999;
const TOP_TYPES = ['inbox', 'sent', 'draft', 'junk', 'trash'];
/** Rows are indented by their depth up to this level; deeper rows line up with it (the name stays readable) and show the full path on hover. */
const MAX_VISUAL_DEPTH = 5;

function currentTarget() {
  const route = parseHash();
  if (route.area !== 'mail') return { kind: 'none' };
  return parseMailRoute(route.path, (accountId, path) => flattenTree(trees().get(accountId) ?? [], true).some((node) => node.path === path));
}

function isActive(target, node) {
  return (target.kind === 'folder' || target.kind === 'message') && target.accountId === node.accountId && target.path === node.path;
}

function count(node) {
  if (!node.unseen) return '';
  return html`<span class="nav-count${node.type === 'inbox' ? ' strong' : ''}${node.type === 'junk' ? ' junk-count' : ''}" title="${node.unseen} unread">${Math.min(node.unseen, MAX_COUNT)}</span>`;
}

/** The label with the part that matches the filter text in a mark. */
function nameMarkup(label, query) {
  const range = matchRange(label, query);
  return range ? html`${label.slice(0, range[0])}<mark>${label.slice(range[0], range[1])}</mark>${label.slice(range[1])}` : label;
}

/**
 * One folder row. `open` is whether its subfolders are listed below it; `view.shown` is the set of folders a filter
 * keeps (null when no filter), in which rows have no expand arrow because the filter decides what is open.
 */
function link(node, target, depth, view, open) {
  const active = isActive(target, node);
  const folderHref = href('mail', ...folderSegments(node.accountId, node.path));
  const label = displayName(node);
  const selectable = isSelectable(node);
  const trail = folderTrail(node);
  const toggle = node.children.length > 0 && !view.shown
    ? html`<button type="button" class="tree-toggle" data-toggle-folder="${node.id}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} ${label}"><span data-icon="${open ? 'chevron-down' : 'chevron-right'}" class="xs"></span></button>`
    : html`<span class="tree-toggle-space"></span>`;
  return html`<div class="nav-folder${active ? ' is-active' : ''}" ${node.type === 'junk' ? raw('data-special="junk"') : ''} style="--depth:${Math.min(depth, MAX_VISUAL_DEPTH)}">
    ${depth > 0 || node.children.length > 0 ? toggle : ''}
    ${selectable
      ? html`<a class="nav-link${active ? ' active' : ''}" href="${folderHref}" title="${trail}" ${active ? raw('aria-current="page"') : ''} data-folder-link="${node.id}"><span data-icon="${iconFor(node)}"></span><span class="nav-name">${nameMarkup(label, view.query)}</span>${colorDot(node)}${count(node)}</a>`
      : html`<span class="nav-link nav-static" title="${trail}"><span data-icon="${iconFor(node)}"></span><span class="nav-name">${nameMarkup(label, view.query)}</span></span>`}
    ${selectable && node.type === 'junk' ? html`<button type="button" class="folder-empty" data-empty-folder="${node.id}" aria-label="Empty ${label}">Empty</button>` : ''}
    ${selectable ? html`<button type="button" class="folder-more" data-folder-menu="${node.id}" aria-label="Actions for ${label}" aria-haspopup="menu"><span data-icon="more" class="sm"></span></button>` : ''}
  </div>`;
}

/** Whether a folder's subfolders are listed: the filter decides while one is active, else the branch's own state. */
function isOpen(node, view) {
  return node.children.length > 0 && (view.shown ? node.children.some((child) => view.shown.has(child.id)) : node.expanded === true);
}

/** Rows for `nodes` and, below each, its subfolders when its branch is open (every level, however deep). */
function rows(nodes, target, depth, view) {
  return nodes.map((node) => {
    if (view.shown && !view.shown.has(node.id)) return '';
    const open = isOpen(node, view);
    return html`${link(node, target, depth, view, open)}${open ? rows(node.children, target, depth + 1, view) : ''}`;
  });
}

function filterBox(accountId, text, total) {
  return html`<div class="nav-filter"><span data-icon="search" class="sm"></span><input type="search" class="nav-filter-input" data-folder-filter="${accountId}" value="${text}" placeholder="Filter ${total} folders" aria-label="Filter folders" autocomplete="off" spellcheck="false"></div>`;
}

/**
 * Says why folders may be missing. With the list set to subscribed folders only, a note and a link to Manage folders; and after
 * Settings found unsubscribed folders, one quiet line that points there. Nothing here asks the server anything.
 */
function subscribedHint(accountId, only, hidden) {
  if (hidden > 0) return html`<p class="nav-hint nav-hidden-link">Some folders may be hidden. <a href="${href('settings', 'mail')}">Check in Settings</a></p>`;
  if (!only) return '';
  return html`<p class="nav-hint">Only subscribed folders are listed. <button type="button" class="link-button" data-manage-folders="${accountId}">Show or hide folders</button></p>`;
}

/**
 * One account's folders. The primary account's Inbox, Sent and Trash rows are pinned above the scrolling list (with the
 * folder filter, when there is one) in one sticky block: only those rows are pinned, so subfolders of an expanded Inbox, Sent
 * or Trash are listed in the scrolling list at the place the folder used to be, and Starred, Drafts, Scheduled, Reminders,
 * Archive and Spam scroll with the rest. `stuck` draws the line under the pinned block (the sidebar sets it from the scroll position).
 */
export function accountSection(account, roots, target, { multiple, filterText, subscribedOnly: onlySubscribed, hidden = 0, stuck = false }) {
  const primary = account.id === PRIMARY_ACCOUNT;
  const total = flattenTree(roots, true).length;
  const filtering = total > FILTER_MIN_FOLDERS;
  const found = filtering ? filterFolders(roots, filterText) : null;
  const view = { query: found ? filterText : '', shown: found ? found.shown : null };
  const top = TOP_TYPES.map((type) => roots.find((node) => node.type === type)).filter(Boolean);
  // A top-level Archive folder gets its own place under the system folders; one under the inbox stays where it is.
  const archive = findArchive(roots);
  const pinned = archive && roots.includes(archive) ? archive : null;
  const topIds = new Set([...top.map((node) => node.id), ...(pinned ? [pinned.id] : [])]);
  const rest = roots.filter((node) => !topIds.has(node.id));
  const pins = primary ? pinnedFolders(roots) : [];
  const pinIds = new Set(pins.map((node) => node.id));
  const pinView = { ...view, query: '' };
  // System folders (Inbox, Sent and so on) can have subfolders too: they are listed under the folder when it is expanded.
  // A pinned folder's own row is in the pinned block, so only its subfolders are listed here.
  const entry = (node) => (pinIds.has(node.id)
    ? (isOpen(node, view) ? rows(node.children, target, 1, view) : '')
    : rows([node], target, 0, view));
  const starred = primary
    ? html`<div class="nav-folder${target.kind === 'starred' ? ' is-active' : ''}"><span class="tree-toggle-space"></span><a class="nav-link${target.kind === 'starred' ? ' active' : ''}" href="${href('mail', STARRED)}" data-folder-link="starred"><span data-icon="star"></span><span class="nav-name">Starred</span></a></div>`
    : '';
  const waiting = pendingScheduledCount();
  const scheduled = primary && scheduledSendEnabled()
    ? html`<div class="nav-folder${target.kind === 'scheduled' ? ' is-active' : ''}"><span class="tree-toggle-space"></span><a class="nav-link${target.kind === 'scheduled' ? ' active' : ''}" href="${href('mail', SCHEDULED)}" data-folder-link="scheduled"><span data-icon="clock"></span><span class="nav-name">Scheduled</span>${waiting > 0 ? html`<span class="nav-count" title="${waiting} waiting to be sent">${waiting}</span>` : ''}</a></div>`
    : '';
  const needsAction = reminderCount();
  const reminders = primary
    ? html`<div class="nav-folder${target.kind === 'reminders' ? ' is-active' : ''}"><span class="tree-toggle-space"></span><a class="nav-link${target.kind === 'reminders' ? ' active' : ''}" href="${href('mail', REMINDERS)}" data-folder-link="reminders"><span data-icon="bell"></span><span class="nav-name">Reminders</span>${needsAction > 0 ? html`<span class="nav-count strong" title="${needsAction} need${needsAction === 1 ? 's' : ''} your attention">${needsAction}</span>` : ''}</a></div>`
    : '';
  const afterDrafts = [scheduled, reminders, pinned ? entry(pinned) : ''];
  const ordered = [];
  let placedStarred = false;
  let placedExtras = false;
  for (const node of top) {
    ordered.push(entry(node));
    if (node.type === 'inbox') {
      ordered.push(starred);
      placedStarred = true;
    }
    if (node.type === 'draft') {
      ordered.push(...afterDrafts);
      placedExtras = true;
    }
  }
  if (!placedStarred) ordered.push(starred);
  if (!placedExtras) ordered.push(...afterDrafts);
  const expanded = !multiple || isAccountExpanded(account.id);
  const matched = found ? found.matches.size : 0;
  const folderList = found
    ? matched === 0
      ? html`<div class="nav-note" role="status">No folder matches "${filterText.trim()}".</div>`
      : html`<div class="nav-filter-meta" role="status">${matched} ${matched === 1 ? 'folder matches' : 'folders match'}</div>${roots.map(entry)}`
    : html`${ordered}
        <div class="nav-sub-label nav-sticky"><span>FOLDERS</span><span class="nav-sub-actions"><button type="button" class="folder-more visible" data-new-folder="${account.id}" aria-label="New folder"><span data-icon="folder-plus" class="sm"></span></button><button type="button" class="folder-more visible" data-manage-folders="${account.id}" aria-label="Show or hide folders"><span data-icon="sliders" class="sm"></span></button><button type="button" class="folder-more visible" data-section-menu="${account.id}" aria-label="More folder actions" aria-haspopup="menu"><span data-icon="more" class="sm"></span></button></span></div>
        ${rows(rest, target, 0, view)}`;
  const topBlock = filtering || pins.length > 0
    ? html`<div class="nav-top nav-sticky${stuck ? ' is-stuck' : ''}" data-nav-top>${filtering ? filterBox(account.id, filterText, total) : ''}${pins.map((node) => link(node, target, 0, pinView, isOpen(node, view)))}</div>`
    : '';
  return html`<section class="nav-account" data-account="${account.id}">
    ${multiple ? html`<button type="button" class="nav-account-head" data-toggle-account="${account.id}" aria-expanded="${expanded}"><span data-icon="${expanded ? 'chevron-down' : 'chevron-right'}" class="xs"></span><span>${account.name}</span></button>` : ''}
    ${expanded
      ? html`<div class="nav-group-body">${topBlock}${folderList}${subscribedHint(account.id, onlySubscribed, hidden)}</div>`
      : ''}
  </section>`;
}

function savedSearchSection() {
  const list = savedSearches();
  if (list.length === 0) return '';
  return html`<section class="nav-saved" aria-label="Saved searches">
    <div class="nav-sub-label"><span>SAVED SEARCHES</span></div>
    ${list.map((entry) => html`<div class="nav-folder"><span class="tree-toggle-space"></span><a class="nav-link nav-saved-link" href="${href('mail', ...folderSegments(entry.accountId, entry.path))}" data-saved-search="${entry.id}" title="${describeSearch(entry)}"><span data-icon="search"></span><span class="nav-stack"><span class="nav-name">${entry.name}</span><small class="nav-meta">${describeSearch(entry)}</small></span></a><button type="button" class="folder-more" data-saved-menu="${entry.id}" aria-label="Actions for ${entry.name}" aria-haspopup="menu"><span data-icon="more" class="sm"></span></button></div>`)}
  </section>`;
}

const SIDEBAR_LABELS = 6;

/** The labels as a compact list: a colored dot and the name; choosing one shows only that label in the mail list. */
function labelSection(expanded) {
  const list = labels();
  if (list.length === 0) return '';
  const shown = expanded ? list : list.slice(0, SIDEBAR_LABELS);
  const hidden = list.length - shown.length;
  return html`<section class="nav-labels" aria-label="Labels">
    <div class="nav-sub-label"><span>LABELS</span><span class="nav-sub-actions"><button type="button" class="folder-more visible" data-manage-labels aria-label="Manage labels" title="Manage labels"><span data-icon="sliders" class="sm"></span></button></span></div>
    ${shown.map((label) => html`<div class="nav-folder"><span class="tree-toggle-space"></span><a class="nav-link nav-label-link" href="#/mail" data-label-filter="${label.id}" title="Show mail labeled ${label.name}">${labelDot(label.color)}<span class="nav-name">${label.name}</span></a></div>`)}
    ${list.length > SIDEBAR_LABELS ? html`<div class="nav-folder"><span class="tree-toggle-space"></span><button type="button" class="nav-link nav-label-more" data-labels-toggle aria-expanded="${expanded}">${expanded ? 'Show fewer' : `Show ${hidden} more`}</button></div>` : ''}
  </section>`;
}

function openSectionMenu(anchor, accountId, ctx) {
  const items = [];
  if (flattenTree(trees().get(accountId) ?? [], true).some((node) => node.children.length > 0)) {
    items.push(
      { label: 'Expand all folders', icon: 'chevron-down', onSelect: () => setAllFoldersExpanded(accountId, true) },
      { label: 'Collapse all folders', icon: 'chevron-up', onSelect: () => setAllFoldersExpanded(accountId, false) },
      'divider',
    );
  }
  items.push(
    { label: 'New folder', icon: 'folder-plus', onSelect: () => promptNewFolder({ accountId, path: '' }, ctx) },
    { label: 'Show or hide folders', icon: 'sliders', onSelect: () => openManageFolders(accountId) },
  );
  if (accountId !== PRIMARY_ACCOUNT) {
    openMenu(anchor, items);
    return;
  }
  if (activeSearch()) items.push('divider', { label: 'Save this search...', icon: 'search', onSelect: () => promptSaveSearch() });
  if (sieveSupport() !== false) {
    items.push('divider', { label: 'Manage filters', icon: 'filter', onSelect: () => navigate(filtersHref()) });
    items.push({ label: 'Write a filter in plain words', icon: 'sparkles', onSelect: () => navigate(href('settings', 'filters', WRITE_RULE_SEGMENT)) });
  }
  openMenu(anchor, items);
}

function renderStorage(panel) {
  const current = quota();
  if (!current) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  render(panel, html`<div class="storage-head"><span>Storage</span><b>${Math.round(current.percent)}%</b></div><div class="storage-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(current.percent)}" aria-label="Mailbox storage used"><span style="width:${Math.min(100, current.percent)}%"></span></div><small class="storage-label">${current.label}</small>`);
}

/**
 * Fills the sidebar folder list and keeps it current: folder changes, unread counts and the highlighted folder.
 * Unread counts are polled at the interval of SOGoRefreshViewCheck. Returns a cleanup function.
 */
export function mountSidebar(nav, ctx) {
  const panel = $('#storagePanel');
  let labelsExpanded = false;
  const filters = new Map();
  let stuck = false;
  const scroller = nav.closest('.nav-scroller');
  /** The sticky block's height, so the FOLDERS heading sticks right under it whatever the text size. */
  const heights = new ResizeObserver((entries) => {
    for (const entry of entries) entry.target.parentElement?.style.setProperty('--nav-top-h', `${entry.target.offsetHeight}px`);
  });
  const syncStuck = () => {
    const block = $('[data-nav-top]', nav);
    if (!block || !scroller) return;
    stuck = separatorVisible(block.getBoundingClientRect().top, scroller.getBoundingClientRect().top);
    for (const entry of nav.querySelectorAll('[data-nav-top]')) entry.classList.toggle('is-stuck', stuck);
  };
  const draw = () => {
    const target = currentTarget();
    const multiple = accounts().length > 1;
    const typing = document.activeElement instanceof HTMLInputElement && nav.contains(document.activeElement) && document.activeElement.dataset.folderFilter !== undefined ? document.activeElement : null;
    const caret = typing ? { account: typing.dataset.folderFilter, start: typing.selectionStart, end: typing.selectionEnd } : null;
    render(nav, html`${accounts().map((account) => accountSection(account, trees().get(account.id) ?? [], target, { multiple, filterText: filters.get(account.id) ?? '', subscribedOnly: subscribedOnly(getPreferences()), hidden: hiddenCount(account.id), stuck }))}${labelSection(labelsExpanded)}${savedSearchSection()}`);
    iconize(nav);
    heights.disconnect();
    for (const block of nav.querySelectorAll('[data-nav-top]')) heights.observe(block);
    if (caret) {
      const input = [...nav.querySelectorAll('[data-folder-filter]')].find((entry) => entry.dataset.folderFilter === caret.account);
      input?.focus();
      input?.setSelectionRange(caret.start, caret.end);
    }
    if (panel) renderStorage(panel);
  };
  // Opens the branches above the open folder (deep links, links from other screens) and brings its row into view.
  let followed = '';
  const follow = () => {
    const target = currentTarget();
    const inFolder = target.kind === 'folder' || target.kind === 'message';
    const revealed = inFolder && revealFolder(target.accountId, target.path);
    if (!revealed) draw();
    // Only a change of folder brings its row into view, so reading messages never moves the list under the pointer.
    const key = inFolder ? `${target.accountId}:${target.path}` : '';
    const moved = key !== followed;
    followed = key;
    const row = moved ? $('.nav-folder.is-active', nav) : null;
    const scroller = nav.closest('.nav-scroller');
    // A pinned row is always in view; any other row must also clear the pinned block that covers the top of the list.
    if (row && scroller && !row.closest('[data-nav-top]')) {
      const box = scroller.getBoundingClientRect();
      const at = row.getBoundingClientRect();
      const covered = $('[data-nav-top]', nav)?.getBoundingClientRect().bottom ?? box.top;
      if (at.top < Math.max(box.top, covered) || at.bottom > box.bottom) row.scrollIntoView({ block: 'center' });
    }
  };
  const offs = [
    subscribe(draw),
    subscribeHidden(draw),
    subscribeScheduled(draw),
    subscribeReminders(draw),
    on(nav, 'click', '[data-toggle-folder]', (event, button) => {
      event.preventDefault();
      toggleExpanded('folder', button.dataset.toggleFolder);
    }),
    on(nav, 'click', '[data-toggle-account]', (event, button) => {
      toggleExpanded('account', button.dataset.toggleAccount);
      event.preventDefault();
    }),
    on(nav, 'click', '[data-folder-menu]', (event, button) => {
      event.stopPropagation();
      const node = [...trees().values()].flatMap((roots) => flattenTree(roots, true)).find((entry) => entry.id === button.dataset.folderMenu);
      if (node) openFolderMenu(button, node, ctx);
    }),
    on(nav, 'click', '[data-new-folder]', (event, button) => {
      const account = accountById(button.dataset.newFolder);
      if (account) promptNewFolder({ accountId: account.id, path: '' }, ctx);
      event.preventDefault();
    }),
    on(nav, 'click', '[data-section-menu]', (event, button) => {
      event.preventDefault();
      event.stopPropagation();
      openSectionMenu(button, button.dataset.sectionMenu, ctx);
    }),
    on(nav, 'click', '[data-saved-search]', (event, link) => {
      event.preventDefault();
      const entry = savedSearches().find((item) => item.id === link.dataset.savedSearch);
      if (entry) void openSavedSearch(entry);
    }),
    on(nav, 'click', '[data-saved-menu]', (event, button) => {
      event.stopPropagation();
      const entry = savedSearches().find((item) => item.id === button.dataset.savedMenu);
      if (!entry) return;
      openMenu(button, [
        { label: 'Rename', icon: 'edit', onSelect: () => promptRenameSearch(entry) },
        { label: 'Delete', icon: 'trash', danger: true, onSelect: () => deleteSearch(entry) },
      ]);
    }),
    on(nav, 'click', '[data-empty-folder]', (event, button) => {
      event.preventDefault();
      event.stopPropagation();
      const node = [...trees().values()].flatMap((roots) => flattenTree(roots, true)).find((entry) => entry.id === button.dataset.emptyFolder);
      if (node) void confirmEmpty(node, ctx);
    }),
    on(nav, 'click', '[data-manage-folders]', (event, button) => {
      openManageFolders(button.dataset.manageFolders);
      event.preventDefault();
    }),
    on(nav, 'input', '[data-folder-filter]', (event, input) => {
      filters.set(input.dataset.folderFilter, input.value);
      draw();
    }),
    on(nav, 'keydown', '[data-folder-filter]', (event, input) => {
      if (event.key !== 'Escape' || input.value === '') return;
      event.preventDefault();
      event.stopPropagation();
      filters.set(input.dataset.folderFilter, '');
      draw();
    }),
    on(nav, 'click', '[data-label-filter]', (event, link) => {
      event.preventDefault();
      if (requestLabelFilter(link.dataset.labelFilter)) return;
      const inbox = findByType(trees().get(PRIMARY_ACCOUNT) ?? [], 'inbox');
      if (inbox) navigate(href('mail', ...folderSegments(inbox.accountId, inbox.path)));
    }),
    on(nav, 'click', '[data-labels-toggle]', () => {
      labelsExpanded = !labelsExpanded;
      draw();
      $('[data-labels-toggle]', nav)?.focus();
    }),
    on(nav, 'click', '[data-manage-labels]', (event) => {
      event.preventDefault();
      navigate(href('settings', 'labels'));
    }),
  ];
  window.addEventListener('hashchange', follow);
  window.addEventListener(LABELS_CHANGED, draw);
  if (scroller) {
    scroller.addEventListener('scroll', syncStuck, { passive: true });
    offs.push(() => scroller.removeEventListener('scroll', syncStuck));
  }
  offs.push(() => heights.disconnect(), onFolderColorsChange(draw), onSavedSearchesChange(draw));
  const view = $('#view');
  if (view) offs.push(watchFolderColors(view));
  void checkSieveSupport();
  startPolling();
  startScheduledPolling();
  startReminderWork();
  render(nav, html`<div class="nav-note" role="status">Loading folders...</div>`);
  const load = (force) => {
    ensureLoaded(force).then(follow, (error) => {
      render(nav, html`<div class="nav-note error" role="alert">Folders could not be loaded. ${errorMessage(error)} <button type="button" class="link-button" data-retry-folders>Try again</button></div>`);
    });
  };
  offs.push(on(nav, 'click', '[data-retry-folders]', () => load(true)));
  load(false);
  return () => {
    for (const off of offs) off();
    window.removeEventListener('hashchange', follow);
    window.removeEventListener(LABELS_CHANGED, draw);
    stopPolling();
    stopScheduledPolling();
    stopReminderWork();
  };
}


