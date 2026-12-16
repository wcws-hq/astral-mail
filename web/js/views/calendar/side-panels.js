/** The right-hand column: the selected day's agenda and the list of calendars. */
import { html } from '../../core/dom.js';
import { colorStyle, eventClasses } from './event-chip.js';
import { dayKey } from './dates.js';
import { groupByDay } from './layout.js';

/**
 * The "day's agenda" card from the design.
 * @param {object} state calendar state
 */
export function agendaCardMarkup(state) {
  const key = dayKey(state.selectedDay);
  const groups = groupByDay(state.events, state.selectedDay, state.selectedDay);
  const entries = groups.get(key) ?? [];
  const isToday = key === dayKey(state.today);
  return html`<section class="surface-card agenda-card" aria-labelledby="agendaTitle">
    <div class="agenda-head"><h3 id="agendaTitle">${isToday ? "Today's agenda" : 'Day agenda'}</h3><span class="heading-badge">${entries.length} ${entries.length === 1 ? 'event' : 'events'}</span></div>
    <p class="agenda-date">${state.format.longDate(state.selectedDay)}</p>
    <div id="agendaItems">${
      entries.length === 0
        ? html`<div class="empty-state compact"><span class="empty-icon"><span data-icon="calendar"></span></span><b>No events</b></div>`
        : entries.map(({ event }) => html`<div class="agenda-item"><div class="agenda-timeline"><span class="agenda-bullet" style="${colorStyle(state, event)}"></span></div>
            <button type="button" class="agenda-details ${eventClasses(event)}" data-open="${event.key}"><b>${event.title || '(no title)'}</b><p>${[state.format.eventTimes(event), event.location].filter(Boolean).join(' · ')}</p><small><span data-icon="calendar" class="xs"></span> ${event.calendarName}</small></button></div>`)
    }</div>
  </section>`;
}

function calendarRow(state, calendar) {
  const label = `${calendar.name}${calendar.isSubscription ? ` (${calendar.owner})` : ''}`;
  return html`<li class="calendar-row ${calendar.active ? '' : 'off'}" style="--cal:${calendar.color}">
    <label class="calendar-toggle"><input type="checkbox" class="cal-check" data-calendar-toggle="${calendar.id}" ${calendar.active ? 'checked' : ''} aria-label="Show ${label}"><span class="cal-swatch" aria-hidden="true"></span><span class="calendar-name">${calendar.name}</span></label>
    ${calendar.activeTasks > 0 ? html`<span class="nav-count" title="Open tasks">${calendar.activeTasks}</span>` : ''}
    <button type="button" class="icon-button" data-calendar-menu="${calendar.id}" aria-label="Actions for ${label}" aria-haspopup="menu"><span data-icon="more"></span></button>
  </li>`;
}

function calendarGroup(state, title, calendars) {
  if (calendars.length === 0) return '';
  return html`<div class="calendar-group"><h4>${title}</h4><ul>${calendars.map((calendar) => calendarRow(state, calendar))}</ul></div>`;
}

/**
 * The calendars card.
 * @param {object} state calendar state
 */
export function calendarsCardMarkup(state) {
  const { own, subscriptions, web } = state.calendars;
  const empty = own.length + subscriptions.length + web.length === 0;
  return html`<section class="surface-card calendars-card" aria-labelledby="calendarsTitle">
    <div class="agenda-head"><h3 id="calendarsTitle">Calendars</h3>
      <span class="calendar-card-actions">
        <button type="button" class="icon-button" data-new-calendar aria-label="New calendar" title="New calendar"><span data-icon="plus"></span></button>
        <button type="button" class="icon-button" data-calendars-menu aria-label="More calendar options" aria-haspopup="menu" title="More"><span data-icon="more"></span></button>
      </span></div>
    ${empty ? html`<p class="agenda-date">No calendars yet.</p>` : ''}
    ${calendarGroup(state, 'My calendars', own)}
    ${calendarGroup(state, 'Shared with me', subscriptions)}
    ${calendarGroup(state, 'Web calendars', web)}
  </section>`;
}
