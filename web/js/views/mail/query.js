/**
 * Pure request-body builders for SOGo's Mail endpoints. Each one names the SOGo source it was derived from.
 */

/** Sort keys accepted by imap4SortOrdering in UIxMailListActions.m. */
const SORT_FIELDS = ['arrival', 'date', 'subject', 'from', 'to', 'size'];
const DEFAULT_SORT = { sort: 'arrival', asc: false };
/** SOGo's default minimum search length (UIxContactFoldersView minimumSearchLength, SOGoSearchMinimumWordLength). */
export const MIN_SEARCH_LENGTH = 2;

/** Search scopes of the folder search box (UIxMailFolderTemplate.wox). */
export const SEARCH_SCOPES = [
  { id: 'subject_or_from', label: 'Subject or sender' },
  { id: 'subject_or_to', label: 'Subject or recipient' },
  { id: 'subject', label: 'Subject' },
  { id: 'from', label: 'Sender' },
  { id: 'to_or_cc', label: 'To or Cc' },
  { id: 'body', label: 'Entire message' },
];

/** The default scope SOGo preselects: recipient for the Sent and Drafts folders, sender elsewhere. */
export function defaultScope(folderType) {
  return folderType === 'sent' || folderType === 'draft' ? 'subject_or_to' : 'subject_or_from';
}

/** Reads settings.Mail.SortingState ([field, "0"|"1"]) saved by SOGo; falls back to arrival, newest first. */
export function sortFromSettings(settings) {
  const state = settings?.Mail?.SortingState;
  if (Array.isArray(state) && SORT_FIELDS.includes(String(state[0]))) {
    return { sort: String(state[0]), asc: Number(state[1]) === 1 };
  }
  return { ...DEFAULT_SORT };
}

/**
 * Expands a search scope and text into SOGo filters. "a_or_b" scopes become two filters with match OR
 * (Mailbox.$filter).
 */
export function searchFilters(scope, text) {
  const input = String(text).trim();
  if (input === '') return { filters: [], match: 'AND' };
  const parts = scope.split('_or_');
  return { filters: parts.map((searchBy) => ({ searchBy, searchInput: input })), match: parts.length > 1 ? 'OR' : 'AND' };
}

/** The Attachments chip: SOGo's attachment filter (MailboxesController newSearchParam('attachment', '1')). */
export const ATTACHMENT_FILTER = { searchBy: 'attachment', searchInput: '1', negative: 0 };

/**
 * The requests that answer a search together with filters every listed message must match as well (the Attachments
 * chip). SOGo joins all filters of one request with the one `match` (UIxMailListActions.m searchQualifier), so next to
 * an "a or b" search such a filter would widen the answer instead of narrowing it. It is asked on its own then, and
 * the list keeps the messages that are in both answers (messages.js intersectViews).
 * @param {{filters: object[], match: string}} search what searchFilters returned
 * @param {object[]} required filters every listed message must match
 * @returns {{filters: object[], match: string}[]} one or two filter sets, each for one viewBody
 */
export function filterRequests(search, required) {
  if (required.length === 0 || search.match !== 'OR') return [{ filters: [...search.filters, ...required], match: search.match }];
  return [{ filters: search.filters, match: 'OR' }, { filters: required, match: 'AND' }];
}

/**
 * Body for POST <mailbox>/view (getUIDsAction). `dry` keeps SOGo from saving the sort order as the user's folder
 * sort preference (used by cross-folder views).
 * @param {{sort: string, asc: boolean}} order
 * @param {{filters?: object[], match?: string, unseenOnly?: boolean, flaggedOnly?: boolean, labels?: string[], dry?: boolean}} [options]
 */
export function viewBody(order, options = {}) {
  const sortingAttributes = { sort: order.sort, asc: order.asc ? 1 : 0, match: options.match ?? 'AND' };
  if (options.dry) sortingAttributes.dry = 1;
  const body = { sortingAttributes };
  if (options.filters && options.filters.length > 0) body.filters = options.filters;
  if (options.unseenOnly) body.unseenOnly = 1;
  if (options.flaggedOnly) body.flaggedOnly = 1;
  if (options.labels && options.labels.length > 0) body.labels = options.labels;
  return body;
}

/** Body for POST <mailbox>/changes (getChangesAction). */
export function changesBody(syncToken, order) {
  return { syncToken, sortingAttributes: { sort: order.sort, asc: order.asc ? 1 : 0, dry: 1 } };
}

/** Body for POST <mailbox>/addOrRemoveLabel (addOrRemoveLabelAction): one flag per call. */
export function flagBody(uids, flag, operation) {
  return { msgUIDs: uids, flags: flag, operation };
}

/** IMAP flag names understood by addOrRemoveLabel. */
export const FLAG_SEEN = 'seen';
export const FLAG_FLAGGED = '\\Flagged';

/** Body for copyMessages / moveMessages (UIxMailFolderActions.m): destination is "/<mailbox id>". */
export function transferBody(uids, destination) {
  return { uids, folder: destination };
}

/** Body for batchDelete; withoutTrash deletes immediately instead of moving to the trash folder. */
export function deleteBody(uids, withoutTrash) {
  return withoutTrash ? { uids, withoutTrash: 1 } : { uids };
}

const DATE_PARTS = 2;

/** Cut-off date (YYYY-MM-DD) for mailbox cleaning, N months before `now` (MailboxesController cleanMailbox dialog). */
export function cleanCutoff(months, now = new Date()) {
  const date = new Date(now.getFullYear(), now.getMonth() - months, now.getDate());
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(DATE_PARTS, '0')}-${String(date.getDate()).padStart(DATE_PARTS, '0')}`;
}

/** Body for cleanMailbox (UIxMailFolderActions cleanMailboxAction). */
export function cleanBody(date, applyToSubfolders, permanentlyDelete) {
  return { date, applyToSubfolders: Boolean(applyToSubfolders), permanentlyDelete: Boolean(permanentlyDelete), folders: [] };
}

/** Rights shown in the folder sharing dialog (UIxMailUserRightsEditor.m userRightsForObject). */
export const MAIL_RIGHTS = [
  { key: 'userCanViewFolder', label: 'See the folder' },
  { key: 'userCanReadMails', label: 'Read messages' },
  { key: 'userCanMarkMailsRead', label: 'Mark messages read and unread' },
  { key: 'userCanWriteMails', label: 'Change messages and flags' },
  { key: 'userCanInsertMails', label: 'Add messages' },
  { key: 'userCanPostMails', label: 'Post messages' },
  { key: 'userCanCreateSubfolders', label: 'Create subfolders' },
  { key: 'userCanRemoveFolder', label: 'Delete the folder' },
  { key: 'userCanEraseMails', label: 'Delete messages' },
  { key: 'userCanExpungeFolder', label: 'Compact the folder' },
  { key: 'userIsAdministrator', label: 'Manage sharing' },
];

/** Body for saveUserRights: an array of {uid, rights} (UIxUserRightsEditor saveUserRightsAction). */
export function rightsBody(users) {
  return users.map((user) => ({ uid: user.uid, rights: Object.fromEntries(MAIL_RIGHTS.map(({ key }) => [key, user.rights[key] ? 1 : 0])) }));
}
