/** Attendees of an event: search, roles, answers and the availability grid. */
import { sogo } from '../../core/api.js';
import { debounce, html, on, render } from '../../core/dom.js';
import { avatarColor, initials } from '../../core/format.js';
import { iconize } from '../../core/icons.js';
import { errorMessage } from '../../core/ui.js';
import { fetchFreeBusy } from './api.js';
import { addDays, dayKey, isoDay, parseDay } from './dates.js';
import { ATTENDEE_ROLES, PARTSTAT_LABELS, isValidEmail, moveStart, newAttendee } from './event-model.js';
import { QUARTERS_PER_DAY, dayKeysBetween, findSlot, mergeBusy, parseFreeBusy, quarterOf, quarterTime } from './freebusy.js';

const MIN_SEARCH = 2;
const SEARCH_DELAY_MS = 200;
const DAYS_BEFORE = 3;
const DAYS_AFTER = 14;
const GRID_PADDING_HOURS = 1;
const MAX_SUGGESTIONS = 8;

/**
 * Searches the address books for people to invite. GET Contacts/allContactSearch?search=
 * (UI/Contacts/UIxContactFoldersView.m allContactSearchAction; js/Contacts/AddressBook.service.js $filterAll).
 * Contact lists are left out because expanding them needs a second request per list.
 * @returns {Promise<Array<{name: string, email: string, uid: string, container: string}>>}
 */
async function searchPeople(term) {
  const response = await sogo.get(['Contacts', 'allContactSearch'], { search: term, excludeLists: 1 });
  const people = [];
  for (const contact of response?.contacts ?? []) {
    const email = contact.emails?.[0]?.value;
    if (!email || contact.isgroup || contact.isGroup) continue;
    people.push({ name: contact.c_cn ?? '', email, uid: contact.c_uid ?? '', container: contact.containerName ?? '' });
  }
  return people.slice(0, MAX_SUGGESTIONS);
}

/** Splits typed text such as "a@x.org, Bob <b@y.org>" into attendees. */
function parseTypedAddresses(text) {
  const found = [];
  for (const piece of String(text).split(/[;,\n]+/)) {
    const angle = /<([^<>\s]+)>/.exec(piece);
    const email = angle ? angle[1] : piece.trim();
    const name = angle ? piece.slice(0, angle.index).replaceAll('"', '').trim() : '';
    if (isValidEmail(email)) found.push(newAttendee({ name, email }));
  }
  return found;
}

function attendeeRow(attendee, index) {
  return html`<li class="attendee-row">
    <span class="avatar ${avatarColor(attendee.email)}">${initials(attendee.name || attendee.email)}</span>
    <span class="attendee-name"><b>${attendee.name || attendee.email}</b>${attendee.name ? html`<small>${attendee.email}</small>` : ''}</span>
    <select class="text-field compact" aria-label="Role of ${attendee.name || attendee.email}" data-attendee-role="${index}">${ATTENDEE_ROLES.map(
      (role) => html`<option value="${role.value}" ${role.value === attendee.role ? 'selected' : ''}>${role.label}</option>`,
    )}</select>
    <span class="partstat ${attendee.partstat}" title="${PARTSTAT_LABELS[attendee.partstat] ?? ''}">${PARTSTAT_LABELS[attendee.partstat] ?? ''}</span>
    <button type="button" class="icon-button" data-remove-attendee="${index}" aria-label="Remove ${attendee.name || attendee.email}"><span data-icon="x"></span></button>
  </li>`;
}

/** @param {{model: object}} editor */
export function attendeesMarkup(editor) {
  const { model } = editor;
  return html`<div class="editor-section" data-section="attendees">
    <label class="field-label" for="edAttendee">Invite people</label>
    <div class="attendee-search">
      <input id="edAttendee" class="text-field" type="text" placeholder="Search your contacts or type an email address" autocomplete="off" data-attendee-input aria-autocomplete="list">
      <div class="suggestions" data-attendee-suggestions aria-live="polite"></div>
    </div>
    ${
      model.attendees.length > 0
        ? html`<ul class="attendee-list">${model.attendees.map(attendeeRow)}</ul>
            ${model.organizer ? html`<p class="field-hint">Organizer: ${model.organizer.name || model.organizer.email}</p>` : ''}
            <button type="button" class="btn small" data-toggle-availability aria-expanded="${editor.availabilityOpen ? 'true' : 'false'}"><span data-icon="clock"></span> Check availability</button>
            <div data-availability ${editor.availabilityOpen ? '' : 'hidden'}></div>`
        : ''
    }
    <span class="field-error" data-error="attendees" role="alert" hidden></span>
  </div>`;
}

/* ----- availability ------------------------------------------------------------------- */

function gridHours(editor) {
  const { model, state } = editor;
  const start = Math.floor(Math.min(state.dayStart, quarterOf(model.startTime || '09:00') * 15) / 60) - GRID_PADDING_HOURS;
  const end = Math.ceil(Math.max(state.dayEnd, quarterOf(model.endTime || '10:00') * 15) / 60) + GRID_PADDING_HOURS;
  return { first: Math.max(start, 0), last: Math.min(end, 24) };
}

function eventQuarters(model) {
  const range = [model.startTime || '00:00', model.endTime || '00:00'];
  return { start: quarterOf(range[0]), end: Math.max(quarterOf(range[1]), quarterOf(range[0]) + 1) };
}

function rowMarkup(label, flags, hours, selection, note) {
  return html`<div class="fb-row"><span class="fb-label">${label}</span>${
    flags
      ? html`<span class="fb-cells">${Array.from({ length: (hours.last - hours.first) * 4 }, (_, offset) => {
          const quarter = hours.first * 4 + offset;
          const inEvent = quarter >= selection.start && quarter < selection.end;
          return html`<i class="${flags[quarter] ? 'busy' : ''} ${inEvent ? 'sel' : ''} ${quarter % 4 === 0 ? 'hour' : ''}"></i>`;
        })}</span>`
      : html`<span class="fb-note">${note}</span>`
  }</div>`;
}

function participants(editor) {
  const { model, state } = editor;
  const calendar = state.byId.get(model.calendar);
  const rows = [{ key: 'organizer', label: 'You', uid: calendar?.owner ?? state.login }];
  for (const attendee of model.attendees) rows.push({ key: attendee.email, label: attendee.name || attendee.email, uid: attendee.uid });
  return rows;
}

/** Loads free/busy for everyone with a user id around the event's day. */
async function loadAvailability(editor) {
  const day = parseDay(editor.model.startDate);
  if (!day) return;
  const first = addDays(day, -DAYS_BEFORE);
  const last = addDays(day, DAYS_AFTER);
  const days = dayKeysBetween(first, last);
  await Promise.all(
    participants(editor).map(async (row) => {
      if (!row.uid) return;
      const cached = editor.freebusy.get(row.uid);
      if (cached && cached.covers >= dayKey(last) && cached.from <= dayKey(first)) return;
      try {
        const data = await fetchFreeBusy(row.uid, first, last);
        editor.freebusy.set(row.uid, { flags: parseFreeBusy(data, days), from: dayKey(first), covers: dayKey(last), error: '' });
      } catch (error) {
        editor.freebusy.set(row.uid, { flags: null, from: dayKey(first), covers: dayKey(last), error: errorMessage(error) });
      }
    }),
  );
}

function availabilityMarkup(editor) {
  const { model } = editor;
  const key = dayKey(parseDay(model.startDate) ?? editor.state.today);
  const hours = gridHours(editor);
  const selection = eventQuarters(model);
  const rows = participants(editor).map((row) => {
    if (!row.uid) return rowMarkup(row.label, null, hours, selection, 'No availability information for this person.');
    const entry = editor.freebusy.get(row.uid);
    if (!entry) return rowMarkup(row.label, null, hours, selection, 'Loading...');
    if (!entry.flags) return rowMarkup(row.label, null, hours, selection, 'Availability could not be loaded.');
    return rowMarkup(row.label, entry.flags.get(key), hours, selection, '');
  });
  const labels = Array.from({ length: hours.last - hours.first }, (_, offset) => html`<span>${editor.state.format.shortTime((hours.first + offset) * 60)}</span>`);
  return html`<div class="freebusy" role="group" aria-label="Availability on ${editor.state.format.longDate(parseDay(model.startDate) ?? editor.state.today)}">
    <div class="fb-row fb-head"><span class="fb-label"></span><span class="fb-hours" style="--hours:${hours.last - hours.first}">${labels}</span></div>
    ${rows}
    <div class="fb-legend"><span><i class="busy"></i> Busy</span><span><i class="sel"></i> This event</span></div>
    <div class="fb-actions">
      <button type="button" class="btn small" data-slot="-1">Earlier free time</button>
      <button type="button" class="btn small" data-slot="1">Later free time</button>
    </div>
  </div>`;
}

async function paintAvailability(editor) {
  const panel = editor.body.querySelector('[data-availability]');
  if (!panel || panel.hidden) return;
  render(panel, availabilityMarkup(editor));
  await loadAvailability(editor);
  if (!panel.isConnected || panel.hidden) return;
  render(panel, availabilityMarkup(editor));
}

/** Moves the event to the next or previous time nobody is busy. */
function jumpToSlot(editor, direction) {
  const { model, state } = editor;
  const day = parseDay(model.startDate);
  if (!day) return false;
  const days = dayKeysBetween(addDays(day, -DAYS_BEFORE), addDays(day, DAYS_AFTER));
  const maps = participants(editor)
    .map((row) => editor.freebusy.get(row.uid)?.flags)
    .filter(Boolean);
  if (maps.length === 0) return false;
  const busy = mergeBusy(maps, days);
  const range = eventQuarters(model);
  const slot = findSlot({
    busy,
    day,
    startQuarter: range.start,
    durationQuarters: Math.max(range.end - range.start, 1),
    direction,
    windowStart: Math.floor(state.dayStart / 15),
    windowEnd: Math.min(Math.ceil(state.dayEnd / 15), QUARTERS_PER_DAY),
    weekdays: new Set(state.weekdays),
  });
  if (!slot) return false;
  Object.assign(model, moveStart(model, isoDay(slot.day), quarterTime(slot.quarter)));
  return true;
}

/**
 * Wires the attendee controls. `editor` supplies body, model, refresh(section) and syncDates().
 * @param {object} editor
 */
export function wireAttendees(editor) {
  const { body, model } = editor;
  let found = [];

  const addAll = (attendees) => {
    let added = false;
    for (const attendee of attendees) {
      if (model.attendees.some((item) => item.email.toLowerCase() === attendee.email.toLowerCase())) continue;
      model.attendees.push(attendee);
      added = true;
    }
    if (added) editor.refresh('attendees');
    return added;
  };

  const search = debounce(async () => {
    const input = body.querySelector('[data-attendee-input]');
    const box = body.querySelector('[data-attendee-suggestions]');
    if (!input || !box) return;
    const term = input.value.trim();
    if (term.length < MIN_SEARCH) {
      render(box, '');
      return;
    }
    try {
      found = (await searchPeople(term)).filter((person) => !model.attendees.some((item) => item.email.toLowerCase() === person.email.toLowerCase()));
    } catch {
      found = [];
    }
    render(
      box,
      found.length === 0
        ? ''
        : html`<ul class="suggest-list" role="listbox" aria-label="People">${found.map((person, index) => html`<li><button type="button" role="option" data-pick-person="${index}"><b>${person.name || person.email}</b><small>${person.email}${person.container ? ` · ${person.container}` : ''}</small></button></li>`)}</ul>`,
    );
  }, SEARCH_DELAY_MS);

  on(body, 'input', '[data-attendee-input]', () => {
    search();
  });
  on(body, 'keydown', '[data-attendee-input]', (event, input) => {
    if (event.key !== 'Enter' && event.key !== ',') return;
    const typed = parseTypedAddresses(input.value);
    if (typed.length === 0) {
      if (event.key === 'Enter') event.preventDefault();
      return;
    }
    event.preventDefault();
    addAll(typed);
  });
  on(body, 'click', '[data-pick-person]', (_event, button) => {
    const person = found[Number(button.dataset.pickPerson)];
    if (person) addAll([newAttendee(person)]);
  });
  on(body, 'change', '[data-attendee-role]', (_event, select) => {
    const attendee = model.attendees[Number(select.dataset.attendeeRole)];
    if (!attendee) return;
    attendee.role = select.value;
    attendee.partstat = select.value === 'non-participant' ? '' : attendee.partstat || 'needs-action';
    editor.refresh('attendees');
  });
  on(body, 'click', '[data-remove-attendee]', (_event, button) => {
    model.attendees.splice(Number(button.dataset.removeAttendee), 1);
    if (model.attendees.length === 0) editor.availabilityOpen = false;
    editor.refresh('attendees');
    editor.refresh('reminder');
  });
  on(body, 'click', '[data-toggle-availability]', () => {
    editor.availabilityOpen = !editor.availabilityOpen;
    const panel = body.querySelector('[data-availability]');
    if (panel) panel.hidden = !editor.availabilityOpen;
    body.querySelector('[data-toggle-availability]')?.setAttribute('aria-expanded', String(editor.availabilityOpen));
    void paintAvailability(editor);
  });
  on(body, 'click', '[data-slot]', (_event, button) => {
    if (jumpToSlot(editor, Number(button.dataset.slot))) {
      editor.syncDates();
      void paintAvailability(editor);
    } else {
      editor.notify('No free time found nearby.');
    }
  });
  editor.onDatesChanged = () => {
    void paintAvailability(editor);
  };
  editor.afterRefresh = (section) => {
    if (section === 'attendees') {
      iconize(body);
      void paintAvailability(editor);
    }
  };
}
