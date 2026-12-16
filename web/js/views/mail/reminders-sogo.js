/**
 * What reminders do through SOGo with the person's live session: create the Snoozed folder, learn a message's Message-ID,
 * move a message in and out of it, and look for a reply. The server does the same with the app password when it can
 * (server/mailbox-jobs.ts); this is the part the open browser does when it cannot.
 *
 * SOGo sources the calls come from:
 *   moveMessages answers only {unseenCount} for the source folder (UIxMailFolderActions.m moveMessagesAction), never the new uid,
 *     so the uid in the Snoozed folder is found afterwards: IMAP uids only grow, so what is above the highest uid seen before the
 *     move is what arrived, and its Message-ID confirms which message it is;
 *   the message list and view do not carry Message-ID, In-Reply-To or References (UIxMailListActions getHeadersAction), so they are
 *     read from the message source (UIxMailSourceView.m viewSourceAction), which is cut off after the header block;
 *   folder lists and searches are getUIDsAction (viewFolder) with the filters of the advanced search (`from`, `date`).
 */
import { request, sogoUrl } from '../../core/api.js';
import { dateFilter } from '../overview/queries.js';
import { moveItems, setRead, setStarred } from './actions.js';
import { DAY_MS, classifyReplies, pickSentCopy } from './followup-model.js';
import { findByType, flattenTree } from './folders.js';
import { parseHeaderRows, parseUidList } from './messages.js';
import { messageSegments } from './paths.js';
import { searchFilters, viewBody } from './query.js';
import { createFolder, loadHeaders, viewFolder } from './service.js';
import { MAX_HEADER_BYTES, readSourceHeaders } from './source-headers.js';
import { SNOOZED_FOLDER, matchSnoozed, uidsAbove } from './snooze-model.js';
import { folderNode, refreshUnseen, reloadAccount, trees } from './store.js';

const PRIMARY = '0';
/** Newest first; `dry` keeps SOGo from saving this order as the person's own sort preference. */
const ORDER = { sort: 'arrival', asc: false };
const CONCURRENCY = 3;
const SEARCH_RESULTS = 8;
const REPLY_FROM_RECIPIENTS = 5;
const REPLY_CANDIDATES_EACH = 6;
const REPLY_CANDIDATES_TOTAL = 12;
const SENT_RECENT = 6;

/** Runs `task` over `list` with at most `limit` at a time, keeping the order of the results. */
async function mapLimit(list, limit, task) {
  const results = new Array(list.length);
  let next = 0;
  const worker = async () => {
    for (let index = next++; index < list.length; index = next++) results[index] = await task(list[index], index);
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return results;
}

/** Message uids of a folder, newest first, without any message being fetched (getUIDsAction with noHeaders). */
async function listUids(folder, options = {}) {
  const body = viewBody(ORDER, { dry: true, ...options });
  body.sortingAttributes.noHeaders = 1;
  const data = await viewFolder(folder, body);
  return parseUidList(data?.uids, Boolean(data?.threaded)).map((entry) => entry.uid);
}

/**
 * Reads the Message-ID, In-Reply-To, References, addresses, subject and date of a message from its source. Only the header
 * block is read: the download is cancelled once it has arrived.
 */
export async function readMessageHeaders(folder, uid) {
  const response = await request(sogoUrl(['Mail', ...messageSegments(folder.accountId, folder.path, uid), 'viewsource']), { expect: 'response' });
  const reader = response.body?.getReader();
  if (!reader) return readSourceHeaders(await response.text());
  const decoder = new TextDecoder();
  let source = '';
  try {
    while (source.length < MAX_HEADER_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      source += decoder.decode(value, { stream: true });
      if (/\r?\n\r?\n/.test(source)) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return readSourceHeaders(source);
}

const rootFolders = () => flattenTree(trees().get(PRIMARY) ?? [], true);
const snoozedFolderNode = (path = SNOOZED_FOLDER) => rootFolders().find((node) => node.path.toLowerCase() === path.toLowerCase());

/** The Snoozed folder of the main mailbox, created through SOGo the first time. */
export async function ensureSnoozedFolder() {
  const found = snoozedFolderNode();
  if (found) return found;
  await createFolder({ accountId: PRIMARY, path: '' }, SNOOZED_FOLDER);
  await reloadAccount(PRIMARY);
  const created = snoozedFolderNode();
  if (!created) throw new Error('The Snoozed folder could not be created.');
  return created;
}

/** The highest uid in a folder, 0 when it is empty or cannot be read. */
export async function highestUid(folder) {
  try {
    return (await listUids(folder))[0] ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Moves messages into the Snoozed folder, one source folder at a time. Resolves to the items that moved; rejects with the first
 * error after trying the rest, with `error.moved` listing the items that did move.
 * @param {{folder: object, uid: number}[]} items
 */
export async function moveToSnoozed(items, target) {
  const groups = new Map();
  for (const item of items) groups.set(item.folder.id, [...(groups.get(item.folder.id) ?? []), item]);
  const moved = [];
  let failure = null;
  for (const group of groups.values()) {
    try {
      await moveItems(group, target);
      moved.push(...group);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw Object.assign(failure instanceof Error ? failure : new Error('The messages could not be moved.'), { moved });
  return moved;
}

/**
 * Finds where messages landed in the Snoozed folder after a move. `known` is [{messageId, subject}] per item in the order of
 * `items`; `baseline` is the highest uid the folder had before. Resolves to one uid (or undefined) per item.
 */
export async function locateInSnoozed(folder, known, baseline) {
  let candidates;
  try {
    candidates = uidsAbove((await listUids(folder)).slice(0, known.length + SEARCH_RESULTS), baseline);
  } catch {
    return known.map(() => undefined);
  }
  if (known.length === 1 && candidates.length === 1) return [candidates[0]];
  const read = (await mapLimit(candidates.slice(0, known.length + SEARCH_RESULTS), CONCURRENCY, async (uid) => {
    try {
      return { uid, ...(await readMessageHeaders(folder, uid)) };
    } catch {
      return null;
    }
  })).filter(Boolean);
  return known.map((item) => matchSnoozed(read, item)?.uid);
}

/** The uid of a snoozed message in the Snoozed folder: the remembered uid if that message is still there, else a search by subject checked against the Message-ID. 0 when it is gone. */
async function resolveSnoozedUid(folder, job) {
  const remembered = job.snoozed.uid;
  if (remembered) {
    const rows = await loadHeaders(folder, [remembered]).catch(() => null);
    if (parseHeaderRows(rows).length > 0) return remembered;
  }
  const subjectSearch = job.subject ? searchFilters('subject', job.subject) : { filters: [], match: 'AND' };
  const uids = (await listUids(folder, { filters: subjectSearch.filters, match: subjectSearch.match })).slice(0, SEARCH_RESULTS);
  const read = (await mapLimit(uids, CONCURRENCY, async (uid) => ({ uid, ...(await readMessageHeaders(folder, uid).catch(() => ({}))) }))).filter((entry) => entry.messageId || entry.subject);
  return matchSnoozed(read, { messageId: job.messageId, subject: job.subject })?.uid ?? 0;
}

/**
 * Brings a snoozed message back with the live session: unread (and starred when asked), into the folder it came from or the
 * inbox when that folder is gone.
 * @returns {Promise<'moved' | 'missing' | 'no_folder'>} `missing`: it is not in the Snoozed folder any more (moved by hand)
 */
export async function returnSnoozedMessage(job) {
  const folder = snoozedFolderNode(job.snoozed.path);
  if (!folder) return 'no_folder';
  const uid = await resolveSnoozedUid(folder, job);
  if (!uid) return 'missing';
  const items = [{ folder, uid, read: true }];
  await setRead(items, false);
  if (job.flag) await setStarred(items, true);
  const destination = folderNode(PRIMARY, job.folder) ?? findByType(trees().get(PRIMARY) ?? [], 'inbox');
  if (!destination) throw new Error('Your inbox could not be found.');
  await moveItems(items, destination);
  void refreshUnseen().catch(() => undefined);
  window.dispatchEvent(new CustomEvent('mail:changed'));
  return 'moved';
}

const dayOf = (epoch) => new Date(epoch).toISOString().slice(0, 10);

/**
 * What a look for a reply to a sent message found, in the inbox with SOGo's search: messages from the recipients since
 * the day before it was sent, whose source headers are then read. This sees fewer replies than the server's look (it only
 * finds mail from the recipients themselves, and only in the inbox). Rejects when the look could not be made.
 * @returns {Promise<{kind: 'thread' | 'possible' | 'none', from?: string}>} `thread`: a message answers it through In-Reply-To or
 *   References. `possible`: only a message from a recipient with the same subject, from `from`; a From header can be forged,
 *   so that never cancels a follow-up.
 */
export async function checkForReply(job) {
  const inbox = findByType(trees().get(PRIMARY) ?? [], 'inbox');
  if (!inbox) throw new Error('Your inbox could not be found.');
  const sentAt = Date.parse(job.sentAt);
  const since = dateFilter('>=', dayOf(sentAt - DAY_MS));
  const found = new Set();
  for (const address of job.to.slice(0, REPLY_FROM_RECIPIENTS)) {
    const uids = await listUids(inbox, { filters: [{ searchBy: 'from', searchInput: address, negative: 0 }, since], match: 'AND' });
    for (const uid of uids.slice(0, REPLY_CANDIDATES_EACH)) found.add(uid);
  }
  const candidates = (await mapLimit([...found].slice(0, REPLY_CANDIDATES_TOTAL), CONCURRENCY, async (uid) => {
    const headers = await readMessageHeaders(inbox, uid);
    return { messageId: headers.messageId, inReplyTo: headers.inReplyTo, references: headers.references, from: headers.from, subject: headers.subject, receivedAt: headers.date ?? Date.now() };
  }));
  return classifyReplies(candidates, { messageId: job.messageId, recipients: job.to, subject: job.subject, sentAt });
}

/** The Sent folder of the main mailbox, or undefined. */
export const sentFolder = () => findByType(trees().get(PRIMARY) ?? [], 'sent');

/**
 * Finds the copy of a message just sent. SOGo's send action answers {status, sourceFolder, sourceMessageID} (UIxMailEditor.m
 * sendAction), where the source is the message being replied to, so the copy is looked for among the newest Sent messages above
 * the highest uid seen before sending. Returns {uid, messageId} (Message-ID may be '') or null.
 * @param {{subject: string, recipients: string[], baseline: number}} sent
 */
export async function findSentCopy(folder, sent) {
  const recent = uidsAbove((await listUids(folder)).slice(0, SENT_RECENT), sent.baseline);
  const read = (await mapLimit(recent, CONCURRENCY, async (uid) => {
    try {
      return { uid, ...(await readMessageHeaders(folder, uid)) };
    } catch {
      return null;
    }
  })).filter(Boolean);
  const copy = pickSentCopy(read, { subject: sent.subject, recipients: sent.recipients });
  return copy ? { uid: copy.uid, messageId: copy.messageId } : null;
}
