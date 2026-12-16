/** The event and task editor dialog. */
import { ApiError } from '../../core/api.js';
import { html, on, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { confirmDialog, errorMessage, openModal, toast } from '../../core/ui.js';
import { newGuid, saveItem } from './api.js';
import { loadCapabilities } from './capabilities.js';
import { WEEKDAY_CODES, parseDay, isoDay } from './dates.js';
import { attendeesMarkup, wireAttendees } from './editor-attendees.js';
import { basicsMarkup, categoriesMarkup, datesMarkup, detailsMarkup } from './editor-basics.js';
import { controlValue, setPath, getPath } from './editor-bind.js';
import { linksMarkup, reminderMarkup } from './editor-reminder.js';
import { repeatMarkup } from './editor-repeat.js';
import { buildSavePayload, describeAlarm, durationMinutes, moveStart, setAllDay, validateModel } from './event-model.js';
import { describeRepeat } from './recurrence.js';

const CONFLICT_STATUS = 409;
const DEFAULT_REPEAT_TIME = '09:00';
const EVENT_SECTIONS = [
  { name: 'basics', render: basicsMarkup },
  { name: 'categories', render: categoriesMarkup },
  { name: 'details', render: detailsMarkup },
  { name: 'dates', render: datesMarkup },
  { name: 'repeat', render: repeatMarkup },
  { name: 'attendees', render: attendeesMarkup },
  { name: 'reminder', render: reminderMarkup },
  { name: 'links', render: linksMarkup },
];
const TASK_SECTIONS = EVENT_SECTIONS.filter((section) => !['repeat', 'attendees'].includes(section.name));
const FIELD_PREFIX_REFRESH = {
  'repeat-summary': (editor) => {
    const target = editor.body.querySelector('[data-repeat-summary]');
    if (target) target.textContent = describeRepeat(editor.model.repeat);
  },
  'reminder-summary': (editor) => {
    const target = editor.body.querySelector('[data-reminder-summary]');
    if (target) target.textContent = describeAlarm(editor.model.alarm);
  },
};

/** What the server told us about a refused save, or null when the error is something else. */
function conflictFrom(error) {
  if (!(error instanceof ApiError) || error.status !== CONFLICT_STATUS) return null;
  const message = error.body?.message;
  if (message && typeof message === 'object') return message;
  return { reject: typeof message === 'string' ? message : error.message };
}

function conflictMarkup(conflict) {
  if (conflict.conflicts) {
    return html`<p><b>There is a time conflict with someone you invited.</b> Keep the current time anyway?</p>
      ${conflict.attendee_email ? html`<p class="field-hint">${conflict.attendee_name && conflict.attendee_name !== conflict.attendee_email ? `${conflict.attendee_name} ` : ''}${conflict.attendee_email}</p>` : ''}
      <ul>${conflict.conflicts.map((item) => html`<li>${item.startDate} to ${item.endDate}</li>`)}</ul>
      <div class="conflict-actions"><button type="button" class="btn small" data-conflict-edit>Change the time</button>
      <button type="button" class="btn small danger" data-conflict-force>Save anyway</button></div>`;
  }
  return html`<p><b>The invitation could not be sent.</b></p><p>${conflict.reject}</p>
    ${conflict.unavailableAttendees?.length ? html`<p class="field-hint">You can remove the people who are unavailable and send the invitation to everyone else.</p>` : ''}
    <div class="conflict-actions"><button type="button" class="btn small" data-conflict-edit>Back to the editor</button>
    ${conflict.unavailableAttendees?.length ? html`<button type="button" class="btn small danger" data-conflict-remove>Remove them and send</button>` : ''}</div>`;
}

function showErrors(body, errors) {
  for (const box of body.querySelectorAll('[data-error]')) {
    const message = errors[box.dataset.error];
    box.textContent = message ?? '';
    box.hidden = !message;
  }
  const first = body.querySelector('[data-error]:not([hidden])');
  first?.scrollIntoView({ block: 'center' });
}

/**
 * Opens the editor for a new or existing event or task.
 * @param {{state: object, reload: () => Promise<void>}} app
 * @param {object} model editor model from event-model.js
 */
export async function openEditor(app, model) {
  const caps = await loadCapabilities();
  const { state } = app;
  const sections = model.kind === 'task' ? TASK_SECTIONS : EVENT_SECTIONS;
  const body = document.createElement('div');
  body.className = 'event-editor';
  const initial = JSON.stringify(model);
  const editor = {
    state,
    model,
    caps,
    body,
    freebusy: new Map(),
    availabilityOpen: false,
    onDatesChanged: null,
    afterRefresh: null,
    notify: (message) => {
      toast(message, 'error');
    },
    refresh(name) {
      const special = FIELD_PREFIX_REFRESH[name];
      if (special) {
        special(editor);
        return;
      }
      const section = sections.find((item) => item.name === name);
      const current = body.querySelector(`[data-section="${name}"]`);
      if (!section || !current) return;
      const holder = document.createElement('template');
      holder.innerHTML = String(section.render(editor));
      current.replaceWith(holder.content.firstElementChild);
      iconize(body);
      editor.afterRefresh?.(name);
    },
    /** Pushes model dates back into the date and time inputs without redrawing them. */
    syncDates() {
      for (const input of body.querySelectorAll('[data-date-change]')) {
        const value = getPath(model, input.dataset.dateChange);
        if (input.value !== value) input.value = value ?? '';
      }
      editor.onDatesChanged?.();
    },
  };

  render(
    body,
    html`<div class="conflict-box" data-conflict role="alert" hidden></div>${sections.map((section) => section.render(editor))}`,
  );
  iconize(body);

  wireFields(editor);
  wireCategories(editor);
  wireRepeat(editor);
  wireLinks(editor);
  if (model.kind === 'event') wireAttendees(editor);

  let busy = false;
  async function save(extra = {}) {
    const errors = validateModel(model);
    showErrors(body, errors);
    if (Object.keys(errors).length > 0) return false;
    if (busy) return false;
    busy = true;
    try {
      if (model.isNew) {
        const guid = await newGuid(model.calendar);
        model.id = guid.id;
        model.pid = guid.pid;
      }
      await saveItem(model, buildSavePayload(model, extra));
    } catch (error) {
      const conflict = conflictFrom(error);
      if (!conflict) throw error;
      const box = body.querySelector('[data-conflict]');
      render(box, conflictMarkup(conflict));
      box.dataset.unavailable = JSON.stringify(conflict.unavailableAttendees ?? []);
      box.hidden = false;
      box.scrollIntoView({ block: 'center' });
      return false;
    } finally {
      busy = false;
    }
    toast(model.kind === 'task' ? 'Task saved' : 'Event saved');
    await app.reload();
    return true;
  }

  on(body, 'click', '[data-conflict-edit]', () => {
    body.querySelector('[data-conflict]').hidden = true;
  });
  on(body, 'click', '[data-conflict-force]', async (_event, button) => {
    button.disabled = true;
    try {
      if (await save({ ignoreConflicts: true })) dialog.close();
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      button.disabled = false;
    }
  });
  on(body, 'click', '[data-conflict-remove]', async (_event, button) => {
    button.disabled = true;
    try {
      const unavailable = JSON.parse(body.querySelector('[data-conflict]').dataset.unavailable);
      if (await save({ removeAttendees: unavailable })) dialog.close();
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      button.disabled = false;
    }
  });

  const dialog = openModal({
    title: `${model.isNew ? 'New' : 'Edit'} ${model.kind === 'task' ? 'task' : 'event'}`,
    body,
    size: 'wide',
    actions: [
      {
        label: 'Cancel',
        onClick: async () => {
          if (JSON.stringify(model) === initial) return true;
          return confirmDialog({ title: 'Discard changes?', message: 'You have changes that are not saved.', confirmLabel: 'Discard', danger: true });
        },
      },
      { label: 'Save', kind: 'primary', onClick: () => save() },
    ],
  });
}

/** Generic two-way binding for every control that names its field in data-field. */
function wireFields(editor) {
  const { body, model } = editor;
  const apply = (control) => {
    const path = control.dataset.field;
    if (control.type === 'radio' && !control.checked) return;
    setPath(model, path, controlValue(control));
    if (path === 'priority') {
      const text = body.querySelector('[data-priority-text]');
      const level = Number(model.priority);
      if (text) text.textContent = level ? `${level}` : 'Not set';
    }
    const target = control.dataset.refresh;
    if (path === 'repeat.frequency') prepareFrequency(editor);
    if (target) editor.refresh(target);
  };
  on(body, 'input', '[data-field]:not(select):not([type=radio]):not([type=checkbox])', (_event, control) => {
    apply(control);
  });
  on(body, 'change', '[data-field]', (_event, control) => {
    apply(control);
    if (control.dataset.field === 'calendar') editor.refresh('attendees');
  });
  // A start that is being typed passes through empty and half-typed values ("0" in the hour of a 12-hour field empties
  // it), which have no length; the end follows the length the event had the last time both ends were valid.
  let duration = durationMinutes(model);
  const rememberDuration = () => {
    duration = durationMinutes(model) ?? duration;
  };
  on(body, 'change', '[data-date-change]', (_event, input) => {
    const field = input.dataset.dateChange;
    if (field === 'startDate' || field === 'startTime') {
      const next = moveStart(model, field === 'startDate' ? input.value : model.startDate, field === 'startTime' ? input.value : model.startTime, duration);
      Object.assign(model, next);
      editor.syncDates();
      return;
    }
    setPath(model, field, input.value);
    rememberDuration();
    editor.onDatesChanged?.();
  });
  on(body, 'change', '[data-all-day]', (_event, box) => {
    Object.assign(model, setAllDay(model, box.checked, editor.state.defaults));
    rememberDuration();
    editor.refresh('dates');
    editor.onDatesChanged?.();
  });
  on(body, 'click', '[data-clear-date]', (_event, button) => {
    const field = button.dataset.clearDate;
    model[field] = '';
    model[field.replace('Date', 'Time')] = '';
    editor.refresh('dates');
  });
}

/** Sensible starting values when the repeat frequency changes. */
function prepareFrequency(editor) {
  const { model } = editor;
  const repeat = model.repeat;
  const start = parseDay(model.startDate);
  if (repeat.frequency === 'weekly' && repeat.days.length === 0 && start) repeat.days = [WEEKDAY_CODES[start.getUTCDay()]];
  if (repeat.frequency === 'custom' && repeat.dates.length === 0) {
    repeat.dates.push({ date: model.startDate, time: model.startTime || DEFAULT_REPEAT_TIME });
  }
}

function toggleIn(list, value, on) {
  const index = list.indexOf(value);
  if (on && index < 0) list.push(value);
  if (!on && index >= 0) list.splice(index, 1);
}

function wireRepeat(editor) {
  const { body, model } = editor;
  if (model.kind !== 'event') return;
  const repeat = () => model.repeat;
  on(body, 'change', '[data-repeat-day]', (_event, box) => {
    toggleIn(repeat().days, box.dataset.repeatDay, box.checked);
    editor.refresh('repeat-summary');
  });
  on(body, 'change', '[data-repeat-monthday]', (_event, box) => {
    toggleIn(repeat().monthdays, Number(box.dataset.repeatMonthday), box.checked);
    editor.refresh('repeat-summary');
  });
  on(body, 'change', '[data-repeat-month]', (_event, box) => {
    toggleIn(repeat().months, Number(box.dataset.repeatMonth), box.checked);
    editor.refresh('repeat-summary');
  });
  on(body, 'change', '[data-repeat-date]', (_event, input) => {
    repeat().dates[Number(input.dataset.repeatDate)].date = input.value;
  });
  on(body, 'change', '[data-repeat-time]', (_event, input) => {
    repeat().dates[Number(input.dataset.repeatTime)].time = input.value;
  });
  on(body, 'click', '[data-add-repeat-date]', () => {
    const last = repeat().dates.at(-1);
    const base = parseDay(last?.date ?? model.startDate);
    repeat().dates.push({ date: base ? isoDay(new Date(base.getTime() + 86_400_000)) : model.startDate, time: last?.time ?? model.startTime ?? DEFAULT_REPEAT_TIME });
    editor.refresh('repeat');
  });
  on(body, 'click', '[data-remove-repeat-date]', (_event, button) => {
    repeat().dates.splice(Number(button.dataset.removeRepeatDate), 1);
    editor.refresh('repeat');
  });
}

function wireCategories(editor) {
  const { body, model } = editor;
  const add = () => {
    const input = body.querySelector('[data-category-input]');
    const name = input.value.trim();
    if (name && !model.categories.includes(name)) model.categories.push(name);
    editor.refresh('categories');
    body.querySelector('[data-category-input]')?.focus();
  };
  on(body, 'click', '[data-add-category]', add);
  on(body, 'keydown', '[data-category-input]', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    add();
  });
  on(body, 'click', '[data-remove-category]', (_event, button) => {
    model.categories = model.categories.filter((name) => name !== button.dataset.removeCategory);
    editor.refresh('categories');
  });
}

function wireLinks(editor) {
  const { body, model, state } = editor;
  on(body, 'input', '[data-link]', (_event, input) => {
    model.attachUrls[Number(input.dataset.link)].value = input.value;
  });
  on(body, 'click', '[data-add-link]', () => {
    model.attachUrls.push({ value: '' });
    editor.refresh('links');
    body.querySelector(`[data-link="${model.attachUrls.length - 1}"]`)?.focus();
  });
  on(body, 'click', '[data-remove-link]', (_event, button) => {
    model.attachUrls.splice(Number(button.dataset.removeLink), 1);
    editor.refresh('links');
  });
  on(body, 'click', '[data-add-jitsi]', () => {
    const base = state.defaults.SOGoCalendarJitsiBaseUrl || 'https://meet.jit.si';
    const prefix = state.defaults.SOGoCalendarJitsiRoomPrefix || 'SOGo_meeting/';
    const url = `${base.replace(/\/$/, '')}/${prefix}${crypto.randomUUID()}`;
    model.attachUrls.push({ value: url });
    model.location = url;
    editor.refresh('links');
    editor.refresh('basics');
  });
}
