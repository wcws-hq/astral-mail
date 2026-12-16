/** The main fields of the event and task editors: title, place, calendar, description, categories, privacy, dates. */
import { html } from '../../core/dom.js';
import { writableCalendars } from './calendars.js';
import {
  CLASSIFICATION_OPTIONS,
  EVENT_STATUS_OPTIONS,
  TASK_STATUS_OPTIONS,
  PRIORITY_MAX,
} from './event-model.js';
import { priorityLabel } from './tasks.js';

function select(field, options, current, { id, refresh } = {}) {
  return html`<select class="text-field" ${id ? html`id="${id}"` : ''} data-field="${field}" ${refresh ? html`data-refresh="${refresh}"` : ''}>${options.map(
    (option) => html`<option value="${option.value}" ${option.value === current ? 'selected' : ''}>${option.label}</option>`,
  )}</select>`;
}

/** The calendars the item can be saved in. An existing item keeps its calendar unless it may be erased there. */
function calendarOptions(editor) {
  const { state, model } = editor;
  const writable = writableCalendars(state.calendars);
  const current = state.byId.get(model.pid);
  if (model.isNew) return writable;
  if (model.isErasable) return current && !writable.some((item) => item.id === current.id) ? [current, ...writable] : writable;
  return current ? [current] : [];
}

function priorityText(value) {
  const number = Number(value);
  return number ? `${number} (${priorityLabel(number).toLowerCase()})` : 'Not set';
}

/** Title through classification. */
export function basicsMarkup(editor) {
  const { model } = editor;
  const calendars = calendarOptions(editor);
  const disabled = model.isEditable ? '' : 'disabled';
  return html`<div class="editor-section" data-section="basics">
    <div>
      <label class="field-label" for="edTitle">Title</label>
      <input id="edTitle" class="text-field" type="text" data-field="summary" value="${model.summary}" placeholder="${model.kind === 'task' ? 'What needs doing?' : 'What are you planning?'}" autocomplete="off" required ${disabled}>
      <span class="field-error" data-error="summary" role="alert" hidden></span>
    </div>
    <div class="field-row">
      <div>
        <label class="field-label" for="edLocation">Location</label>
        <input id="edLocation" class="text-field" type="text" data-field="location" value="${model.location}" autocomplete="off" ${disabled}>
      </div>
      <div>
        <label class="field-label" for="edCalendar">Calendar</label>
        <select id="edCalendar" class="text-field" data-field="calendar" ${disabled}>${calendars.map(
          (calendar) => html`<option value="${calendar.id}" ${calendar.id === model.calendar ? 'selected' : ''}>${calendar.name}${calendar.isSubscription ? ` (${calendar.owner})` : ''}</option>`,
        )}</select>
      </div>
    </div>
    <div>
      <label class="field-label" for="edComment">Description</label>
      <textarea id="edComment" class="text-field" data-field="comment" rows="3" ${disabled}>${model.comment}</textarea>
    </div>
  </div>`;
}

/** Category chips with an input to add more. */
export function categoriesMarkup(editor) {
  const { model, state } = editor;
  const suggestions = state.categories.filter((name) => !model.categories.includes(name));
  return html`<div class="editor-section" data-section="categories">
    <label class="field-label" for="edCategory">Categories</label>
    <div class="chip-list">${model.categories.map(
      (name) => html`<span class="chip"><span class="cal-swatch" style="--cal:${state.categoryColors[name] ?? 'var(--muted-2)'}"></span>${name}<button type="button" class="chip-remove" data-remove-category="${name}" aria-label="Remove ${name}"><span data-icon="x" class="xs"></span></button></span>`,
    )}</div>
    <div class="inline-add">
      <input id="edCategory" class="text-field" type="text" list="edCategoryList" placeholder="Add a category" autocomplete="off" data-category-input>
      <datalist id="edCategoryList">${suggestions.map((name) => html`<option value="${name}"></option>`)}</datalist>
      <button type="button" class="btn small" data-add-category>Add</button>
    </div>
  </div>`;
}

/** Privacy, priority, status and the free/busy and notification switches. */
export function detailsMarkup(editor) {
  const { model } = editor;
  const statuses = model.kind === 'task' ? TASK_STATUS_OPTIONS : EVENT_STATUS_OPTIONS;
  return html`<div class="editor-section" data-section="details">
    <div>
      <span class="field-label" id="edClassLabel">Privacy</span>
      <div class="segmented" role="radiogroup" aria-labelledby="edClassLabel">${CLASSIFICATION_OPTIONS.map(
        (option) => html`<label class="seg"><input type="radio" name="classification" value="${option.value}" data-field="classification" ${model.classification === option.value ? 'checked' : ''}><span>${option.label}</span></label>`,
      )}</div>
    </div>
    <div class="field-row">
      <div>
        <label class="field-label" for="edPriority">Priority: <span data-priority-text>${priorityText(model.priority)}</span></label>
        <input id="edPriority" class="range-field" type="range" min="0" max="${PRIORITY_MAX}" step="1" data-type="number" data-field="priority" value="${model.priority}">
      </div>
      <div>
        <label class="field-label" for="edStatus">Status</label>
        ${select('status', statuses, model.status, { id: 'edStatus', refresh: model.kind === 'task' ? 'dates' : '' })}
      </div>
    </div>
    ${
      model.kind === 'event'
        ? html`<label class="inline-check"><input type="checkbox" data-field="isTransparent" ${model.isTransparent ? 'checked' : ''}> Show my time as free</label>
            <label class="inline-check"><input type="checkbox" data-type="flag" data-field="sendAppointmentNotifications" ${model.sendAppointmentNotifications ? 'checked' : ''}> Send appointment notifications by email</label>`
        : ''
    }
  </div>`;
}

function dateTimeRow(idPrefix, label, dateField, timeField, model, { optional = false, hideTime = false } = {}) {
  return html`<div>
    <label class="field-label" for="${idPrefix}Date">${label}</label>
    <div class="date-time">
      <input id="${idPrefix}Date" class="text-field" type="date" data-date-change="${dateField}" value="${model[dateField]}" ${optional ? '' : 'required'}>
      ${hideTime ? '' : html`<input id="${idPrefix}Time" class="text-field" type="time" aria-label="${label} time" data-date-change="${timeField}" value="${model[timeField]}">`}
      ${optional && model[dateField] ? html`<button type="button" class="icon-button" data-clear-date="${dateField}" aria-label="Remove ${label.toLowerCase()}" title="Remove"><span data-icon="x"></span></button>` : ''}
    </div>
  </div>`;
}

/** Start and end of an event, or start, due and completion of a task. */
export function datesMarkup(editor) {
  const { model, state } = editor;
  if (model.kind === 'event') {
    return html`<div class="editor-section" data-section="dates">
      <label class="inline-check"><input type="checkbox" data-all-day ${model.isAllDay ? 'checked' : ''}> All-day event</label>
      <div class="field-row">
        ${dateTimeRow('edStart', 'Starts', 'startDate', 'startTime', model, { hideTime: model.isAllDay })}
        ${dateTimeRow('edEnd', 'Ends', 'endDate', 'endTime', model, { hideTime: model.isAllDay })}
      </div>
      <span class="field-hint">Times are in your time zone, ${state.timeZone}.</span>
      <span class="field-error" data-error="dates" role="alert" hidden></span>
    </div>`;
  }
  return html`<div class="editor-section" data-section="dates">
    <div class="field-row">
      ${dateTimeRow('edStart', 'Start', 'startDate', 'startTime', model, { optional: true })}
      ${dateTimeRow('edDue', 'Due', 'dueDate', 'dueTime', model, { optional: true })}
    </div>
    <div class="field-row">
      <div>
        <label class="field-label" for="edPercent">Percent complete</label>
        <input id="edPercent" class="text-field" type="number" min="0" max="100" step="5" data-type="number" data-field="percentComplete" value="${model.percentComplete}">
        <span class="field-error" data-error="percent" role="alert" hidden></span>
      </div>
      ${
        model.status === 'completed'
          ? html`<div><label class="field-label" for="edCompleted">Completed on</label><input id="edCompleted" class="text-field" type="date" data-field="completedDate" value="${model.completedDate}"></div>`
          : ''
      }
    </div>
    <span class="field-hint">Dates and times are in your time zone, ${state.timeZone}. Leave the time empty for a date only.</span>
    <span class="field-error" data-error="dates" role="alert" hidden></span>
  </div>`;
}
