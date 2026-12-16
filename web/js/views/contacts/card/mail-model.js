/**
 * DOM-free model of the mail history in the contact card: which folders are searched, how a folder's answer is read
 * and how the answers add up. SOGo's message list gives each message's date only as text formatted for the user
 * ("Yesterday 4:12 PM", "Nov 3, 2026"), so dates are shown as the server wrote them and never compared or sorted.
 * Header rows carry only From and To (not Cc), so a folder search for "sent to" asks for the To header.
 */
import { searchFilters, viewBody } from '../../mail/query.js';

/** Folders searched at most, so a mailbox with hundreds of folders stays cheap (same cap as the Overview search). */
export const MAX_FOLDERS = 16;
/** Conversations listed per folder before "Show more", and the most ever listed for one folder. */
export const PREVIEW_CONVERSATIONS = 3;
export const EXPANDED_CONVERSATIONS = 8;
/** Messages with attachments listed per folder and in all. */
const FILES_PER_FOLDER = 6;
export const MAX_FILES = 12;

/** Folders that are not part of the mailbox's own history: other accounts' folders, and the ones that hold discarded or unsent mail. */
const SKIPPED_TYPES = new Set(['shared', 'otherUsers', 'additional', 'dropbox', 'trash', 'junk', 'draft']);
const ORDER = { sort: 'arrival', asc: false };
const SUBJECT_PREFIXES = new Set(['re', 'fw', 'fwd', 'aw', 'wg', 'sv', 'vs', 'antw', 'tr', 'rv', 'enc']);
/** The longest label that can be a prefix: "antw" followed by "[999]". */
const MAX_LABEL_LENGTH = 9;

const SEARCH_BY = { received: 'from', sent: 'to' };

/** Folders to search with the direction each one answers, in the order they are shown: Inbox, Sent, then the rest. */
export function planSearches(nodes) {
  const candidates = nodes.filter((node) => !SKIPPED_TYPES.has(node.type));
  const rank = (node) => (node.type === 'inbox' ? 0 : node.type === 'sent' ? 1 : 2);
  const ordered = candidates.map((node, index) => ({ node, index })).sort((a, b) => rank(a.node) - rank(b.node) || a.index - b.index);
  const plans = ordered.slice(0, MAX_FOLDERS).map(({ node }) => ({
    folder: { id: node.id, accountId: node.accountId, path: node.path, name: node.name, type: node.type },
    direction: node.type === 'sent' ? 'sent' : 'received',
  }));
  return { plans, omitted: Math.max(0, candidates.length - MAX_FOLDERS) };
}

/** Body of POST <mailbox>/view for one folder: newest first, `dry` so the person's own sort order is left alone. */
export function searchBodyFor(direction, email) {
  const search = searchFilters(SEARCH_BY[direction], email);
  return viewBody(ORDER, { filters: search.filters, match: search.match, dry: true });
}

/** "Re: Fwd: Plan" and "plan" are the same conversation. */
export function conversationKey(subject) {
  let text = String(subject ?? '').trim();
  for (let step = 0; step < 10; step += 1) {
    const stripped = stripPrefix(text);
    if (stripped === text) break;
    text = stripped;
  }
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** The subject without one leading "Re:", "Fwd:", "AW:" or "Re[2]:"; unchanged when it has none. */
function stripPrefix(text) {
  const colon = text.indexOf(':');
  if (colon < 1 || colon > MAX_LABEL_LENGTH) return text;
  const label = text.slice(0, colon).toLowerCase().replace(/\[\d{1,3}\]$/, '');
  return SUBJECT_PREFIXES.has(label) ? text.slice(colon + 1).trimStart() : text;
}

const emailsOf = (list) => list.map((entry) => entry.email.trim().toLowerCase());

/**
 * True when the person really is in the header the folder was searched by. The server matches parts of an address
 * ("ann@x.com" also finds "joann@x.com"), so rows that only contain the text are dropped when headers are known.
 */
export function isFromOrTo(message, direction, email) {
  return emailsOf(direction === 'sent' ? message.to : message.from).includes(email);
}

/** Messages with the same subject (ignoring Re: and Fwd:) are one conversation: the newest row stands for it. */
export function groupConversations(messages) {
  const groups = new Map();
  for (const message of messages) {
    const key = conversationKey(message.subject) || `uid:${message.uid}`;
    const group = groups.get(key);
    if (group) {
      group.count += 1;
      group.unread ||= !message.read;
      group.hasAttachment ||= message.hasAttachment;
      continue;
    }
    groups.set(key, {
      uid: message.uid,
      subject: message.subject || '(no subject)',
      date: message.date,
      count: 1,
      unread: !message.read,
      hasAttachment: message.hasAttachment,
    });
  }
  return [...groups.values()];
}

/**
 * Reads one folder's answer.
 * @param {{folder: object, direction: 'received'|'sent'}} plan
 * @param {{uids: number[], messages: object[], threaded?: boolean}} answer matching uids in the server's order, and the header rows that came with them;
 *   with threads on the order follows the threads, not the dates, so no newest or oldest date is claimed
 * @param {string} email lower-case address
 * @param {{date: string} | null} [oldest] header of the last uid, when the answer did not include it
 */
export function readFolder(plan, answer, email, oldest = null) {
  const byUid = new Map(answer.messages.map((message) => [message.uid, message]));
  const known = answer.uids.map((uid) => byUid.get(uid)).filter(Boolean);
  const covered = known.length === answer.uids.length;
  const dated = !answer.threaded;
  const matches = covered ? known.filter((message) => isFromOrTo(message, plan.direction, email)) : known;
  return {
    folder: plan.folder,
    direction: plan.direction,
    /** The number of matches; when the server returned more headers than it could prefetch it is the server's own count. */
    total: covered ? matches.length : answer.uids.length,
    approximate: !covered,
    conversations: groupConversations(matches),
    files: matches.filter((message) => message.hasAttachment).map((message) => ({ uid: message.uid, subject: message.subject || '(no subject)', date: message.date, size: message.size, unread: !message.read })),
    newest: dated ? (matches[0]?.date ?? '') : '',
    oldest: dated ? (covered ? (matches.at(-1)?.date ?? '') : (oldest?.date ?? '')) : '',
    checked: matches.length,
  };
}

/** Message uid of the oldest match when the answer does not carry its header (the list is newest first). */
export function oldestUidToFetch(answer) {
  const have = new Set(answer.messages.map((message) => message.uid));
  const last = answer.uids.at(-1);
  return !answer.threaded && last !== undefined && answer.uids.length > have.size && !have.has(last) ? last : null;
}

/**
 * Adds up the folders that answered.
 * @param {ReturnType<typeof readFolder>[]} folders
 */
export function summarize(folders) {
  const groups = folders.filter((entry) => entry.total > 0);
  const sum = (direction) => groups.filter((entry) => entry.direction === direction).reduce((total, entry) => total + entry.total, 0);
  const files = [];
  let fileTotal = 0;
  for (const group of groups) {
    fileTotal += group.files.length;
    for (const file of group.files.slice(0, FILES_PER_FOLDER)) {
      if (files.length < MAX_FILES) files.push({ ...file, folder: group.folder, direction: group.direction });
    }
  }
  return {
    received: sum('received'),
    sent: sum('sent'),
    approximate: groups.some((entry) => entry.approximate),
    groups,
    files,
    fileTotal,
    /** When one folder holds everything, its newest and oldest are the overall ones; across folders the dates cannot be compared. */
    span: groups.length === 1 && (groups[0]?.newest ?? '') !== '' ? { newest: groups[0]?.newest ?? '', oldest: groups[0]?.oldest ?? '' } : null,
  };
}

/** Who a listed file's message was exchanged with, as one short label. */
export function directionLabel(direction) {
  return direction === 'sent' ? 'Sent to them' : 'From them';
}

/** Key of a message in the maps of file names: the folder it is in and its uid. */
export const attachmentKey = (folder, uid) => `${folder.id}/${uid}`;
