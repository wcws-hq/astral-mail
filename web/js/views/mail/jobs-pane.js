/**
 * The Scheduled and Reminders screens: the mail layout (list pane with a slim toolbar, reading pane, the same splitter,
 * Modern and Classic) for items that are kept by this app's backend instead of in a mail folder. Each screen supplies a
 * spec (what the items are, how a row and the details read, what the toolbar can do); this file does the rest: selection,
 * filters, keyboard, the reading pane, refreshing and the single-column behavior on a narrow screen, where an item opens
 * on a page of its own (#/mail/~scheduled/<id>) with a link back.
 *
 * Rows use the message row markup and the ids of list.js (#mailList, #listToolbar, [data-key], [data-select]), so the
 * keyboard commands of list-commands.js (j and k, Enter, x, Escape) work here as well.
 */
import { $, $$, html, on, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { currentLayout } from '../../core/layout-store.js';
import { cssRect, widthQuery } from '../../core/ui-scale.js';
import { errorMessage, showError, showLoading, toast, withPending } from '../../core/ui.js';
import { pageHtml, paneHtml, rowHtml } from './jobs-markup.js';
import { filterJobs, jobsCounter, keepLive, pickKeys, selectChoicesFor, targetKeys } from './jobs-model.js';
import { emptyRow } from './list-empty.js';
import { selectionState } from './list-toolbar-model.js';
import { openMenu } from './menu.js';
import { isModern, mountPaneShell, selectControl, showPaneEmpty } from './pane-shell.js';
import { closeViewPopover, openViewPopover } from './view-options.js';

const WIDE_QUERY = '(min-width: 1261px)';
const PANE_EMPTY = { icon: 'mail-open', title: 'Select an item to see its details', classic: { title: 'Select an item to see its details', text: '' } };

/**
 * @typedef {object} JobsSpec
 * @property {string} route the route segment of the screen ('~scheduled')
 * @property {string} title the name of the screen
 * @property {{one: string, many: string}} noun what an item is called
 * @property {{icon: string, title: string, text: string}} empty what the list says when there is nothing
 * @property {Array<{id: string, label: string, test: (job: object) => boolean}>} filters the filter menu, All first
 * @property {() => object[]} jobs every item, in the order the list shows them
 * @property {() => boolean} loaded whether the first answer has arrived
 * @property {(listener: () => void) => () => void} subscribe tells when the items changed
 * @property {() => Promise<unknown>} refresh asks the store for the items again
 * @property {number} refreshMs how often to ask while the screen is open
 * @property {() => object} env what the row and detail models need (the clock and the date format)
 * @property {(job: object, env: object) => object} rowOf the row model (see scheduledRow)
 * @property {(job: object, env: object) => object} detailOf the reading pane model (see scheduledDetail)
 * @property {(job: object, action: {id: string}) => string | undefined} hrefOf the address of an action that is a link
 * @property {(targets: object[]) => Array<{id: string, icon: string, label: string, enabled: boolean}>} toolbar the toolbar buttons for what is checked or open
 * @property {(id: string, targets: object[]) => Promise<void>} runBulk runs a toolbar button
 * @property {(id: string, job: object) => Promise<void>} runAction runs a button of the reading pane
 * @property {() => object | string} banner a notice above the rows
 * @property {string} note a small explanation under the rows
 * @property {(jobs: object[]) => string} pageTitle the tab title
 * @property {(jobs: object[]) => string} badge the text of the heading badge
 * @property {(jobs: object[]) => void} [seen] called after each draw
 */

/**
 * @param {HTMLElement} container
 * @param {object} ctx area context
 * @param {JobsSpec} spec
 * @returns {{destroy: () => void, update: (ctx: object) => void}}
 */
export function mountJobsPane(container, ctx, spec) {
  const wide = widthQuery(WIDE_QUERY);
  const canPreview = () => wide.matches && currentLayout().pane !== 'off';
  const state = { selected: new Set(), active: null, anchor: null, filter: 'all', error: null };
  const listHref = () => ctx.href('mail', spec.route);
  let routeId = ctx.route.path[1] ?? null;
  let destroyed = false;
  let shell = null;
  let built = '';
  let offLayout = () => undefined;
  const drawn = { toolbar: '', filters: '', list: '', detail: '' };

  const modeNow = () => (routeId !== null && !canPreview() ? 'page' : 'workspace');

  /** Beside the list the open item lives in the pane, not in the address: an address that names one opens it there and goes back to the list's own. */
  function adoptRoute() {
    if (routeId === null || !canPreview()) return;
    state.active = routeId;
    routeId = null;
    window.history.replaceState(window.history.state, '', listHref());
  }
  const findJob = (key) => spec.jobs().find((job) => job.id === key);
  const visible = () => filterJobs(spec.jobs(), spec.filters, state.filter);
  const targets = () => targetKeys(state.selected, state.active).map(findJob).filter(Boolean);
  const checkState = () => {
    const rows = visible();
    return selectionState(rows.filter((job) => state.selected.has(job.id)).length, rows.length);
  };
  const openId = () => (built === 'page' ? routeId : state.active);

  // ---- drawing ----

  /** Puts `markup` into `host` unless it is what is already there, so a refresh that changed nothing does not cost focus or scroll position. */
  function paint(host, slot, markup, after) {
    const text = String(markup);
    if (drawn[slot] === text) return false;
    drawn[slot] = text;
    const focus = document.activeElement instanceof Element && host.contains(document.activeElement) ? document.activeElement : null;
    const memory = focus ? { key: focus.closest('[data-key]')?.dataset.key, action: focus.closest('[data-job-action]')?.dataset.jobAction } : null;
    const scrollTop = host.scrollTop;
    render(host, markup);
    iconize(host);
    host.scrollTop = scrollTop;
    after?.();
    if (memory?.key) $(`[data-key="${CSS.escape(memory.key)}"]`, host)?.focus({ preventScroll: true });
    else if (memory?.action) $(`[data-job-action="${CSS.escape(memory.action)}"]`, host)?.focus({ preventScroll: true });
    return true;
  }

  function drawToolbar() {
    const jobs = spec.jobs();
    const visibleRows = visible();
    const picked = targets();
    const selected = state.selected.size;
    const actions = spec.toolbar(picked);
    const counter = jobsCounter({ shown: visibleRows.length, total: jobs.length, selected, noun: spec.noun });
    const badge = $('#jobsBadge', container);
    if (badge) {
      badge.textContent = spec.badge(jobs);
      badge.hidden = badge.textContent === '';
    }
    if (isModern()) {
      const check = checkState();
      const button = (action) => html`<button type="button" class="icon-button md-btn" data-bulk="${action.id}" title="${action.label}" aria-label="${action.label}" ${action.enabled ? '' : 'disabled'}><span data-icon="${action.icon}"></span></button>`;
      paint(shell.toolbar, 'toolbar', html`<div class="md-toolbar" role="toolbar" aria-label="${spec.title} actions">
        ${selectControl(check, spec.noun.many)}
        <div class="md-group">${actions.map(button)}</div>
        <span class="md-sep" aria-hidden="true"></span>
        <button type="button" class="icon-button md-btn" data-tool="refresh" title="Refresh" aria-label="Refresh ${spec.noun.many}"><span data-icon="refresh"></span></button>
        <span class="md-spacer"></span>
        <div class="md-counter">${selected > 0 ? html`<button type="button" class="icon-button md-btn" data-bulk="clear" title="Clear selection" aria-label="Clear selection"><span data-icon="x"></span></button>` : ''}<span class="md-count-text" role="status">${counter}</span></div>
        <div class="md-group">
          <button type="button" class="icon-button md-btn${state.filter === 'all' ? '' : ' is-active'}" data-tool="filter" title="Filter" aria-label="Filter ${spec.noun.many}" aria-haspopup="menu"><span data-icon="filter"></span></button>
          <button type="button" class="icon-button md-btn" data-tool="view" title="View options" aria-label="View options" aria-haspopup="dialog" aria-expanded="false"><span data-icon="list"></span></button>
        </div>
      </div>`);
      return;
    }
    const button = (action) => html`<button type="button" class="icon-button" data-bulk="${action.id}" title="${action.label}" aria-label="${action.label}" ${action.enabled ? '' : 'disabled'}><span data-icon="${action.icon}"></span></button>`;
    paint(shell.toolbar, 'toolbar', selected > 0
      ? html`<div class="mail-list-title bulk-title"><button type="button" class="icon-button" data-bulk="clear" aria-label="Clear selection" title="Clear selection"><span data-icon="x"></span></button> ${selected} selected</div>
        <div class="toolbar-actions bulk-actions" role="toolbar" aria-label="Actions for selected ${spec.noun.many}">${actions.map(button)}</div>`
      : html`<div class="mail-list-title">${spec.title}<span>(${jobs.length})</span></div>
        <div class="toolbar-actions">
          <button type="button" class="icon-button" data-tool="select-all" title="Select all" aria-label="Select all ${spec.noun.many}"><span data-icon="check-square"></span></button>
          <button type="button" class="icon-button" data-tool="view" title="View options" aria-label="View options" aria-haspopup="dialog" aria-expanded="false"><span data-icon="list"></span></button>
          <button type="button" class="icon-button" data-tool="refresh" title="Refresh" aria-label="Refresh ${spec.noun.many}"><span data-icon="refresh"></span></button>
        </div>`);
  }

  function drawFilters() {
    const row = shell.filterRow;
    if (isModern()) {
      const active = spec.filters.find((filter) => filter.id === state.filter);
      row.hidden = state.filter === 'all';
      paint(row, 'filters', state.filter === 'all' || !active ? '' : html`<span class="md-filter-title">Showing</span><span class="md-filter-chip">${active.label}<button type="button" data-filter-clear aria-label="Remove filter ${active.label}"><span data-icon="x" class="xs"></span></button></span><button type="button" class="link-button" data-filter-clear>Clear all</button>`);
      return;
    }
    row.hidden = false;
    paint(row, 'filters', html`${spec.filters.map((filter) => html`<button type="button" class="filter-chip${state.filter === filter.id ? ' active' : ''}" data-chip="${filter.id}" aria-pressed="${state.filter === filter.id}">${filter.label}</button>`)}`);
  }

  function drawList() {
    const list = shell.list;
    list.classList.toggle('has-selection', state.selected.size > 0);
    if (state.error) {
      drawn.list = '';
      showError(list, state.error, () => void load());
      return;
    }
    if (!spec.loaded()) {
      if (drawn.list !== 'loading') showLoading(list, `Loading ${spec.noun.many}`);
      drawn.list = 'loading';
      return;
    }
    const env = spec.env();
    const rows = visible();
    const jobs = spec.jobs();
    const filtered = jobs.length > 0 && rows.length === 0;
    const empty = filtered ? emptyRow({ icon: 'filter', title: `No ${spec.noun.many} match`, text: 'Choose All in the filter menu to see everything.' }) : emptyRow(spec.empty);
    const open = state.active;
    const modern = isModern();
    paint(list, 'list', html`<div class="job-notices">${spec.banner()}</div>${rows.length === 0 ? empty : html`<div class="mail-rows" role="listbox" aria-label="${spec.title}" aria-multiselectable="true">${rows.map((job) => rowHtml(spec.rowOf(job, env), { checked: state.selected.has(job.id), open: open === job.id, noun: spec.noun.one, modern }))}</div>`}<p class="scheduled-note">${spec.note}</p>`);
  }

  function modelFor(job) {
    const model = spec.detailOf(job, spec.env());
    return { ...model, actions: model.actions.map((action) => ({ ...action, href: spec.hrefOf(job, action) })) };
  }

  function drawDetail() {
    const host = shell.preview;
    if (!canPreview()) {
      drawn.detail = '';
      host.replaceChildren();
      return;
    }
    const job = state.active ? findJob(state.active) : undefined;
    if (!job) {
      if (drawn.detail !== 'empty') showPaneEmpty(host, PANE_EMPTY);
      drawn.detail = 'empty';
      return;
    }
    paint(host, 'detail', paneHtml(modelFor(job), isModern()));
  }

  function drawPage() {
    if (state.error) {
      showError(container, state.error, () => void load());
      return;
    }
    if (!spec.loaded()) {
      showLoading(container, `Loading ${spec.noun.many}`);
      return;
    }
    const job = routeId ? findJob(routeId) : undefined;
    if (!job) {
      ctx.navigate(listHref());
      return;
    }
    paint(container, 'detail', pageHtml(modelFor(job), isModern(), listHref(), spec.title));
  }

  function drawAll() {
    if (built === 'page') {
      drawPage();
      return;
    }
    drawToolbar();
    drawFilters();
    drawList();
    drawDetail();
  }

  /** Draws what the screen shows, from the items the store has now. */
  function draw() {
    if (destroyed) return;
    if (spec.loaded()) {
      const jobs = spec.jobs();
      state.error = null;
      state.selected = keepLive(state.selected, jobs);
      if (state.active && !jobs.some((job) => job.id === state.active)) state.active = null;
      ctx.shell.setTitle(spec.pageTitle(jobs));
    }
    if (!canPreview()) state.active = null;
    const anchor = built === 'workspace' ? keepPosition() : null;
    drawAll();
    anchor?.();
    if (spec.loaded()) spec.seen?.(spec.jobs());
  }

  /** Remembers which row is at the top of the list and brings it back after a redraw, so a refresh does not move what the person is reading. */
  function keepPosition() {
    const list = shell.list;
    if (list.scrollTop === 0) return null;
    const edge = cssRect(list).top;
    const row = $$('.mail-row[data-key]', list).find((candidate) => cssRect(candidate).bottom > edge);
    if (!row) return null;
    const { key } = row.dataset;
    const offset = cssRect(row).top - edge;
    return () => {
      const moved = $(`[data-key="${CSS.escape(key)}"]`, list);
      if (moved) list.scrollTop += cssRect(moved).top - cssRect(list).top - offset;
    };
  }

  // ---- building: the two-pane screen, or one item on a page of its own ----

  function build() {
    offLayout();
    shell?.destroy();
    closeViewPopover();
    shell = null;
    container.replaceChildren();
    drawn.toolbar = drawn.filters = drawn.list = drawn.detail = '';
    built = modeNow();
    if (built === 'workspace') {
      shell = mountPaneShell(container, {
        heading: html`<div><div class="heading-title"><h1>${spec.title}</h1><span class="heading-badge" id="jobsBadge" hidden></span></div></div><a href="${ctx.href('compose')}" class="btn primary"><span data-icon="plus"></span> Compose</a>`,
        label: spec.title,
        filterLabel: `${spec.title} filters`,
        previewLabel: 'Details',
        dividerLabel: `Resize ${spec.title.toLowerCase()} list`,
      });
      offLayout = shell.onLayout(restyle);
      adoptRoute();
    } else {
      offLayout = () => undefined;
    }
    draw();
  }

  /** The layout changed: draw again when the style or the reading pane changed, which can also turn a page into the two panes and back. */
  function restyle(next, previous) {
    if (next.layoutStyle === previous.layoutStyle && next.pane === previous.pane) return;
    if (modeNow() !== built) build();
    else {
      drawn.toolbar = drawn.filters = drawn.list = drawn.detail = '';
      draw();
    }
  }

  function resize() {
    if (modeNow() !== built) {
      build();
      return;
    }
    drawn.detail = '';
    adoptRoute();
    draw();
  }
  wide.addEventListener('change', resize);

  // ---- loading ----

  async function load() {
    state.error = null;
    drawn.list = '';
    if (built === 'page') drawPage();
    else drawList();
    try {
      await spec.refresh();
    } catch (error) {
      state.error = error;
    }
    draw();
  }

  async function quietRefresh() {
    try {
      await spec.refresh();
    } catch {
      // the next draw keeps the items shown; a failure to refresh is shown only when the person asks for it
    }
  }

  // ---- actions ----

  function openJob(key) {
    if (!canPreview()) {
      ctx.navigate(ctx.href('mail', spec.route, key));
      return;
    }
    state.active = key;
    drawToolbar();
    drawList();
    drawDetail();
  }

  function closeJob() {
    state.active = null;
    drawToolbar();
    drawList();
    drawDetail();
  }

  function toggleSelect(key, range) {
    if (range && state.anchor) {
      const keys = visible().map((job) => job.id);
      const [from, to] = [keys.indexOf(state.anchor), keys.indexOf(key)].sort((a, b) => a - b);
      for (const picked of keys.slice(from, to + 1)) state.selected.add(picked);
    } else if (state.selected.has(key)) {
      state.selected.delete(key);
    } else {
      state.selected.add(key);
    }
    state.anchor = key;
    drawToolbar();
    drawList();
  }

  function selectBy(choice) {
    state.selected = new Set(pickKeys(choice, visible(), spec.filters));
    state.anchor = null;
    drawToolbar();
    drawList();
  }

  function setFilter(id) {
    state.filter = id;
    state.selected = keepLive(state.selected, visible());
    drawToolbar();
    drawFilters();
    drawList();
  }

  const guard = async (task) => {
    try {
      await task();
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };

  /** Runs a toolbar button on what is checked or open, or on `only` (the one row whose quick action was used). */
  async function runBulk(id, button, only) {
    if (id === 'clear') {
      state.selected.clear();
      drawToolbar();
      drawList();
      return;
    }
    const picked = only ?? targets();
    if (picked.length === 0) return;
    await withPending(button, () => guard(() => spec.runBulk(id, picked)));
    draw();
  }

  async function runAction(id, button) {
    const job = openId() ? findJob(openId()) : undefined;
    if (!job) return;
    await withPending(button, () => guard(() => spec.runAction(id, job)));
    draw();
  }

  async function refreshNow() {
    await guard(() => spec.refresh());
  }

  function selectMenu(anchor) {
    openMenu(anchor, selectChoicesFor(spec.filters).map((choice) => ({ label: choice.label, onSelect: () => selectBy(choice.id) })));
  }

  function filterMenu(anchor) {
    openMenu(anchor, spec.filters.map((filter) => ({ label: filter.label, checked: state.filter === filter.id, onSelect: () => setFilter(filter.id) })));
  }

  function onRowKey(event, row) {
    const { key } = row.dataset;
    if (event.key === 'Enter') {
      event.preventDefault();
      openJob(key);
    } else if (event.key === ' ') {
      event.preventDefault();
      toggleSelect(key, event.shiftKey);
      $(`[data-key="${CSS.escape(key)}"]`, shell.list)?.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const rows = $$('.mail-row', shell.list);
      rows[rows.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (state.selected.size > 0) {
        state.selected.clear();
        drawToolbar();
        drawList();
      } else if (state.active) {
        closeJob();
      }
      $(`[data-key="${CSS.escape(key)}"]`, shell.list)?.focus();
    }
  }

  const offs = [
    spec.subscribe(draw),
    on(container, 'click', '.mail-row', (event, row) => {
      if (event.target.closest('[data-select],[data-row-act]')) return;
      if (event.shiftKey || event.ctrlKey || event.metaKey) toggleSelect(row.dataset.key, event.shiftKey);
      else openJob(row.dataset.key);
    }),
    on(container, 'click', '[data-select]', (event, button) => toggleSelect(button.dataset.select, event.shiftKey)),
    on(container, 'click', '[data-bulk]', (event, button) => void runBulk(button.dataset.bulk, button)),
    on(container, 'click', '[data-row-act]', (event, button) => {
      const job = findJob(button.closest('.mail-row')?.dataset.key);
      if (job) void runBulk(button.dataset.rowAct, button, [job]);
    }),
    on(container, 'click', '[data-job-action]', (event, button) => void runAction(button.dataset.jobAction, button)),
    on(container, 'click', '[data-md]', (event, button) => {
      if (button.dataset.md === 'check') selectBy(checkState() === 'none' ? 'all' : 'none');
      else selectMenu(button);
    }),
    on(container, 'click', '[data-tool]', (event, button) => {
      const { tool } = button.dataset;
      if (tool === 'refresh') void refreshNow();
      else if (tool === 'filter') filterMenu(button);
      else if (tool === 'view') openViewPopover(button);
      else if (tool === 'select-all') selectBy(checkState() === 'all' ? 'none' : 'all');
    }),
    on(container, 'click', '[data-chip]', (event, button) => setFilter(button.dataset.chip)),
    on(container, 'click', '[data-filter-clear]', () => setFilter('all')),
    on(container, 'keydown', '.mail-row', onRowKey),
  ];
  const timer = window.setInterval(() => {
    if (!document.hidden) void quietRefresh();
  }, spec.refreshMs);
  ctx.shell.setTitle(spec.title);
  build();
  void load();

  return {
    destroy() {
      destroyed = true;
      window.clearInterval(timer);
      wide.removeEventListener('change', resize);
      for (const off of offs) off();
      offLayout();
      shell?.destroy();
      closeViewPopover();
    },
    /** Only the route changed: another item was opened, or the list came back. */
    update(next) {
      const id = next.route.path[1] ?? null;
      if (id === routeId) return;
      routeId = id;
      if (modeNow() !== built) {
        build();
        return;
      }
      state.active = null;
      adoptRoute();
      draw();
    },
  };
}
