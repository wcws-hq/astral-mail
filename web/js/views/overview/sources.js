/**
 * Everything the Overview asks SOGo for. Each loader names the SOGo source its request shape comes from; nothing
 * has been compared with a live server. Mail goes through the shared mail store and service wrappers (the same
 * ones the sidebar and the list use); calendar and contacts reuse their areas' request and parse helpers.
 */
import { getPreferences } from '../../core/prefs.js';
import { fetchEventsList, fetchTasks } from '../calendar/api.js';
import { parseEventsList, parseTasksList } from '../calendar/listing.js';
import { buildViewQuery, DEFAULT_SORT } from '../contacts/cards.js';
import { fetchBooks, queryBook } from '../contacts/requests.js';
import { displayName, flattenTree, isSelectable } from '../mail/folders.js';
import { parseHeaderRows, parseUidList } from '../mail/messages.js';
import { PRIMARY_ACCOUNT } from '../mail/route.js';
import { loadHeaders, viewFolder } from '../mail/service.js';
import { ensureLoaded, trees } from '../mail/store.js';
import { bucketDays, windowDays } from './aggregate.js';
import { mapLimit } from './async-tools.js';
import { allBody, chunk, dayWindowBody, flaggedBody, MAX_FOLDERS, RECENT_LIMIT, recentBody, searchBody, unreadSinceBody } from './queries.js';

const CONCURRENCY = 4;
/** Folder kinds that are not part of the user's own mailbox tree. */
const SKIPPED_TYPES = new Set(['shared', 'otherUsers', 'additional', 'dropbox']);
/** Folders that are searched: the primary account without Trash and Junk (same rule as the Starred view). */
const SEARCH_SKIP = new Set(['trash', 'junk']);

const uidsOf = (data) => parseUidList(data?.uids, Boolean(data?.threaded)).map((entry) => entry.uid);

function describeFolder(node) {
  return { id: node.id, accountId: node.accountId, path: node.path, name: displayName(node), type: node.type };
}

/** Selectable folders of the primary account in tree order. */
function ownFolders() {
  const roots = trees().get(PRIMARY_ACCOUNT) ?? [];
  return flattenTree(roots, true).filter((node) => isSelectable(node) && !SKIPPED_TYPES.has(node.type));
}

/**
 * Makes sure the shared mail store holds accounts and the folder tree (accounts: UIxMailMainFrame mailAccountsAction,
 * folders: UIxMailAccountActions listMailboxes); `force` reloads them. Resolves to the inbox of the primary account.
 */
export async function loadMail(force) {
  await ensureLoaded(force);
  const inbox = ownFolders().find((node) => node.type === 'inbox');
  if (!inbox) throw new Error('Your inbox could not be found.');
  return { inbox: describeFolder(inbox) };
}

/**
 * Message and unread counts per folder. The count is the number of uids getUIDsAction returns for the whole folder
 * (with noHeaders, so no messages are fetched) and the unread count is the `unseenCount` that same answer carries.
 * A folder that fails is reported with null counts and does not fail the others.
 */
export async function loadFolderCounts() {
  const nodes = ownFolders();
  const picked = nodes.slice(0, MAX_FOLDERS);
  const entries = await mapLimit(picked, CONCURRENCY, async (node) => {
    const base = describeFolder(node);
    try {
      const data = await viewFolder(base, allBody());
      return { ...base, total: uidsOf(data).length, unseen: Number.isFinite(Number(data?.unseenCount)) ? Number(data.unseenCount) : null };
    } catch {
      return { ...base, total: null, unseen: null };
    }
  });
  return { entries, omitted: nodes.length - picked.length };
}

/**
 * Inbox messages per day. One request per day with the two `date` filters of SOGo's advanced search (on or after the
 * day, before the next day) and one request for the unread messages of the whole period; a day's unread count is the
 * overlap of its uids with that set. [INFERENCE] The IMAP date search compares calendar dates, so a message counts on
 * the day written in its Date header; the server's handling of the filter has not been checked against a live server.
 * @param {{inbox: object, today: Date}} options
 */
export async function loadVolume({ inbox, today }) {
  const days = windowDays(today);
  const [lists, unread] = await Promise.all([
    mapLimit(days, CONCURRENCY, async (day) => uidsOf(await viewFolder(inbox, dayWindowBody(day)))),
    viewFolder(inbox, unreadSinceBody(days[0])).then(uidsOf),
  ]);
  return { buckets: bucketDays(days, lists, new Set(unread)) };
}

/**
 * Headers of the newest inbox messages. The first answer carries the first 100 header rows (getUIDsAction prefetch);
 * the rest come from getHeadersAction. The flagged count is the number of uids with `flaggedOnly`.
 * @param {{inbox: object}} options
 */
export async function loadRecent({ inbox }) {
  const [first, flagged] = await Promise.all([viewFolder(inbox, recentBody()), viewFolder(inbox, flaggedBody())]);
  const uids = uidsOf(first);
  const wanted = uids.slice(0, RECENT_LIMIT);
  const byUid = new Map(parseHeaderRows(first?.headers).map((message) => [message.uid, message]));
  const missing = wanted.filter((uid) => !byUid.has(uid));
  const more = await mapLimit(chunk(missing), CONCURRENCY, async (part) => parseHeaderRows(await loadHeaders(inbox, part)));
  for (const message of more.flat()) byUid.set(message.uid, message);
  return {
    messages: wanted.map((uid) => byUid.get(uid)).filter(Boolean),
    inboxTotal: uids.length,
    flagged: uidsOf(flagged).length,
  };
}

/** Events in the next 14 days: GET Calendar/eventslist?filterpopup=view_next14 (UIxCalListingActions.m eventsListAction). */
export async function loadEvents() {
  const timeZone = getPreferences().defaults.SOGoTimeZone || 'UTC';
  return { events: parseEventsList(await fetchEventsList({ filterpopup: 'view_next14', sort: 'start', asc: 1 }), timeZone) };
}

/** Open tasks: GET Calendar/taskslist?filterpopup=view_incomplete&show_completed=0 (UIxCalListingActions.m tasksListAction). */
export async function loadTasks() {
  const timeZone = getPreferences().defaults.SOGoTimeZone || 'UTC';
  const response = await fetchTasks({ filterpopup: 'view_incomplete', show_completed: 0, sort: 'end', asc: 1 });
  return { tasks: parseTasksList(response, timeZone) };
}

/**
 * Address books and their card counts. Books come from Contacts/addressbooksList; the count of a book is the number
 * of ids of a partial listing (Contacts/<book>/view with partial=1 lists every id, UIxContactsListActions.m
 * contactsListAction), with distribution lists left out. Directory books that need a search first are listed without a
 * count, and a book that fails is listed with a null count.
 * @param {string} login
 */
export async function loadContacts(login) {
  const books = await fetchBooks(login);
  const body = buildViewQuery({ value: '', sort: DEFAULT_SORT, partial: true, excludeLists: true });
  const rows = await mapLimit(books, CONCURRENCY, async (book) => {
    const base = { id: book.id, name: book.name, kind: book.kind, total: null, searchOnly: book.listRequiresDot || book.isRemote };
    if (base.searchOnly) return base;
    try {
      return { ...base, total: (await queryBook(book, body)).total };
    } catch {
      return base;
    }
  });
  return { books: rows };
}

/**
 * Searches the folders of the primary account (the same filters as the mail list search box) and keeps the answer
 * per folder: how many matched and the headers SOGo returned for the first matches.
 * @param {{scope: string, text: string, isCurrent: () => boolean}} options
 */
export async function searchFolders({ scope, text, isCurrent }) {
  const folders = ownFolders().filter((node) => !SEARCH_SKIP.has(node.type)).slice(0, MAX_FOLDERS);
  const body = searchBody(scope, text);
  const results = await mapLimit(folders, CONCURRENCY, async (node) => {
    if (!isCurrent()) return null;
    const base = describeFolder(node);
    try {
      const data = await viewFolder(base, body);
      return { ...base, uids: uidsOf(data), messages: parseHeaderRows(data?.headers) };
    } catch {
      return { ...base, uids: [], messages: [], failed: true };
    }
  });
  return results.filter(Boolean);
}
