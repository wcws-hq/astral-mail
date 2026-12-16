/** Runs the calendar page: loads data for the route, renders the views and handles every click. */
import { ApiError } from '../../core/api.js';
import { html, on, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { confirmDialog, errorMessage, showError, showLoading, toast } from '../../core/ui.js';
import { openMenu } from '../dav/menu.js';
import { adjustItem, fetchCalendars, fetchEventsBlocks, fetchEventsList, fetchTasks, saveActivation } from './api.js';
import { agendaMarkup, agendaQuery } from './agenda-view.js';
import { calendarMenuItems, calendarsMenuItems, openNewCalendarDialog } from './calendar-dialogs.js';
import { activationPayload, allCalendars, defaultCalendarId, refreshSeconds, writableCalendars } from './calendars.js';
import { civil, dayKey, minuteOfDay, parseDay, sameDay, todayIn, wallMinutes, weekDays, weekNumber } from './dates.js';
import { attachDnd } from './dnd.js';
import { openEditor } from './editor-dialog.js';
import { newEvent, newTask, suggestStart } from './event-model.js';
import { chooseScope, setTaskDone } from './item-actions.js';
import { openItemDialog } from './item-dialog.js';
import { parseEventsBlocks, parseEventsList, parseTasksList } from './listing.js';
import { minuteFromOffset } from './layout.js';
import { monthMarkup, monthRange } from './month-view.js';
import { VIEWS, VIEW_LABELS, calendarSegments, parseCalendarRoute, stepDate, switchDate } from './route.js';
import { agendaCardMarkup, calendarsCardMarkup } from './side-panels.js';
import { createState, setCalendars } from './state.js';
import { taskQuery } from './tasks.js';
import { taskMarkup } from './task-view.js';
import { HOUR_PX, SNAP_MINUTES, gridRange, timeGridMarkup } from './time-grid.js';

const CONFLICT_STATUS = 409;
const MAX_LEGEND = 6;
const SCROLL_MARGIN_PX = 12;

/** Backend view name for each of our grid views (UIxCalListingActions.m reads the `view` parameter). */
const GRID_VIEWS = { month: 'monthview', week: 'weekview', day: 'dayview' };

function skeleton() {
  return html`<div class="page-heading">
      <div><div class="heading-title"><h1>Calendar</h1></div><p>Events and tasks</p></div>
      <div class="heading-actions">
        <button class="btn" type="button" data-new-task><span data-icon="check-square"></span> New task</button>
        <button class="btn primary" type="button" data-new-event><span data-icon="plus"></span> New event</button>
      </div>
    </div>
    <div class="calendar-layout">
      <section class="surface-card calendar-card" aria-label="Calendar">
        <div class="calendar-toolbar" data-toolbar></div>
        <div class="calendar-body" data-body></div>
        <div class="calendar-legend" data-legend></div>
      </section>
      <div class="calendar-side" data-side></div>
    </div>`;
}

/**
 * @param {HTMLElement} container
 * @param {object} ctx area context from the router
 */
export function createController(container, ctx) {
  const state = createState(ctx);
  const disposers = [];
  let sequence = 0;
  let refreshTimer = 0;
  let applied = null;

  const app = {
    state,
    ctx,
    reload,
    renderSide,
  };

  render(container, skeleton());
  iconize(container);
  const el = {
    toolbar: container.querySelector('[data-toolbar]'),
    body: container.querySelector('[data-body]'),
    legend: container.querySelector('[data-legend]'),
    side: container.querySelector('[data-side]'),
  };

  /* ----- rendering -------------------------------------------------------------------- */

  function titleText() {
    const { format } = state;
    if (state.view === 'month') return format.monthYear(state.date);
    if (state.view === 'week') {
      const days = weekDays(state.date, state.firstDay);
      return `Week ${weekNumber(days[0], state.weekRules)}: ${format.weekRange(days[0], days.at(-1))}`;
    }
    if (state.view === 'day') return format.dayHeading(state.date);
    return state.view === 'agenda' ? 'Events' : 'Tasks';
  }

  function renderToolbar() {
    const navigable = ['month', 'week', 'day'].includes(state.view);
    render(
      el.toolbar,
      html`<h2 id="calendarTitle" aria-live="polite">${titleText()}</h2>
        <div class="calendar-controls">
          <div class="view-switch" role="group" aria-label="Calendar view">${VIEWS.map(
            (view) => html`<button type="button" class="filter-chip ${view === state.view ? 'active' : ''}" data-view="${view}" aria-pressed="${view === state.view}">${VIEW_LABELS[view]}</button>`,
          )}</div>
          ${
            navigable
              ? html`<div class="calendar-nav">
                  <button class="icon-button" type="button" data-step="-1" aria-label="Previous ${state.view}"><span data-icon="chevron-left"></span></button>
                  <button class="btn small" type="button" data-today>Today</button>
                  <button class="icon-button" type="button" data-step="1" aria-label="Next ${state.view}"><span data-icon="chevron-right"></span></button>
                </div>`
              : ''
          }
        </div>`,
    );
    iconize(el.toolbar);
  }

  function renderBody() {
    if (state.status === 'loading') {
      showLoading(el.body, 'Loading your calendar');
      return;
    }
    if (state.status === 'error') {
      showError(el.body, state.error, () => void load());
      return;
    }
    const markup = { month: monthMarkup, week: timeGridMarkup, day: timeGridMarkup, agenda: agendaMarkup, tasks: taskMarkup }[state.view](state);
    render(el.body, markup);
    iconize(el.body);
    if (state.view === 'week' || state.view === 'day') scrollGridToWork();
  }

  function scrollGridToWork() {
    const scroller = el.body.querySelector('[data-tg-scroll]');
    if (!scroller) return;
    const target = el.body.querySelector('.tg-block')?.offsetTop ?? (state.dayStart / 60) * HOUR_PX;
    scroller.scrollTop = Math.max(Math.min(target, (state.dayStart / 60) * HOUR_PX) - SCROLL_MARGIN_PX, 0);
  }

  function renderLegend() {
    const active = allCalendars(state.calendars).filter((calendar) => calendar.active);
    render(
      el.legend,
      active.length === 0
        ? html`<span>No calendars are shown. Turn one on in the Calendars card.</span>`
        : html`${active.slice(0, MAX_LEGEND).map((calendar) => html`<span><i class="legend-dot" style="--cal:${calendar.color}"></i> ${calendar.name}</span>`)}`,
    );
  }

  function renderSide() {
    const showAgenda = state.view !== 'tasks' && state.view !== 'agenda';
    render(el.side, html`${showAgenda ? agendaCardMarkup(state) : ''}${calendarsCardMarkup(state)}`);
    iconize(el.side);
  }

  function renderAll() {
    renderToolbar();
    renderBody();
    renderLegend();
    renderSide();
  }

  /* ----- loading ---------------------------------------------------------------------- */

  async function loadCalendars() {
    setCalendars(state, await fetchCalendars());
  }

  async function load({ quiet = false } = {}) {
    sequence += 1;
    const current = sequence;
    if (!quiet) {
      state.status = 'loading';
      renderBody();
    }
    try {
      if (state.view === 'tasks') {
        const query = { ...taskQuery(state.taskFilter, state.taskSort, state.taskAscending) };
        if (state.agendaSearch) Object.assign(query, { search: 'title_Category_Location', value: state.agendaSearch });
        const tasks = parseTasksList(await fetchTasks(query), state.timeZone);
        if (current !== sequence) return;
        state.tasks = tasks;
      } else if (state.view === 'agenda') {
        const events = parseEventsList(await fetchEventsList(agendaQuery(state)), state.timeZone);
        if (current !== sequence) return;
        state.events = events;
      } else {
        const range = state.view === 'month' ? monthRange(state) : gridRange(state);
        const events = parseEventsBlocks(await fetchEventsBlocks(GRID_VIEWS[state.view], range.first, range.last), state.timeZone);
        if (current !== sequence) return;
        state.events = events;
      }
      state.status = 'ready';
    } catch (error) {
      if (current !== sequence) return;
      state.status = 'error';
      state.error = error;
    }
    renderAll();
  }

  /** Reloads the visible data, and the calendar list when asked (or when tasks are showing, for the open-task counts). */
  async function reload({ calendars = false } = {}) {
    try {
      if (calendars || state.view === 'tasks') await loadCalendars();
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
    await load({ quiet: true });
    void ctx.alarms?.refresh();
  }

  function scheduleRefresh() {
    window.clearInterval(refreshTimer);
    const seconds = refreshSeconds(state.defaults.SOGoRefreshViewCheck);
    if (seconds > 0) {
      refreshTimer = window.setInterval(() => {
        if (!document.hidden && state.status === 'ready' && !document.querySelector('.modal-backdrop')) void load({ quiet: true });
      }, seconds * 1000);
    }
  }

  /* ----- routing ---------------------------------------------------------------------- */

  function go(view, date) {
    ctx.navigate(ctx.href('calendar', ...calendarSegments(view, date)));
  }

  /** Applies a route; reloads data only when the view or the visible period changed. */
  function applyRoute(route) {
    state.today = todayIn(state.timeZone);
    const { view, date } = parseCalendarRoute(route.path, state.today);
    const normalized = view === 'month' ? civil(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) : date;
    const signature = `${view}:${dayKey(normalized)}`;
    if (signature === applied) return;
    applied = signature;
    state.view = view;
    state.date = normalized;
    if (view === 'month') state.selectedDay = sameMonth(state.today, normalized) ? state.today : normalized;
    else state.selectedDay = view === 'week' ? (weekContains(normalized, state.today) ? state.today : normalized) : normalized;
    void load();
    renderToolbar();
    renderSide();
  }

  function sameMonth(a, b) {
    return a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth();
  }

  function weekContains(anchor, day) {
    return weekDays(anchor, state.firstDay).some((candidate) => sameDay(candidate, day));
  }

  /* ----- creating and opening --------------------------------------------------------- */

  function defaultPid() {
    return defaultCalendarId(state.calendars, state.defaults.SOGoDefaultCalendar);
  }

  function noWritableCalendar() {
    if (writableCalendars(state.calendars).length > 0) return false;
    toast('You have no calendar you can add to.', 'error');
    return true;
  }

  function startEvent({ day = state.selectedDay, time, allDay = false } = {}) {
    if (noWritableCalendar()) return;
    const nowMinutes = minuteOfDay(wallMinutes(Date.now() / 1000, state.timeZone));
    const start = time ?? suggestStart({ isToday: sameDay(day, state.today), nowMinutes, dayStart: state.dayStart });
    void openEditor(app, newEvent({ pid: defaultPid(), day, time: start, allDay, defaults: state.defaults }));
  }

  function startTask() {
    if (noWritableCalendar()) return;
    void openEditor(app, newTask({ pid: defaultPid(), defaults: state.defaults }));
  }

  function findEvent(key) {
    return state.events.find((event) => event.key === key);
  }

  /* ----- drag and drop ---------------------------------------------------------------- */

  async function moveEvent(event, deltas) {
    let occurrenceId = event.occurrenceId;
    if (event.recurring && event.occurrenceId && !event.isException) {
      const scope = await chooseScope({ title: 'Move a repeating event', message: `"${event.title}" repeats. What do you want to move?` });
      if (!scope) return;
      occurrenceId = scope === 'one' ? event.occurrenceId : null;
    }
    const payload = { days: deltas.days, start: deltas.start, duration: deltas.duration };
    try {
      await adjustItem(event.pid, event.id, occurrenceId, payload);
    } catch (error) {
      if (error instanceof ApiError && error.status === CONFLICT_STATUS) {
        const forced = await confirmDialog({
          title: 'Time conflict',
          message: 'Someone you invited is busy at that time. Move the event anyway?',
          confirmLabel: 'Move anyway',
          danger: true,
        });
        if (forced) {
          try {
            await adjustItem(event.pid, event.id, occurrenceId, { ...payload, ignoreConflicts: 1 });
          } catch (retryError) {
            toast(errorMessage(retryError), 'error');
          }
        }
      } else {
        toast(errorMessage(error), 'error');
      }
    }
    await reload();
  }

  /* ----- events ----------------------------------------------------------------------- */

  async function toggleCalendar(id, active) {
    const calendar = state.byId.get(id);
    if (!calendar) return;
    calendar.active = active;
    renderLegend();
    try {
      await saveActivation(activationPayload([calendar]));
    } catch (error) {
      calendar.active = !active;
      renderSide();
      renderLegend();
      toast(errorMessage(error), 'error');
      return;
    }
    await load({ quiet: true });
    void ctx.alarms?.refresh();
  }

  function wire() {
    const off = (remove) => disposers.push(remove);
    off(on(container, 'click', '[data-view]', (_event, button) => {
      go(button.dataset.view, switchDate(state.view, state.date, state.selectedDay));
    }));
    off(on(container, 'click', '[data-step]', (_event, button) => {
      go(state.view, stepDate(state.view, state.date, Number(button.dataset.step), state.firstDay));
    }));
    off(on(container, 'click', '[data-today]', () => {
      go(state.view, state.today);
    }));
    off(on(container, 'click', '[data-day]', (_event, button) => {
      const day = parseDay(button.dataset.day);
      if (!day) return;
      if (state.view === 'week') {
        go('day', day);
        return;
      }
      state.selectedDay = day;
      if (state.view === 'month') renderBody();
      renderSide();
    }));
    off(on(container, 'dblclick', '[data-cell]', (event, cell) => {
      if (event.target instanceof Element && event.target.closest('.calendar-event-chip')) return;
      const day = parseDay(cell.dataset.cell);
      if (day) startEvent({ day, allDay: false });
    }));
    off(on(container, 'click', '[data-open]', (_event, node) => {
      const event = findEvent(node.dataset.open);
      if (event) void openItemDialog(app, { pid: event.pid, id: event.id, occurrenceId: event.occurrenceId });
    }));
    off(on(container, 'keydown', '.tg-block', (event, block) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      block.click();
    }));
    off(on(container, 'click', '[data-open-task]', (_event, node) => {
      const [pid, id] = node.dataset.openTask.split('/');
      void openItemDialog(app, { pid, id });
    }));
    off(on(container, 'click', '[data-new-event]', () => {
      startEvent();
    }));
    off(on(container, 'click', '[data-new-task]', startTask));
    off(on(container, 'click', '.tg-col', (event, column) => {
      if (event.target instanceof Element && event.target.closest('.tg-block')) return;
      const rect = column.getBoundingClientRect();
      const minute = minuteFromOffset(event.clientY - rect.top, rect.height, SNAP_MINUTES);
      const day = parseDay(column.dataset.col);
      if (day) startEvent({ day, time: `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}` });
    }));
    off(on(container, 'change', '[data-calendar-toggle]', (_event, box) => {
      void toggleCalendar(box.dataset.calendarToggle, box.checked);
    }));
    off(on(container, 'click', '[data-calendar-menu]', (_event, button) => {
      const calendar = state.byId.get(button.dataset.calendarMenu);
      if (calendar) openMenu(button, calendarMenuItems(app, calendar));
    }));
    off(on(container, 'click', '[data-calendars-menu]', (_event, button) => {
      openMenu(button, calendarsMenuItems(app));
    }));
    off(on(container, 'click', '[data-new-calendar]', () => {
      openNewCalendarDialog(app);
    }));
    off(on(container, 'change', '[data-task-toggle]', async (_event, box) => {
      const [pid, id] = box.dataset.taskToggle.split('/');
      box.disabled = true;
      const saved = await setTaskDone(app, pid, id, box.checked);
      if (!saved) box.checked = !box.checked;
      box.disabled = false;
    }));
    off(on(container, 'click', '[data-task-filter]', (_event, button) => {
      state.taskFilter = button.dataset.taskFilter;
      void load();
    }));
    off(on(container, 'change', '[data-task-sort]', (_event, select) => {
      state.taskSort = select.value;
      void load();
    }));
    off(on(container, 'click', '[data-task-direction]', () => {
      state.taskAscending = !state.taskAscending;
      void load();
    }));
    off(on(container, 'change', '[data-agenda-filter]', (_event, select) => {
      state.agendaFilter = select.value;
      void load();
    }));
    off(attachDnd(el.body, { find: findEvent, move: moveEvent }));
    off(ctx.shell.onSearch((term) => {
      state.agendaSearch = term;
      if (state.view === 'agenda' || state.view === 'tasks') void load();
      else if (term) go('agenda', state.selectedDay);
    }));
  }

  /* ----- lifecycle -------------------------------------------------------------------- */

  async function start() {
    wire();
    renderToolbar();
    renderBody();
    try {
      await loadCalendars();
    } catch (error) {
      state.status = 'error';
      state.error = error;
      renderAll();
      return;
    }
    applyRoute(ctx.route);
    scheduleRefresh();
  }

  function destroy() {
    sequence += 1;
    window.clearInterval(refreshTimer);
    ctx.shell.clearSearch();
    for (const dispose of disposers) dispose();
  }

  return { start, destroy, applyRoute };
}
