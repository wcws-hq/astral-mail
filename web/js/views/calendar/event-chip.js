/** Small markup helpers shared by the month, week, day, agenda and side-panel views. */
import { html } from '../../core/dom.js';
import { colorFor } from './calendars.js';

/** CSS classes that express an event's state: cancelled, tentative, waiting for an answer, private. */
export function eventClasses(event) {
  const classes = [];
  if (event.status === 'cancelled') classes.push('is-cancelled');
  if (event.status === 'tentative') classes.push('is-tentative');
  if (event.userState === 'needs-action') classes.push('needs-answer');
  if (event.userState === 'declined') classes.push('is-declined');
  if (event.classification !== 'public') classes.push('is-private');
  if (event.recurring) classes.push('is-recurring');
  return classes.join(' ');
}

/** Inline custom property carrying the calendar colour of an event. */
export function colorStyle(state, event) {
  return `--cal:${colorFor(state.byId, event.pid)}`;
}

/** The text of the title attribute: title, time and place. */
export function eventTitleText(state, event) {
  const parts = [event.title || '(no title)', state.format.eventTimes(event)];
  if (event.location) parts.push(event.location);
  parts.push(event.calendarName);
  return parts.filter(Boolean).join(' · ');
}

/**
 * A compact clickable chip for the month grid and the all-day row.
 * @param {object} state
 * @param {{event: object, segment: object}} entry
 */
export function chipMarkup(state, { event, segment }) {
  const time = event.allDay || !segment.first ? '' : state.format.shortTime(event.startWall);
  return html`<button type="button" class="calendar-event-chip ${eventClasses(event)}" style="${colorStyle(state, event)}"
    data-open="${event.key}" data-draggable-event="${event.editable ? 'true' : 'false'}" draggable="${event.editable ? 'true' : 'false'}" title="${eventTitleText(state, event)}">${time ? html`<span class="chip-time">${time}</span> ` : ''}${event.title || '(no title)'}</button>`;
}
