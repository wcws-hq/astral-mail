/**
 * Calls to SOGo's Mail HTTP API through the server's proxy (/api/sogo/me/...). A port of web/js/views/mail/service.js:
 * the same paths, the same bodies, so the app and the web app ask SOGo exactly the same things. Each function names the
 * SOGo source it was derived from.
 */
import { getApi } from '@/core/runtime';
import { mailboxSegments, messageSegments } from './paths';
import { deleteBody, flagBody, transferBody, type ViewBody } from './query';

const MAIL = 'Mail';

/** A mailbox: the account and the IMAP path ('INBOX', 'INBOX/Sub'). */
export interface MailboxRef {
  accountId: string;
  path: string;
}

/** A draft being edited. */
export interface DraftRef {
  accountId: string;
  mailboxPath: string;
  draftId: string;
}

const sogo = () => getApi().sogo;

const box = (ref: MailboxRef): string[] => [MAIL, ...mailboxSegments(ref.accountId, ref.path)];
const message = (ref: MailboxRef, uid: number | string): string[] => [
  MAIL,
  ...messageSegments(ref.accountId, ref.path, uid),
];
const draft = (d: DraftRef): string[] => [MAIL, ...messageSegments(d.accountId, d.mailboxPath, d.draftId)];

/** One entry of Mail/mailAccounts (UIxMailMainFrame mailAccountsAction). */
export interface RawAccount {
  name?: string;
  id?: string | number;
  identities?: Record<string, unknown>[];
  specialMailboxes?: Record<string, string>;
  [key: string]: unknown;
}

export const listAccounts = (): Promise<RawAccount[] | null> => sogo().get([MAIL, 'mailAccounts']);

/** Folder tree of one account (UIxMailAccountActions listMailboxes). */
export const listFolders = (
  accountId: string,
): Promise<{ mailboxes?: unknown[]; quotas?: Record<string, unknown> } | null> => sogo().get([MAIL, accountId, 'view']);

/** Unseen counts keyed by mailbox id (UIxMailMainFrame unseenCountAction). */
export const unseenCounts = (ids: string[]): Promise<Record<string, number> | null> =>
  sogo().post([MAIL, 'unseenCount'], { mailboxes: ids });

export interface FolderView {
  uids?: unknown;
  headers?: unknown;
  threaded?: boolean;
  syncToken?: string;
  unseenCount?: number;
  quotas?: Record<string, unknown>;
}

/** UID list plus the first headers (UIxMailListActions getUIDsAction). */
export const viewFolder = (ref: MailboxRef, body: ViewBody): Promise<FolderView | null> =>
  sogo().post([...box(ref), 'view'], body);

/** Header rows for specific UIDs (UIxMailListActions getHeadersAction). */
export const loadHeaders = (ref: MailboxRef, uids: number[]): Promise<unknown> =>
  sogo().post([...box(ref), 'headers'], { uids });

/** Adds or removes an IMAP flag or label on messages (UIxMailFolderActions addOrRemoveLabelAction). */
export const setFlag = (ref: MailboxRef, uids: number[], flag: string, operation: 'add' | 'remove'): Promise<unknown> =>
  sogo().post([...box(ref), 'addOrRemoveLabel'], flagBody(uids, flag, operation));

export const markFolderRead = (ref: MailboxRef): Promise<unknown> => sogo().post([...box(ref), 'markRead']);
export const moveMessages = (ref: MailboxRef, uids: number[], destination: string): Promise<unknown> =>
  sogo().post([...box(ref), 'moveMessages'], transferBody(uids, destination));
export const copyMessages = (ref: MailboxRef, uids: number[], destination: string): Promise<unknown> =>
  sogo().post([...box(ref), 'copyMessages'], transferBody(uids, destination));
export const deleteMessages = (ref: MailboxRef, uids: number[], withoutTrash: boolean): Promise<unknown> =>
  sogo().post([...box(ref), 'batchDelete'], deleteBody(uids, withoutTrash));
export const markJunk = (ref: MailboxRef, uids: number[], junk: boolean): Promise<unknown> =>
  sogo().post([...box(ref), junk ? 'markMessagesAsJunk' : 'markMessagesAsNotJunk'], { uids });
export const emptyFolder = (ref: MailboxRef, type: 'junk' | 'trash'): Promise<unknown> =>
  sogo().post([...box(ref), type === 'junk' ? 'emptyJunk' : 'emptyTrash']);

/** Rendered message with parts (UIxMailView view:). */
export const viewMessage = (ref: MailboxRef, uid: number): Promise<Record<string, unknown> | null> =>
  sogo().get([...message(ref, uid), 'view']);
/** The message source, headers included (UIxMailSourceView). */
export const viewSource = (ref: MailboxRef, uid: number): Promise<string> =>
  sogo().text([...message(ref, uid), 'viewsource']);
export const markRead = (ref: MailboxRef, uid: number): Promise<unknown> =>
  sogo().get([...message(ref, uid), 'markMessageRead']);
export const sendMdn = (ref: MailboxRef, uid: number): Promise<unknown> =>
  sogo().post([...message(ref, uid), 'sendMDN']);

/** Performs an iMIP action; `segments` are the path below the message, e.g. ['2', 'invite.ics', 'accept']. */
export const imipAction = (ref: MailboxRef, uid: number, segments: string[], data: unknown): Promise<unknown> =>
  sogo().post([...message(ref, uid), ...segments], data);

/** Starts a draft: kind is reply, replyall, forward or compose (UIxMailActions). */
export const startFromMessage = (ref: MailboxRef, uid: number, kind: string): Promise<DraftRef | null> =>
  sogo().get([...message(ref, uid), kind]);

/** Opens an existing Drafts message for editing (UIxMailActions editAction). */
export const editDraftMessage = (ref: MailboxRef, uid: number): Promise<{ draftId: string } | null> =>
  sogo().get([...message(ref, uid), 'edit']);

/** Starts a new draft in an account (UIxMailAccountActions composeAction). */
export const startNewDraft = (accountId: string, query?: Record<string, string>): Promise<DraftRef | null> =>
  sogo().get([MAIL, accountId, 'compose'], query);

export interface DraftContent {
  from?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  text?: string;
  isHTML?: boolean;
  priority?: number | string;
  receipt?: boolean;
  replyTo?: string;
  attachmentAttrs?: { filename?: string; size?: number | string; mimetype?: string; [key: string]: unknown }[];
  [key: string]: unknown;
}

export const readDraft = (d: DraftRef): Promise<DraftContent | null> => sogo().get([...draft(d), 'edit']);
export const saveDraft = (d: DraftRef, payload: unknown): Promise<unknown> =>
  sogo().post([...draft(d), 'save'], payload);
export const sendDraft = (d: DraftRef, payload: unknown): Promise<unknown> =>
  sogo().post([...draft(d), 'send'], payload);
export const discardDraft = (d: DraftRef): Promise<unknown> => sogo().get([...draft(d), 'delete']);
export const removeDraftAttachment = (d: DraftRef, filename: string): Promise<unknown> =>
  sogo().get([...draft(d), 'deleteAttachment'], { filename });

/** Address autocomplete over all address books (UIxContactFoldersView allContactSearchAction). */
export interface ContactHit {
  id?: string;
  c_name?: string;
  c_cn?: string;
  fn?: string;
  emails?: { value?: string }[];
  c_mail?: string;
  [key: string]: unknown;
}
export const searchContacts = (
  search: string,
  signal?: AbortSignal,
): Promise<{ contacts?: ContactHit[] } | ContactHit[] | null> =>
  sogo().get(['Contacts', 'allContactSearch'], { search, excludeLists: 1, priority: 'gcs' }, signal ? { signal } : {});

/** SOGo user preferences (web/js/core/prefs.js): `defaults` are the dialog settings, `settings` the per-module state. */
export interface SogoPreferences {
  defaults: Record<string, unknown>;
  settings: Record<string, unknown>;
}

export async function loadPreferences(): Promise<SogoPreferences> {
  const [defaults, settings] = await Promise.all([
    sogo().get<Record<string, unknown> | null>('jsonDefaults'),
    sogo().get<Record<string, unknown> | null>('jsonSettings'),
  ]);
  return { defaults: defaults ?? {}, settings: settings ?? {} };
}
