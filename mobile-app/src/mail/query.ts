/**
 * Pure request-body builders for SOGo's Mail endpoints. Each one names the SOGo source it was derived from.
 */

export interface SortOrder {
  sort: string;
  asc: boolean;
}

export interface SearchFilter {
  searchBy: string;
  searchInput: string;
  negative?: number;
}

export interface SearchFilters {
  filters: SearchFilter[];
  match: 'AND' | 'OR';
}

export interface ViewOptions {
  filters?: SearchFilter[];
  match?: string;
  unseenOnly?: boolean;
  flaggedOnly?: boolean;
  labels?: string[];
  dry?: boolean;
}

export interface ViewBody {
  sortingAttributes: { sort: string; asc: number; match: string; dry?: number };
  filters?: SearchFilter[];
  unseenOnly?: number;
  flaggedOnly?: number;
  labels?: string[];
}

/** Sort keys accepted by imap4SortOrdering in UIxMailListActions.m. */
const SORT_FIELDS = ['arrival', 'date', 'subject', 'from', 'to', 'size'];
const DEFAULT_SORT: SortOrder = { sort: 'arrival', asc: false };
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
export function defaultScope(folderType: string): string {
  return folderType === 'sent' || folderType === 'draft' ? 'subject_or_to' : 'subject_or_from';
}

/** Reads settings.Mail.SortingState ([field, "0"|"1"]) saved by SOGo; falls back to arrival, newest first. */
export function sortFromSettings(settings: { Mail?: { SortingState?: unknown } } | null | undefined): SortOrder {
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
export function searchFilters(scope: string, text: unknown): SearchFilters {
  const input = String(text).trim();
  if (input === '') return { filters: [], match: 'AND' };
  const parts = scope.split('_or_');
  return {
    filters: parts.map((searchBy) => ({ searchBy, searchInput: input })),
    match: parts.length > 1 ? 'OR' : 'AND',
  };
}

/** The Attachments chip: SOGo's attachment filter (MailboxesController newSearchParam('attachment', '1')). */
export const ATTACHMENT_FILTER: SearchFilter = { searchBy: 'attachment', searchInput: '1', negative: 0 };

/**
 * The requests that answer a search together with filters every listed message must match as well (the Attachments
 * chip). SOGo joins all filters of one request with the one `match` (UIxMailListActions.m searchQualifier), so next to
 * an "a or b" search such a filter would widen the answer instead of narrowing it. It is asked on its own then, and
 * the list keeps the messages that are in both answers (messages intersectViews).
 * `search` is what searchFilters returned, `required` the filters every listed message must match. Returns one or two
 * filter sets, each for one viewBody.
 */
export function filterRequests(search: SearchFilters, required: SearchFilter[]): SearchFilters[] {
  if (required.length === 0 || search.match !== 'OR')
    return [{ filters: [...search.filters, ...required], match: search.match }];
  return [
    { filters: search.filters, match: 'OR' },
    { filters: required, match: 'AND' },
  ];
}

/**
 * Body for POST <mailbox>/view (getUIDsAction). `dry` keeps SOGo from saving the sort order as the user's folder
 * sort preference (used by cross-folder views).
 */
export function viewBody(order: SortOrder, options: ViewOptions = {}): ViewBody {
  const sortingAttributes: ViewBody['sortingAttributes'] = {
    sort: order.sort,
    asc: order.asc ? 1 : 0,
    match: options.match ?? 'AND',
  };
  if (options.dry) sortingAttributes.dry = 1;
  const body: ViewBody = { sortingAttributes };
  if (options.filters && options.filters.length > 0) body.filters = options.filters;
  if (options.unseenOnly) body.unseenOnly = 1;
  if (options.flaggedOnly) body.flaggedOnly = 1;
  if (options.labels && options.labels.length > 0) body.labels = options.labels;
  return body;
}

/** Body for POST <mailbox>/changes (getChangesAction). */
export function changesBody(
  syncToken: string,
  order: SortOrder,
): { syncToken: string; sortingAttributes: { sort: string; asc: number; dry: number } } {
  return { syncToken, sortingAttributes: { sort: order.sort, asc: order.asc ? 1 : 0, dry: 1 } };
}

/** Body for POST <mailbox>/addOrRemoveLabel (addOrRemoveLabelAction): one flag per call. */
export function flagBody(
  uids: number[],
  flag: string,
  operation: string,
): { msgUIDs: number[]; flags: string; operation: string } {
  return { msgUIDs: uids, flags: flag, operation };
}

/** IMAP flag names understood by addOrRemoveLabel. */
export const FLAG_SEEN = 'seen';
export const FLAG_FLAGGED = '\\Flagged';

/** Body for copyMessages / moveMessages (UIxMailFolderActions.m): destination is "/<mailbox id>". */
export function transferBody(uids: number[], destination: string): { uids: number[]; folder: string } {
  return { uids, folder: destination };
}

/** Body for batchDelete; withoutTrash deletes immediately instead of moving to the trash folder. */
export function deleteBody(uids: number[], withoutTrash: boolean): { uids: number[]; withoutTrash?: number } {
  return withoutTrash ? { uids, withoutTrash: 1 } : { uids };
}

const DATE_PARTS = 2;

/** Cut-off date (YYYY-MM-DD) for mailbox cleaning, N months before `now` (MailboxesController cleanMailbox dialog). */
export function cleanCutoff(months: number, now: Date = new Date()): string {
  const date = new Date(now.getFullYear(), now.getMonth() - months, now.getDate());
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(DATE_PARTS, '0')}-${String(date.getDate()).padStart(DATE_PARTS, '0')}`;
}

/** Body for cleanMailbox (UIxMailFolderActions cleanMailboxAction). */
export function cleanBody(
  date: string,
  applyToSubfolders: unknown,
  permanentlyDelete: unknown,
): { date: string; applyToSubfolders: boolean; permanentlyDelete: boolean; folders: string[] } {
  return {
    date,
    applyToSubfolders: Boolean(applyToSubfolders),
    permanentlyDelete: Boolean(permanentlyDelete),
    folders: [],
  };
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
export function rightsBody(
  users: { uid: string; rights: Record<string, unknown> }[],
): { uid: string; rights: Record<string, number> }[] {
  return users.map((user) => ({
    uid: user.uid,
    rights: Object.fromEntries(MAIL_RIGHTS.map(({ key }) => [key, user.rights[key] ? 1 : 0])),
  }));
}
