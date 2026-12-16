/** The hour grid used by the week and day views. */
import { html } from '../../core/dom.js';
import { colorStyle, chipMarkup, eventClasses, eventTitleText } from './event-chip.js';
import { MINUTES_PER_DAY, dayKey, minuteOfDay, sameDay, wallMinutes, weekDays, weekNumber } from './dates.js';
import { blockStyle, groupByDay, layoutColumns } from './layout.js';

/** Height of one hour in pixels; must match --hour-height in calendar.css. */
export const HOUR_PX = 48;
export const SNAP_MINUTES = 15;
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const COMPACT_BLOCK_MINUTES = 40;

/** The days a view shows: the visible weekdays of the selected week, or the selected day alone. */
function viewDays(state) {
  if (state.view === 'day') return [state.date];
  return weekDays(state.date, state.firstDay).filter((day) => state.weekdays.includes(day.getUTCDay()));
}

/** First and last civil day to load events for. */
export function gridRange(state) {
  if (state.view === 'day') return { first: state.date, last: state.date };
  const days = weekDays(state.date, state.firstDay);
  return { first: days[0], last: days.at(-1) };
}

function blockMarkup(state, entry, placement) {
  const { event, segment } = entry;
  const geometry = blockStyle(segment, placement, 0, MINUTES_PER_DAY);
  const style = `${colorStyle(state, event)};top:${geometry.top}%;height:${geometry.height}%;left:${geometry.left}%;width:${geometry.width}%`;
  const compact = segment.endMin - segment.startMin < COMPACT_BLOCK_MINUTES;
  const canMove = event.editable;
  return html`<div class="tg-block ${eventClasses(event)} ${compact ? 'compact' : ''}" style="${style}" role="button" tabindex="0"
    data-open="${event.key}" data-block-day="${segment.dayKey}" data-block-start="${segment.startMin}" data-block-end="${segment.endMin}"
    data-movable="${canMove ? 'true' : 'false'}" title="${eventTitleText(state, event)}">
    <b class="tg-block-title">${event.title || '(no title)'}</b>
    ${compact ? '' : html`<span class="tg-block-time">${state.format.eventTimes(event)}</span>`}
    ${compact || !event.location ? '' : html`<span class="tg-block-place">${event.location}</span>`}
    ${canMove && segment.last ? html`<span class="tg-resize" data-resize aria-hidden="true"></span>` : ''}
  </div>`;
}

function columnMarkup(state, day, groups, nowMinutes) {
  const key = dayKey(day);
  const timed = (groups.get(key) ?? []).filter((entry) => !entry.event.allDay);
  const placements = layoutColumns(timed.map((entry, index) => ({ key: String(index), startMin: entry.segment.startMin, endMin: entry.segment.endMin })));
  const today = sameDay(day, state.today);
  const nowTop = (minuteOfDay(nowMinutes) / MINUTES_PER_DAY) * 100;
  return html`<div class="tg-col ${today ? 'today' : ''}" data-col="${key}" role="gridcell" aria-label="${state.format.longDate(day)}">
    <span class="tg-off" style="top:0;height:${(state.dayStart / MINUTES_PER_DAY) * 100}%"></span>
    <span class="tg-off" style="top:${(state.dayEnd / MINUTES_PER_DAY) * 100}%;bottom:0"></span>
    ${timed.map((entry, index) => blockMarkup(state, entry, placements.get(String(index))))}
    ${today ? html`<span class="tg-now" style="top:${nowTop}%" aria-hidden="true"></span>` : ''}
  </div>`;
}

/**
 * @param {object} state calendar state
 * @returns markup for the whole grid
 */
export function timeGridMarkup(state) {
  const days = viewDays(state);
  const { first, last } = gridRange(state);
  const groups = groupByDay(state.events, first, last);
  const nowMinutes = wallMinutes(Date.now() / 1000, state.timeZone);
  const template = `grid-template-columns:4em repeat(${days.length},minmax(0,1fr))`;
  const week = weekNumber(weekDays(state.date, state.firstDay)[0], state.weekRules);
  const allDayCount = Math.max(0, ...days.map((day) => (groups.get(dayKey(day)) ?? []).filter((entry) => entry.event.allDay).length));

  return html`<div class="time-grid view-${state.view}" data-time-grid>
    <div class="tg-scroll" data-tg-scroll>
      <div class="tg-top"><div class="tg-head" style="${template}">
        <span class="tg-corner" title="Week ${week}">${state.view === 'week' ? `W${week}` : ''}</span>
        ${days.map(
          (day) => html`<button type="button" class="tg-day ${sameDay(day, state.today) ? 'today' : ''} ${sameDay(day, state.selectedDay) ? 'selected' : ''}" data-day="${dayKey(day)}" aria-label="${state.format.longDate(day)}">
            <span class="tg-day-name">${state.format.weekdayShort(day)}</span><span class="day-number">${day.getUTCDate()}</span>
          </button>`,
        )}
      </div>
      ${
        allDayCount > 0
          ? html`<div class="tg-allday" style="${template}"><span class="tg-corner">All day</span>${days.map(
              (day) => html`<div class="tg-allday-cell" data-allday="${dayKey(day)}">${(groups.get(dayKey(day)) ?? []).filter((entry) => entry.event.allDay).map((entry) => chipMarkup(state, entry))}</div>`,
            )}</div>`
          : ''
      }
      </div>
      <div class="tg-body" style="${template}">
        <div class="tg-rail" aria-hidden="true">${HOURS.map((hour) => html`<span style="top:${(hour / 24) * 100}%">${hour === 0 ? '' : state.format.hour(hour * 60)}</span>`)}</div>
        ${days.map((day) => columnMarkup(state, day, groups, nowMinutes))}
      </div>
    </div>
  </div>`;
}
