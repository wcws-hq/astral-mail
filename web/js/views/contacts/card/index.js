/**
 * The contact card: a drawer with what the mailbox and calendar share with one person. The header and each section
 * load on their own, so a slow or failing source never holds back the others, and each has its own loading, empty
 * and error state. Opened through core/contact-card.js.
 */
import { getAstralSetting, setAstralSetting } from '../../../core/astral-settings.js';
import { $, $$, on, render } from '../../../core/dom.js';
import { iconize } from '../../../core/icons.js';
import { getPreferences } from '../../../core/prefs.js';
import { makeCalendarFormat } from '../../calendar/calendar-format.js';
import { openSavedSearch } from '../../mail/saved-search-ui.js';
import { openCardEditor } from '../card-editor.js';
import { parseCategories } from '../cards.js';
import { watchAvatarErrors } from '../markup.js';
import { pickWritableBook, seedCard } from './contact-model.js';
import { openDrawer } from './drawer.js';
import { PREVIEW_CONVERSATIONS, attachmentKey } from './mail-model.js';
import { filesMarkup, headerMarkup, mailMarkup, meetingsMarkup, notesMarkup } from './markup.js';
import { NOTES_PATH, planNoteWrite, readNote } from './notes-model.js';
import { MAX_NAME_LOOKUPS, clearCardCache, folderOfType, loadAttachmentNames, loadContact, loadMail, loadMeetings } from './sources.js';

const NOTE_SAVE_DELAY_MS = 500;

/**
 * Opens the card for an address.
 * @param {{email: string, name: string, ctx: {session: {username: string}}}} options
 */
export function showContactCard({ email, name, ctx }) {
  const defaults = getPreferences().defaults;
  const format = makeCalendarFormat(defaults);
  const state = {
    email,
    name,
    contact: { status: 'loading' },
    mail: { status: 'loading' },
    meetings: { status: 'loading' },
    expanded: new Set(),
    names: { status: 'idle', map: new Map() },
    note: { text: readNote(getAstralSetting(NOTES_PATH, {}), email)?.text ?? '', saved: false, error: '' },
  };
  let alive = true;
  let pendingNote = null;
  let noteTimer = 0;
  const versions = { contact: 0, mail: 0, meetings: 0 };

  const drawer = openDrawer({
    onClose: () => {
      alive = false;
      window.clearTimeout(noteTimer);
      if (pendingNote !== null) writeNote(pendingNote);
    },
  });
  watchAvatarErrors(drawer.root);

  const draw = (region, markup) => {
    const host = drawer.region(region);
    render(host, markup);
    iconize(host);
  };
  const paint = {
    head: () => draw('head', headerMarkup(state)),
    mail: () => draw('mail', mailMarkup(state)),
    files: () => draw('files', filesMarkup(state)),
    meetings: () => draw('meetings', meetingsMarkup(state, format)),
    notes: () => draw('notes', notesMarkup(state.note)),
  };

  /** Runs one source: shows its loading state, then its answer, and ignores an answer that a newer request replaced. */
  async function run(key, read, apply, repaint) {
    versions[key] += 1;
    const version = versions[key];
    state[key] = { status: 'loading' };
    repaint();
    try {
      const data = await read();
      if (!alive || version !== versions[key]) return;
      state[key] = { status: 'ready', data: apply ? apply(data) : data };
    } catch (error) {
      if (!alive || version !== versions[key]) return;
      state[key] = { status: 'error', error };
    }
    repaint();
  }

  const loadHeader = (force) =>
    run('contact', () => loadContact(email, ctx.session.username, { force }), (data) => ({ ...data, canAdd: pickWritableBook(data.books) !== null }), paint.head);
  const loadMailSection = (force) => {
    state.names = { status: 'idle', map: new Map() };
    state.expanded = new Set();
    return run('mail', () => loadMail(email, { force }), null, () => {
      paint.mail();
      paint.files();
    });
  };
  const loadMeetingsSection = (force) => run('meetings', () => loadMeetings(email, { force }), null, paint.meetings);

  function writeNote(text) {
    pendingNote = null;
    const plan = planNoteWrite(getAstralSetting(NOTES_PATH, {}), email, text, Date.now());
    if (plan.ok) setAstralSetting([NOTES_PATH, plan.key], plan.value);
    state.note = { text, saved: plan.ok, error: plan.ok ? '' : plan.reason };
    const status = $('[data-note-state]', drawer.root);
    if (status) status.textContent = plan.ok ? 'Saved.' : plan.reason;
  }

  async function showNames() {
    if (state.mail.status !== 'ready') return;
    const wanted = state.mail.data.files.filter((file) => !file.unread && !state.names.map.has(attachmentKey(file.folder, file.uid))).slice(0, MAX_NAME_LOOKUPS);
    state.names = { ...state.names, status: 'loading' };
    paint.files();
    const found = await loadAttachmentNames(wanted.map((file) => ({ folder: file.folder, uid: file.uid })));
    if (!alive || state.mail.status !== 'ready') return;
    const failed = wanted.some((file) => !found.has(attachmentKey(file.folder, file.uid)));
    state.names = { status: failed ? 'error' : 'idle', map: new Map([...state.names.map, ...found]) };
    paint.files();
  }

  async function openSearch(type, scope) {
    const folder = folderOfType(type);
    drawer.close();
    await openSavedSearch({ query: email, scope, accountId: folder?.accountId ?? '0', path: folder?.path ?? (type === 'inbox' ? 'INBOX' : 'Sent') });
  }

  function addContact() {
    if (state.contact.status !== 'ready') return;
    const book = pickWritableBook(state.contact.data.books);
    if (!book) return;
    openCardEditor({
      book,
      card: seedCard(book.id, state.name, email),
      isNew: true,
      preferenceCategories: parseCategories(defaults.SOGoContactsCategories ?? []),
      onSaved: () => {
        clearCardCache();
        void loadHeader(true);
      },
    });
  }

  const actions = {
    close: () => drawer.close(),
    'retry-contact': () => void loadHeader(true),
    'retry-mail': () => void loadMailSection(true),
    'retry-meetings': () => void loadMeetingsSection(true),
    'show-names': () => void showNames(),
    'search-from': () => void openSearch('inbox', 'from'),
    'search-sent': () => void openSearch('sent', 'to_or_cc'),
    'add-contact': addContact,
  };
  on(drawer.root, 'click', '[data-act]', (_event, element) => {
    const act = element.dataset.act;
    if (act === 'expand') {
      const index = Number(element.dataset.index);
      state.expanded.add(index);
      paint.mail();
      $$('a.cc-row', $$('.cc-group', drawer.root)[index])[PREVIEW_CONVERSATIONS]?.focus();
      return;
    }
    actions[act]?.();
  });
  // A link to another page: the route change closes the card; the same page needs the card out of the way by hand.
  on(drawer.root, 'click', 'a[href^="#"]', () => {
    drawer.close({ restoreFocus: false });
  });
  on(drawer.root, 'input', '#ccNote', (_event, field) => {
    pendingNote = field.value;
    window.clearTimeout(noteTimer);
    noteTimer = window.setTimeout(() => {
      if (pendingNote !== null) writeNote(pendingNote);
    }, NOTE_SAVE_DELAY_MS);
  });
  on(drawer.root, 'focusout', '#ccNote', () => {
    window.clearTimeout(noteTimer);
    if (pendingNote !== null) writeNote(pendingNote);
  });

  paint.head();
  paint.mail();
  paint.files();
  paint.meetings();
  paint.notes();
  void loadHeader(false);
  void loadMailSection(false);
  void loadMeetingsSection(false);
}
