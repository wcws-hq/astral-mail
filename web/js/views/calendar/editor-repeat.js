/** The recurrence part of the event editor. */
import { html } from '../../core/dom.js';
import { WEEKDAY_CODES } from './dates.js';
import {
  FREQUENCIES,
  FREQUENCY_LABELS,
  MONTH_NAMES,
  OCCURRENCES,
  RELATIVE_DAY,
  WEEKDAY_NAMES,
  describeRepeat,
} from './recurrence.js';

const MONTH_DAYS = Array.from({ length: 31 }, (_, index) => index + 1);

function dayToggle(repeat, code) {
  const name = WEEKDAY_NAMES[WEEKDAY_CODES.indexOf(code)];
  return html`<label class="toggle-chip"><input type="checkbox" data-repeat-day="${code}" ${repeat.days.includes(code) ? 'checked' : ''}><span title="${name}">${name.slice(0, 3)}</span></label>`;
}

function occurrenceSelects(repeat, includeRelative) {
  return html`<select class="text-field compact" aria-label="Which one" data-field="repeat.monthOccurrence" data-refresh="repeat">${OCCURRENCES.map(
      (item) => html`<option value="${item.value}" ${item.value === repeat.monthOccurrence ? 'selected' : ''}>${item.label}</option>`,
    )}</select>
    <select class="text-field compact" aria-label="Which day" data-field="repeat.monthDay" data-refresh="repeat">${WEEKDAY_CODES.map(
      (code) => html`<option value="${code}" ${code === repeat.monthDay ? 'selected' : ''}>${WEEKDAY_NAMES[WEEKDAY_CODES.indexOf(code)]}</option>`,
    )}${includeRelative ? html`<option value="${RELATIVE_DAY}" ${repeat.monthDay === RELATIVE_DAY ? 'selected' : ''}>Day of the month</option>` : ''}</select>`;
}

function details(repeat) {
  switch (repeat.frequency) {
    case 'daily':
      return html`<div class="inline-line">Every <input class="text-field narrow" type="number" min="1" data-type="number" data-field="repeat.interval" data-refresh="repeat-summary" value="${repeat.interval}" aria-label="Number of days between repeats"> day(s)</div>`;
    case 'weekly':
      return html`<div class="inline-line">Every <input class="text-field narrow" type="number" min="1" data-type="number" data-field="repeat.interval" data-refresh="repeat-summary" value="${repeat.interval}" aria-label="Number of weeks between repeats"> week(s) on</div>
        <div class="toggle-row" role="group" aria-label="Days of the week">${WEEKDAY_CODES.map((code) => dayToggle(repeat, code))}</div>`;
    case 'monthly':
      return html`<div class="inline-line">Every <input class="text-field narrow" type="number" min="1" data-type="number" data-field="repeat.interval" data-refresh="repeat-summary" value="${repeat.interval}" aria-label="Number of months between repeats"> month(s)</div>
        <div class="radio-stack" role="radiogroup" aria-label="Which day of the month">
          <label class="inline-check"><input type="radio" name="monthMode" value="same" data-field="repeat.monthMode" data-refresh="repeat" ${repeat.monthMode === 'same' ? 'checked' : ''}> On the same day of the month</label>
          <label class="inline-check"><input type="radio" name="monthMode" value="bymonthday" data-field="repeat.monthMode" data-refresh="repeat" ${repeat.monthMode === 'bymonthday' ? 'checked' : ''}> On these days</label>
          ${
            repeat.monthMode === 'bymonthday'
              ? html`<div class="toggle-row small" role="group" aria-label="Days of the month">${MONTH_DAYS.map(
                  (day) => html`<label class="toggle-chip"><input type="checkbox" data-repeat-monthday="${day}" ${repeat.monthdays.includes(day) ? 'checked' : ''}><span>${day}</span></label>`,
                )}</div>`
              : ''
          }
          <label class="inline-check"><input type="radio" name="monthMode" value="byday" data-field="repeat.monthMode" data-refresh="repeat" ${repeat.monthMode === 'byday' ? 'checked' : ''}> On the</label>
          ${repeat.monthMode === 'byday' ? html`<div class="inline-line">${occurrenceSelects(repeat, true)}</div>` : ''}
        </div>`;
    case 'yearly':
      return html`<div class="inline-line">Every <input class="text-field narrow" type="number" min="1" data-type="number" data-field="repeat.interval" data-refresh="repeat-summary" value="${repeat.interval}" aria-label="Number of years between repeats"> year(s) in</div>
        <div class="toggle-row small" role="group" aria-label="Months">${MONTH_NAMES.map(
          (name, index) => html`<label class="toggle-chip"><input type="checkbox" data-repeat-month="${index + 1}" ${repeat.months.includes(index + 1) ? 'checked' : ''}><span title="${name}">${name.slice(0, 3)}</span></label>`,
        )}</div>
        <label class="inline-check"><input type="checkbox" data-field="repeat.yearByDay" data-refresh="repeat" ${repeat.yearByDay ? 'checked' : ''}> On the</label>
        ${repeat.yearByDay ? html`<div class="inline-line">${occurrenceSelects(repeat, false)}</div>` : ''}`;
    case 'custom':
      return html`<ul class="date-list">${repeat.dates.map(
          (item, index) => html`<li><input class="text-field" type="date" aria-label="Repeat date ${index + 1}" data-repeat-date="${index}" value="${item.date}"> <input class="text-field" type="time" aria-label="Repeat time ${index + 1}" data-repeat-time="${index}" value="${item.time}">
            <button type="button" class="icon-button" data-remove-repeat-date="${index}" aria-label="Remove date ${index + 1}"><span data-icon="x"></span></button></li>`,
        )}</ul>
        <button type="button" class="btn small" data-add-repeat-date><span data-icon="plus"></span> Add a date</button>`;
    default:
      return '';
  }
}

function endControls(repeat) {
  if (repeat.frequency === 'never' || repeat.frequency === 'custom') return '';
  return html`<div class="field-row">
    <div>
      <label class="field-label" for="edRepeatEnd">Ends</label>
      <select id="edRepeatEnd" class="text-field" data-field="repeat.end" data-refresh="repeat">
        <option value="never" ${repeat.end === 'never' ? 'selected' : ''}>Never</option>
        <option value="count" ${repeat.end === 'count' ? 'selected' : ''}>After a number of times</option>
        <option value="until" ${repeat.end === 'until' ? 'selected' : ''}>On a date</option>
      </select>
    </div>
    ${repeat.end === 'count' ? html`<div><label class="field-label" for="edRepeatCount">Times</label><input id="edRepeatCount" class="text-field" type="number" min="1" data-type="number" data-field="repeat.count" data-refresh="repeat-summary" value="${repeat.count}"></div>` : ''}
    ${repeat.end === 'until' ? html`<div><label class="field-label" for="edRepeatUntil">Last day</label><input id="edRepeatUntil" class="text-field" type="date" data-field="repeat.until" data-refresh="repeat-summary" value="${repeat.until}"></div>` : ''}
  </div>`;
}

/** @param {object} editor editor context with `model` */
export function repeatMarkup(editor) {
  const { model } = editor;
  const repeat = model.repeat;
  if (model.occurrenceId) {
    return html`<div class="editor-section" data-section="repeat"><span class="field-label">Repeat</span><p class="field-hint">You are editing one occurrence of a repeating event. To change how it repeats, edit all occurrences.</p></div>`;
  }
  return html`<div class="editor-section" data-section="repeat">
    <label class="field-label" for="edRepeat">Repeat</label>
    <select id="edRepeat" class="text-field" data-field="repeat.frequency" data-refresh="repeat">${FREQUENCIES.map(
      (value) => html`<option value="${value}" ${value === repeat.frequency ? 'selected' : ''}>${FREQUENCY_LABELS[value]}</option>`,
    )}</select>
    ${details(repeat)}
    ${endControls(repeat)}
    ${repeat.frequency === 'never' ? '' : html`<p class="repeat-summary" data-repeat-summary>${describeRepeat(repeat)}</p>`}
    <span class="field-error" data-error="repeat" role="alert" hidden></span>
  </div>`;
}
