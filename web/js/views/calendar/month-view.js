/** The month grid, following the design's calendar card. */
import { html, raw } from '../../core/dom.js';
import { chipMarkup } from './event-chip.js';
import { dayKey, monthGrid, sameDay, weekNumber } from './dates.js';
import { groupByDay } from './layout.js';

const MAX_CHIPS = 3;

/** First and last civil day the month grid shows, for loading events. */
export function monthRange(state) {
  const weeks = monthGrid(state.date, state.firstDay);
  return { first: weeks[0][0], last: weeks.at(-1).at(-1) };
}

/**
 * @param {object} state calendar state
 */
export function monthMarkup(state) {
  const weeks = monthGrid(state.date, state.firstDay);
  const groups = groupByDay(state.events, weeks[0][0], weeks.at(-1).at(-1));
  const columns = state.weekdays;
  const month = state.date.getUTCMonth();
  const template = `--cols:${columns.length};grid-template-columns:2.2em repeat(${columns.length},minmax(0,1fr))`;
  const headerDays = weeks[0].filter((day) => columns.includes(day.getUTCDay()));

  return html`<div class="calendar-grid month-grid" role="grid" aria-label="${state.format.monthYear(state.date)}" style="${template}">
    <span class="calendar-weekday week-number-head" role="columnheader"><span class="sr-only">Week</span></span>
    ${headerDays.map((day) => html`<span class="calendar-weekday" role="columnheader" aria-label="${state.format.weekdayLong(day)}">${state.format.weekdayShort(day)}</span>`)}
    ${weeks.map((week) => {
      const days = week.filter((day) => columns.includes(day.getUTCDay()));
      return html`<span class="calendar-weeknum" role="rowheader" title="Week ${weekNumber(week[0], state.weekRules)}">${weekNumber(week[0], state.weekRules)}</span>${days.map((day) => cell(state, day, month, groups))}`;
    })}
  </div>`;
}

function cell(state, day, month, groups) {
  const key = dayKey(day);
  const entries = groups.get(key) ?? [];
  const shown = entries.slice(0, MAX_CHIPS);
  const extra = entries.length - shown.length;
  const classes = [
    'calendar-day',
    day.getUTCMonth() === month ? '' : 'outside',
    sameDay(day, state.today) ? 'today' : '',
    sameDay(day, state.selectedDay) ? 'selected' : '',
  ].join(' ');
  const label = `${state.format.longDate(day)}${entries.length ? `, ${entries.length} ${entries.length === 1 ? 'event' : 'events'}` : ''}`;
  return html`<div class="${classes}" role="gridcell" data-cell="${key}">
    <button type="button" class="day-number" data-day="${key}" aria-label="${label}" aria-pressed="${sameDay(day, state.selectedDay)}" ${sameDay(day, state.today) ? raw('aria-current="date"') : ''}>${day.getUTCDate()}</button>
    ${shown.map((entry) => chipMarkup(state, entry))}
    ${extra > 0 ? html`<button type="button" class="calendar-overflow" data-day="${key}">+${extra} more</button>` : ''}
  </div>`;
}
