/** The list view: upcoming events grouped by day, loaded with SOGo's eventslist and its time filters. */
import { html } from '../../core/dom.js';
import { colorStyle, eventClasses } from './event-chip.js';
import { dayKey, dayOfWall, sameDay } from './dates.js';
import { AGENDA_FILTERS } from './state.js';

/** Query for eventslist (UIxCalListingActions.m eventsListAction). */
export function agendaQuery(state) {
  const query = { filterpopup: state.agendaFilter, sort: 'start', asc: 1 };
  if (state.agendaSearch) {
    query.search = 'title_Category_Location';
    query.value = state.agendaSearch;
  }
  return query;
}

function dayGroups(events) {
  const groups = new Map();
  for (const event of events) {
    const day = dayOfWall(event.startWall);
    const key = dayKey(day);
    const entry = groups.get(key) ?? { day, events: [] };
    entry.events.push(event);
    groups.set(key, entry);
  }
  return [...groups.values()];
}

/**
 * Markup of the list view body.
 * @param {object} state calendar state
 */
export function agendaMarkup(state) {
  const filters = html`<div class="list-filters">
    <label class="field-label sr-only" for="agendaFilter">Time range</label>
    <select id="agendaFilter" class="text-field compact" data-agenda-filter>${AGENDA_FILTERS.map((item) => html`<option value="${item.id}" ${item.id === state.agendaFilter ? 'selected' : ''}>${item.label}</option>`)}</select>
    ${state.agendaSearch ? html`<span class="filter-chip active">Matching "${state.agendaSearch}"</span>` : ''}
  </div>`;
  if (state.events.length === 0) {
    return html`${filters}<div class="empty-state"><span class="empty-icon"><span data-icon="calendar"></span></span><b>${state.agendaSearch ? 'No matching events' : 'Nothing in this time range'}</b><p>${state.agendaSearch ? 'Try a different search or time range.' : 'Choose another range or add an event.'}</p></div>`;
  }
  return html`${filters}<div class="agenda-list">${dayGroups(state.events).map(
    ({ day, events }) => html`<section class="agenda-day">
      <h3 class="agenda-day-head ${sameDay(day, state.today) ? 'today' : ''}">${state.format.dayHeading(day)}</h3>
      ${events.map(
        (event) => html`<button type="button" class="agenda-row ${eventClasses(event)}" style="${colorStyle(state, event)}" data-open="${event.key}">
          <span class="agenda-row-time">${state.format.eventTimes(event)}</span>
          <span class="agenda-row-body"><b>${event.title || '(no title)'}</b><small>${[event.location, event.calendarName].filter(Boolean).join(' · ')}</small></span>
          ${event.categories.slice(0, 2).map((name) => html`<span class="contact-pill">${name}</span>`)}
        </button>`,
      )}
    </section>`,
  )}</div>`;
}
