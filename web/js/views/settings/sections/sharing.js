/**
 * Settings, Sharing and delegation: what is shared with the user, what the user shares, and who may send as them.
 * Each list loads on its own, so one failing source leaves the others working. Everything is read only until the person
 * chooses an action, and every action that takes access away asks first. The scan of the user's own folders runs only
 * when asked (see model/sharing-scan.js) and its result is kept for the rest of the session.
 */
import { on } from '../../../core/dom.js';
import { iconize } from '../../../core/icons.js';
import { confirmDialog, errorMessage, toast } from '../../../core/ui.js';
import { openSubscribeDialog } from '../../dav/subscribe-dialog.js';
import { flattenTree } from '../../mail/folders.js';
import { buildDelegation, buildScanTargets, collectSharedMailboxes, describeSharedBook, describeSharedCalendar, mergeRecords, subscribedOnly } from '../model/sharing.js';
import { SCAN_LIMITS, runScan } from '../model/sharing-scan.js';
import { booksMarkup, calendarsMarkup, delegationMarkup, mailMarkup, overviewMarkup, pageMarkup, progressText, scanResultsMarkup, scanStatusMarkup, visibilityMarkup } from '../sharing-markup.js';
import {
  addDelegate, knownPerson, loadBookSharing, loadCalendarSharing, loadMailSharing, lookupPeople, openRightsEditor, removeDelegate, scanLoaders, setMailSubscription, stopSharing,
  subscribeFound, unsubscribeShared,
} from '../sharing-sources.js';
import { attachUserSearch } from '../user-search.js';

const EMPTY_PROGRESS = { done: 0, total: 0, requests: 0, name: '' };
const RELOAD_ONE = { ...SCAN_LIMITS, pauseMs: 0 };
const SOURCES = ['mail', 'calendars', 'books', 'delegation'];
const NOUNS = { mail: 'folder', calendar: 'calendar', contact: 'address book' };

/** The last scan, kept while the page is closed and opened again. It belongs to one login. */
let remembered = null;

function emptyScan() {
  return { status: 'idle', progress: EMPTY_PROGRESS, records: [], at: 0, stopped: '', requests: 0 };
}

/** @param {HTMLElement} root @param {{ctx: object, store: object}} env */
export function mountSharing(root, env) {
  const login = env.ctx.session.username;
  const state = {
    mail: { status: 'loading', data: null, groups: [], showSubscribedOnly: false, error: '' },
    calendars: { status: 'loading', data: null, shared: [], error: '' },
    books: { status: 'loading', data: null, shared: [], error: '' },
    delegation: { status: 'loading', data: null, error: '' },
    scan: remembered?.login === login ? { ...remembered.scan, status: 'done' } : emptyScan(),
    expanded: new Set(),
    busy: new Set(),
    people: (uid) => ({ uid, ...knownPerson(uid) }),
  };
  const offs = [];
  let disposed = false;
  let controller = null;

  root.replaceChildren();
  root.insertAdjacentHTML('beforeend', String(pageMarkup()));
  iconize(root);

  const targets = () => buildScanTargets({ roots: state.mail.data?.roots ?? null, calendars: state.calendars.data, books: state.books.data });
  const parts = {
    overview: () => overviewMarkup(state),
    mail: () => mailMarkup(state),
    calendars: () => calendarsMarkup(state),
    books: () => booksMarkup(state),
    'scan-status': () => scanStatusMarkup(state, targets().length),
    'scan-results': () => scanResultsMarkup(state),
    delegation: () => delegationMarkup(state),
    visibility: () => visibilityMarkup(state),
  };

  /** Redraws parts, keeping keyboard focus on the same control when it still exists. */
  function paint(...names) {
    if (disposed) return;
    for (const name of names) {
      const part = root.querySelector(`[data-part="${name}"]`);
      if (!part) continue;
      const focused = part.contains(document.activeElement) ? document.activeElement.dataset.focusKey : undefined;
      part.innerHTML = String(parts[name]());
      iconize(part);
      if (focused) part.querySelector(`[data-focus-key="${CSS.escape(focused)}"]`)?.focus();
    }
  }
  const paintScan = () => paint('overview', 'scan-status', 'scan-results', 'visibility');
  const remember = () => {
    remembered = { login, scan: state.scan };
  };

  /* ----- sources ----- */

  function deriveMail() {
    state.mail.showSubscribedOnly = subscribedOnly(env.store.prefs);
    state.mail.groups = collectSharedMailboxes(state.mail.data.roots, { showSubscribedOnly: state.mail.showSubscribedOnly });
  }

  async function refreshDelegation() {
    await env.store.refreshPrefs();
    state.delegation.data = buildDelegation(env.store.prefs, [...env.store.info.defaultEmailAddresses, login]);
    void lookupPeople(state.delegation.data.delegators).then(() => paint('delegation'));
  }

  const loaders = {
    async mail() {
      state.mail.data = await loadMailSharing();
      deriveMail();
    },
    async calendars() {
      state.calendars.data = await loadCalendarSharing(login);
      state.calendars.shared = state.calendars.data.subscriptions.map(describeSharedCalendar);
    },
    async books() {
      state.books.data = await loadBookSharing(login);
      state.books.shared = state.books.data.filter((book) => book.isSubscription).map(describeSharedBook);
    },
    delegation: refreshDelegation,
  };

  async function loadSource(name) {
    const source = state[name];
    source.status = 'loading';
    paint(name, 'overview');
    try {
      await loaders[name]();
      source.status = 'ready';
      source.error = '';
    } catch (error) {
      source.status = 'error';
      source.error = errorMessage(error, 'The server did not answer.');
    }
    paint(name, 'overview', 'visibility');
    if (state.scan.status !== 'running') paint('scan-status');
  }

  /* ----- shared with me ----- */

  async function toggleMail(path, subscribe) {
    const key = `mail:${path}`;
    const node = flattenTree(state.mail.data.roots, true).find((entry) => entry.path === path);
    state.busy.add(key);
    paint('mail');
    try {
      await setMailSubscription(path, subscribe);
      if (node) node.subscribed = subscribe;
      deriveMail();
      toast(subscribe ? 'Subscribed. The folder is in your folder list.' : 'Unsubscribed.');
    } finally {
      state.busy.delete(key);
      paint('mail', 'overview');
    }
  }

  async function unsubscribe(kind, id) {
    const item = (kind === 'calendar' ? state.calendars : state.books).shared.find((entry) => entry.id === id);
    if (!item) return;
    const confirmed = await confirmDialog({
      title: `Unsubscribe from ${NOUNS[kind]}?`,
      message: `Stop showing "${item.name}"? It stays with ${item.owner}, who can share it with you again.`,
      confirmLabel: 'Unsubscribe',
      danger: true,
    });
    if (!confirmed) return;
    const key = `${kind}:${id}`;
    state.busy.add(key);
    paint(kind === 'calendar' ? 'calendars' : 'books');
    try {
      await unsubscribeShared(kind, id);
      toast('Unsubscribed.');
    } finally {
      state.busy.delete(key);
    }
    await loadSource(kind === 'calendar' ? 'calendars' : 'books');
  }

  function findShared(kind) {
    openSubscribeDialog({
      kind,
      onSelect: async (folder) => {
        await subscribeFound(folder);
        void loadSource(kind === 'calendar' ? 'calendars' : 'books');
      },
    });
  }

  /* ----- shared by me ----- */

  function updateProgress() {
    const { progress } = state.scan;
    const bar = root.querySelector('[data-progress-bar]');
    const text = root.querySelector('[data-progress-text]');
    if (bar) {
      bar.style.width = `${progress.total === 0 ? 0 : Math.round((progress.done / progress.total) * 100)}%`;
      bar.parentElement?.setAttribute('aria-valuenow', String(progress.done));
      bar.parentElement?.setAttribute('aria-valuemax', String(progress.total));
    }
    if (text) text.textContent = progressText(progress);
  }

  async function startScan() {
    const list = targets();
    if (state.scan.status === 'running' || list.length === 0) return;
    controller = new AbortController();
    const previous = state.scan.records;
    state.scan = { ...state.scan, status: 'running', progress: { ...EMPTY_PROGRESS, total: list.length } };
    paint('scan-status', 'scan-results');
    const result = await runScan({
      targets: list,
      loaders: scanLoaders,
      signal: controller.signal,
      onProgress: (progress) => {
        state.scan.progress = progress;
        updateProgress();
      },
    });
    controller = null;
    if (disposed) return;
    state.scan = { status: 'done', progress: EMPTY_PROGRESS, records: mergeRecords(previous, result.records), at: Date.now(), stopped: result.stopped, requests: result.requests };
    remember();
    paintScan();
    const checked = result.records.filter((record) => record.state !== 'skipped').length;
    toast(result.stopped === '' ? `Scan finished: ${checked} checked.` : `Scan stopped after ${checked} checked.`, result.stopped === 'errors' ? 'error' : 'success');
    root.querySelector('[data-act="scan-start"]')?.focus();
  }

  /** Asks again about one folder, for example after its rights were edited. */
  async function rescan(key) {
    const target = state.scan.records.find((record) => record.key === key);
    if (!target) return;
    state.busy.add(key);
    paint('scan-results');
    try {
      const { records } = await runScan({ targets: [target], loaders: scanLoaders, limits: RELOAD_ONE, sleep: () => Promise.resolve() });
      state.scan = { ...state.scan, records: state.scan.records.map((record) => (record.key === key ? records[0] : record)) };
      remember();
    } finally {
      state.busy.delete(key);
      if (!disposed) paintScan();
    }
  }

  async function editRights(key) {
    const record = state.scan.records.find((entry) => entry.key === key);
    if (!record) return;
    await openRightsEditor(record);
    await rescan(key);
  }

  async function stopSharingWith(key, uid) {
    const record = state.scan.records.find((entry) => entry.key === key);
    const entry = record?.entries.find((item) => item.uid === uid);
    if (!record || !entry) return;
    const internet = entry.principal === 'internet';
    const wide = internet || entry.principal === 'everyone';
    const confirmed = await confirmDialog({
      title: wide ? `Close "${record.name}" to ${internet ? 'the internet' : 'all users'}?` : `Stop sharing with ${entry.name}?`,
      message: wide
        ? `${entry.name} will lose every right on this ${NOUNS[record.kind]}. People who use it that way will no longer see it. You can open it up again later.`
        : `${entry.name} will no longer be able to open "${record.name}". Whatever they already copied stays with them. You can share it with them again later.`,
      confirmLabel: 'Stop sharing',
      danger: true,
    });
    if (!confirmed) return;
    state.busy.add(key);
    paint('scan-results');
    try {
      await stopSharing(record, entry);
      toast(`Stopped sharing "${record.name}" with ${entry.name}.`);
    } finally {
      state.busy.delete(key);
    }
    await rescan(key);
  }

  /* ----- delegates ----- */

  async function removeDelegateAfterAsking(uid) {
    const delegate = state.delegation.data?.delegates.find((entry) => entry.uid === uid);
    if (!delegate) return;
    const confirmed = await confirmDialog({
      title: 'Remove delegate?',
      message: `${delegate.name} will no longer be able to send mail as you. Messages they already sent stay sent.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!confirmed) return;
    const key = `delegate:${uid}`;
    state.busy.add(key);
    paint('delegation');
    try {
      await removeDelegate(uid);
      await refreshDelegation();
      toast('Delegate removed.');
    } finally {
      state.busy.delete(key);
      paint('delegation', 'overview', 'visibility');
    }
  }

  async function addDelegatePerson(user) {
    try {
      await addDelegate(user.uid);
      await refreshDelegation();
      toast('Delegate added.');
    } catch (error) {
      toast(errorMessage(error, 'The delegate could not be added.'), 'error');
    }
    paint('delegation', 'overview', 'visibility');
  }

  /* ----- events ----- */

  const actions = {
    retry: (element) => loadSource(element.dataset.source),
    'mail-sub': (element) => toggleMail(element.dataset.path, true),
    'mail-unsub': (element) => toggleMail(element.dataset.path, false),
    'calendar-unsub': (element) => unsubscribe('calendar', element.dataset.id),
    'contact-unsub': (element) => unsubscribe('contact', element.dataset.id),
    'show-more': (element) => {
      const group = element.dataset.group;
      if (state.expanded.has(group)) state.expanded.delete(group);
      else state.expanded.add(group);
      paint('mail');
    },
    'find-calendar': () => findShared('calendar'),
    'find-book': () => findShared('contact'),
    'scan-start': () => startScan(),
    'scan-stop': () => controller?.abort(),
    'edit-rights': (element) => editRights(element.dataset.key),
    'refresh-folder': (element) => rescan(element.dataset.key),
    'stop-sharing': (element) => stopSharingWith(element.dataset.key, element.dataset.uid),
    'delegate-remove': (element) => removeDelegateAfterAsking(element.dataset.uid),
  };

  offs.push(
    on(root, 'click', '[data-act]', (event, element) => {
      const action = actions[element.dataset.act];
      if (!action) return;
      event.preventDefault();
      void Promise.resolve(action(element)).catch((error) => {
        toast(errorMessage(error), 'error');
      });
    }),
  );
  attachUserSearch(
    { panel: root, on: (type, selector, handler) => offs.push(on(root, type, selector, handler)) },
    'delegates',
    { exclude: () => (state.delegation.data?.delegates ?? []).map((delegate) => delegate.uid), onPick: addDelegatePerson },
  );

  paint(...Object.keys(parts));
  void Promise.all(SOURCES.map(loadSource));

  return () => {
    disposed = true;
    controller?.abort();
    for (const off of offs) off();
  };
}
