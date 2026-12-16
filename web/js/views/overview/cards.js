/**
 * Markup of the Overview cards. Every function returns the inside of one card from the page model (see model.js);
 * the card elements themselves are created once by pageSkeleton(). Text from the server always goes through html``.
 */
import { html, raw } from '../../core/dom.js';
import { avatarColor, initials } from '../../core/format.js';
import { href } from '../../core/router.js';
import { errorMessage } from '../../core/ui.js';
import { dayKey, dayOfWall } from '../calendar/dates.js';
import { folderSegments } from '../mail/route.js';
import { dueOffset } from './agenda.js';
import { plural } from './highlights.js';
import { PREVIEW_ROWS } from './search-model.js';
import { combine } from './model.js';
import { DAY_COUNT } from './queries.js';

const MAX_EVENTS = 8;
const MAX_TASKS = 5;

/** Cards in page order with their titles. The layout (grid areas) lives in overview.css. */
const CARDS = [
  { key: 'search', title: 'Search all folders' },
  { key: 'volume', title: 'Messages received' },
  { key: 'highlights', title: 'Highlights' },
  { key: 'unread', title: 'Unread in Inbox' },
  { key: 'week', title: 'Received in the last 7 days' },
  { key: 'flagged', title: 'Flagged in Inbox' },
  { key: 'attachments', title: 'With attachments' },
  { key: 'folders', title: 'Folders' },
  { key: 'senders', title: 'Top senders' },
  { key: 'weekdays', title: 'Busiest weekday' },
  { key: 'storage', title: 'Storage' },
  { key: 'contacts', title: 'Contacts' },
  { key: 'calendar', title: 'Coming up' },
  { key: 'tasks', title: 'Tasks' },
];

/** Which sources each card waits for (also what a card's "Try again" reloads). */
export const SOURCES = {
  volume: ['volume'],
  week: ['volume'],
  weekdays: ['volume'],
  folders: ['counts'],
  flagged: ['recent'],
  attachments: ['recent'],
  senders: ['recent'],
  storage: ['mail'],
  contacts: ['contacts'],
  calendar: ['events'],
  tasks: ['tasks'],
  unread: ['counts'],
};

/** The card shells, created once. */
export function pageSkeleton() {
  return CARDS.map(({ key, title }) => html`<section class="ov-card" data-card="${key}" aria-label="${title}"></section>`);
}

function statusOf(key, m) {
  if (key === 'unread') return m.d.inboxUnseen === null ? combine(m.st.counts, m.st.mail) : { status: 'ready' };
  return combine(...(SOURCES[key] ?? []).map((source) => m.st[source]));
}

/** Header with the title, an optional quiet subtitle and optional trailing markup. */
function head(title, subtitle = '', trailing = '') {
  return html`<header class="ov-card-head"><div><h2>${title}</h2>${subtitle ? html`<p>${subtitle}</p>` : ''}</div>${trailing}</header>`;
}

function stateBlock(status, error, key) {
  if (status.status === 'loading') return html`<div class="ov-state" role="status"><span class="spinner" aria-hidden="true"></span><span>Loading</span></div>`;
  return html`<div class="ov-state error" role="alert"><span>${errorMessage(error ?? status.error, 'This could not be loaded.')}</span><button type="button" class="btn small" data-retry="${key}">Try again</button></div>`;
}

const empty = (text) => html`<p class="ov-empty">${text}</p>`;

/** Wraps a ready-state renderer: loading and error states are drawn here, once, for every card. */
function withState(key, title, subtitle, m, ready) {
  const status = statusOf(key, m);
  if (status.status !== 'ready') return html`${head(title, subtitle)}${stateBlock(status, undefined, key)}`;
  return ready();
}

const folderHref = (folder) => href('mail', ...folderSegments(folder.accountId, folder.path));

/* ---------- search ---------- */

export function searchCard(scopes, scope) {
  return html`<form class="ov-search-form" data-search-form role="search">
    <label class="ov-search-field"><span data-icon="search" class="sm"></span><input type="search" name="q" class="text-field" placeholder="Search every folder" aria-label="Search every folder" autocomplete="off" data-search-input></label>
    <label class="visually-hidden" for="ovScope">Search in</label>
    <select id="ovScope" class="text-field" name="scope" data-search-scope>${scopes.map((entry) => html`<option value="${entry.id}" ${entry.id === scope ? 'selected' : ''}>${entry.label}</option>`)}</select>
    <button type="submit" class="btn">Search</button>
  </form>
  <div class="ov-search-results" data-search-results aria-live="polite"></div>`;
}

/** Results below the search box. `state` is {status, groups?, total?, failed?, query, error?} or null. */
export function searchResults(state, expanded) {
  if (!state) return '';
  if (state.status === 'loading') return html`<div class="ov-state" role="status"><span class="spinner" aria-hidden="true"></span><span>Searching folders</span></div>`;
  if (state.status === 'error') return html`<div class="ov-state error" role="alert"><span>${errorMessage(state.error)}</span></div>`;
  const { groups, total, failed } = state;
  const note = failed > 0 ? html`<p class="ov-note">${plural(failed, 'folder')} could not be searched.</p>` : '';
  if (groups.length === 0) return html`<p class="ov-empty">No messages match "${state.query}".</p>${note}`;
  return html`<p class="ov-search-summary"><span><b>${plural(total, 'message')}</b> in ${plural(groups.length, 'folder')} match "${state.query}"</span><button type="button" class="ov-link" data-clear-search>Clear</button></p>
    ${groups.map((group) => {
      const open = expanded.has(group.folder.id);
      const rows = open ? group.rows : group.rows.slice(0, PREVIEW_ROWS);
      return html`<section class="ov-hit-group" aria-label="${group.folder.name}">
        <header><h3>${group.folder.name}</h3><span class="ov-count">${group.total}</span><a href="${folderHref(group.folder)}">Open folder</a></header>
        <ul>${rows.map((row) => html`<li><a class="ov-hit-row${row.unread ? ' unread' : ''}" href="${href('mail', ...folderSegments(group.folder.accountId, group.folder.path), row.uid)}"><span class="ov-hit-who">${row.who}</span><span class="ov-hit-subject">${row.subject}</span><span class="ov-hit-date">${row.date}</span></a></li>`)}</ul>
        ${group.rows.length > rows.length ? html`<button type="button" class="ov-link" data-expand-group="${group.folder.id}">Show ${group.rows.length - rows.length} more</button>` : ''}
        ${open && group.total > group.rows.length ? html`<p class="ov-note">${group.total - group.rows.length} more in this folder. Open it to see everything.</p>` : ''}
      </section>`;
    })}${note}`;
}

/* ---------- mail ---------- */

/** The hero chart card. `chart` is the SVG markup (or '' while there is no width yet). */
function volumeCard(m, chart) {
  return withState('volume', 'Messages received', `Inbox, last ${DAY_COUNT} days`, m, () => {
    const { d } = m;
    if (d.total === 0) return html`${head('Messages received', `Inbox, last ${DAY_COUNT} days`)}${empty('No messages arrived in the last 30 days.')}`;
    return html`<header class="ov-card-head ov-hero-head"><div><h2>Messages received</h2><p>Inbox, last ${DAY_COUNT} days</p></div>
        <div class="ov-hero-figure"><span class="ov-figure">${d.total}</span><span class="ov-note">${d.unreadInPeriod} still unread, ${(Math.round(d.average * 10) / 10).toLocaleString()} a day on average</span></div></header>
      <ul class="ov-legend" aria-label="Legend"><li><span class="ov-swatch unread" aria-hidden="true"></span>Still unread</li><li><span class="ov-swatch read" aria-hidden="true"></span>Read</li></ul>
      <div class="ov-chart-wrap" data-chart-host>${raw(chart)}<div class="ov-tip" role="status" hidden></div></div>`;
  });
}

function highlightsCard(m) {
  const items = m.d.highlights;
  const waiting = ['counts', 'volume', 'recent', 'events', 'tasks'].some((key) => m.st[key]?.status === 'loading');
  if (items.length === 0 && waiting) return html`${head('Highlights')}${stateBlock({ status: 'loading' }, undefined, 'highlights')}`;
  if (items.length === 0) return html`${head('Highlights')}${empty('Nothing to point out right now.')}`;
  return html`${head('Highlights')}<ul class="ov-sentences">${items.map((sentence) => html`<li>${sentence}</li>`)}</ul>`;
}

function unreadCard(m) {
  return withState('unread', 'Unread in Inbox', '', m, () => html`<a class="ov-stat-link" href="${href('mail', 'INBOX')}"><h2>Unread in Inbox</h2><p class="ov-figure large">${m.d.inboxUnseen}</p>${m.d.inboxTotal !== null ? html`<p class="ov-note">of ${m.d.inboxTotal.toLocaleString()} messages</p>` : ''}</a>`);
}

function weekCard(m) {
  return withState('week', 'Received in the last 7 days', '', m, () => {
    const { week } = m.d;
    if (!week) return html`<h2>Received in the last 7 days</h2><p class="ov-figure">${m.d.total}</p>`;
    const delta = week.delta;
    const note = delta === 0 ? 'Same as the 7 days before' : `${Math.abs(delta)} ${delta > 0 ? 'more' : 'fewer'} than the 7 days before`;
    return html`<h2>Received in the last 7 days</h2><p class="ov-figure">${week.current}</p><p class="ov-note">${note}</p>`;
  });
}

function flaggedCard(m) {
  return withState('flagged', 'Flagged in Inbox', '', m, () => html`<h2>Flagged in Inbox</h2><p class="ov-figure">${m.d.recent.flagged}</p>`);
}

function attachmentsCard(m) {
  return withState('attachments', 'With attachments', '', m, () => {
    const share = m.d.attachments;
    if (!share) return html`<h2>With attachments</h2>${empty('No messages yet.')}`;
    return html`<h2>With attachments</h2><p class="ov-figure">${share.percent}%</p><p class="ov-note">${share.count} of your latest ${share.total} messages</p>`;
  });
}

function foldersCard(m) {
  return withState('folders', 'Folders', 'Messages in each folder, unread in blue', m, () => {
    const { rows, unreadable } = m.d.folders;
    const notes = [
      unreadable > 0 ? `${plural(unreadable, 'folder')} could not be counted.` : '',
      m.d.foldersOmitted > 0 ? `${plural(m.d.foldersOmitted, 'more folder')} not shown.` : '',
    ].filter(Boolean);
    if (rows.length === 0) return html`${head('Folders')}${empty('No folders could be counted.')}`;
    return html`${head('Folders', 'Messages in each folder, unread in blue')}
      <ol class="ov-ranked">${rows.map((row) => html`<li><a class="ov-rank-row" href="${folderHref(row)}"><span class="ov-rank-name">${row.name}</span><span class="ov-rank-numbers"><span>${row.total.toLocaleString()}</span>${row.unseen > 0 ? html`<span class="ov-unread-count">${row.unseen} unread</span>` : ''}</span><span class="ov-bar" style="--w:${(row.width * 100).toFixed(2)}%;--u:${(row.unseenWidth * 100).toFixed(2)}%"><span class="ov-bar-total"></span><span class="ov-bar-unread"></span></span></a></li>`)}</ol>
      ${notes.map((note) => html`<p class="ov-note">${note}</p>`)}`;
  });
}

function sendersCard(m) {
  return withState('senders', 'Top senders', '', m, () => {
    const { senders } = m.d;
    const total = m.d.recent.messages.length;
    const subtitle = total === 0 ? 'Your inbox is empty' : `Among your latest ${plural(total, 'inbox message')}`;
    if (senders.length === 0) return html`${head('Top senders', subtitle)}${empty('No messages from other people yet.')}`;
    const max = senders[0]?.count ?? 1;
    return html`${head('Top senders', subtitle)}
      <ol class="ov-ranked">${senders.map((sender) => html`<li><button type="button" class="ov-rank-row sender" data-sender="${sender.email}" title="Search for messages from ${sender.name}"><span class="avatar ${avatarColor(sender.email || sender.name)}" aria-hidden="true">${initials(sender.name)}</span><span class="ov-rank-name"><span class="ov-clip">${sender.name}</span>${sender.email && sender.email !== sender.name ? html`<small class="ov-clip">${sender.email}</small>` : ''}</span><span class="ov-rank-numbers"><span>${sender.count}</span>${sender.unread > 0 ? html`<span class="ov-unread-count">${sender.unread} unread</span>` : ''}</span><span class="ov-bar" style="--w:${((sender.count / max) * 100).toFixed(2)}%;--u:0%"><span class="ov-bar-total"></span></span></button></li>`)}</ol>`;
  });
}

function weekdaysCard(m, fmt) {
  return withState('weekdays', 'Busiest weekday', `Average a day over the last ${DAY_COUNT} days`, m, () => {
    const { profile } = m.d;
    const peak = profile.find((row) => row.peak);
    const dayName = (weekday) => fmt.weekdayShort(new Date(Date.UTC(2024, 0, 7 + weekday)));
    const longName = (weekday) => fmt.weekdayLong(new Date(Date.UTC(2024, 0, 7 + weekday)));
    const rounded = (value) => (Math.round(value * 10) / 10).toLocaleString();
    return html`${head('Busiest weekday', `Average a day over the last ${DAY_COUNT} days`)}
      <ol class="ov-strip">${profile.map((row) => html`<li class="ov-cell level-${row.level}${row.peak ? ' peak' : ''}" title="${longName(row.weekday)}: ${rounded(row.average)} messages a day on average"><span class="ov-cell-day">${dayName(row.weekday)}</span><span class="ov-cell-value" style="font-family:var(--font-mono)">${rounded(row.average)}</span></li>`)}</ol>
      ${peak ? html`<p class="ov-note">${longName(peak.weekday)} is the busiest, with ${rounded(peak.average)} messages on average.</p>` : empty('No messages in this period.')}`;
  });
}

function storageCard(m) {
  return withState('storage', 'Storage', '', m, () => {
    const meter = m.d.quota;
    if (!meter) return html`${head('Storage')}${empty('Your server does not report a storage limit.')}`;
    return html`${head('Storage', meter.label)}
      <div class="ov-meter" role="meter" aria-label="Storage used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${meter.percent}" style="--p:${meter.percent}%"><span></span></div>
      <p class="ov-figure">${meter.percent}%</p><p class="ov-note">used</p>`;
  });
}

/* ---------- contacts, calendar, tasks ---------- */

function contactsCard(m) {
  return withState('contacts', 'Contacts', '', m, () => {
    const { books } = m.d.contacts;
    const counted = books.filter((book) => book.total !== null);
    const sum = counted.reduce((total, book) => total + book.total, 0);
    const link = html`<a class="ov-link" href="${href('contacts')}">Open contacts</a>`;
    if (books.length === 0) return html`${head('Contacts', '', link)}${empty('You have no address books.')}`;
    const kinds = { own: '', shared: 'Shared', global: 'Directory' };
    return html`${head('Contacts', counted.length < books.length ? 'Counts for the books that can be listed' : '', link)}
      ${counted.length > 0 ? html`<p class="ov-figure">${sum.toLocaleString()}</p><p class="ov-note">${sum === 1 ? 'contact' : 'contacts'} in ${plural(counted.length, 'address book')}</p>` : ''}
      <ul class="ov-list">${books.map((book) => html`<li><span class="ov-clip">${book.name}</span>${kinds[book.kind] ? html`<small>${kinds[book.kind]}</small>` : ''}<span class="ov-list-value">${book.total === null ? (book.searchOnly ? 'Search only' : 'Not available') : book.total.toLocaleString()}</span></li>`)}</ul>`;
  });
}

function dayHeading(group, fmt) {
  if (group.offset === 0) return 'Today';
  if (group.offset === 1) return 'Tomorrow';
  return `${fmt.weekdayShort(group.date)}, ${fmt.dayMonth(group.date)}`;
}

function calendarCard(m, fmt) {
  const open = html`<a class="ov-link" href="${href('calendar')}">Open calendar</a>`;
  return withState('calendar', 'Coming up', 'Next 14 days', m, () => {
    const groups = m.d.eventGroups;
    if (groups.length === 0) return html`${head('Coming up', 'Next 14 days', open)}${empty('Nothing is scheduled in the next 14 days.')}`;
    let shown = 0;
    const visible = [];
    for (const group of groups) {
      const events = group.events.slice(0, Math.max(0, MAX_EVENTS - shown));
      shown += events.length;
      if (events.length > 0) visible.push({ ...group, events });
    }
    const total = groups.reduce((sum, group) => sum + group.events.length, 0);
    return html`${head('Coming up', `${plural(total, 'event')} in the next 14 days`, open)}
      <div class="ov-timeline">${visible.map((group) => html`<section class="ov-day"><h3>${dayHeading(group, fmt)}</h3><ul>${group.events.map((event) => html`<li><a class="ov-event" href="${href('calendar', 'day', dayKey(group.date))}"><span class="ov-event-time" style="font-family:var(--font-mono)">${event.allDay ? 'All day' : fmt.time(event.startWall)}</span><span class="ov-event-main"><span class="ov-clip">${event.title || '(no title)'}</span>${event.location ? html`<small class="ov-clip">${event.location}</small>` : ''}</span></a></li>`)}</ul></section>`)}</div>
      ${total > shown ? html`<p class="ov-note">${total - shown} more in the calendar.</p>` : ''}`;
  });
}

function dueText(task, m, fmt) {
  const offset = dueOffset(task, m.today);
  if (offset === null) return '';
  if (offset === 0) return 'Today';
  if (offset === 1) return 'Tomorrow';
  if (offset < 0) return offset === -1 ? 'Yesterday' : `${-offset} days ago`;
  return fmt.dayMonth(dayOfWall(task.dueWall));
}

function taskRows(tasks, m, fmt, limit) {
  return html`<ul class="ov-list tasks">${tasks.slice(0, limit).map((task) => html`<li><a class="ov-task" href="${href('calendar', 'tasks')}"><span class="ov-clip">${task.title || '(no title)'}</span><span class="ov-list-value">${dueText(task, m, fmt)}</span></a></li>`)}</ul>`;
}

function tasksCard(m, fmt) {
  const open = html`<a class="ov-link" href="${href('calendar', 'tasks')}">Open tasks</a>`;
  return withState('tasks', 'Tasks', '', m, () => {
    const { overdue, upcoming, later, undated } = m.d.taskSplit;
    if (overdue.length + upcoming.length + later.length + undated.length === 0) return html`${head('Tasks', '', open)}${empty('You have no open tasks.')}`;
    const extras = [later.length > 0 ? `${plural(later.length, 'task')} due later` : '', undated.length > 0 ? `${plural(undated.length, 'task')} without a due date` : ''].filter(Boolean);
    return html`${head('Tasks', `${plural(overdue.length + upcoming.length + later.length + undated.length, 'open task')}`, open)}
      ${overdue.length > 0 ? html`<h3 class="ov-subhead overdue">Overdue <span class="ov-count">${overdue.length}</span></h3>${taskRows(overdue, m, fmt, MAX_TASKS)}` : ''}
      ${upcoming.length > 0 ? html`<h3 class="ov-subhead">Due in the next 14 days <span class="ov-count">${upcoming.length}</span></h3>${taskRows(upcoming, m, fmt, MAX_TASKS)}` : ''}
      ${extras.map((text) => html`<p class="ov-note">${text}</p>`)}`;
  });
}

/** Renderers by card key, for the page controller. */
export const RENDERERS = {
  volume: (m, _fmt, chart) => volumeCard(m, chart),
  highlights: highlightsCard,
  unread: unreadCard,
  week: weekCard,
  flagged: flaggedCard,
  attachments: attachmentsCard,
  folders: foldersCard,
  senders: sendersCard,
  weekdays: weekdaysCard,
  storage: storageCard,
  contacts: contactsCard,
  calendar: calendarCard,
  tasks: tasksCard,
};

