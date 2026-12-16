/**
 * Message list for a folder or for the Starred view (flagged messages of every folder, loaded one folder at a time
 * as SOGo's own virtual mailbox does, see Mailer/VirtualMailbox.service.js). Desktop shows the preview pane next to
 * the list, narrower screens open the full message route.
 */
import { createPoller, getAlerts, pollInterval } from '../../core/alerts.js';
import { $, $$, html, on, render } from '../../core/dom.js';
import { avatarColor, initials } from '../../core/format.js';
import { iconize } from '../../core/icons.js';
import { labelStyle } from '../../core/label-colors.js';
import { currentLayout } from '../../core/layout-store.js';
import { offlineFast } from '../../core/offline-reads.js';
import { getPreferences } from '../../core/prefs.js';
import { cssRect, widthQuery } from '../../core/ui-scale.js';
import { confirmDialog, errorMessage, showEmpty, showError, showLoading, toast } from '../../core/ui.js';
import { copyItems, deleteItems, junkItems, moveItems, setRead, setStarred } from './actions.js';
import { openQuickFilter, sieveSupport } from './filter-from-message.js';
import { displayName, findArchive, findByType, flattenTree, junkFolder, isSelectable, refreshIntervalMs } from './folders.js';
import { openMenu } from './menu.js';
import { mountMessage } from './message-view.js';
import { addressLabel, intersectViews, parseHeaderRows, parseUidList, visibleEntries } from './messages.js';
import { labelChips } from './label-chips.js';
import { hasLabel, messageLabels, rowChipLimit, ruleEntries, withLabel } from './label-model.js';
import { openLabelPanel } from './label-panel.js';
import { LABELS_CHANGED, colorRowsEnabled, onColorRowsChange, onLabelFilterRequest, takeLabelFilter } from './label-store.js';
import { SELECT_CHOICES, pageCounter, selectKeys, selectionState } from './list-toolbar-model.js';
import { isModern, mountPaneShell, selectControl, showPaneEmpty as paneEmpty } from './pane-shell.js';
import { pickFolder } from './pickers.js';
import { resolvePinned, sectionHead } from './pinned-section.js';
import { announcePin, onPinnedChange, pinnedCollapsed, pinnedShow, readPins, reconcileStored, setPinnedCollapsed, togglePin } from './pinned-store.js';
import { isPinned, pinsForFolder } from './pinned.js';
import { ATTACHMENT_FILTER, MIN_SEARCH_LENGTH, SEARCH_SCOPES, changesBody, defaultScope, filterRequests, searchFilters, sortFromSettings, viewBody } from './query.js';
import { PRIMARY_ACCOUNT, messageRouteSegments } from './route.js';
import { bindSearchScope } from './saved-search-ui.js';
import { folderChanges, loadHeaders, markFolderRead, viewFolder, warmMessage } from './service.js';
import { isSnoozable } from './snooze-model.js';
import { openSnooze } from './snooze-ui.js';
import { folderNode, labels as allLabels, setQuota, setUnseen, trees } from './store.js';
import { closeViewPopover, openViewPopover } from './view-options.js';

const PAGE_SIZE = 50;
const HEADER_LOOKAHEAD = 30;
const WIDE_QUERY = '(min-width: 1261px)';
const CONCURRENT_FOLDERS = 4;
const VIRTUAL_SKIP_TYPES = new Set(['trash', 'junk']);
const CHIPS = [
  { id: 'all', label: 'All mail' },
  { id: 'unread', label: 'Unread' },
  { id: 'starred', label: 'Starred' },
  { id: 'attachments', label: 'Attachments' },
];
/** Shown only when the user has a label named Important (SOGo's first default label); it filters by that label, which is not the star. */
const IMPORTANT_CHIP = { id: 'important', label: 'Important' };
const SORTS = [
  { id: 'date', label: 'Date sent' },
  { id: 'arrival', label: 'Order received' },
  { id: 'subject', label: 'Subject' },
  { id: 'from', label: 'Sender' },
  { id: 'to', label: 'Recipient' },
  { id: 'size', label: 'Size' },
];

const keyOf = (folder, uid) => `${folder.id}:${uid}`;
/** The Refresh button spins at least this long. */
const REFRESH_SPIN_MIN_MS = 700;
/** With "Open mail faster": how many of the first messages of a folder are saved ahead of time, one at a time with a pause between. */
const WARM_COUNT = 8;
const WARM_GAP_MS = 400;
const EMPTY_PANE = { title: 'Select a message', text: 'Pick a message from the list to read it here.' };

function senderText(message, folder) {
  const outgoing = folder.type === 'sent' || folder.type === 'draft';
  const list = outgoing && message.to.length > 0 ? message.to : message.from;
  const text = list.map(addressLabel).filter(Boolean).join(', ');
  if (outgoing && message.to.length > 0) return `To: ${text}`;
  return text || '(unknown sender)';
}

/**
 * Mounts the list into `container`.
 * @param {HTMLElement} container
 * @param {object} ctx area context
 * @param {{kind: 'folder', folder: object} | {kind: 'starred', accountId: string}} target
 * @returns {() => void} cleanup
 */
export function mountList(container, ctx, target) {
  const virtual = target.kind === 'starred';
  const wide = widthQuery(WIDE_QUERY);
  const canPreview = () => wide.matches && currentLayout().pane !== 'off';
  const state = {
    order: sortFromSettings(getPreferences().settings),
    chip: 'all',
    labelFilter: new Set(),
    scope: virtual ? 'subject_or_from' : defaultScope(target.folder.type),
    text: '',
    entries: [],
    messages: new Map(),
    threaded: false,
    collapsed: new Set(),
    selected: new Set(),
    anchor: null,
    active: null,
    visible: PAGE_SIZE,
    loading: true,
    error: null,
    syncToken: '',
    run: 0,
    pending: new Set(),
    pinned: [],
    pinMessages: new Map(),
    flash: new Set(),
    page: { shown: 0, total: 0 },
    /** True while the rows on screen are a saved snapshot ("Open mail faster") and the real answer has not arrived. */
    saved: false,
    /** True while the Refresh button was pressed and the answer is not back: the button spins. */
    refreshing: false,
  };
  let preview = null;
  const offs = [];
  const folders = virtual ? starredFolders(target.accountId) : [target.folder];
  const folderTitle = virtual ? 'Starred' : displayName(target.folder);
  const defaultFolder = folders[0];
  const outgoingView = !virtual && (target.folder.type === 'sent' || target.folder.type === 'draft');

  const shell = mountPaneShell(container, {
    heading: html`<div><div class="heading-title"><h1>${folderTitle}</h1><span class="heading-badge" id="unreadBadge" hidden></span></div>${virtual ? html`<p>Starred messages from every folder</p>` : ''}</div><a href="${ctx.href('compose')}" class="btn primary"><span data-icon="plus"></span> Compose</a>`,
    label: `${folderTitle} messages`,
    filterLabel: 'Message filters',
    previewLabel: 'Message preview',
    dividerLabel: 'Resize message list',
  });
  const list = shell.list;
  const previewPane = shell.preview;

  function starredFolders(accountId) {
    const roots = trees().get(String(accountId)) ?? [];
    return flattenTree(roots, true).filter((node) => isSelectable(node) && !VIRTUAL_SKIP_TYPES.has(node.type) && node.type !== 'shared' && node.type !== 'otherUsers' && node.type !== 'additional');
  }

  const messageOf = (key) => state.messages.get(key) ?? state.pinMessages.get(key);
  /** A header loaded again goes into the object the list already holds, because the open message works on that same object. */
  const sameHeader = (key, message) => Object.assign(state.messages.get(key) ?? message, message);
  const entryByKey = (key) => state.pinned.find((entry) => entry.key === key) ?? state.entries.find((entry) => entry.key === key);
  const activeMessages = (keys = [...state.selected]) => keys.map(entryByKey).filter(Boolean).map((entry) => ({ folder: entry.folder, uid: entry.uid, read: messageOf(entry.key)?.read ?? true }));
  /** What the toolbar acts on: the checked messages, or the open message when none are checked. */
  const targetKeys = () => (state.selected.size > 0 ? [...state.selected] : state.active ? [state.active] : []);
  const importantLabel = () => allLabels().find((label) => label.name.trim().toLowerCase() === 'important');
  const chips = () => (importantLabel() ? [...CHIPS, IMPORTANT_CHIP] : CHIPS);
  const activeLabels = () => (state.chip === 'important' ? [importantLabel()?.id ?? ''].filter(Boolean) : [...state.labelFilter]);
  const visibleKeys = () => [...(pinnedCollapsed() ? [] : state.pinned), ...shownEntries()].map((entry) => entry.key);
  /** The keys of the rows drawn on screen: the pinned section (unless collapsed) and the page of rows shown so far. */
  const screenKeys = () => [...(pinnedCollapsed() ? [] : state.pinned), ...shownEntries().slice(0, state.visible)].map((entry) => entry.key);
  const screenState = () => {
    const keys = screenKeys();
    return selectionState(keys.filter((key) => state.selected.has(key)).length, keys.length);
  };
  /** The pins as stored when the list was last drawn, so every row of one draw agrees on what is pinned. */
  let pinList = [];
  /** Whether rows get an edge in the color of their first label, and the labels (as "key|id") to highlight in this draw. */
  let colorRows = false;
  /** The width of the list, which decides how many label chips a row draws beside its subject. Drawing again only when that number changes. */
  let listWidth = list.clientWidth;
  const widthObserver = new ResizeObserver(() => {
    const before = rowChipLimit({ modern: isModern(), width: listWidth });
    listWidth = list.clientWidth;
    if (rowChipLimit({ modern: isModern(), width: listWidth }) !== before && !state.loading && !state.error) drawList();
  });
  widthObserver.observe(list);
  let flashing = new Set();
  let reconciling = false;

  function viewOptions() {
    const search = searchFilters(state.scope, state.text.length >= MIN_SEARCH_LENGTH ? state.text : '');
    const requests = filterRequests(search, state.chip === 'attachments' ? [ATTACHMENT_FILTER] : []);
    return { requests, unseenOnly: state.chip === 'unread', flaggedOnly: virtual || state.chip === 'starred', labels: activeLabels(), dry: virtual };
  }

  /** One folder's answer. A filter that SOGo cannot join to the search in one request is asked beside it; the list is what both answers have. `onSaved` gets a saved snapshot of a one-request answer, when there is one. */
  async function fetchFolder(folder, run, onSaved) {
    const order = virtual ? { sort: 'date', asc: false } : state.order;
    const { requests, ...options } = viewOptions();
    const answers = await Promise.all(requests.map((request) => viewFolder(folder, viewBody(order, { ...options, ...request }), requests.length === 1 && onSaved ? { onSaved } : undefined)));
    if (run !== state.run) return null;
    return answers.map((data) => data ?? { uids: [], headers: [] }).reduce(intersectViews);
  }

  /**
   * Draws a saved snapshot of a folder while the real answer is on its way. Only the first draw of this list, and never over
   * rows that are already there; the real answer replaces it. A snapshot that cannot be read is ignored.
   */
  function paintSaved(folder, run, data) {
    if (run !== state.run || !state.loading || state.entries.length > 0) return;
    let entries;
    let messages;
    try {
      entries = parseUidList(data.uids, Boolean(data.threaded)).map((entry) => ({ ...entry, folder, key: keyOf(folder, entry.uid) }));
      messages = new Map(parseHeaderRows(data.headers).map((message) => [keyOf(folder, message.uid), message]));
    } catch {
      return;
    }
    state.entries = entries;
    state.messages = messages;
    state.threaded = Boolean(data.threaded);
    state.collapsed = collapsedFromSettings();
    state.visible = PAGE_SIZE;
    state.saved = true;
    state.loading = false;
    drawAll();
  }

  async function load({ keepSelection = false } = {}) {
    state.saved = false;
    state.run += 1;
    const run = state.run;
    state.loading = true;
    state.error = null;
    state.pending.clear();
    if (!keepSelection) state.selected.clear();
    drawAll();
    try {
      const entries = [];
      const messages = new Map();
      let threaded = false;
      const queue = [...folders];
      const work = async () => {
        for (let folder = queue.shift(); folder; folder = queue.shift()) {
          const data = await fetchFolder(folder, run, virtual ? undefined : (snapshot) => paintSaved(folder, run, snapshot));
          if (data === null) return;
          const group = parseUidList(data.uids, Boolean(data.threaded));
          if (!virtual) {
            threaded = Boolean(data.threaded);
            state.syncToken = String(data.syncToken ?? '');
            if (data.quotas) setQuota(data.quotas);
            if (data.unseenCount !== undefined && !viewOptions().unseenOnly) setUnseen(folder.accountId, folder.path, Number(data.unseenCount));
          }
          for (const entry of group) entries.push({ ...entry, folder, key: keyOf(folder, entry.uid) });
          for (const message of parseHeaderRows(data.headers)) messages.set(keyOf(folder, message.uid), sameHeader(keyOf(folder, message.uid), message));
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENT_FOLDERS, folders.length) }, work));
      if (run !== state.run) return;
      state.entries = virtual ? orderByFolder(entries) : entries;
      state.messages = messages;
      state.threaded = threaded;
      state.collapsed = collapsedFromSettings();
      state.visible = PAGE_SIZE;
      await loadPinned(run, { fresh: true });
      if (run !== state.run) return;
      pruneSelection();
      state.saved = false;
      state.loading = false;
      drawAll();
      void ensureHeaders();
      void warmMessages(run);
      feedAlerts();
    } catch (error) {
      if (run !== state.run) return;
      state.saved = false;
      state.loading = false;
      state.error = error;
      drawAll();
    }
  }

  function orderByFolder(entries) {
    const order = new Map(folders.map((folder, index) => [folder.id, index]));
    return entries.map((entry, index) => ({ entry, index })).sort((a, b) => (order.get(a.entry.folder.id) ?? 0) - (order.get(b.entry.folder.id) ?? 0) || a.index - b.index).map(({ entry }) => entry);
  }

  function collapsedFromSettings() {
    if (virtual || !state.threaded) return new Set();
    const saved = getPreferences().settings?.Mail?.threadsCollapsed?.[`/${target.folder.id}`];
    return new Set(Array.isArray(saved) ? saved.map(String) : []);
  }

  /** Pinned messages stay out of the normal rows, which start below the Pinned section. */
  const shownEntries = () => {
    const visible = state.threaded ? visibleEntries(state.entries, state.collapsed) : state.entries;
    if (state.pinned.length === 0) return visible;
    const pinned = new Set(state.pinned.map((entry) => entry.key));
    return visible.filter((entry) => !pinned.has(entry.key));
  };

  function pruneSelection() {
    const live = new Set([...state.entries, ...state.pinned].map((entry) => entry.key));
    state.selected = new Set([...state.selected].filter((key) => live.has(key)));
  }

  /** Only an unfiltered, unsearched folder list has a Pinned section. */
  const pinsHere = () => (virtual || state.text !== '' || state.chip !== 'all' || state.labelFilter.size > 0 ? [] : pinsForFolder(readPins(), target.folder, pinnedShow()));

  /**
   * Works out which pinned messages this list shows and loads their headers (see resolvePinned). `fresh` forgets the
   * headers kept for other folders; `stale` names headers of the open folder that must be fetched again.
   */
  async function loadPinned(run, { fresh = false, stale = new Set() } = {}) {
    if (fresh) state.pinMessages = new Map();
    const pins = pinsHere();
    if (pins.length === 0) {
      state.pinned = [];
      return;
    }
    const found = await resolvePinned({
      pins,
      target: target.folder,
      openUids: new Set(state.entries.map((entry) => entry.uid)),
      keyOf,
      known: (key) => (stale.has(key) ? undefined : messageOf(key)),
      nodeOf: folderNode,
      hasTree: (accountId) => trees().has(accountId),
      fetchHeaders: async (folder, uids) => parseHeaderRows(await loadHeaders(folder, uids)),
    });
    if (run !== state.run) return;
    for (const [key, message] of found.fetched) (key === keyOf(target.folder, message.uid) ? state.messages : state.pinMessages).set(key, message);
    reconciling = true;
    try {
      for (const check of found.checks) reconcileStored(check.scope, check.seen);
    } finally {
      reconciling = false;
    }
    const kept = readPins();
    state.pinned = found.entries.filter((entry) => isPinned(kept, entry.folder.accountId, entry.folder.path, entry.uid));
  }

  /** The pins or the section settings changed: look at the pins again and redraw. */
  async function syncPinned() {
    if (reconciling || state.loading || state.error) return;
    const run = state.run;
    await loadPinned(run);
    if (run !== state.run) return;
    pruneSelection();
    drawToolbar();
    drawList();
  }

  function togglePinKey(key) {
    const entry = entryByKey(key);
    if (entry) announcePin(togglePin(entry.folder, entry.uid, messageOf(key)));
  }

  async function ensureHeaders() {
    const shown = shownEntries().slice(0, state.visible + HEADER_LOOKAHEAD);
    const missing = shown.filter((entry) => !state.messages.has(entry.key) && !state.pending.has(entry.key));
    if (missing.length === 0) return;
    const run = state.run;
    const byFolder = new Map();
    for (const entry of missing) {
      state.pending.add(entry.key);
      byFolder.set(entry.folder.id, [...(byFolder.get(entry.folder.id) ?? []), entry]);
    }
    await Promise.all([...byFolder.values()].map(async (group) => {
      try {
        const folder = group[0].folder;
        // With "Open mail faster" a saved copy of these rows is drawn while the real ones are on their way; the real ones then replace it.
        const paintSavedRows = (saved) => {
          if (run !== state.run) return;
          let parsed;
          try {
            parsed = parseHeaderRows(saved);
          } catch {
            return;
          }
          for (const message of parsed) if (!state.messages.has(keyOf(folder, message.uid))) state.messages.set(keyOf(folder, message.uid), message);
          drawList();
        };
        const rows = await loadHeaders(folder, group.map((entry) => entry.uid), { onSaved: paintSavedRows });
        if (run !== state.run) return;
        for (const message of parseHeaderRows(rows)) state.messages.set(keyOf(group[0].folder, message.uid), message);
      } catch (error) {
        if (run === state.run) toast(errorMessage(error), 'error');
      }
      for (const entry of group) state.pending.delete(entry.key);
    }));
    if (run === state.run) drawList();
  }

  /**
   * "Open mail faster": saves the first few messages of the open folder in the background, so opening one is quick the first
   * time. SOGo marks a message read while it serves it when the mark-as-read delay is 0, so with that setting (or one that
   * cannot be read) only messages that are already read are fetched ahead. Skipped on a data saver, on a hidden page and for Starred.
   */
  async function warmMessages(run) {
    if (virtual || !offlineFast() || navigator.connection?.saveData === true) return;
    const delay = Number(getPreferences().defaults?.SOGoMailAutoMarkAsReadDelay);
    const safeForUnread = Number.isFinite(delay) && delay !== 0;
    const wanted = shownEntries().slice(0, WARM_COUNT).filter((entry) => safeForUnread || messageOf(entry.key)?.read === true);
    for (const entry of wanted) {
      if (run !== state.run || document.hidden) return;
      await warmMessage(entry.folder, entry.uid);
      await new Promise((resolve) => setTimeout(resolve, WARM_GAP_MS));
    }
  }

  function unreadTotal() {
    return virtual ? 0 : (target.folder.unseen ?? 0);
  }

  function drawToolbar() {
    const bar = $('#listToolbar', container);
    if (isModern()) drawModernToolbar(bar);
    else drawClassicToolbar(bar);
    iconize(bar);
    markRefreshing();
    drawCounter();
    const badge = $('#unreadBadge', container);
    badge.hidden = unreadTotal() === 0;
    badge.textContent = `${unreadTotal()} unread`;
  }

  function drawClassicToolbar(bar) {
    const count = state.selected.size;
    if (count > 0) {
      render(bar, html`<div class="mail-list-title bulk-title"><button type="button" class="icon-button" data-bulk="clear" aria-label="Clear selection" title="Clear selection"><span data-icon="x"></span></button> ${count} selected</div>
        <div class="toolbar-actions bulk-actions" role="toolbar" aria-label="Actions for selected messages">
          <button type="button" class="icon-button" data-bulk="read" title="Mark as read" aria-label="Mark as read"><span data-icon="mail-open"></span></button>
          <button type="button" class="icon-button" data-bulk="unread" title="Mark as unread" aria-label="Mark as unread"><span data-icon="mail"></span></button>
          <button type="button" class="icon-button" data-bulk="star" title="Star" aria-label="Star"><span data-icon="star"></span></button>
          <button type="button" class="icon-button" data-bulk="label" title="Labels" aria-label="Labels" aria-haspopup="menu"><span data-icon="tag"></span></button>
          <button type="button" class="icon-button" data-bulk="move" title="Move to folder" aria-label="Move to folder"><span data-icon="folder"></span></button>
          <button type="button" class="icon-button" data-bulk="copy" title="Copy to folder" aria-label="Copy to folder"><span data-icon="copy"></span></button>
          ${hasArchive(defaultFolder?.accountId ?? '0') ? html`<button type="button" class="icon-button" data-bulk="archive" title="Archive" aria-label="Archive"><span data-icon="archive"></span></button>` : ''}
          <button type="button" class="icon-button" data-bulk="snooze" title="Snooze" aria-label="Snooze"><span data-icon="bell-off"></span></button>
          <button type="button" class="icon-button" data-bulk="junk" title="${junkLabel()}" aria-label="${junkLabel()}"><span data-icon="ban"></span></button>
          <button type="button" class="icon-button" data-bulk="delete" title="Delete" aria-label="Delete"><span data-icon="trash"></span></button>
        </div>`);
    } else {
      render(bar, html`<div class="mail-list-title">${state.text ? 'Search results' : folderTitle}<span>(${state.entries.length})</span></div>
        <div class="toolbar-actions">
          <button type="button" class="icon-button" data-tool="select-all" title="Select all" aria-label="Select all messages"><span data-icon="check-square"></span></button>
          <button type="button" class="icon-button" data-tool="sort" title="Sort" aria-label="Sort messages" aria-haspopup="menu"><span data-icon="sliders"></span></button>
          <button type="button" class="icon-button" data-tool="view" title="View options" aria-label="View options" aria-haspopup="dialog" aria-expanded="false"><span data-icon="list"></span></button>
          ${virtual ? '' : html`<button type="button" class="icon-button" id="markRead" data-tool="mark-all" title="Mark all as read" aria-label="Mark all as read"><span data-icon="check-circle"></span></button>`}
          <button type="button" class="icon-button" id="refreshMail" data-tool="refresh" title="Refresh" aria-label="Refresh messages"><span data-icon="refresh"></span></button>
        </div>`);
    }
  }

  /** Whether the account has an archive folder, looked up once per redraw because every row asks. */
  const archiveKnown = new Map();
  const hasArchive = (accountId) => {
    if (!archiveKnown.has(accountId)) archiveKnown.set(accountId, Boolean(findArchive(trees().get(accountId) ?? [])));
    return archiveKnown.get(accountId);
  };
  const junkLabel = () => (!virtual && target.folder.type === 'junk' ? 'Not spam' : 'Mark as spam');

  /** The Modern toolbar: select all, the actions on the selection, refresh, the counter and the list tools. */
  function drawModernToolbar(bar) {
    const selected = targetKeys();
    const none = selected.length === 0;
    const check = screenState();
    const readNext = none || selected.some((key) => messageOf(key)?.read === false) ? 'read' : 'unread';
    const readLabel = readNext === 'read' ? 'Mark as read' : 'Mark as unread';
    const filtered = state.chip !== 'all' || state.labelFilter.size > 0;
    const action = (kind, icon, label, tier = '') => html`<button type="button" class="icon-button md-btn ${tier}" data-bulk="${kind}" title="${label}" aria-label="${label}" ${none ? 'disabled' : ''}><span data-icon="${icon}"></span></button>`;
    render(bar, html`<div class="md-toolbar" role="toolbar" aria-label="Message actions">
      ${selectControl(check, 'messages')}
      <div class="md-group">
        ${hasArchive(defaultFolder?.accountId ?? '0') ? action('archive', 'archive', 'Archive') : ''}
        ${action('junk', 'ban', junkLabel(), 'md-t3')}
        ${action('delete', 'trash', 'Delete')}
      </div>
      <span class="md-sep md-t3" aria-hidden="true"></span>
      <div class="md-group">
        ${action(readNext, readNext === 'read' ? 'mail-open' : 'mail', readLabel)}
        ${action('snooze', 'clock', 'Snooze', 'md-t3')}
        ${action('move', 'folder', 'Move to folder', 'md-t3')}
        ${action('label', 'tag', 'Labels')}
        ${action('star', 'star', 'Star', 'md-t2')}
        <button type="button" class="icon-button md-btn" data-md="more" title="More" aria-label="More actions" aria-haspopup="menu"><span data-icon="more"></span></button>
      </div>
      <span class="md-sep" aria-hidden="true"></span>
      <button type="button" class="icon-button md-btn" data-tool="refresh" title="Refresh" aria-label="Refresh messages"><span data-icon="refresh"></span></button>
      <span class="md-spacer"></span>
      <div class="md-counter" id="listCounter"></div>
      <div class="md-group">
        <button type="button" class="icon-button md-btn${filtered ? ' is-active' : ''}" data-tool="filter" title="Filter" aria-label="Filter messages" aria-haspopup="menu"><span data-icon="filter"></span></button>
        <button type="button" class="icon-button md-btn" data-tool="sort" title="Sort" aria-label="Sort messages" aria-haspopup="menu"><span data-icon="sliders"></span></button>
        <button type="button" class="icon-button md-btn" data-tool="view" title="View options" aria-label="View options" aria-haspopup="dialog" aria-expanded="false"><span data-icon="list"></span></button>
      </div>
    </div>`);
  }

  /** The counter at the right of the Modern toolbar: the number selected or the position in the list, with older and newer when the list is long. */
  function drawCounter() {
    const box = $('#listCounter', container);
    if (!box) return;
    const selected = state.selected.size;
    const { text, paged } = pageCounter({ shown: state.page.shown, total: state.page.total, pageSize: PAGE_SIZE, selected });
    render(box, html`${selected > 0 ? html`<button type="button" class="icon-button md-btn" data-bulk="clear" title="Clear selection" aria-label="Clear selection"><span data-icon="x"></span></button>` : ''}<span class="md-count-text" role="status">${text}</span>${paged ? html`<button type="button" class="icon-button md-btn" data-md="newer" title="Newer" aria-label="Newer messages" ${state.visible > PAGE_SIZE ? '' : 'disabled'}><span data-icon="chevron-left"></span></button><button type="button" class="icon-button md-btn" data-md="older" title="Older" aria-label="Older messages" ${state.page.shown < state.page.total ? '' : 'disabled'}><span data-icon="chevron-right"></span></button>` : ''}`);
    iconize(box);
  }

  function drawFilters() {
    const row = $('#filterRow', container);
    if (isModern()) {
      drawFilterStrip(row);
      return;
    }
    row.hidden = false;
    const labels = allLabels();
    render(row, html`${chips().filter((chip) => !(virtual && chip.id === 'starred')).map((chip) => html`<button type="button" class="filter-chip${state.chip === chip.id ? ' active' : ''}" data-chip="${chip.id}" aria-pressed="${state.chip === chip.id}">${chip.label}</button>`)}
      ${labels.length > 0 ? html`<button type="button" class="filter-chip${state.labelFilter.size > 0 ? ' active' : ''}" data-chip-labels aria-haspopup="menu"><span data-icon="tag" class="xs"></span> ${state.labelFilter.size > 0 ? `Labels (${state.labelFilter.size})` : 'Labels'}</button>` : ''}
      <label class="scope-select"><span class="visually-hidden">Search in</span><select aria-label="Search in" data-scope>${scopeChoices().map((scope) => html`<option value="${scope.id}" ${scope.id === state.scope ? 'selected' : ''}>${scope.label}</option>`)}</select></label>`);
    iconize(row);
  }

  const scopeChoices = () => SEARCH_SCOPES.filter((scope) => !(outgoingView && scope.id === 'subject_or_from') && !(!outgoingView && scope.id === 'subject_or_to'));

  /** The Modern filter strip: only there while a filter is on, so the list starts right under the toolbar. */
  function drawFilterStrip(row) {
    const labelNames = new Map(allLabels().map((label) => [label.id, label.name]));
    const active = [
      ...(state.chip === 'all' ? [] : [{ id: 'chip', label: chips().find((chip) => chip.id === state.chip)?.label ?? state.chip }]),
      ...[...state.labelFilter].map((id) => ({ id: `label:${id}`, label: labelNames.get(id) ?? id })),
    ];
    row.hidden = active.length === 0;
    render(row, html`<span class="md-filter-title">Showing</span>${active.map((item) => html`<span class="md-filter-chip">${item.label}<button type="button" data-filter-clear="${item.id}" aria-label="Remove filter ${item.label}"><span data-icon="x" class="xs"></span></button></span>`)}<button type="button" class="link-button" data-filter-clear="all">Clear all</button>`);
    iconize(row);
  }

  function rowHtml(entry) {
    const message = messageOf(entry.key);
    const selected = state.selected.has(entry.key);
    const indent = state.threaded && entry.level > 0 ? Math.min(entry.level, 4) : 0;
    if (!message) return html`<div class="mail-row skeleton" aria-hidden="true"><span class="avatar skeleton-block"></span><div class="mail-row-body"><div class="skeleton-line w40"></div><div class="skeleton-line w80"></div></div></div>`;
    const sender = senderText(message, entry.folder);
    const showFolder = virtual || (entry.pinned === true && entry.folder.id !== target.folder.id);
    const pinned = isPinned(pinList, entry.folder.accountId, entry.folder.path, entry.uid);
    const own = messageLabels(message.labels, allLabels());
    const edge = colorRows ? own[0] : undefined;
    const tags = own.length > 0 ? labelChips(own, { max: rowChipLimit({ modern: isModern(), width: listWidth }), fresh: new Set(own.filter((label) => flashing.has(`${entry.key}|${label.id}`)).map((label) => label.id)) }) : '';
    const seed = (message.from[0]?.email || message.from[0]?.name || sender);
    const collapsed = state.collapsed.has(String(entry.uid));
    const threadRoot = state.threaded && entry.first && entry.count > 1;
    const parts = [
      showFolder ? html`<span class="mail-tag">${displayName(entry.folder)}</span>` : '',
      tags,
      message.hasAttachment ? html`<span data-icon="paperclip" class="xs" title="Has attachments"></span>` : '',
      message.answered ? html`<span data-icon="reply" class="xs" title="Answered"></span>` : '',
      message.forwarded ? html`<span data-icon="forward" class="xs" title="Forwarded"></span>` : '',
      message.priority.level < 3 ? html`<span class="mail-tag orange">High</span>` : '',
      threadRoot ? html`<button type="button" class="thread-toggle" data-thread="${entry.uid}" aria-expanded="${!collapsed}" aria-label="${collapsed ? 'Show' : 'Hide'} ${entry.count - 1} replies">${collapsed ? '+' : '-'}${entry.count - 1}</button>` : '',
    ];
    const modern = isModern();
    const pinButton = html`<button type="button" class="mail-pin${pinned ? ' is-pinned' : ''}" data-pin="${entry.key}" aria-pressed="${pinned}" aria-label="${pinned ? 'Unpin' : 'Pin to top'}" title="${pinned ? 'Unpin' : 'Pin to top'}" tabindex="-1"><span data-icon="pin" class="sm"></span></button>`;
    const hasBadges = showFolder || own.length > 0 || message.hasAttachment || message.answered || message.forwarded || message.priority.level < 3 || threadRoot;
    const badges = hasBadges ? html`<div class="mail-row-bottom">${parts}</div>` : '';
    return html`<div class="mail-row${message.read ? '' : ' unread'}${state.active === entry.key ? ' selected' : ''}${selected ? ' checked' : ''}${pinned ? ' is-pinned' : ''}${edge ? ' lbl-edge' : ''}" role="option" aria-selected="${selected}" tabindex="0" data-key="${entry.key}" data-uid="${entry.uid}" style="--indent:${indent}${edge ? `;${labelStyle(edge.color)}` : ''}" aria-label="${pinned ? 'Pinned. ' : ''}${message.read ? '' : 'Unread. '}${sender}: ${message.subject || 'no subject'}${own.length > 0 ? `. Labels: ${own.map((label) => label.name).join(', ')}` : ''}">
      <button type="button" class="avatar-select" data-select="${entry.key}" aria-label="${selected ? 'Deselect' : 'Select'} message" tabindex="-1"><span class="row-check" aria-hidden="true"></span><span class="avatar ${avatarColor(seed)}">${initials(sender.replace(/^To: /, ''))}</span></button>
      <div class="mail-row-body">
        <div class="mail-row-top"><div class="mail-from">${sender}</div><time class="mail-time">${message.date}</time></div>
        <div class="mail-subject">${message.subject || '(no subject)'}</div>
        ${badges}
      </div>
      <div class="mail-row-actions">
        <button type="button" class="mail-star${message.flagged ? ' is-starred' : ''}" data-star="${entry.key}" aria-pressed="${message.flagged}" aria-label="${message.flagged ? 'Remove star' : 'Add star'}" tabindex="-1"><span data-icon="star" class="sm"></span></button>
        ${modern ? '' : pinButton}
      </div>
      ${modern ? html`<div class="row-hover" role="group" aria-label="Message actions">
        ${hasArchive(entry.folder.accountId) ? html`<button type="button" class="row-act" data-row-act="archive" title="Archive" aria-label="Archive" tabindex="-1"><span data-icon="archive" class="sm"></span></button>` : ''}
        <button type="button" class="row-act" data-row-act="delete" title="Delete" aria-label="Delete" tabindex="-1"><span data-icon="trash" class="sm"></span></button>
        <button type="button" class="row-act" data-row-act="read" title="${message.read ? 'Mark as unread' : 'Mark as read'}" aria-label="${message.read ? 'Mark as unread' : 'Mark as read'}" tabindex="-1"><span data-icon="${message.read ? 'mail' : 'mail-open'}" class="sm"></span></button>
        ${isSnoozable(entry.folder) ? html`<button type="button" class="row-act" data-row-act="snooze" title="Snooze" aria-label="Snooze" tabindex="-1"><span data-icon="clock" class="sm"></span></button>` : ''}
        ${pinButton}
      </div>` : ''}
    </div>`;
  }

  function drawList() {
    const footer = $('#listFooter', container);
    const scrollTop = list.scrollTop;
    pinList = readPins();
    colorRows = colorRowsEnabled();
    flashing = state.flash;
    state.flash = new Set();
    archiveKnown.clear();
    list.classList.toggle('has-selection', state.selected.size > 0);
    state.page = { shown: 0, total: 0 };
    if (state.loading) {
      showLoading(list, 'Loading messages');
      footer.textContent = '';
      drawCounter();
      return;
    }
    if (state.error) {
      showError(list, state.error, () => void load());
      footer.textContent = '';
      drawCounter();
      return;
    }
    const shown = shownEntries();
    const pins = state.pinned;
    if (shown.length === 0 && pins.length === 0) {
      const filtered = state.text || state.chip !== 'all' || state.labelFilter.size > 0;
      showEmpty(list, filtered
        ? { icon: 'search', title: 'No messages match', text: 'Try a different search or clear the filters.' }
        : { icon: virtual ? 'star' : 'inbox', art: 'folder', title: virtual ? 'Nothing starred yet' : 'This folder is empty', text: virtual ? 'Star a message to find it here.' : 'New messages will show up here.' });
      footer.textContent = '';
      drawCounter();
      return;
    }
    const part = shown.slice(0, state.visible);
    const collapsed = pins.length > 0 && pinnedCollapsed();
    const block = pins.length === 0 ? '' : html`<section class="pinned-section${collapsed ? ' is-collapsed' : ''}" aria-label="Pinned messages">${sectionHead(pins.length, collapsed)}<div class="pinned-rows" id="pinnedRows" role="listbox" aria-label="Pinned messages" aria-multiselectable="true" ${collapsed ? 'hidden' : ''}>${collapsed ? '' : pins.map(rowHtml)}</div></section>${shown.length > 0 ? html`<div class="pinned-rest" aria-hidden="true">Everything else</div>` : ''}`;
    const rest = shown.length === 0
      ? html`<p class="pinned-note">Nothing else in this folder.</p>`
      : html`<div class="mail-rows" role="listbox" aria-label="${folderTitle}" aria-multiselectable="true">${part.map(rowHtml)}${shown.length > part.length ? html`<div class="list-sentinel" data-sentinel>Loading more...</div>` : ''}</div>`;
    render(list, html`${block}${rest}`);
    iconize(list);
    list.style.setProperty('--pinned-h', `${$('.pinned-section', list)?.offsetHeight ?? 0}px`);
    list.scrollTop = scrollTop;
    const total = shown.length + pins.length;
    state.page = { shown: part.length + pins.length, total };
    drawCounter();
    footer.textContent = shown.length > part.length ? `Showing ${part.length + pins.length} of ${total}` : `${total} ${total === 1 ? 'message' : 'messages'}`;
    observeSentinel();
  }

  let observer = null;
  function observeSentinel() {
    observer?.disconnect();
    const sentinel = $('[data-sentinel]', list);
    if (!sentinel) return;
    observer = new IntersectionObserver((records) => {
      if (records.some((record) => record.isIntersecting)) {
        state.visible += PAGE_SIZE;
        drawList();
        void ensureHeaders();
      }
    }, { root: list, rootMargin: '200px' });
    observer.observe(sentinel);
  }

  function drawAll() {
    drawToolbar();
    drawFilters();
    drawList();
    if (canPreview() && !state.active && !previewPane.firstChild) showPaneEmpty();
  }

  /** What the reading pane says while no message is open: a small icon, one line and the compose key in the Modern layout, the icon card in the classic one. */
  function showPaneEmpty() {
    paneEmpty(previewPane, { icon: 'mail-open', title: 'Select a message to read it', hint: html`Press <kbd>C</kbd> to compose`, classic: EMPTY_PANE });
  }

  function openEntry(entry) {
    const folder = entry.folder;
    if (folder.type === 'draft') {
      ctx.navigate(`${ctx.href('compose')}?draft=1&account=${encodeURIComponent(folder.accountId)}&folder=${encodeURIComponent(folder.path)}&uid=${entry.uid}`);
      return;
    }
    if (!canPreview()) {
      ctx.navigate(ctx.href('mail', ...messageRouteSegments(folder.accountId, folder.path, entry.uid)));
      return;
    }
    state.active = entry.key;
    preview?.destroy();
    previewPane.replaceChildren();
    preview = mountMessage(previewPane, {
      folder,
      uid: entry.uid,
      mode: 'preview',
      ctx,
      header: messageOf(entry.key),
      onChange: (change) => onPreviewChange(entry, change),
    });
    drawList();
    drawToolbar();
  }

  function onPreviewChange(entry, change) {
    if (change.type === 'removed') {
      removeEntries([entry.key]);
      closePreview();
    } else {
      drawList();
      drawToolbar();
    }
  }

  function closePreview() {
    preview?.destroy();
    preview = null;
    state.active = null;
    drawToolbar();
    previewPane.replaceChildren();
    if (canPreview()) showPaneEmpty();
  }

  function removeEntries(keys) {
    const gone = new Set(keys);
    state.entries = state.entries.filter((entry) => !gone.has(entry.key));
    state.pinned = state.pinned.filter((entry) => !gone.has(entry.key));
    for (const key of keys) {
      state.selected.delete(key);
      state.messages.delete(key);
      state.pinMessages.delete(key);
    }
    drawToolbar();
    drawList();
  }

  /** Takes out the rows of messages that left the folder, and closes the reading pane when it showed one of them. */
  function removeMoved(keys) {
    removeEntries(keys);
    if (state.active && keys.includes(state.active)) closePreview();
  }

  function toggleSelect(key, range) {
    if (range && state.anchor) {
      const shown = visibleKeys();
      const [from, to] = [shown.indexOf(state.anchor), shown.indexOf(key)].sort((a, b) => a - b);
      for (const k of shown.slice(from, to + 1)) state.selected.add(k);
    } else if (state.selected.has(key)) {
      state.selected.delete(key);
    } else {
      state.selected.add(key);
    }
    state.anchor = key;
    drawToolbar();
    drawList();
  }

  /** The reading pane shows the star of the open message too, so it is drawn again when the list changes that star. */
  const syncPreviewStar = (keys) => {
    if (state.active && keys.includes(state.active)) preview?.redraw();
  };

  async function toggleStar(key) {
    const message = messageOf(key);
    const entry = entryByKey(key);
    if (!message || !entry) return;
    const next = !message.flagged;
    message.flagged = next;
    drawList();
    syncPreviewStar([key]);
    try {
      await setStarred([{ folder: entry.folder, uid: entry.uid }], next);
      if (virtual && !next) removeEntries([key]);
    } catch (error) {
      message.flagged = !next;
      drawList();
      syncPreviewStar([key]);
      toast(errorMessage(error), 'error');
    }
  }

  async function toggleRead(key) {
    const message = messageOf(key);
    const entry = entryByKey(key);
    if (!message || !entry) return;
    const read = !message.read;
    message.read = read;
    drawList();
    try {
      await setRead([{ folder: entry.folder, uid: entry.uid, read: !read }], read);
      drawToolbar();
    } catch (error) {
      message.read = !read;
      drawList();
      toast(errorMessage(error), 'error');
    }
  }

  /** The right-click menu of a row. Labels act on the whole selection when the row is part of it, as Gmail does. */
  function rowMenu(entry, message, row, event) {
    const at = event.clientX === 0 && event.clientY === 0 ? row.getBoundingClientRect() : { left: event.clientX, right: event.clientX, top: event.clientY, bottom: event.clientY };
    // The list is drawn again when a label changes, so focus goes back to the row that is on screen then.
    const anchor = { getBoundingClientRect: () => at, focus: () => ($(`[data-key="${CSS.escape(entry.key)}"]`, list) ?? row).focus() };
    const pinned = isPinned(readPins(), entry.folder.accountId, entry.folder.path, entry.uid);
    const labelKeys = state.selected.has(entry.key) && state.selected.size > 1 ? [...state.selected] : [entry.key];
    const sender = message.from[0]?.email ?? '';
    const applied = messageLabels(message.labels, allLabels())[0];
    const rules = labelKeys.length === 1 && sieveSupport() === true ? ruleEntries({ sender, subject: message.subject, labelName: applied?.name ?? '' }) : [];
    openMenu(anchor, [
      { label: pinned ? 'Unpin' : 'Pin to top', icon: 'pin', onSelect: () => togglePinKey(entry.key) },
      { label: message.flagged ? 'Remove star' : 'Add star', icon: 'star', onSelect: () => toggleStar(entry.key) },
      { label: message.read ? 'Mark as unread' : 'Mark as read', icon: message.read ? 'mail' : 'mail-open', onSelect: () => toggleRead(entry.key) },
      ...(isSnoozable(entry.folder) ? [{ label: 'Snooze...', icon: 'bell-off', onSelect: () => openSnooze([{ folder: entry.folder, uid: entry.uid, subject: message.subject, from: message.from[0] ? addressLabel(message.from[0]) : '' }], () => removeMoved([entry.key])) }] : []),
      'divider',
      { label: labelKeys.length > 1 ? `Label ${labelKeys.length} messages as` : 'Label as', icon: 'tag', popup: 'dialog', onSelect: () => openLabels(anchor, labelKeys) },
      ...rules.map((rule) => ({ label: rule.text, icon: 'filter', onSelect: () => openQuickFilter({ from: sender, subject: message.subject }, { only: rule.kind, label: applied?.id ?? '' }) })),
    ]);
  }

  /** Runs a bulk action on the selection, or on `only` (the keys of one row, for the buttons that appear on a row). */
  async function bulk(kind, anchor, only) {
    const keys = only ?? targetKeys();
    const items = activeMessages(keys);
    if (items.length === 0) return;
    const messages = keys.map((key) => messageOf(key));
    try {
      if (kind === 'clear') {
        state.selected.clear();
      } else if (kind === 'read' || kind === 'unread') {
        const read = kind === 'read';
        const before = messages.map((message) => message?.read);
        messages.forEach((message) => { if (message) message.read = read; });
        try {
          await setRead(items, read);
        } catch (error) {
          messages.forEach((message, index) => { if (message) message.read = before[index]; });
          throw error;
        }
      } else if (kind === 'star') {
        const next = !messages.every((message) => message?.flagged);
        const before = messages.map((message) => message?.flagged);
        messages.forEach((message) => { if (message) message.flagged = next; });
        syncPreviewStar(keys);
        try {
          await setStarred(items, next);
        } catch (error) {
          messages.forEach((message, index) => { if (message) message.flagged = before[index]; });
          syncPreviewStar(keys);
          throw error;
        }
        if (virtual && !next) removeEntries(keys);
      } else if (kind === 'label') {
        openLabels(anchor, keys);
        return;
      } else if (kind === 'move' || kind === 'copy') {
        const accountId = items[0].folder.accountId;
        const destination = await pickFolder({ title: kind === 'move' ? 'Move to folder' : 'Copy to folder', confirm: kind === 'move' ? 'Move' : 'Copy', accountId, excludeId: kind === 'move' && !virtual ? target.folder.id : undefined });
        if (!destination) return;
        if (kind === 'move') {
          await moveItems(items, destination);
          removeMoved(keys);
          toast(`${items.length} ${items.length === 1 ? 'message' : 'messages'} moved`);
        } else {
          await copyItems(items, destination);
          toast(`${items.length} ${items.length === 1 ? 'message' : 'messages'} copied`);
        }
      } else if (kind === 'snooze') {
        const snoozeItems = items.map((item, index) => ({ folder: item.folder, uid: item.uid, subject: messages[index]?.subject ?? '', from: messages[index]?.from[0] ? addressLabel(messages[index].from[0]) : '' }));
        void openSnooze(snoozeItems, (moved) => removeMoved(moved.map((item) => keys[snoozeItems.indexOf(item)]).filter(Boolean)));
        return;
      } else if (kind === 'archive') {
        const archive = findArchive(trees().get(items[0].folder.accountId) ?? []);
        if (archive) {
          await moveItems(items, archive);
          removeMoved(keys);
          toast('Archived');
        }
      } else if (kind === 'junk') {
        const roots = trees().get(items[0].folder.accountId) ?? [];
        const isJunk = !virtual && target.folder.type === 'junk';
        await junkItems(items, !isJunk, isJunk ? findByType(roots, 'inbox') : junkFolder(roots));
        removeMoved(keys);
        toast(isJunk ? 'Moved to the inbox' : 'Marked as spam');
      } else if (kind === 'delete') {
        const ok = await confirmDialog({ title: `Delete ${items.length === 1 ? 'this message' : `${items.length} messages`}?`, message: items.every((item) => item.folder.type === 'trash') ? 'Messages in the trash are deleted permanently.' : 'They will be moved to the trash.', confirmLabel: 'Delete', danger: true });
        if (!ok) return;
        if (await deleteItems(items)) {
          removeMoved(keys);
        }
      }
    } catch (error) {
      toast(errorMessage(error), 'error');
      void load({ keepSelection: true });
      return;
    }
    drawToolbar();
    drawList();
  }

  /** Opens the label panel for the rows with these keys. */
  function openLabels(anchor, keys) {
    const entries = keys.map(entryByKey).filter(Boolean);
    if (entries.length === 0) return;
    const only = entries.length === 1 ? messageOf(entries[0].key) : undefined;
    openLabelPanel(anchor, {
      items: entries.map((entry) => ({ folder: entry.folder, uid: entry.uid })),
      flagsOf: () => entries.map((entry) => messageOf(entry.key)?.labels ?? []),
      onApplied: onLabelApplied,
      message: only ? { sender: only.from[0]?.email ?? '', subject: only.subject } : undefined,
    });
  }

  /** The label panel changed a label on these messages: update the rows and the open message, and highlight a label just added. */
  function onLabelApplied(labelId, add, items) {
    let touchesPreview = false;
    for (const item of items) {
      const key = keyOf(item.folder, item.uid);
      const message = messageOf(key);
      if (!message) continue;
      message.labels = withLabel(message.labels, labelId, add);
      if (add) state.flash.add(`${key}|${labelId}`);
      if (key === state.active) touchesPreview = true;
    }
    drawList();
    if (touchesPreview) preview?.redraw();
  }

  /** Notes the labels `after` has and `before` lacks, to highlight them in the next draw; with no `before` there is nothing to compare. */
  function noteNewLabels(key, before, after) {
    if (!before) return;
    for (const label of messageLabels(after, allLabels())) if (!hasLabel(before, label.id)) state.flash.add(`${key}|${label.id}`);
  }

  function sortMenu(anchor) {
    const choices = SORTS.filter((sort) => !(sort.id === 'to' && !outgoingView) && !(sort.id === 'from' && outgoingView));
    openMenu(anchor, [
      ...choices.map((sort) => ({ label: sort.label, checked: state.order.sort === sort.id, onSelect: () => { state.order = { ...state.order, sort: sort.id }; void load(); } })),
      'divider',
      { label: 'Newest first', checked: !state.order.asc, onSelect: () => { state.order = { ...state.order, asc: false }; void load(); } },
      { label: 'Oldest first', checked: state.order.asc, onSelect: () => { state.order = { ...state.order, asc: true }; void load(); } },
    ]);
  }

  function labelFilterMenu(anchor) {
    openMenu(anchor, allLabels().map((label) => ({
      label: label.name,
      icon: 'tag',
      checked: state.labelFilter.has(label.id),
      onSelect: () => {
        if (state.labelFilter.has(label.id)) state.labelFilter.delete(label.id);
        else state.labelFilter.add(label.id);
        if (state.chip === 'important') state.chip = 'all';
        void load();
      },
    })));
  }

  /** Replaces the selection with what a choice of the select menu picks among the rows on screen. */
  function selectBy(choice) {
    const rows = screenKeys().map((key) => ({ key, read: messageOf(key)?.read, flagged: messageOf(key)?.flagged }));
    state.selected = new Set(selectKeys(choice, rows));
    state.anchor = null;
    drawToolbar();
    drawList();
  }

  function selectMenu(anchor) {
    openMenu(anchor, SELECT_CHOICES.map((choice) => ({ label: choice.label, onSelect: () => selectBy(choice.id) })));
  }

  /** The More menu: what the toolbar has no room for (all of it on a phone), then copy and mark all as read. */
  function moreMenu(anchor) {
    const bar = $('#listToolbar', container);
    const hidden = (kind) => $(`[data-bulk="${kind}"]`, bar)?.offsetParent === null;
    const keys = targetKeys();
    const none = keys.length === 0;
    const starred = !none && keys.every((key) => messageOf(key)?.flagged);
    const entry = (label, icon, kind) => ({ label, icon, disabled: none, onSelect: () => bulk(kind, anchor) });
    openMenu(anchor, [
      entry('Mark as read', 'mail-open', 'read'),
      entry('Mark as unread', 'mail', 'unread'),
      ...(hidden('star') ? [entry(starred ? 'Remove star' : 'Add star', 'star', 'star')] : []),
      ...(hidden('snooze') ? [entry('Snooze', 'clock', 'snooze')] : []),
      ...(hidden('move') ? [entry('Move to folder', 'folder', 'move')] : []),
      entry('Copy to folder', 'copy', 'copy'),
      ...(hidden('label') ? [entry('Labels', 'tag', 'label')] : []),
      ...(hidden('junk') ? [entry(junkLabel(), 'ban', 'junk')] : []),
      ...(virtual ? [] : ['divider', { label: 'Mark all as read', icon: 'check-circle', onSelect: () => markAllRead() }]),
    ]);
  }

  const setChip = (chip) => {
    state.chip = chip;
    if (chip === 'important') state.labelFilter.clear();
    void load();
  };

  const setScope = (scope) => {
    state.scope = scope;
    if (state.text.length >= MIN_SEARCH_LENGTH) void load();
  };

  /** The Modern filter button: the quick filters, the labels and where to search. */
  function filterMenu(anchor) {
    openMenu(anchor, [
      ...chips().filter((chip) => !(virtual && chip.id === 'starred')).map((chip) => ({ label: chip.label, checked: state.chip === chip.id, onSelect: () => setChip(chip.id) })),
      ...(allLabels().length > 0 ? ['divider', { label: state.labelFilter.size > 0 ? `Labels (${state.labelFilter.size})...` : 'Labels...', icon: 'tag', onSelect: () => labelFilterMenu(anchor) }] : []),
      'divider',
      ...scopeChoices().map((scope) => ({ label: `Search in: ${scope.label}`, checked: state.scope === scope.id, onSelect: () => setScope(scope.id) })),
    ]);
  }

  /** The older button shows the next page; the newer one goes back to the first. */
  function turnPage(older) {
    if (older) {
      const rows = $$('.mail-rows .mail-row', list).length;
      state.visible += PAGE_SIZE;
      drawList();
      void ensureHeaders();
      $$('.mail-rows .mail-row', list)[rows]?.scrollIntoView({ block: 'start' });
    } else {
      state.visible = PAGE_SIZE;
      drawList();
      list.scrollTop = 0;
    }
  }

  /** The filter button of the search box in the top bar belongs to the Modern, where the list has no filter chips. */
  let offSearchOptions = () => undefined;
  function syncSearchOptions() {
    offSearchOptions();
    offSearchOptions = isModern() ? ctx.shell.onSearchOptions(filterMenu) : () => undefined;
  }

  /** The layout style changed: draw the parts whose markup differs between the two styles again. */
  function restyle() {
    syncSearchOptions();
    drawToolbar();
    drawFilters();
    drawList();
    if (!state.active && canPreview()) showPaneEmpty();
  }

  async function markAllRead() {
    try {
      await markFolderRead(target.folder);
      for (const message of state.messages.values()) message.read = true;
      setUnseen(target.folder.accountId, target.folder.path, 0);
      drawList();
      drawToolbar();
      toast('All messages marked as read');
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  }

  const inboxView = !virtual && target.folder.type === 'inbox' && target.folder.accountId === PRIMARY_ACCOUNT;

  /** Tells the shared new-mail detector what this list just saw. Only a complete, unfiltered inbox counts. */
  function feedAlerts(unchanged = false) {
    if (!inboxView || state.text || state.chip !== 'all' || state.labelFilter.size > 0) return;
    const snapshot = unchanged ? null : { uids: state.entries.map((entry) => entry.uid), messages: new Map([...state.messages.values()].map((message) => [message.uid, message])) };
    getAlerts()?.observe(snapshot).catch(() => undefined);
  }

  const signature = () => [...state.pinned, ...state.entries].map((entry) => {
    const message = messageOf(entry.key);
    return `${entry.key}:${entry.level}${message ? `${Number(message.read)}${Number(message.flagged)}${Number(message.answered)}${message.labels.join('')}` : ''}`;
  }).join('|');

  /** Runs `draw` and puts the scroll position and keyboard focus back on the rows the person was looking at. */
  function keepPosition(draw) {
    const edge = cssRect(list).top;
    const focusKey = list.contains(document.activeElement) ? document.activeElement.closest('[data-key]')?.dataset.key : undefined;
    let anchor = null;
    if (list.scrollTop > 0) {
      const row = $$('.mail-row[data-key]', list).find((candidate) => cssRect(candidate).bottom > edge);
      if (row) anchor = { key: row.dataset.key, offset: cssRect(row).top - edge };
    }
    draw();
    const rowFor = (key) => $(`[data-key="${CSS.escape(key)}"]`, list);
    const moved = anchor ? rowFor(anchor.key) : null;
    if (moved) list.scrollTop += cssRect(moved).top - cssRect(list).top - anchor.offset;
    if (focusKey) rowFor(focusKey)?.focus({ preventScroll: true });
  }

  /**
   * Brings the list up to date without a loading state, so scroll position, selection, multi-select and the open
   * message stay as they are. Without `force` it first asks SOGo's changes API whether anything moved (getChangesAction).
   */
  async function refresh({ force = false } = {}) {
    if (state.loading || state.saved || state.error) return;
    const run = state.run;
    if (!force && state.syncToken !== '') {
      const probe = await folderChanges(target.folder, changesBody(state.syncToken, state.order));
      if (run !== state.run) return;
      if (!probe?.changed?.length && !probe?.deleted?.length) {
        if (probe?.syncToken) state.syncToken = String(probe.syncToken);
        feedAlerts(true);
        return;
      }
    }
    const data = await fetchFolder(target.folder, run);
    if (data === null) return;
    const before = signature();
    const entries = parseUidList(data.uids, Boolean(data.threaded)).map((entry) => ({ ...entry, folder: target.folder, key: keyOf(target.folder, entry.uid) }));
    const live = new Set(entries.map((entry) => entry.key));
    const known = new Set(state.entries.map((entry) => entry.key));
    const messages = new Map([...state.messages].filter(([key]) => live.has(key)));
    const fresh = parseHeaderRows(data.headers);
    for (const message of fresh) {
      const key = keyOf(target.folder, message.uid);
      noteNewLabels(key, known.has(key) ? state.messages.get(key)?.labels : [], message.labels);
      messages.set(key, sameHeader(key, message));
    }
    state.syncToken = String(data.syncToken ?? '');
    if (data.quotas) setQuota(data.quotas);
    if (data.unseenCount !== undefined && !viewOptions().unseenOnly) setUnseen(target.folder.accountId, target.folder.path, Number(data.unseenCount));
    state.entries = entries;
    state.messages = messages;
    state.threaded = Boolean(data.threaded);
    const refreshed = new Set(fresh.map((message) => keyOf(target.folder, message.uid)));
    await loadPinned(run, { fresh: force, stale: new Set(state.pinned.filter((entry) => entry.folder.id === target.folder.id && !refreshed.has(entry.key)).map((entry) => entry.key)) });
    if (run !== state.run) return;
    pruneSelection();
    if (signature() !== before) {
      keepPosition(() => {
        drawToolbar();
        drawList();
      });
    }
    void ensureHeaders();
    feedAlerts();
  }

  const poller = createPoller({
    task: () => (virtual || state.text ? Promise.resolve() : refresh()),
    getIntervalMs: () => pollInterval(refreshIntervalMs(getPreferences().defaults.SOGoRefreshViewCheck)),
  });

  /** Shows or hides the spin on the Refresh buttons (the toolbar is drawn again at times, so the state is kept and re-applied). */
  function markRefreshing() {
    for (const button of $$('[data-tool="refresh"]', container)) button.classList.toggle('is-spinning', state.refreshing);
  }

  async function refreshNow() {
    if (state.refreshing) return;
    state.refreshing = true;
    markRefreshing();
    // Spins for at least a moment, so a quick answer still shows that something happened.
    const minimum = new Promise((resolve) => setTimeout(resolve, REFRESH_SPIN_MIN_MS));
    try {
      if (virtual) await load({ keepSelection: true });
      else await refresh({ force: true });
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      await minimum;
      state.refreshing = false;
      markRefreshing();
    }
  }

  offs.push(
    on(container, 'click', '.mail-row:not(.skeleton)', (event, row) => {
      if (event.target.closest('[data-select],[data-star],[data-pin],[data-thread],[data-row-act]')) return;
      const entry = entryByKey(row.dataset.key);
      if (!entry) return;
      if (event.shiftKey || event.ctrlKey || event.metaKey) toggleSelect(entry.key, event.shiftKey);
      else openEntry(entry);
    }),
    on(container, 'click', '[data-select]', (event, button) => toggleSelect(button.dataset.select, event.shiftKey)),
    on(container, 'click', '[data-star]', (event, button) => void toggleStar(button.dataset.star)),
    on(container, 'click', '[data-pin]', (event, button) => togglePinKey(button.dataset.pin)),
    on(container, 'click', '[data-pinned-toggle]', () => {
      const collapse = !pinnedCollapsed();
      if (collapse) for (const entry of state.pinned) state.selected.delete(entry.key);
      setPinnedCollapsed(collapse);
    }),
    on(container, 'click', '[data-thread]', (event, button) => {
      const id = button.dataset.thread;
      if (state.collapsed.has(id)) state.collapsed.delete(id);
      else state.collapsed.add(id);
      drawList();
      void ensureHeaders();
    }),
    on(container, 'click', '[data-bulk]', (event, button) => void bulk(button.dataset.bulk, button)),
    on(container, 'click', '[data-row-act]', (event, button) => {
      const key = button.closest('.mail-row')?.dataset.key;
      const act = button.dataset.rowAct;
      if (!key) return;
      if (act === 'read') void toggleRead(key);
      else void bulk(act, button, [key]);
    }),
    on(container, 'click', '[data-md]', (event, button) => {
      const act = button.dataset.md;
      if (act === 'check') selectBy(screenState() === 'none' ? 'all' : 'none');
      else if (act === 'select-menu') selectMenu(button);
      else if (act === 'more') moreMenu(button);
      else turnPage(act === 'older');
    }),
    on(container, 'click', '[data-filter-clear]', (event, button) => {
      const which = button.dataset.filterClear;
      if (which === 'chip') state.chip = 'all';
      else if (which.startsWith('label:')) state.labelFilter.delete(which.slice('label:'.length));
      else {
        state.chip = 'all';
        state.labelFilter.clear();
      }
      void load();
    }),
    on(container, 'click', '[data-tool]', (event, button) => {
      const tool = button.dataset.tool;
      if (tool === 'refresh') void refreshNow();
      else if (tool === 'sort') sortMenu(button);
      else if (tool === 'view') openViewPopover(button);
      else if (tool === 'filter') filterMenu(button);
      else if (tool === 'mark-all') void markAllRead();
      else if (tool === 'select-all') {
        const all = visibleKeys();
        if (all.length > 0 && all.every((key) => state.selected.has(key))) state.selected.clear();
        else all.forEach((key) => state.selected.add(key));
        drawToolbar();
        drawList();
      }
    }),
    on(container, 'click', '[data-chip]', (event, button) => setChip(button.dataset.chip)),
    on(container, 'click', '[data-chip-labels]', (event, button) => labelFilterMenu(button)),
    on(container, 'change', '[data-scope]', (event, select) => setScope(select.value)),
    on(container, 'keydown', '.mail-row:not(.skeleton)', (event, row) => {
      const entry = entryByKey(row.dataset.key);
      if (!entry) return;
      const rows = $$('.mail-row:not(.skeleton)', list);
      const index = rows.indexOf(row);
      if (event.key === 'Enter') {
        event.preventDefault();
        openEntry(entry);
      } else if (event.key === ' ') {
        event.preventDefault();
        toggleSelect(entry.key, event.shiftKey);
        $(`[data-key="${CSS.escape(entry.key)}"]`, list)?.focus();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        rows[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        if (!state.selected.has(entry.key)) {
          state.selected.clear();
          state.selected.add(entry.key);
        }
        void bulk('delete');
      }
    }),
    on(container, 'contextmenu', '.mail-row:not(.skeleton)', (event, row) => {
      const entry = entryByKey(row.dataset.key);
      const message = entry ? messageOf(entry.key) : undefined;
      if (!entry || !message) return;
      event.preventDefault();
      rowMenu(entry, message, row, event);
    }),
  );
  const unsearch = ctx.shell.onSearch((text) => {
    state.text = text;
    if (text === '' || text.length >= MIN_SEARCH_LENGTH) void load();
    else toast(`Type at least ${MIN_SEARCH_LENGTH} characters to search.`);
  });
  /** Saved searches read where this list searches and choose it when one is run (saved-search-ui.js). */
  const unbindScope = bindSearchScope({
    get: () => state.scope,
    set: (scope) => {
      if (scope === state.scope || !scopeChoices().some((choice) => choice.id === scope)) return;
      setScope(scope);
      drawFilters();
    },
  });
  const reload = () => void load({ keepSelection: true });
  /** A label was created, renamed or recolored (Settings, or the label panel): draw the chips and the label filters again. */
  const relabel = () => {
    drawFilters();
    drawList();
  };
  /** The sidebar asked for one label: show only its messages. */
  function filterByLabel(id) {
    state.labelFilter = new Set([id]);
    if (state.chip === 'important') state.chip = 'all';
    void load();
  }
  window.addEventListener('mail:changed', reload);
  const unsubscribeLayout = shell.onLayout((next, previous) => {
    if (next.layoutStyle !== previous.layoutStyle) restyle();
    if (next.pane === previous.pane) return;
    if (next.pane === 'off') closePreview();
    else if (wide.matches && !previewPane.firstChild) showPaneEmpty();
  });
  offs.push(onPinnedChange(() => void syncPinned()), onColorRowsChange(() => drawList()), onLabelFilterRequest(filterByLabel));
  window.addEventListener(LABELS_CHANGED, relabel);
  const wanted = takeLabelFilter();
  if (wanted !== null) state.labelFilter.add(wanted);
  syncSearchOptions();
  poller.start();
  void load();

  return () => {
    // A load still on its way must not draw into a screen that is gone.
    state.run += 1;
    for (const off of offs) off();
    unsearch();
    unbindScope();
    offSearchOptions();
    unsubscribeLayout();
    closeViewPopover();
    window.removeEventListener('mail:changed', reload);
    window.removeEventListener(LABELS_CHANGED, relabel);
    poller.stop();
    observer?.disconnect();
    shell.destroy();
    widthObserver.disconnect();
    preview?.destroy();
    ctx.shell.clearSearch();
  };
}
