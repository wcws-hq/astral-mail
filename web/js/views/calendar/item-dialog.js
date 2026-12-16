/** The read-only details of an event or task, with reply, edit, delete, copy, move and source actions. */
import { html, on } from '../../core/dom.js';
import { avatarColor, initials } from '../../core/format.js';
import { iconize } from '../../core/icons.js';
import { errorMessage, openModal, toast, withPending } from '../../core/ui.js';
import { copyOrMove, fetchItem, fetchRaw, rsvp } from './api.js';
import { writableCalendars } from './calendars.js';
import { parseDay, wallFromParts } from './dates.js';
import { openEditor } from './editor-dialog.js';
import {
  CLASSIFICATION_OPTIONS,
  PARTSTAT_LABELS,
  TASK_STATUS_OPTIONS,
  buildRsvpPayload,
  describeAlarm,
  modelFromView,
} from './event-model.js';
import { chooseScope, deleteWithConfirmation } from './item-actions.js';
import { describeRepeat } from './recurrence.js';
import { priorityLabel } from './tasks.js';

const CLASSIFICATION_LABELS = Object.fromEntries(CLASSIFICATION_OPTIONS.map((item) => [item.value, item.label]));
const STATUS_LABELS = {
  confirmed: 'Confirmed',
  tentative: 'Tentative',
  cancelled: 'Cancelled',
  ...Object.fromEntries(TASK_STATUS_OPTIONS.map((item) => [item.value, item.label])),
};

function whenText(state, model, view) {
  const start = parseDay(model.startDate);
  const end = parseDay(model.endDate);
  const format = state.format;
  if (model.kind === 'task') {
    const parts = [];
    if (model.startDate) parts.push(`Starts ${view.localizedStartDate ?? format.longDate(start)}${view.localizedStartTime ? ` ${view.localizedStartTime}` : ''}`);
    if (model.dueDate) parts.push(`Due ${view.localizedDueDate ?? format.longDate(parseDay(model.dueDate))}${view.localizedDueTime ? ` ${view.localizedDueTime}` : ''}`);
    return parts.join(' · ') || 'No dates';
  }
  if (!start || !end) return '';
  if (model.isAllDay) {
    return model.startDate === model.endDate ? `${format.longDate(start)}, all day` : `${format.longDate(start)} to ${format.longDate(end)}, all day`;
  }
  const startText = `${format.time(wallFromParts(start, model.startTime))}`;
  const endText = format.time(wallFromParts(end, model.endTime));
  return model.startDate === model.endDate
    ? `${format.longDate(start)}, ${startText} to ${endText}`
    : `${format.longDate(start)} ${startText} to ${format.longDate(end)} ${endText}`;
}

function line(icon, content) {
  return html`<div class="item-line"><span data-icon="${icon}"></span><div>${content}</div></div>`;
}

function linkMarkup(value) {
  return /^https?:\/\//i.test(value) ? html`<a href="${value}" target="_blank" rel="noopener noreferrer">${value}</a>` : html`<span>${value}</span>`;
}

function rsvpMarkup(model) {
  return html`<div class="rsvp-box" data-rsvp>
    <b>You are invited</b>
    <p class="field-hint">Your answer: ${PARTSTAT_LABELS[model.reply] ?? ''}</p>
    <div class="rsvp-buttons">
      <button type="button" class="btn small" data-reply="accepted"><span data-icon="check"></span> Accept</button>
      <button type="button" class="btn small" data-reply="tentative">Maybe</button>
      <button type="button" class="btn small" data-reply="declined"><span data-icon="x"></span> Decline</button>
      <button type="button" class="btn small" data-reply-delegate-toggle>Delegate</button>
    </div>
    <div class="inline-add" data-delegate hidden>
      <input class="text-field" type="email" placeholder="Email address to delegate to" aria-label="Delegate to" data-delegate-email>
      <button type="button" class="btn small" data-reply="delegated">Send</button>
    </div>
    ${model.occurrenceId ? html`<label class="inline-check"><input type="checkbox" data-reply-all> Reply for every occurrence in the series</label>` : ''}
  </div>`;
}

function bodyMarkup(state, model, view) {
  const calendar = state.byId.get(model.pid);
  const done = model.status === 'completed';
  return html`<div class="item-view" style="--cal:${calendar?.color ?? 'var(--accent)'}">
    ${model.userHasRSVP ? rsvpMarkup(model) : ''}
    ${line('clock', whenText(state, model, view))}
    ${model.repeat.frequency !== 'never' ? line('repeat', describeRepeat(model.repeat)) : ''}
    ${model.location ? line('map-pin', /^https?:\/\//i.test(model.location) ? linkMarkup(model.location) : model.location) : ''}
    ${model.alarm.enabled ? line('bell', describeAlarm(model.alarm)) : ''}
    ${line('calendar', html`${model.calendarName || calendar?.name || ''}${model.classification !== 'public' ? html` <span class="mail-tag">${CLASSIFICATION_LABELS[model.classification]}</span>` : ''}${model.isTransparent ? html` <span class="mail-tag green">Shown as free</span>` : ''}`)}
    ${
      model.kind === 'task'
        ? line('check-square', html`${STATUS_LABELS[model.status] ?? ''}${model.priority ? `, ${priorityLabel(model.priority).toLowerCase()} priority` : ''}${model.percentComplete ? `, ${model.percentComplete}% complete` : ''}${done && model.completedDate ? `, completed ${model.completedDate}` : ''}`)
        : model.status !== 'not-specified' ? line('flag', STATUS_LABELS[model.status] ?? '') : ''
    }
    ${model.categories.length ? line('tag', html`<span class="pill-row">${model.categories.map((name) => html`<span class="contact-pill">${name}</span>`)}</span>`) : ''}
    ${
      model.attendees.length
        ? line('users', html`<ul class="attendee-list view">${model.attendees.map(
            (attendee) => html`<li class="attendee-row"><span class="avatar ${avatarColor(attendee.email)}">${initials(attendee.name || attendee.email)}</span>
              <span class="attendee-name"><b>${attendee.name || attendee.email}</b>${attendee.name ? html`<small>${attendee.email}</small>` : ''}</span>
              <span class="partstat ${attendee.partstat}">${PARTSTAT_LABELS[attendee.partstat] ?? ''}</span></li>`,
          )}</ul>${model.organizer ? html`<p class="field-hint">Organizer: ${model.organizer.name || model.organizer.email}</p>` : ''}`)
        : ''
    }
    ${model.attachUrls.length ? line('link', html`<ul class="link-list">${model.attachUrls.map((item) => html`<li>${linkMarkup(item.value)}</li>`)}</ul>`) : ''}
    ${model.comment ? html`<p class="item-comment">${model.comment}</p>` : ''}
  </div>`;
}

async function showSource(app, model) {
  try {
    const text = await fetchRaw(model.pid, model.id);
    openModal({ title: 'Source', body: html`<pre class="source-view">${text}</pre>`, actions: [{ label: 'Close' }], size: 'wide' });
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

/**
 * Starts editing an item. A repeating item that was opened as one occurrence asks which one to edit.
 * @param {{state: object, reload: () => Promise<void>}} app
 * @param {object} model model of the opened item (occurrence or whole)
 */
async function startEditing(app, model) {
  let target = model;
  if (model.occurrenceId) {
    const scope = await chooseScope({ title: 'Edit a repeating item', message: `"${model.summary}" repeats. What do you want to edit?` });
    if (!scope) return;
    if (scope === 'all') {
      try {
        target = modelFromView(await fetchItem(model.pid, model.id), app.state.defaults);
      } catch (error) {
        toast(errorMessage(error), 'error');
        return;
      }
    }
  }
  await openEditor(app, target);
}

/**
 * Opens the details dialog of an event or task.
 * @param {{state: object, reload: () => Promise<void>, ctx: object}} app
 * @param {{pid: string, id: string, occurrenceId?: string|null}} ref
 */
export async function openItemDialog(app, ref) {
  let view;
  try {
    view = await fetchItem(ref.pid, ref.id, ref.occurrenceId ?? undefined);
  } catch (error) {
    toast(errorMessage(error), 'error');
    return;
  }
  const { state } = app;
  const model = modelFromView(view, state.defaults);
  const body = document.createElement('div');
  body.className = 'item-dialog';
  const others = writableCalendars(state.calendars).filter((calendar) => calendar.id !== model.pid);
  const toolbar = html`<div class="item-actions">
    ${model.attendees.length ? html`<button type="button" class="btn small" data-item-mail><span data-icon="mail"></span> Email attendees</button>` : ''}
    <button type="button" class="btn small" data-item-source><span data-icon="file-text"></span> Source</button>
    ${model.kind === 'event' && others.length > 0 ? html`<span class="copy-move"><label class="sr-only" for="itemTarget">Calendar</label><select id="itemTarget" class="text-field compact" data-item-target>${others.map((calendar) => html`<option value="${calendar.id}">${calendar.name}</option>`)}</select>
      <button type="button" class="btn small" data-item-copy>Copy</button><button type="button" class="btn small" data-item-move ${model.isErasable ? '' : 'disabled'}>Move</button></span>` : ''}
    ${model.isErasable ? html`<button type="button" class="btn small danger" data-item-delete><span data-icon="trash"></span> Delete</button>` : ''}
  </div>`;
  body.innerHTML = String(html`${bodyMarkup(state, model, view)}${toolbar}`);
  iconize(body);

  const dialog = openModal({
    title: model.summary || '(no title)',
    body,
    size: 'wide',
    actions: model.isEditable
      ? [{ label: 'Close' }, { label: 'Edit', kind: 'primary', closes: false, onClick: async () => {
          dialog.close();
          await startEditing(app, model);
        } }]
      : [{ label: 'Close' }],
  });

  on(body, 'click', '[data-item-delete]', async () => {
    if (await deleteWithConfirmation(app, { kind: model.kind, pid: model.pid, id: model.id, occurrenceId: model.occurrenceId, title: model.summary, recurring: model.repeat.frequency !== 'never' })) dialog.close();
  });
  on(body, 'click', '[data-item-source]', () => {
    void showSource(app, model);
  });
  on(body, 'click', '[data-item-mail]', () => {
    const addresses = model.attendees.map((attendee) => attendee.email).join(',');
    dialog.close();
    app.ctx.navigate(`#/compose?to=${encodeURIComponent(addresses)}&subject=${encodeURIComponent(model.summary)}`);
  });
  for (const action of ['copy', 'move']) {
    on(body, 'click', `[data-item-${action}]`, async (_event, button) => {
      const destination = body.querySelector('[data-item-target]').value;
      await withPending(button, async () => {
        try {
          await copyOrMove(action, model.pid, model.id, destination);
          toast(action === 'copy' ? 'Event copied' : 'Event moved');
          await app.reload();
          if (action === 'move') dialog.close();
        } catch (error) {
          toast(errorMessage(error), 'error');
        }
      });
    });
  }
  on(body, 'click', '[data-reply-delegate-toggle]', () => {
    const box = body.querySelector('[data-delegate]');
    box.hidden = !box.hidden;
    if (!box.hidden) body.querySelector('[data-delegate-email]').focus();
  });
  on(body, 'click', '[data-reply]', async (_event, button) => {
    const reply = button.dataset.reply;
    const delegate = body.querySelector('[data-delegate-email]')?.value ?? '';
    if (reply === 'delegated' && delegate.trim() === '') {
      toast('Enter the address to delegate to.', 'error');
      return;
    }
    const all = body.querySelector('[data-reply-all]')?.checked;
    await withPending(button, async () => {
      try {
        await rsvp(model.pid, model.id, all ? undefined : model.occurrenceId || undefined, buildRsvpPayload(model, reply, delegate));
        toast('Reply sent');
        await app.reload();
        dialog.close();
      } catch (error) {
        toast(errorMessage(error), 'error');
      }
    });
  });
}
