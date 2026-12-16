/**
 * Markup of the contact card: the header and one function per section. All of them are pure (state in, markup out);
 * index.js decides when to draw what. Every value comes from SOGo, so it is escaped by html``.
 */
import { html } from '../../../core/dom.js';
import { errorMessage } from '../../../core/ui.js';
import { avatarColor, initials } from '../../../core/format.js';
import { href } from '../../../core/router.js';
import { dayKey, dayOfWall } from '../../calendar/dates.js';
import { messageRouteSegments } from '../../mail/route.js';
import { avatarMarkup, composeHref } from '../markup.js';
import { EXPANDED_CONVERSATIONS, PREVIEW_CONVERSATIONS, attachmentKey, directionLabel } from './mail-model.js';
import { MAX_NOTE_LENGTH } from './notes-model.js';
import { WINDOW_DAYS } from './meeting-model.js';
import { shownName, telHref } from './contact-model.js';

const mailHref = (folder, uid) => href('mail', ...messageRouteSegments(folder.accountId, folder.path, uid));
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

const spinner = (label) => html`<div class="cc-state" role="status"><span class="spinner" aria-hidden="true"></span><span>${label}</span></div>`;
const failure = (error, act, label = 'Try again') =>
  html`<div class="cc-state error" role="alert"><span data-icon="alert-triangle"></span><span>${errorMessage(error, 'This could not be loaded.')}</span><button type="button" class="btn small" data-act="${act}">${label}</button></div>`;

/**
 * The header: avatar, name, addresses, what the address book knows, and the actions.
 * @param {{email: string, name: string, contact: {status: 'loading'|'ready'|'error', data?: object, error?: Error}}} state
 */
export function headerMarkup(state) {
  const { email, contact } = state;
  const found = contact.status === 'ready' ? contact.data.contact : null;
  const name = found ? found.name : shownName(state.name, email);
  const avatar = found
    ? avatarMarkup({ name, hasPhoto: found.hasPhoto, bookId: found.bookId, id: found.cardId }, 'xlarge')
    : html`<span class="avatar contact-avatar xlarge ${avatarColor(email)}" aria-hidden="true">${initials(name)}</span>`;
  const others = found ? found.emails.filter((address) => address.toLowerCase() !== email) : [];
  return html`<div class="cc-person">
      ${avatar}
      <div class="cc-title">
        <h2 id="ccTitle">${name}</h2>
        ${found?.work ? html`<p class="cc-work">${found.work}</p>` : ''}
        ${name.toLowerCase() === email ? '' : html`<p class="cc-address">${email}</p>`}
        ${others.map((address) => html`<p class="cc-address"><a href="${composeHref([address])}">${address}</a></p>`)}
        ${found ? found.phones.map((phone) => (telHref(phone) ? html`<p class="cc-address"><a href="${telHref(phone)}">${phone}</a></p>` : html`<p class="cc-address">${phone}</p>`)) : ''}
      </div>
    </div>
    <div class="cc-actions">
      <a class="btn small primary" href="${composeHref([email])}"><span data-icon="pen-line"></span> Compose to</a>
      ${contactAction(contact, found)}
    </div>
    ${contactStatus(contact, found)}`;
}

function contactAction(contact, found) {
  if (found) return html`<a class="btn small" href="${href('contacts', found.bookId, found.cardId)}"><span data-icon="${found.canEdit ? 'edit' : 'user'}"></span> ${found.canEdit ? 'Open and edit' : 'Open contact'}</a>`;
  if (contact.status === 'ready' && contact.data.canAdd) return html`<button type="button" class="btn small" data-act="add-contact"><span data-icon="plus"></span> Add to contacts</button>`;
  return '';
}

function contactStatus(contact, found) {
  if (contact.status === 'loading') return html`<p class="cc-note" role="status">Checking your address books...</p>`;
  if (contact.status === 'error') return html`<div class="cc-note" role="alert">Your address books could not be read. <button type="button" class="link-button" data-act="retry-contact">Try again</button></div>`;
  if (found) return html`<p class="cc-note">In your address book "${found.bookName}".</p>`;
  const { partial, canAdd } = contact.data;
  return html`<p class="cc-note">${partial ? 'Not found, but one address book could not be read.' : 'Not in your address books.'}${canAdd ? '' : ' You have no address book you can add to.'}</p>`;
}

function conversationRow(folder, row) {
  return html`<li><a class="cc-row${row.unread ? ' is-unread' : ''}" href="${mailHref(folder, row.uid)}">
      <span class="cc-row-main"><span class="cc-row-title">${row.subject}</span>
        <span class="cc-row-meta">${row.date}${row.count > 1 ? html` · ${plural(row.count, 'message', 'messages')}` : ''}${row.unread ? ' · Unread' : ''}</span></span>
      ${row.hasAttachment ? html`<span class="cc-row-icon" data-icon="paperclip" role="img" aria-label="Has an attachment"></span>` : ''}
    </a></li>`;
}

function groupMarkup(group, index, expanded) {
  const limit = expanded ? EXPANDED_CONVERSATIONS : PREVIEW_CONVERSATIONS;
  const rows = group.conversations.slice(0, limit);
  const hidden = Math.min(group.conversations.length, EXPANDED_CONVERSATIONS) - rows.length;
  const span = group.newest ? html`<span class="cc-group-span">Newest ${group.newest}${group.oldest && group.oldest !== group.newest ? html`, oldest ${group.oldest}` : ''}</span>` : '';
  return html`<div class="cc-group">
      <div class="cc-group-head"><b>${group.folder.name}</b><span>${group.direction === 'sent' ? 'sent to them' : 'from them'}: ${group.total}</span></div>
      ${span}
      <ul class="cc-rows">${rows.map((row) => conversationRow(group.folder, row))}</ul>
      ${hidden > 0 ? html`<button type="button" class="link-button" data-act="expand" data-index="${index}">Show ${hidden} more</button>` : ''}
      ${expanded && group.conversations.length > EXPANDED_CONVERSATIONS ? html`<p class="cc-note">The newest ${EXPANDED_CONVERSATIONS} conversations are listed. Open the folder search for the rest.</p>` : ''}
    </div>`;
}

/**
 * The Mail section.
 * @param {{mail: {status: string, data?: object, error?: Error}, expanded: Set<number>}} state
 */
export function mailMarkup(state) {
  const { mail } = state;
  if (mail.status === 'loading') return spinner('Searching your folders...');
  if (mail.status === 'error') return failure(mail.error, 'retry-mail');
  const data = mail.data;
  const total = data.received + data.sent;
  const notes = [
    data.failed > 0 ? html`<div class="cc-note" role="status">${plural(data.failed, 'folder', 'folders')} could not be searched, so the numbers may be low. <button type="button" class="link-button" data-act="retry-mail">Try again</button></div>` : '',
    data.omitted > 0 ? html`<p class="cc-note">Only the first ${data.searched + data.failed} folders were searched.</p>` : '',
  ];
  if (total === 0) {
    return html`<p class="cc-empty">No messages with this address in ${plural(data.searched, 'folder', 'folders')}.</p>${notes}
      <p class="cc-note">Trash, Junk and Drafts are not searched.</p>`;
  }
  return html`<dl class="cc-stats">
      <div><dt>From them</dt><dd>${data.received}</dd></div>
      <div><dt>Sent to them</dt><dd>${data.sent}</dd></div>
    </dl>
    ${data.span ? html`<p class="cc-note">Newest ${data.span.newest}${data.span.oldest && data.span.oldest !== data.span.newest ? html`, oldest ${data.span.oldest}` : ''}.</p>` : ''}
    <div class="cc-actions">
      <button type="button" class="btn small" data-act="search-from"><span data-icon="search"></span> All mail from them</button>
      <button type="button" class="btn small" data-act="search-sent"><span data-icon="send"></span> All mail you sent</button>
    </div>
    ${data.groups.map((group, index) => groupMarkup(group, index, state.expanded.has(index)))}
    ${notes}
    <p class="cc-note">Trash, Junk and Drafts are not searched. Dates are shown as your mail server writes them, so folders are not merged into one timeline.${data.approximate ? ' In larger folders the count is the server\'s own and can include similar addresses.' : ''}</p>`;
}

function fileRow(file, names) {
  const listed = names.get(attachmentKey(file.folder, file.uid));
  return html`<li class="cc-file">
      <a class="cc-row${file.unread ? ' is-unread' : ''}" href="${mailHref(file.folder, file.uid)}">
        <span class="cc-row-main"><span class="cc-row-title">${file.subject}</span>
          <span class="cc-row-meta">${directionLabel(file.direction)} · ${file.folder.name} · ${file.date}${file.size ? html` · message ${file.size}` : ''}${file.unread ? ' · Unread' : ''}</span></span>
        <span class="cc-row-icon" data-icon="paperclip" aria-hidden="true"></span>
      </a>
      ${listed ? html`<ul class="cc-names">${listed.length > 0 ? listed.map((entry) => html`<li><span>${entry.filename || 'Unnamed file'}</span><small>${entry.size}</small></li>`) : html`<li><small>No separate files found.</small></li>`}</ul>` : ''}
    </li>`;
}

/**
 * The Files section: messages with attachments among the ones the Mail section found.
 * @param {{mail: {status: string, data?: object, error?: Error}, names: {status: 'idle'|'loading'|'error', map: Map<string, object[]>}}} state
 */
export function filesMarkup(state) {
  const { mail, names } = state;
  if (mail.status === 'loading') return spinner('Looking for attachments...');
  if (mail.status === 'error') return html`<div class="cc-state error" role="alert"><span data-icon="alert-triangle"></span><span>Files are found through the mail search, which failed.</span><button type="button" class="btn small" data-act="retry-mail">Try again</button></div>`;
  const data = mail.data;
  if (data.files.length === 0) return html`<p class="cc-empty">No messages with attachments were found.</p>`;
  const askable = data.files.some((file) => !file.unread && !names.map.has(attachmentKey(file.folder, file.uid)));
  return html`<p class="cc-note">${plural(data.fileTotal, 'message', 'messages')} with attachments${data.fileTotal > data.files.length ? `, the newest ${data.files.length} listed` : ''}.</p>
    <ul class="cc-rows">${data.files.map((file) => fileRow(file, names.map))}</ul>
    ${names.status === 'loading' ? spinner('Reading file names...') : ''}
    ${names.status === 'error' ? html`<p class="cc-note" role="alert">File names could not be read.</p>` : ''}
    ${askable && names.status !== 'loading' ? html`<button type="button" class="btn small" data-act="show-names"><span data-icon="file-text"></span> Show file names</button>` : ''}
    ${filesNote(data)}`;
}

function filesNote(data) {
  return html`<p class="cc-note">The mail list shows only that a message has attachments and how big the whole message is. File names come from reading the message in the background, which is only done for messages you have already read, so unread ones stay unread. Nothing is downloaded.${data.approximate ? ' In larger folders only the newest messages are checked.' : ''}</p>`;
}

function meetingRow(entry, format) {
  const { event, more } = entry;
  const day = dayOfWall(event.startWall);
  return html`<li><a class="cc-row" href="${href('calendar', 'day', dayKey(day))}">
      <span class="cc-row-main"><span class="cc-row-title">${event.title || 'Untitled event'}</span>
        <span class="cc-row-meta">${format.shortDate(day)}, ${format.eventTimes(event)}${event.calendarName ? html` · ${event.calendarName}` : ''}${event.status === 'cancelled' ? ' · Cancelled' : ''}${more > 0 ? ` · repeats, ${plural(more, 'other time', 'other times')} in this window` : ''}</span></span>
      <span class="cc-row-icon" data-icon="calendar" aria-hidden="true"></span>
    </a></li>`;
}

function meetingList(label, entries, total, format) {
  if (entries.length === 0) return '';
  return html`<div class="cc-group"><div class="cc-group-head"><b>${label}</b><span>${total}</span></div>
    <ul class="cc-rows">${entries.map((entry) => meetingRow(entry, format))}</ul>
    ${total > entries.length ? html`<p class="cc-note">The nearest ${entries.length} of ${total} are listed.</p>` : ''}</div>`;
}

/**
 * The Meetings section.
 * @param {{meetings: {status: string, data?: object, error?: Error}}} state
 * @param {{shortDate: (day: Date) => string, eventTimes: (event: object) => string}} format calendar-format.js
 */
export function meetingsMarkup(state, format) {
  const { meetings } = state;
  if (meetings.status === 'loading') return spinner('Reading your calendar...');
  if (meetings.status === 'error') return failure(meetings.error, 'retry-meetings');
  const data = meetings.data;
  const none = data.upcoming.length === 0 && data.past.length === 0;
  const limit = html`<p class="cc-note">Looks ${WINDOW_DAYS} days back and ${WINDOW_DAYS} days ahead, in the calendars that are switched on, for events where this address is an attendee. Older and later meetings are not shown.</p>`;
  const partial = data.partial ? html`<div class="cc-note" role="status">The ${data.partial === 'past' ? 'past' : 'upcoming'} ${WINDOW_DAYS} days could not be read, so only the other side is shown. <button type="button" class="link-button" data-act="retry-meetings">Try again</button></div>` : '';
  if (none) return html`<p class="cc-empty">No meetings with this address in this window.</p>${partial}${limit}`;
  return html`${meetingList('Upcoming', data.upcoming, data.upcomingTotal, format)}${meetingList('Past', data.past, data.pastTotal, format)}${partial}${limit}`;
}

/**
 * The Notes section.
 * @param {{text: string, saved: boolean, error: string}} note
 */
export function notesMarkup(note) {
  return html`<label class="field-label" for="ccNote">Private note</label>
    <textarea id="ccNote" class="text-field cc-note-field" rows="4" maxlength="${MAX_NOTE_LENGTH}" placeholder="Something to remember about this person" aria-describedby="ccNoteHelp">${note.text}</textarea>
    <p class="cc-note" id="ccNoteHelp"><span data-note-state role="status">${note.error ? note.error : note.saved ? 'Saved.' : ''}</span> Kept in your account settings, as plain text. It is not written into the contact card.</p>`;
}
