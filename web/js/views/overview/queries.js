/**
 * Request bodies for the Overview's mail questions. They only reuse the filters SOGo's own mail search sends
 * (js/Mailer/MailboxesController.js newSearchParam: `date` with an operator, `unseen`, `flagged`), so nothing here
 * invents a field. All of them are POSTs to <mailbox>/view (UIxMailListActions.m getUIDsAction).
 */
import { searchFilters, viewBody } from '../mail/query.js';

/** How many days the volume chart covers. */
export const DAY_COUNT = 30;
/** Most recent inbox messages whose headers are read for senders and attachments. */
export const RECENT_LIMIT = 200;
/** getHeadersForUIDs is asked for at most this many uids per call (SOGo prefetches 100: headersPrefetchMaxSize). */
const HEADERS_PER_CALL = 100;
/** Folders that are counted and searched at most, so a mailbox with hundreds of folders stays cheap. */
export const MAX_FOLDERS = 16;

/** Newest first. `dry` keeps SOGo from saving this order as the user's own folder sort (getUIDsAction `dry`). */
const ORDER = { sort: 'arrival', asc: false };

/**
 * Body that only returns uids: `noHeaders` is read from sortingAttributes by getUIDsAction and skips the header
 * prefetch, so counting a large folder does not fetch any messages.
 */
function countBody(options = {}) {
  const body = viewBody(ORDER, { dry: true, ...options });
  body.sortingAttributes.noHeaders = 1;
  return body;
}

/** One `date` filter exactly as the advanced search sends it (operator ">=" means on or after, "<" before). */
export function dateFilter(operator, iso) {
  return { searchBy: 'date', searchInput: iso, negative: 0, operator };
}

/** Messages dated on one day: on or after the day and before the next one, both filters joined with AND. */
export function dayWindowBody(day) {
  return countBody({ filters: [dateFilter('>=', day.iso), dateFilter('<', day.next)], match: 'AND' });
}

/** Unread messages dated on or after a day. Their uids are matched against the day windows. */
export function unreadSinceBody(day) {
  return countBody({ filters: [dateFilter('>=', day.iso)], match: 'AND', unseenOnly: true });
}

/** Every message of a folder, uids only. */
export const allBody = () => countBody();

/** Flagged messages of a folder, uids only. */
export const flaggedBody = () => countBody({ flaggedOnly: true });

/** The inbox in arrival order with SOGo's header prefetch (the first 100 rows come with the answer). */
export const recentBody = () => viewBody(ORDER, { dry: true });

/** A folder search with the same scopes and filters as the mail list search box. */
export function searchBody(scope, text) {
  const search = searchFilters(scope, text);
  return viewBody(ORDER, { filters: search.filters, match: search.match, dry: true });
}

/** Splits a uid list into chunks for getHeadersAction. */
export function chunk(list, size = HEADERS_PER_CALL) {
  const out = [];
  for (let index = 0; index < list.length; index += size) out.push(list.slice(index, index + size));
  return out;
}
