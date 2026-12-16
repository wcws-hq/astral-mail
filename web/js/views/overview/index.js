/**
 * Overview area (#/overview): a read-only summary of the mailbox, calendar and contacts, computed from what SOGo
 * returns. Each source loads on its own, so one failing source only affects its own cards. Results are cached in
 * memory for a few minutes; the Refresh button reloads everything. Nothing polls.
 */
import { $, html, on, render } from '../../core/dom.js';
import { makeFormatter } from '../../core/format.js';
import { iconize } from '../../core/icons.js';
import { getPreferences } from '../../core/prefs.js';
import { href } from '../../core/router.js';
import { makeCalendarFormat } from '../calendar/calendar-format.js';
import { addDays, todayIn, wallMinutes } from '../calendar/dates.js';
import { MIN_SEARCH_LENGTH, SEARCH_SCOPES } from '../mail/query.js';
import { accounts, folderNode, quota, subscribe } from '../mail/store.js';
import { ownAddresses } from './aggregate.js';
import { createCache } from './async-tools.js';
import { attachChartInteractions } from './chart-ui.js';
import { volumeChart } from './chart-svg.js';
import { RENDERERS, SOURCES, searchCard, searchResults, pageSkeleton } from './cards.js';
import { DAY_COUNT } from './queries.js';
import { derive, LOADING } from './model.js';
import { groupResults } from './search-model.js';
import { loadContacts, loadEvents, loadFolderCounts, loadMail, loadRecent, loadTasks, loadVolume, searchFolders } from './sources.js';

const CACHE_MS = 5 * 60_000;
const CHART_HEIGHT = 264;
const CHART_HEIGHT_SMALL = 208;
const SMALL_WIDTH = 520;
const QUICK_WAIT_MS = 6000;
const SOURCE_KEYS = ['mail', 'counts', 'volume', 'recent', 'events', 'tasks', 'contacts'];
const NEEDS_INBOX = new Set(['counts', 'volume', 'recent']);
const SEARCH_SCOPE_DEFAULT = 'subject_or_from';

/** Results stay for a few minutes so coming back to the page is instant. Cleared with the Refresh button. */
const cache = createCache(CACHE_MS);

/**
 * Clicks an element that another area draws once it has loaded (used by the quick actions, which open the calendar or
 * the address book and then press its own "new" button). Gives up quietly after a few seconds.
 */
function clickWhenReady(selector) {
  const root = $('#view');
  if (!root) return;
  const find = () => root.querySelector(selector);
  const stop = (observer, timer) => {
    observer.disconnect();
    window.clearTimeout(timer);
  };
  const observer = new MutationObserver(() => {
    const target = find();
    if (target instanceof HTMLElement) {
      stop(observer, timer);
      target.click();
    }
  });
  const timer = window.setTimeout(() => {
    observer.disconnect();
  }, QUICK_WAIT_MS);
  observer.observe(root, { childList: true, subtree: true });
}

const QUICK_ACTIONS = { event: '[data-new-event]', contact: '[data-action="new-card"]' };

/**
 * @param {HTMLElement} container
 * @param {object} ctx router context
 * @returns {Promise<() => void>} cleanup
 */
export async function mount(container, ctx) {
  const defaults = getPreferences().defaults;
  const timeZone = defaults.SOGoTimeZone || 'UTC';
  const fmt = makeCalendarFormat(defaults);
  const clock = makeFormatter(defaults);
  const firstDayPref = Number(defaults.SOGoFirstDayOfWeek);
  const firstDay = Number.isInteger(firstDayPref) && firstDayPref >= 0 && firstDayPref < 7 ? firstDayPref : 1;
  let today = todayIn(timeZone);
  let sequence = 0;
  let disposed = false;
  let paintFrame = 0;
  let chartWidth = 0;
  let search = { run: 0, state: null, expanded: new Set() };
  const painted = new Map();
  const states = Object.fromEntries(SOURCE_KEYS.map((key) => [key, LOADING]));

  const cacheKey = (key) => (key === 'volume' ? `volume:${today.getTime()}` : key);

  render(container, html`<div class="ov-page">
    <div class="page-heading ov-heading">
      <div><h1>Overview</h1><p class="ov-subtitle" data-subtitle></p></div>
      <div class="ov-actions">
        <button type="button" class="btn" data-refresh><span data-icon="refresh"></span> Refresh</button>
        <a class="btn" href="${href('contacts')}" data-quick="contact"><span data-icon="users"></span> New contact</a>
        <a class="btn" href="${href('calendar')}" data-quick="event"><span data-icon="calendar"></span> New event</a>
        <a class="btn primary" href="${href('compose')}"><span data-icon="pen-line"></span> New message</a>
      </div>
    </div>
    <div class="ov-layout">${pageSkeleton()}</div>
  </div>`);
  iconize(container);
  const card = (key) => $(`[data-card="${key}"]`, container);

  /* ----- painting ----- */

  function model() {
    const inbox = states.mail.status === 'ready' ? folderNode(states.mail.data.inbox.accountId, states.mail.data.inbox.path) : null;
    const context = {
      today,
      nowWall: wallMinutes(Date.now() / 1000, timeZone),
      firstDay,
      ownEmails: ownAddresses(accounts()),
      formatDay: fmt.dayHeading,
      liveUnseen: inbox?.unseen,
      quota: quota(),
    };
    return { st: states, d: derive(states, context), today, nowWall: context.nowWall };
  }

  function chartMarkup(m) {
    if (!m.d.buckets || chartWidth < 1) return '';
    const height = chartWidth < SMALL_WIDTH ? CHART_HEIGHT_SMALL : CHART_HEIGHT;
    return volumeChart(m.d.buckets, { width: chartWidth, height, formatDay: fmt.dayMonth, formatDayLong: fmt.dayHeading });
  }

  function paintCard(key, markup) {
    const element = card(key);
    const text = String(markup);
    if (!element || painted.get(key) === text) return;
    painted.set(key, text);
    element.innerHTML = text;
    iconize(element);
  }

  function paintSubtitle() {
    const first = addDays(today, -(DAY_COUNT - 1));
    const loaded = SOURCE_KEYS.map((key) => states[key]?.at).filter(Boolean);
    const updated = loaded.length > 0 ? ` Updated ${clock.time(new Date(Math.min(...loaded)))}.` : '';
    $('[data-subtitle]', container).textContent = `${fmt.weekRange(first, today)}.${updated}`;
  }

  function paintAll() {
    paintFrame = 0;
    if (disposed) return;
    const m = model();
    for (const [key, renderer] of Object.entries(RENDERERS)) paintCard(key, renderer(m, fmt, key === 'volume' ? chartMarkup(m) : ''));
    paintSubtitle();
  }

  function schedulePaint() {
    if (paintFrame === 0) paintFrame = window.requestAnimationFrame(paintAll);
  }

  /** Redraws only the chart when the card width changes. */
  function resizeChart() {
    const host = $('[data-chart-host]', container);
    const width = Math.floor((host ?? card('volume'))?.clientWidth ?? 0);
    if (width === 0 || width === chartWidth) return;
    chartWidth = width;
    const m = model();
    const svg = host?.querySelector('svg');
    if (svg && m.d.buckets) {
      svg.insertAdjacentHTML('afterend', chartMarkup(m));
      svg.remove();
      painted.delete('volume');
    } else {
      schedulePaint();
    }
  }

  /* ----- loading ----- */

  async function loadAll({ force = false, only = null } = {}) {
    sequence += 1;
    const run = sequence;
    const wanted = new Set(only ?? SOURCE_KEYS);
    if (only && [...wanted].some((key) => NEEDS_INBOX.has(key)) && states.mail.status !== 'ready') wanted.add('mail');
    today = todayIn(timeZone);
    const refresh = $('[data-refresh]', container);
    refresh.disabled = true;
    refresh.setAttribute('aria-busy', 'true');

    const settle = (key, state) => {
      if (disposed || run !== sequence) return;
      states[key] = state;
      schedulePaint();
    };
    const fetchSource = async (key, loader) => {
      try {
        const entry = await cache.load(cacheKey(key), loader, { force });
        settle(key, { status: 'ready', data: entry.value, at: entry.at });
        return entry.value;
      } catch (error) {
        settle(key, { status: 'error', error });
        throw error;
      }
    };
    const mailJob = wanted.has('mail') ? fetchSource('mail', () => loadMail(force)) : Promise.resolve(states.mail.data);
    const afterMail = (key, loader) => {
      if (!wanted.has(key)) return Promise.resolve();
      return mailJob.then(
        (mail) => fetchSource(key, () => loader(mail.inbox)),
        (error) => {
          settle(key, { status: 'error', error });
        },
      );
    };
    const jobs = [
      mailJob,
      afterMail('counts', () => loadFolderCounts()),
      afterMail('volume', (inbox) => loadVolume({ inbox, today })),
      afterMail('recent', (inbox) => loadRecent({ inbox })),
      wanted.has('events') ? fetchSource('events', loadEvents) : null,
      wanted.has('tasks') ? fetchSource('tasks', loadTasks) : null,
      wanted.has('contacts') ? fetchSource('contacts', () => loadContacts(ctx.session.username)) : null,
    ].filter(Boolean);
    await Promise.allSettled(jobs);
    if (run === sequence && !disposed) {
      refresh.disabled = false;
      refresh.removeAttribute('aria-busy');
    }
  }

  /** What the cache already holds is shown at once; the rest loads. */
  function restoreFromCache() {
    for (const key of SOURCE_KEYS) {
      const hit = cache.peek(cacheKey(key));
      if (hit) states[key] = { status: 'ready', data: hit.value, at: hit.at };
    }
  }

  /* ----- search ----- */

  function paintSearch() {
    const host = $('[data-search-results]', container);
    if (host) {
      render(host, searchResults(search.state, search.expanded));
      iconize(host);
    }
  }

  async function runSearch(text, scope) {
    const query = text.trim();
    search.run += 1;
    const run = search.run;
    search.expanded = new Set();
    if (query.length < MIN_SEARCH_LENGTH) {
      search.state = query === '' ? null : { status: 'error', error: new Error(`Type at least ${MIN_SEARCH_LENGTH} characters to search.`) };
      paintSearch();
      return;
    }
    search.state = { status: 'loading', query };
    paintSearch();
    try {
      if (states.mail.status !== 'ready') await loadMail(false);
      const results = await searchFolders({ scope, text: query, isCurrent: () => run === search.run && !disposed });
      if (run !== search.run || disposed) return;
      search.state = { status: 'ready', query, ...groupResults(results) };
    } catch (error) {
      if (run !== search.run || disposed) return;
      search.state = { status: 'error', error };
    }
    paintSearch();
  }

  const searchBox = card('search');
  render(searchBox, searchCard(SEARCH_SCOPES, SEARCH_SCOPE_DEFAULT));
  iconize(searchBox);

  /* ----- events ----- */

  const offs = [
    attachChartInteractions(card('volume')),
    on(container, 'click', '[data-refresh]', () => {
      cache.clear();
      void loadAll({ force: true });
    }),
    on(container, 'click', '[data-retry]', (_event, button) => {
      const key = button.dataset.retry;
      const sources = SOURCES[key] ?? SOURCE_KEYS;
      for (const source of sources) states[source] = LOADING;
      schedulePaint();
      void loadAll({ force: true, only: sources });
    }),
    on(container, 'click', '[data-quick]', (_event, link) => {
      clickWhenReady(QUICK_ACTIONS[link.dataset.quick] ?? '');
    }),
    on(container, 'submit', '[data-search-form]', (event, form) => {
      event.preventDefault();
      const data = new FormData(form);
      void runSearch(String(data.get('q') ?? ''), String(data.get('scope') ?? SEARCH_SCOPE_DEFAULT));
    }),
    on(container, 'click', '[data-sender]', (_event, button) => {
      const form = $('[data-search-form]', container);
      const input = $('[data-search-input]', container);
      const scope = $('[data-search-scope]', container);
      if (!form || !input || !scope) return;
      input.value = button.dataset.sender ?? '';
      scope.value = 'from';
      form.requestSubmit();
      form.scrollIntoView({ block: 'nearest' });
    }),
    on(container, 'click', '[data-expand-group]', (_event, button) => {
      search.expanded.add(button.dataset.expandGroup ?? '');
      paintSearch();
    }),
    on(container, 'click', '[data-clear-search]', () => {
      search.run += 1;
      search.state = null;
      const input = $('[data-search-input]', container);
      if (input) input.value = '';
      paintSearch();
      input?.focus();
    }),
  ];
  const unsubscribe = subscribe(schedulePaint);
  const observer = new ResizeObserver(resizeChart);
  observer.observe(container);

  restoreFromCache();
  paintAll();
  resizeChart();
  void loadAll();

  return () => {
    disposed = true;
    sequence += 1;
    search.run += 1;
    window.cancelAnimationFrame(paintFrame);
    observer.disconnect();
    unsubscribe();
    for (const off of offs) off();
  };
}
