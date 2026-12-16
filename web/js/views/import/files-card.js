/**
 * The contacts and calendar cards of Settings > Import. Both work the same way: choose files (or a zip of them), see what
 * each holds, pick the address book or calendar they go to (or a new one, made just before the first upload), then upload
 * them one request at a time through the existing SOGo requests. Per-file results stay on the page.
 */
import { $, html, on, render } from '../../core/dom.js';
import { getSession } from '../../core/session.js';
import { errorMessage, toast } from '../../core/ui.js';
import { iconize } from '../../core/icons.js';
import { createCalendar, fetchCalendars, importCalendar } from '../calendar/api.js';
import { groupCalendars } from '../calendar/calendars.js';
import { createBook, fetchBooks, importCards } from '../contacts/requests.js';
import { parseImportResult } from '../contacts/files.js';
import { formatBytes, formatNumber } from './job-model.js';
import { KINDS, readCandidates, resultText, uploadFailure, uploadFile } from './files-model.js';

const NEW_TARGET = '__new__';
const UNREADABLE = 'SOGo answered in a way this page could not read.';

/** What differs between the two cards: words, element ids and the three SOGo requests. */
const CARDS = {
  contacts: {
    title: 'Contacts',
    icon: 'users',
    intro: 'Upload vCard (.vcf) or LDIF files, or a .zip of them, into one of your address books.',
    dropTypes: '.vcf, .vcard, .ldif or .zip',
    files: 'importContactsFiles',
    target: 'importContactsTarget',
    name: 'importContactsNewName',
    targetLabel: 'Add them to',
    newLabel: 'New address book',
    newNameLabel: 'Address book name',
    defaultName: 'Imported contacts',
    action: 'Import contacts',
    nounPlural: 'contacts',
    notes: ['Nothing in your address books is changed or deleted; the contacts in the files are added.'],
    google: 'From Google: open Google Contacts, choose Export, pick vCard and upload the .vcf file you get.',
    list: async (login) => (await fetchBooks(login)).filter((book) => book.isOwned && book.isEditable).map((book) => ({ id: book.id, name: book.name })),
    create: (name) => createBook(name),
    send: async (id, file) => {
      const count = parseImportResult(await importCards(id, file));
      if (count === null) throw new Error(UNREADABLE);
      return count;
    },
  },
  calendar: {
    title: 'Calendar',
    icon: 'calendar',
    intro: 'Upload iCalendar (.ics) files, or a .zip of them, into one of your calendars. Events and tasks are imported.',
    dropTypes: '.ics, .ical or .zip',
    files: 'importCalendarFiles',
    target: 'importCalendarTarget',
    name: 'importCalendarNewName',
    targetLabel: 'Add them to',
    newLabel: 'New calendar',
    newNameLabel: 'Calendar name',
    defaultName: 'Imported calendar',
    action: 'Import calendar',
    nounPlural: 'events and tasks',
    notes: [
      'SOGo removes the attendees and the organizer from imported events and gives every event a new id. Importing the same file twice therefore adds every event twice. Importing into a new calendar lets you delete it if something looks wrong.',
    ],
    google: 'From Google: open Google Calendar, then Settings, Import & export, Export. You get a .zip with one .ics file for each calendar; upload the .zip here.',
    list: async (login) => groupCalendars(await fetchCalendars(), login).own.map((calendar) => ({ id: calendar.id, name: calendar.name })),
    create: async (name) => String((await createCalendar(name))?.id ?? ''),
    send: async (id, file) => {
      const answer = await importCalendar(id, file);
      if (!Number.isInteger(answer?.imported)) throw new Error(UNREADABLE);
      return answer.imported;
    },
  },
};

function fileRow(entry) {
  const state = entry.problem === null ? entry.state : 'error';
  const meta = [formatBytes(entry.size), entry.preview].filter(Boolean).join(' \u00b7 ');
  return html`<li class="import-file" data-import-file data-state="${state}" data-id="${entry.id}">
    <span class="import-file-main"><b>${entry.name}</b><small>${meta}</small></span>
    <span class="import-file-result">${entry.problem ?? (entry.result || 'Ready to import')}</span>
  </li>`;
}

/**
 * @param {HTMLElement} root
 * @param {'contacts' | 'calendar'} kind
 * @returns {() => void}
 */
export function mountFilesCard(root, kind) {
  const card = CARDS[kind];
  const state = { targets: [], loadError: '', selected: NEW_TARGET, newName: card.defaultName, entries: [], reading: false, busy: false, message: '' };
  let disposed = false;

  render(root, html`
    <div class="import-card-head"><span class="import-card-icon"><span data-icon="${card.icon}"></span></span><div><h3>${card.title}</h3><p>${card.intro}</p></div></div>
    <div class="import-drop">
      <span data-icon="upload" aria-hidden="true"></span>
      <b>Choose files or drop them here</b>
      <small>${card.dropTypes}</small>
      <input type="file" id="${card.files}" multiple accept="${KINDS[kind].accept}" aria-label="Files to import into ${card.title}">
    </div>
    <ul class="import-files" data-region="files" aria-live="polite"></ul>
    <div data-region="target"></div>
    <div data-region="action"></div>
    <div class="import-notes">
      ${card.notes.map((note) => html`<p class="import-note">${note}</p>`)}
      <p class="import-note">${card.google} Gmail calendars and contacts cannot be pulled in with a password, because Google only allows OAuth 2.0 for CalDAV and CardDAV. Uploading the exported files is the supported way.</p>
    </div>`);
  const region = (name) => $(`[data-region="${name}"]`, root);
  const uploadable = () => state.entries.filter((entry) => entry.problem === null && entry.state !== 'ok');

  const paintFiles = () => {
    render(region('files'), html`${state.entries.map(fileRow)}`);
  };
  const paintTarget = () => {
    const creating = state.selected === NEW_TARGET;
    render(region('target'), html`
      <div class="import-target">
        <div class="field"><label class="field-label" for="${card.target}">${card.targetLabel}</label>
          <select class="text-field" id="${card.target}" ${state.busy ? 'disabled' : ''}>
            ${state.targets.map((target) => html`<option value="${target.id}" ${state.selected === target.id ? 'selected' : ''}>${target.name}</option>`)}
            <option value="${NEW_TARGET}" ${creating ? 'selected' : ''}>${card.newLabel}</option>
          </select></div>
        <div class="field" ${creating ? '' : 'hidden'}><label class="field-label" for="${card.name}">${card.newNameLabel}</label>
          <input class="text-field" id="${card.name}" type="text" maxlength="100" autocomplete="off" value="${state.newName}" ${state.busy ? 'disabled' : ''}></div>
      </div>
      ${state.loadError === '' ? '' : html`<p class="import-result is-error" role="alert">${state.loadError}</p>`}`);
  };
  const paintAction = () => {
    const ready = uploadable().length;
    render(region('action'), html`
      <p class="import-result ${state.message === '' ? '' : 'is-error'}" role="alert">${state.message}</p>
      <div class="list-actions start"><button type="button" class="btn primary" data-import-upload="${kind}" ${state.busy || state.reading || ready === 0 ? 'disabled' : ''} ${state.busy ? 'aria-busy="true"' : ''}>${state.busy ? 'Importing...' : state.reading ? 'Reading files...' : card.action}</button></div>`);
  };
  const paintAll = () => {
    paintFiles();
    paintTarget();
    paintAction();
    iconize(root);
  };

  const loadTargets = async () => {
    try {
      state.targets = await card.list(getSession().username);
    } catch (error) {
      state.loadError = `Your ${kind === 'contacts' ? 'address books' : 'calendars'} could not be loaded: ${errorMessage(error)}`;
    }
    if (disposed) return;
    paintTarget();
  };

  const readFiles = async (files) => {
    state.reading = true;
    state.message = '';
    paintAction();
    try {
      state.entries = await readCandidates(kind, files, getSession().maxUploadBytes ?? Infinity);
    } catch (error) {
      state.entries = [];
      state.message = `The files could not be read: ${errorMessage(error)}`;
    }
    if (disposed) return;
    state.reading = false;
    paintFiles();
    paintAction();
  };

  /** Makes the new address book or calendar once, and selects it so a second upload goes to the same place. */
  const ensureTarget = async () => {
    if (state.selected !== NEW_TARGET) return state.selected;
    const name = state.newName.trim();
    if (name === '') throw new Error(`Enter a name for the new ${kind === 'contacts' ? 'address book' : 'calendar'}.`);
    const id = await card.create(name);
    if (id === '') throw new Error(UNREADABLE);
    state.targets.push({ id, name });
    state.selected = id;
    paintTarget();
    return id;
  };

  const upload = async () => {
    const queue = uploadable();
    if (queue.length === 0) return;
    state.busy = true;
    state.message = '';
    paintTarget();
    paintAction();
    let total = 0;
    let failed = 0;
    try {
      const id = await ensureTarget();
      for (const entry of queue) {
        entry.result = 'Uploading...';
        entry.state = 'pending';
        paintFiles();
        try {
          const count = await card.send(id, uploadFile(entry));
          entry.state = 'ok';
          entry.result = resultText(kind, count);
          total += count;
        } catch (error) {
          entry.state = 'error';
          entry.result = uploadFailure(error);
          failed += 1;
        }
        paintFiles();
      }
    } catch (error) {
      state.message = errorMessage(error);
    }
    if (disposed) return;
    state.busy = false;
    paintTarget();
    paintAction();
    if (state.message === '') {
      const summary = `${formatNumber(total)} ${card.nounPlural} imported${failed > 0 ? `; ${failed === 1 ? '1 file' : `${failed} files`} failed` : ''}`;
      toast(summary, total === 0 || failed > 0 ? 'error' : 'success');
    }
  };

  const offs = [
    on(root, 'change', `#${card.files}`, (_event, input) => {
      const files = [...input.files];
      input.value = '';
      if (files.length > 0) void readFiles(files);
    }),
    on(root, 'change', `#${card.target}`, (_event, select) => {
      state.selected = select.value;
      paintTarget();
      $(`#${card.target}`, root).focus();
    }),
    on(root, 'input', `#${card.name}`, (_event, input) => {
      state.newName = input.value;
    }),
    on(root, 'click', '[data-import-upload]', () => {
      void upload();
    }),
  ];

  paintAll();
  void loadTargets();
  return () => {
    disposed = true;
    for (const off of offs) off();
  };
}
