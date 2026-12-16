import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cardTarget, initContactCards, normalizeEmail, openContactCard } from '../../web/js/core/contact-card.js';
import { describeContact, lookupQuery, matchCard, pickWritableBook, searchableBooks, seedCard, shownName, telHref } from '../../web/js/views/contacts/card/contact-model.js';
import {
  EXPANDED_CONVERSATIONS,
  MAX_FILES,
  MAX_FOLDERS,
  PREVIEW_CONVERSATIONS,
  conversationKey,
  directionLabel,
  groupConversations,
  isFromOrTo,
  oldestUidToFetch,
  planSearches,
  readFolder,
  searchBodyFor,
  summarize,
} from '../../web/js/views/contacts/card/mail-model.js';
import { MAX_MEETINGS, WINDOW_DAYS, hasAttendee, meetingWindows, selectMeetings } from '../../web/js/views/contacts/card/meeting-model.js';
import { filesMarkup, headerMarkup, mailMarkup, meetingsMarkup, notesMarkup } from '../../web/js/views/contacts/card/markup.js';
import { MAX_NOTES, MAX_NOTE_LENGTH, NOTES_PATH, cleanNoteText, countNotes, noteKey, planNoteWrite, readNote } from '../../web/js/views/contacts/card/notes-model.js';
import { settleLimit } from '../../web/js/views/contacts/card/settle.js';
import { civil, dayKey } from '../../web/js/views/calendar/dates.js';
import { makeCalendarFormat } from '../../web/js/views/calendar/calendar-format.js';

const ME = 'ada@example.com';
const message = (uid, subject, from, to, extra = {}) => ({
  uid,
  subject,
  from: [{ name: '', email: from }],
  to: [{ name: '', email: to }],
  read: true,
  hasAttachment: false,
  date: `date ${uid}`,
  size: '4 KB',
  ...extra,
});
const folder = (name, type = 'folder', path = name) => ({ id: `0/${path}`, accountId: '0', path, type, name });

/* ---------- the hook ---------- */

test('normalizeEmail reads bare and named addresses and lower-cases them', () => {
  assert.equal(normalizeEmail('Ada@Example.com'), 'ada@example.com');
  assert.equal(normalizeEmail('"Lovelace, Ada" <ADA@example.com>'), 'ada@example.com');
  assert.equal(normalizeEmail('not an address'), '');
  assert.equal(normalizeEmail(''), '');
  assert.equal(normalizeEmail(null), '');
  assert.equal(normalizeEmail(`${'a'.repeat(250)}@example.com`), '');
});

test('cardTarget reads the attribute convention and rejects unusable addresses', () => {
  const element = (attributes) => ({ getAttribute: (name) => attributes[name] ?? null });
  assert.deepEqual(cardTarget(element({ 'data-contact-card': 'Olivia <OLIVIA@x.example>', 'data-contact-name': ' Olivia Rhye ' })), { email: 'olivia@x.example', name: 'Olivia Rhye' });
  assert.deepEqual(cardTarget(element({ 'data-contact-card': 'olivia@x.example' })), { email: 'olivia@x.example', name: '' });
  assert.equal(cardTarget(element({ 'data-contact-card': 'nobody' })), null);
  assert.equal(cardTarget(element({})), null);
});

/* ---------- mail ---------- */

test('conversationKey ignores reply and forward prefixes and case', () => {
  assert.equal(conversationKey('Re: Fwd: RE[2]: Plan  for   Q3'), 'plan for q3');
  assert.equal(conversationKey('AW: Plan for Q3'), 'plan for q3');
  assert.equal(conversationKey('  '), '');
  assert.equal(conversationKey('Regarding the plan'), 'regarding the plan');
});

test('groupConversations merges a subject into one row led by the newest message', () => {
  const rows = groupConversations([
    message(5, 'Re: Plan', 'bo@x.com', ME, { read: false, hasAttachment: true }),
    message(4, 'Plan', ME, 'bo@x.com'),
    message(3, 'Lunch', 'bo@x.com', ME),
    message(2, '', 'bo@x.com', ME),
    message(1, '', 'bo@x.com', ME),
  ]);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], { uid: 5, subject: 'Re: Plan', date: 'date 5', count: 2, unread: true, hasAttachment: true });
  // Messages without a subject are never merged with each other.
  assert.deepEqual(rows.slice(2).map((row) => [row.uid, row.subject, row.count]), [[2, '(no subject)', 1], [1, '(no subject)', 1]]);
});

test('planSearches skips discarded and foreign folders, orders Inbox then Sent, and caps the count', () => {
  const nodes = [folder('Archive'), folder('Trash', 'trash'), folder('Sent', 'sent'), folder('Junk', 'junk'), folder('Drafts', 'draft'), folder('Shared', 'shared'), folder('INBOX', 'inbox'), folder('Clients')];
  const { plans, omitted } = planSearches(nodes);
  assert.deepEqual(plans.map((plan) => plan.folder.name), ['INBOX', 'Sent', 'Archive', 'Clients']);
  assert.deepEqual(plans.map((plan) => plan.direction), ['received', 'sent', 'received', 'received']);
  assert.equal(omitted, 0);
  const many = planSearches(Array.from({ length: MAX_FOLDERS + 5 }, (_, index) => folder(`F${index}`)));
  assert.equal(many.plans.length, MAX_FOLDERS);
  assert.equal(many.omitted, 5);
});

test('searchBodyFor asks for From or To only, newest first, without saving the sort', () => {
  const received = searchBodyFor('received', 'bo@x.com');
  assert.deepEqual(received.filters, [{ searchBy: 'from', searchInput: 'bo@x.com' }]);
  assert.equal(received.sortingAttributes.sort, 'arrival');
  assert.equal(received.sortingAttributes.asc, 0);
  assert.equal(received.sortingAttributes.dry, 1);
  assert.deepEqual(searchBodyFor('sent', 'bo@x.com').filters, [{ searchBy: 'to', searchInput: 'bo@x.com' }]);
});

test('isFromOrTo drops the server\'s partial address matches', () => {
  assert.equal(isFromOrTo(message(1, 's', 'Bo@x.com', ME), 'received', 'bo@x.com'), true);
  assert.equal(isFromOrTo(message(1, 's', 'jobo@x.com', ME), 'received', 'bo@x.com'), false);
  assert.equal(isFromOrTo(message(1, 's', ME, 'bo@x.com'), 'sent', 'bo@x.com'), true);
  assert.equal(isFromOrTo(message(1, 's', 'bo@x.com', ME), 'sent', 'bo@x.com'), false);
});

test('readFolder counts exact matches when every header is known', () => {
  const plan = { folder: folder('INBOX', 'inbox'), direction: 'received' };
  const answer = { uids: [3, 2, 1], messages: [message(3, 'New', 'bo@x.com', ME, { hasAttachment: true, read: false }), message(2, 'Other', 'jobo@x.com', ME), message(1, 'Old', 'bo@x.com', ME)] };
  const result = readFolder(plan, answer, 'bo@x.com');
  assert.equal(result.total, 2);
  assert.equal(result.approximate, false);
  assert.equal(result.newest, 'date 3');
  assert.equal(result.oldest, 'date 1');
  assert.deepEqual(result.files, [{ uid: 3, subject: 'New', date: 'date 3', size: '4 KB', unread: true }]);
  assert.deepEqual(result.conversations.map((row) => row.uid), [3, 1]);
});

test('readFolder uses the server count and the fetched oldest header when headers are missing', () => {
  const plan = { folder: folder('INBOX', 'inbox'), direction: 'received' };
  const uids = Array.from({ length: 130 }, (_, index) => 130 - index);
  const answer = { uids, messages: uids.slice(0, 100).map((uid) => message(uid, `S${uid}`, 'bo@x.com', ME)) };
  assert.equal(oldestUidToFetch(answer), 1);
  const result = readFolder(plan, answer, 'bo@x.com', { date: 'long ago' });
  assert.equal(result.total, 130);
  assert.equal(result.approximate, true);
  assert.equal(result.checked, 100);
  assert.equal(result.newest, 'date 130');
  assert.equal(result.oldest, 'long ago');
  assert.equal(oldestUidToFetch({ uids: [1], messages: [message(1, 's', 'a@b.c', ME)] }), null);
});

test('readFolder claims no dates when the list is threaded, because the order follows threads', () => {
  const plan = { folder: folder('INBOX', 'inbox'), direction: 'received' };
  const answer = { uids: [2, 1], messages: [message(2, 'a', 'bo@x.com', ME), message(1, 'b', 'bo@x.com', ME)], threaded: true };
  const result = readFolder(plan, answer, 'bo@x.com');
  assert.equal(result.newest, '');
  assert.equal(result.oldest, '');
  assert.equal(oldestUidToFetch({ uids: [3, 2, 1], messages: [message(3, 's', 'a@b.c', ME)], threaded: true }), null);
  assert.equal(summarize([result]).span, null);
});

test('summarize adds directions, caps the file list and reports a span only for one folder', () => {
  const inbox = { folder: folder('INBOX', 'inbox'), direction: 'received' };
  const sent = { folder: folder('Sent', 'sent'), direction: 'sent' };
  const withFiles = (count) => {
    const messages = Array.from({ length: count }, (_, index) => message(count - index, `File ${index}`, 'bo@x.com', 'bo@x.com', { hasAttachment: true }));
    return { uids: messages.map((entry) => entry.uid), messages };
  };
  const one = summarize([readFolder(inbox, withFiles(3), 'bo@x.com'), readFolder(sent, { uids: [], messages: [] }, 'bo@x.com')]);
  assert.equal(one.received, 3);
  assert.equal(one.sent, 0);
  assert.equal(one.groups.length, 1);
  assert.deepEqual(one.span, { newest: 'date 3', oldest: 'date 1' });

  const both = summarize([readFolder(inbox, withFiles(9), 'bo@x.com'), readFolder(sent, withFiles(9), 'bo@x.com')]);
  assert.equal(both.received + both.sent, 18);
  assert.equal(both.fileTotal, 18);
  assert.equal(both.files.length, MAX_FILES);
  assert.equal(both.span, null);
  assert.ok(both.files.every((file) => file.folder && file.direction));
  assert.equal(both.files.filter((file) => file.direction === 'received').length, 6);
});

test('directionLabel names the side of the exchange', () => {
  assert.equal(directionLabel('sent'), 'Sent to them');
  assert.equal(directionLabel('received'), 'From them');
});

/* ---------- meetings ---------- */

const event = (id, start, end, partmails, extra = {}) => ({ key: `p/${id}/${extra.occurrenceId ?? ''}`, pid: 'p', id, occurrenceId: null, title: `Event ${id}`, startWall: start, endWall: end, partmails, allDay: false, status: 'confirmed', calendarName: 'Personal', ...extra });

test('meetingWindows covers the 90 days before today and today with the 90 days after', () => {
  const windows = meetingWindows(civil(2026, 11, 14));
  assert.equal(WINDOW_DAYS, 90);
  assert.equal(dayKey(windows.past.first), '20260816');
  assert.equal(dayKey(windows.past.last), '20261113');
  assert.equal(dayKey(windows.ahead.first), '20261114');
  assert.equal(dayKey(windows.ahead.last), '20270212');
});

test('hasAttendee compares addresses without case', () => {
  assert.equal(hasAttendee(event('1', 0, 1, ['Bo@X.com']), 'bo@x.com'), true);
  assert.equal(hasAttendee(event('1', 0, 1, ['jobo@x.com']), 'bo@x.com'), false);
});

test('selectMeetings splits upcoming from past, collapses repeats and ignores other attendees', () => {
  const now = 1000;
  const events = [
    event('a', 2000, 2060, ['bo@x.com']),
    event('b', 3000, 3060, ['bo@x.com'], { occurrenceId: 'o1' }),
    event('b', 4000, 4060, ['bo@x.com'], { occurrenceId: 'o2' }),
    event('c', 500, 600, ['bo@x.com']),
    event('d', 100, 200, ['bo@x.com'], { occurrenceId: 'p1' }),
    event('d', 300, 400, ['bo@x.com'], { occurrenceId: 'p2' }),
    event('e', 900, 1100, ['bo@x.com']),
    event('f', 2500, 2600, ['someone@x.com']),
    event('a', 2000, 2060, ['bo@x.com']),
  ];
  const result = selectMeetings(events, 'bo@x.com', now);
  assert.deepEqual(result.upcoming.map((entry) => [entry.event.id, entry.more]), [['e', 0], ['a', 0], ['b', 1]]);
  assert.deepEqual(result.past.map((entry) => [entry.event.id, entry.more, entry.event.occurrenceId]), [['c', 0, null], ['d', 1, 'p2']]);
  assert.equal(result.upcomingTotal, 3);
  assert.equal(result.pastTotal, 2);
});

test('selectMeetings lists at most MAX_MEETINGS per group and reports the total', () => {
  const events = Array.from({ length: MAX_MEETINGS + 3 }, (_, index) => event(`e${index}`, 2000 + index, 2100 + index, ['bo@x.com']));
  const result = selectMeetings(events, 'bo@x.com', 0);
  assert.equal(result.upcoming.length, MAX_MEETINGS);
  assert.equal(result.upcomingTotal, MAX_MEETINGS + 3);
});

/* ---------- notes ---------- */

test('noteKey lower-cases and rejects empty or oversized addresses', () => {
  assert.equal(noteKey(' Ada@Example.COM '), 'ada@example.com');
  assert.equal(noteKey(''), '');
  assert.equal(noteKey('a'.repeat(300)), '');
});

test('cleanNoteText unifies line breaks, drops control characters and caps the length', () => {
  assert.equal(cleanNoteText('a\r\nb\rc\u0000d\te'), 'a\nb\ncd\te');
  assert.equal(cleanNoteText('x'.repeat(MAX_NOTE_LENGTH + 50)).length, MAX_NOTE_LENGTH);
  assert.equal(cleanNoteText(undefined), '');
});

test('readNote only returns well-formed entries', () => {
  const store = { 'ada@example.com': { text: 'Likes tea', updated: '2026-11-14T10:00:00.000Z' }, 'bad@example.com': 'text', 'empty@example.com': { text: '' }, constructor: { text: 'x' } };
  assert.deepEqual(readNote(store, 'ADA@example.com'), { text: 'Likes tea', updated: '2026-11-14T10:00:00.000Z' });
  assert.equal(readNote(store, 'bad@example.com'), null);
  assert.equal(readNote(store, 'empty@example.com'), null);
  assert.equal(readNote(store, 'missing@example.com'), null);
  assert.equal(readNote(undefined, 'ada@example.com'), null);
  assert.equal(readNote([], 'ada@example.com'), null);
  assert.equal(NOTES_PATH, 'contactNotes');
});

test('planNoteWrite stores clean text, removes empty notes and enforces the cap for new contacts only', () => {
  const now = Date.UTC(2026, 10, 14, 9, 30);
  assert.deepEqual(planNoteWrite({}, 'Ada@Example.com', ' hello\r\nthere ', now), { ok: true, key: 'ada@example.com', value: { text: ' hello\nthere ', updated: '2026-11-14T09:30:00.000Z' } });
  assert.deepEqual(planNoteWrite({}, 'ada@example.com', '  \n ', now), { ok: true, key: 'ada@example.com', value: undefined });
  assert.equal(planNoteWrite({}, '', 'x', now).ok, false);
  const full = Object.fromEntries(Array.from({ length: MAX_NOTES }, (_, index) => [`p${index}@x.com`, { text: 't', updated: '' }]));
  assert.equal(countNotes(full), MAX_NOTES);
  assert.equal(planNoteWrite(full, 'new@x.com', 'note', now).ok, false);
  assert.equal(planNoteWrite(full, 'p3@x.com', 'changed', now).ok, true);
  assert.equal(planNoteWrite(full, 'new@x.com', '', now).ok, true);
});

/* ---------- address book ---------- */

const book = (id, extra = {}) => ({ id, name: id, isRemote: false, listRequiresDot: false, searchFields: ['name', 'c_mail'], can: { create: true, edit: true, erase: true }, ...extra });

test('searchableBooks leaves out directories and caps the number of books', () => {
  const books = [book('personal'), book('gal', { isRemote: true }), book('big', { listRequiresDot: true }), book('shared')];
  assert.deepEqual(searchableBooks(books).map((entry) => entry.id), ['personal', 'shared']);
  assert.equal(searchableBooks(Array.from({ length: 20 }, (_, index) => book(`b${index}`))).length, 6);
});

test('lookupQuery searches the address field when the book has it', () => {
  assert.deepEqual(lookupQuery(book('personal'), 'bo@x.com'), { value: 'bo@x.com', sort: 'c_cn', asc: 1, search: ['c_mail'], excludeLists: 1 });
  assert.deepEqual(lookupQuery(book('x', { searchFields: ['mail'] }), 'bo@x.com').search, ['mail']);
});

test('matchCard picks the card that really has the address', () => {
  const cards = [
    { isList: false, email: 'jobo@x.com', emails: [{ value: 'jobo@x.com' }] },
    { isList: true, email: 'bo@x.com', emails: [{ value: 'bo@x.com' }] },
    { isList: false, email: 'bo@work.com', emails: [{ value: 'bo@work.com' }, { value: 'Bo@X.com' }] },
  ];
  assert.equal(matchCard(cards, 'bo@x.com'), cards[2]);
  assert.equal(matchCard(cards, 'nobody@x.com'), null);
  assert.equal(matchCard([{ isList: false, email: 'BO@x.com', emails: [] }], 'bo@x.com')?.email, 'BO@x.com');
});

test('describeContact and seedCard shape the header and the new card', () => {
  const card = { id: 'c1', name: 'Bo Ng', title: 'CFO', org: 'Acme', emails: [{ value: 'bo@x.com' }, { value: 'bo@home.net' }], phones: [{ value: '+1 555 0100' }], hasPhoto: false };
  assert.deepEqual(describeContact(card, book('personal')), { cardId: 'c1', bookId: 'personal', bookName: 'personal', canEdit: true, name: 'Bo Ng', work: 'CFO at Acme', emails: ['bo@x.com', 'bo@home.net'], phones: ['+1 555 0100'], hasPhoto: false });
  assert.equal(describeContact({ ...card, title: '', org: '' }, book('p')).work, '');
  const seeded = seedCard('personal', 'Bo Ng', 'bo@x.com');
  assert.equal(seeded.fullName, 'Bo Ng');
  assert.deepEqual(seeded.emails, [{ type: 'work', value: 'bo@x.com' }]);
  assert.equal(seedCard('personal', 'bo@x.com', 'bo@x.com').fullName, '');
  assert.equal(seedCard('personal', '', 'bo@x.com').fullName, '');
});

test('pickWritableBook prefers the personal book and skips ones that cannot take cards', () => {
  const read = book('ro', { can: { create: false, edit: false, erase: false } });
  assert.equal(pickWritableBook([read, book('work'), book('personal')])?.id, 'personal');
  assert.equal(pickWritableBook([read, book('work')])?.id, 'work');
  assert.equal(pickWritableBook([read, book('gal', { isRemote: true })]), null);
});

test('shownName and telHref', () => {
  assert.equal(shownName('Bo Ng', 'bo@x.com'), 'Bo Ng');
  assert.equal(shownName('', 'bo@x.com'), 'bo@x.com');
  assert.equal(shownName('BO@x.com', 'bo@x.com'), 'bo@x.com');
  assert.equal(telHref('+1 (555) 010-0100'), 'tel:+15550100100');
  assert.equal(telHref('javascript:alert(1)'), 'tel:1');
  assert.equal(telHref('n/a'), '');
});

/* ---------- settleLimit ---------- */

test('settleLimit reports every outcome in order and never exceeds the limit', async () => {
  let running = 0;
  let peak = 0;
  const results = await settleLimit([1, 2, 3, 4, 5], 2, async (item) => {
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running -= 1;
    if (item === 3) throw new Error('three');
    return item * 10;
  });
  assert.equal(peak, 2);
  assert.deepEqual(results.map((entry) => entry.status), ['fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
  assert.equal(results[4].value, 50);
  assert.deepEqual(await settleLimit([], 3, async () => 1), []);
});

/* ---------- markup ---------- */

const folderRef = { id: '0/INBOX', accountId: '0', path: 'INBOX', name: 'Inbox', type: 'inbox' };
const readyMail = (data) => ({ status: 'ready', data: { received: 0, sent: 0, approximate: false, groups: [], files: [], fileTotal: 0, span: null, searched: 4, failed: 0, omitted: 0, ...data } });
const folderGroup = (count) => ({
  folder: folderRef,
  direction: 'received',
  total: count,
  approximate: false,
  newest: 'Today 9:00 AM',
  oldest: 'Mar 2, 2024',
  conversations: Array.from({ length: count }, (_, index) => ({ uid: index + 1, subject: `Subject <b>${index}</b>`, date: 'Today', count: 1, unread: index === 0, hasAttachment: index === 1 })),
});

test('headerMarkup shows a stranger with an add action and escapes names', () => {
  const state = { email: 'bo@x.com', name: '<img src=x>', contact: { status: 'ready', data: { contact: null, books: [], partial: false, canAdd: true } } };
  const out = String(headerMarkup(state));
  assert.match(out, /&lt;img src=x&gt;/);
  assert.doesNotMatch(out, /<img src=x>/);
  assert.match(out, /Not in your address books/);
  assert.match(out, /data-act="add-contact"/);
  assert.match(out, /href="#\/compose\?to=bo%40x\.com"/);
  assert.match(String(headerMarkup({ ...state, contact: { status: 'ready', data: { contact: null, books: [], partial: false, canAdd: false } } })), /no address book you can add to/);
  assert.doesNotMatch(String(headerMarkup({ ...state, contact: { status: 'ready', data: { contact: null, books: [], partial: false, canAdd: false } } })), /data-act="add-contact"/);
});

test('headerMarkup shows a found contact with the card details and a link to it', () => {
  const contact = { cardId: 'c1.vcf', bookId: 'personal', bookName: 'Personal', canEdit: true, name: 'Bo Ng', work: 'CFO at Acme', emails: ['bo@x.com', 'bo@home.net'], phones: ['+1 555 0100'], hasPhoto: false };
  const out = String(headerMarkup({ email: 'bo@x.com', name: '', contact: { status: 'ready', data: { contact, books: [], partial: false, canAdd: true } } }));
  assert.match(out, /Bo Ng/);
  assert.match(out, /CFO at Acme/);
  assert.match(out, /bo@home\.net/);
  assert.match(out, /href="tel:\+15550100"/);
  assert.match(out, /href="#\/contacts\/personal\/c1\.vcf"/);
  assert.match(out, /Open and edit/);
  assert.doesNotMatch(out, /Add to contacts/);
  assert.match(String(headerMarkup({ email: 'bo@x.com', name: 'Bo', contact: { status: 'loading' } })), /Checking your address books/);
  assert.match(String(headerMarkup({ email: 'bo@x.com', name: 'Bo', contact: { status: 'error', error: new Error('x') } })), /data-act="retry-contact"/);
});

test('mailMarkup has loading, error and empty states', () => {
  assert.match(String(mailMarkup({ mail: { status: 'loading' }, expanded: new Set() })), /Searching your folders/);
  const failed = String(mailMarkup({ mail: { status: 'error', error: new Error('Server said no') }, expanded: new Set() }));
  assert.match(failed, /Server said no/);
  assert.match(failed, /data-act="retry-mail"/);
  const empty = String(mailMarkup({ mail: readyMail({}), expanded: new Set() }));
  assert.match(empty, /No messages with this address in 4 folders/);
});

test('mailMarkup lists conversations, offers more, escapes subjects and links to the message', () => {
  const state = { mail: readyMail({ received: 5, groups: [folderGroup(5)], span: { newest: 'Today 9:00 AM', oldest: 'Mar 2, 2024' } }), expanded: new Set() };
  const out = String(mailMarkup(state));
  assert.match(out, /Subject &lt;b&gt;0&lt;\/b&gt;/);
  assert.doesNotMatch(out, /Subject <b>/);
  assert.match(out, /href="#\/mail\/INBOX\/1"/);
  assert.equal(out.match(/<a class="cc-row/g)?.length, PREVIEW_CONVERSATIONS);
  assert.match(out, /data-act="expand" data-index="0">Show 2 more/);
  assert.match(out, /oldest Mar 2, 2024/);
  assert.match(out, /data-act="search-from"/);
  assert.match(out, /Unread/);
  const expanded = String(mailMarkup({ ...state, expanded: new Set([0]) }));
  assert.equal(expanded.match(/<a class="cc-row/g)?.length, 5);
  assert.doesNotMatch(expanded, /data-act="expand"/);
  const big = String(mailMarkup({ mail: readyMail({ received: 40, groups: [folderGroup(40)] }), expanded: new Set([0]) }));
  assert.equal(big.match(/<a class="cc-row/g)?.length, EXPANDED_CONVERSATIONS);
});

test('mailMarkup says when folders failed or were left out', () => {
  const out = String(mailMarkup({ mail: readyMail({ received: 1, groups: [folderGroup(1)], failed: 2, omitted: 3, searched: 14 }), expanded: new Set() }));
  assert.match(out, /2 folders could not be searched/);
  assert.match(out, /Only the first 16 folders were searched/);
});

test('filesMarkup follows the mail state and lists file names once read', () => {
  const idle = { status: 'idle', map: new Map() };
  assert.match(String(filesMarkup({ mail: { status: 'loading' }, names: idle })), /Looking for attachments/);
  assert.match(String(filesMarkup({ mail: { status: 'error', error: new Error('x') }, names: idle })), /mail search, which failed/);
  assert.match(String(filesMarkup({ mail: readyMail({}), names: idle })), /No messages with attachments/);
  const files = [
    { uid: 7, subject: 'Contract', date: 'Today', size: '2 MB', unread: false, folder: folderRef, direction: 'received' },
    { uid: 8, subject: 'New', date: 'Today', size: '1 MB', unread: true, folder: folderRef, direction: 'sent' },
  ];
  const out = String(filesMarkup({ mail: readyMail({ files, fileTotal: 5 }), names: idle }));
  assert.match(out, /5 messages with attachments, the newest 2 listed/);
  assert.match(out, /From them · Inbox · Today · message 2 MB/);
  assert.match(out, /Sent to them/);
  assert.match(out, /data-act="show-names"/);
  const names = new Map([['0/INBOX/7', [{ filename: 'Contract <v2>.pdf', size: '2 MB' }]]]);
  const withNames = String(filesMarkup({ mail: readyMail({ files, fileTotal: 2 }), names: { status: 'idle', map: names } }));
  assert.match(withNames, /Contract &lt;v2&gt;\.pdf/);
  assert.doesNotMatch(withNames, /data-act="show-names"/);
  const allNamed = new Map([...names, ['0/INBOX/8', []]]);
  assert.doesNotMatch(String(filesMarkup({ mail: readyMail({ files: [files[0]], fileTotal: 1 }), names: { status: 'idle', map: allNamed } })), /data-act="show-names"/);
  assert.match(String(filesMarkup({ mail: readyMail({ files, fileTotal: 2 }), names: { status: 'loading', map: new Map() } })), /Reading file names/);
  assert.match(String(filesMarkup({ mail: readyMail({ files, fileTotal: 2 }), names: { status: 'error', map: new Map() } })), /File names could not be read/);
});

test('meetingsMarkup shows groups, a limit note and the failure of one window', () => {
  const format = makeCalendarFormat({});
  assert.match(String(meetingsMarkup({ meetings: { status: 'loading' } }, format)), /Reading your calendar/);
  assert.match(String(meetingsMarkup({ meetings: { status: 'error', error: new Error('x') } }, format)), /data-act="retry-meetings"/);
  const wallOf = (year, month, day, hour) => Date.UTC(year, month - 1, day, hour) / 60_000;
  const upcoming = [{ event: event('a', wallOf(2026, 11, 20, 10), wallOf(2026, 11, 20, 11), ['bo@x.com'], { title: 'Review <now>' }), more: 2 }];
  const data = { upcoming, upcomingTotal: 9, past: [], pastTotal: 0, partial: 'past', timeZone: 'UTC' };
  const out = String(meetingsMarkup({ meetings: { status: 'ready', data } }, format));
  assert.match(out, /Review &lt;now&gt;/);
  assert.match(out, /href="#\/calendar\/day\/20261120"/);
  assert.match(out, /repeats, 2 other times/);
  assert.match(out, /The nearest 1 of 9 are listed/);
  assert.match(out, /The past 90 days could not be read/);
  assert.match(out, /Looks 90 days back and 90 days ahead/);
  const none = String(meetingsMarkup({ meetings: { status: 'ready', data: { upcoming: [], upcomingTotal: 0, past: [], pastTotal: 0, partial: '', timeZone: 'UTC' } } }, format));
  assert.match(none, /No meetings with this address in this window/);
});

test('notesMarkup escapes the text and says where the note is kept', () => {
  const out = String(notesMarkup({ text: '</textarea><b>x</b>', saved: false, error: '' }));
  assert.match(out, /&lt;\/textarea&gt;&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(out, new RegExp(`maxlength="${MAX_NOTE_LENGTH}"`));
  assert.match(out, /not written into the contact card/);
  assert.match(String(notesMarkup({ text: 'a', saved: true, error: '' })), /Saved\./);
  assert.match(String(notesMarkup({ text: 'a', saved: false, error: 'Too many notes' })), /Too many notes/);
});

/* ---------- the click hook ---------- */

test('openContactCard does nothing for an unusable address', async () => {
  assert.equal(await openContactCard('not an address', 'Name', {}), undefined);
});

test('initContactCards claims clicks on marked elements only and can be stopped', async () => {
  const saved = { document: globalThis.document, Element: globalThis.Element };
  class FakeElement {
    constructor(marked) {
      this.marked = marked;
    }
    closest(selector) {
      return selector === '[data-contact-card]' ? this.marked : null;
    }
  }
  const listeners = [];
  globalThis.Element = FakeElement;
  globalThis.document = {
    addEventListener: (type, listener, capture) => listeners.push({ type, listener, capture }),
    removeEventListener: (type, listener) => listeners.splice(0, listeners.length, ...listeners.filter((entry) => entry.listener !== listener || entry.type !== type)),
    querySelector: () => null,
  };
  try {
    const opened = [];
    const ctx = { name: 'ctx' };
    const stop = initContactCards(ctx, async (...args) => {
      opened.push(args);
    });
    assert.equal(listeners.length, 1);
    assert.equal(listeners[0].type, 'click');
    assert.equal(listeners[0].capture, true);
    const click = (target, extra = {}) => {
      const seen = { prevented: false, stopped: false };
      listeners[0].listener({ target, button: 0, defaultPrevented: false, preventDefault: () => (seen.prevented = true), stopPropagation: () => (seen.stopped = true), ...extra });
      return seen;
    };
    const marked = { getAttribute: (name) => ({ 'data-contact-card': 'nobody' })[name] ?? null };
    // An unusable address, an unmarked element, a modified click and a non-primary button are all left alone.
    assert.deepEqual(click(new FakeElement(marked)), { prevented: false, stopped: false });
    assert.deepEqual(click(new FakeElement(null)), { prevented: false, stopped: false });
    assert.deepEqual(click(new FakeElement(marked), { ctrlKey: true }), { prevented: false, stopped: false });
    assert.deepEqual(click(new FakeElement(marked), { button: 1 }), { prevented: false, stopped: false });
    assert.deepEqual(click({}), { prevented: false, stopped: false });
    assert.equal(opened.length, 0);
    const usable2 = { getAttribute: (name) => ({ 'data-contact-card': "Bo <BO@x.com>", 'data-contact-name': ' Bo ' })[name] ?? null };
    assert.deepEqual(click(new FakeElement(usable2)), { prevented: true, stopped: true });
    assert.deepEqual(opened, [['bo@x.com', 'Bo', ctx]]);
    stop();
    assert.equal(listeners.length, 0);
  } finally {
    globalThis.document = saved.document;
    globalThis.Element = saved.Element;
  }
});

test('headerMarkup does not repeat the address when it is the only name', () => {
  const state = { email: 'bo@x.com', name: '', contact: { status: 'loading' } };
  assert.doesNotMatch(String(headerMarkup(state)), /cc-address/);
  const named = String(headerMarkup({ ...state, name: 'Bo' }));
  assert.match(named, /class="cc-address">bo@x\.com/);
});
