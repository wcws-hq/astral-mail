/**
 * Everything the contact card asks SOGo for. Each loader reuses the request wrappers of the area it reads from (mail
 * service, calendar api, contacts requests), so no request shape is invented here. Every loader answers on its own and
 * throws only when nothing at all could be read; a part that fails is reported in the answer.
 */
import { getPreferences } from '../../../core/prefs.js';
import { createCache } from '../../overview/async-tools.js';
import { fetchEventsBlocks } from '../../calendar/api.js';
import { todayIn, wallMinutes } from '../../calendar/dates.js';
import { parseEventsBlocks } from '../../calendar/listing.js';
import { displayName, flattenTree, isSelectable } from '../../mail/folders.js';
import { parseHeaderRows, parseUidList } from '../../mail/messages.js';
import { collectParts } from '../../mail/parts.js';
import { PRIMARY_ACCOUNT } from '../../mail/route.js';
import { loadHeaders, viewFolder, viewMessage } from '../../mail/service.js';
import { ensureLoaded, trees } from '../../mail/store.js';
import { fetchBooks, fetchEntry, queryBook } from '../requests.js';
import { describeContact, lookupQuery, matchCard, searchableBooks } from './contact-model.js';
import { attachmentKey, oldestUidToFetch, planSearches, readFolder, searchBodyFor, summarize } from './mail-model.js';
import { meetingWindows, selectMeetings } from './meeting-model.js';
import { settleLimit } from './settle.js';

const CACHE_MS = 2 * 60 * 1000;
const FOLDERS_IN_FLIGHT = 4;
const NAMES_IN_FLIGHT = 3;
/** Messages whose file names are read in one go. */
export const MAX_NAME_LOOKUPS = 8;
const SECONDS = 1000;

const cache = createCache(CACHE_MS);
const settledValues = (results) => results.filter((result) => result.status === 'fulfilled').map((result) => result.value);
const firstReason = (results) => results.find((result) => result.status === 'rejected')?.reason;

/** Forgets everything loaded so far (after a contact is added, so the header is read again). */
export function clearCardCache() {
  cache.clear();
}

/**
 * The address book card of an address: every own and shared book is searched for it (POST Contacts/<book>/view, the
 * request the Contacts page sends), then the first match is read in full (GET Contacts/<book>/<card>/view).
 * Resolves to {contact, books}: `contact` is null for a stranger, `books` feeds "Add to contacts".
 * @param {string} email
 * @param {string} login
 * @param {{force?: boolean}} [options] `force` reads again instead of using what was loaded in the last two minutes
 */
export async function loadContact(email, login, options) {
  const { value } = await cache.load(`contact:${email}`, async () => {
    const books = await fetchBooks(login);
    const targets = searchableBooks(books);
    const results = await Promise.allSettled(
      targets.map(async (book) => {
        const card = matchCard((await queryBook(book, lookupQuery(book, email), email)).cards, email);
        if (!card) return null;
        const entry = await fetchEntry(book.id, card.id);
        return entry.kind === 'card' ? describeContact(entry.card, book) : null;
      }),
    );
    const found = settledValues(results).find(Boolean) ?? null;
    if (!found && targets.length > 0 && results.every((result) => result.status === 'rejected')) throw firstReason(results);
    return { contact: found, books, partial: !found && results.some((result) => result.status === 'rejected') };
  }, options);
  return value;
}

/** The searchable folders of the primary account, with the names the sidebar shows. */
function ownFolders() {
  const roots = trees().get(PRIMARY_ACCOUNT) ?? [];
  return flattenTree(roots, true)
    .filter((node) => isSelectable(node))
    .map((node) => ({ id: node.id, accountId: node.accountId, path: node.path, type: node.type, name: displayName(node) }));
}

async function searchFolder(plan, email) {
  const data = await viewFolder(plan.folder, searchBodyFor(plan.direction, email));
  const answer = {
    uids: parseUidList(data?.uids, Boolean(data?.threaded)).map((entry) => entry.uid),
    messages: parseHeaderRows(data?.headers),
    threaded: Boolean(data?.threaded),
  };
  const oldestUid = oldestUidToFetch(answer);
  let oldest = null;
  if (oldestUid !== null) {
    try {
      oldest = parseHeaderRows(await loadHeaders(plan.folder, [oldestUid]))[0] ?? null;
    } catch {
      oldest = null;
    }
  }
  return readFolder(plan, answer, email, oldest);
}

/**
 * Messages exchanged with an address, one search per folder (POST <mailbox>/view with a From or To filter, the same
 * request as the mail list's search box). Resolves to the summary of mail-model.js plus how many folders failed.
 * @param {string} email
 * @param {{force?: boolean}} [options]
 */
export async function loadMail(email, options) {
  const { value } = await cache.load(`mail:${email}`, async () => {
    await ensureLoaded(false);
    const { plans, omitted } = planSearches(ownFolders());
    const results = await settleLimit(plans, FOLDERS_IN_FLIGHT, (plan) => searchFolder(plan, email));
    const folders = settledValues(results);
    if (plans.length > 0 && folders.length === 0) throw firstReason(results);
    return { ...summarize(folders), searched: folders.length, failed: plans.length - folders.length, omitted };
  }, options);
  return value;
}

/** The mail folder reference of the first folder of a type, for "search sent mail". */
export function folderOfType(type) {
  return ownFolders().find((folder) => folder.type === type) ?? null;
}

/**
 * Events with an address among their attendees in the 90 days before and after today. Each range is one request
 * (GET Calendar/eventsblocks with sd and ed, which the calendar's own grid uses and which saves nothing in the
 * user's settings); one that fails is reported in `partial` and the other is still shown.
 * @param {string} email
 * @param {{force?: boolean}} [options]
 */
export async function loadMeetings(email, options) {
  const { value } = await cache.load(`meetings:${email}`, async () => {
    const timeZone = getPreferences().defaults.SOGoTimeZone || 'UTC';
    const windows = meetingWindows(todayIn(timeZone));
    const read = async (range) => parseEventsBlocks(await fetchEventsBlocks('monthview', range.first, range.last), timeZone);
    const [past, ahead] = await Promise.allSettled([read(windows.past), read(windows.ahead)]);
    if (past.status === 'rejected' && ahead.status === 'rejected') throw past.reason;
    const events = [...(past.status === 'fulfilled' ? past.value : []), ...(ahead.status === 'fulfilled' ? ahead.value : [])];
    const nowWall = wallMinutes(Math.floor(Date.now() / SECONDS), timeZone);
    return { ...selectMeetings(events, email, nowWall), partial: past.status === 'rejected' ? 'past' : ahead.status === 'rejected' ? 'ahead' : '', timeZone };
  }, options);
  return value;
}

/**
 * File names and sizes of messages (GET <message>/view, the request the message view sends). Only messages that are
 * already read should be asked for: SOGo can mark a message it renders as read. Messages that fail are left out.
 * @param {{folder: object, uid: number}[]} items
 * @returns {Promise<Map<string, {filename: string, size: string}[]>>} keyed by `<folder id>/<uid>`
 */
export async function loadAttachmentNames(items) {
  const results = await settleLimit(items.slice(0, MAX_NAME_LOOKUPS), NAMES_IN_FLIGHT, async (item) => {
    const view = await viewMessage(item.folder, item.uid);
    return { key: attachmentKey(item.folder, item.uid), files: collectParts(view?.parts).attachments.map((file) => ({ filename: file.filename, size: file.size })) };
  });
  return new Map(settledValues(results).map((entry) => [entry.key, entry.files]));
}
