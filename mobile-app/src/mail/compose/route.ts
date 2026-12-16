/** Route parameters of the composer and the links back into the mail screens. */
import { mailboxId } from '../paths';

export type ComposeMode = 'new' | 'reply' | 'replyall' | 'forward' | 'draft';

export const COMPOSE_MODES: readonly ComposeMode[] = ['new', 'reply', 'replyall', 'forward', 'draft'];

/** What /compose is opened with. Everything arrives as text from the route. */
export interface ComposeParams {
  mode: ComposeMode;
  /** Mailbox id of the message answered, forwarded or edited, such as `0/folderINBOX`. */
  folder?: string;
  uid?: number;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  body?: string;
  /** An outbox item to edit: the composer takes it over and the outbox forgets it once it is saved or sent. */
  outbox?: string;
}

const UNESCAPES: Record<string, string> = {
  U: '_',
  D: '.',
  H: '#',
  A: '@',
  S: '*',
  C: ':',
  CO: ',',
  SP: ' ',
  SQ: "'",
  AM: '&',
  P: '+',
};
const FOLDER_PREFIX = 'folder';

/** Reads the route parameters, which may each be one value or a list. Unknown modes open a new message. */
export function parseComposeParams(raw: Record<string, string | string[] | undefined>): ComposeParams {
  const one = (key: string): string | undefined => {
    const value = raw[key];
    const first = Array.isArray(value) ? value[0] : value;
    return first === undefined || first === '' ? undefined : first;
  };
  const mode = COMPOSE_MODES.find((entry) => entry === one('mode')) ?? 'new';
  const uidText = one('uid');
  const uid = uidText === undefined ? Number.NaN : Number(uidText);
  const params: ComposeParams = { mode };
  for (const key of ['folder', 'to', 'cc', 'bcc', 'subject', 'body', 'outbox'] as const) {
    const value = one(key);
    if (value !== undefined) params[key] = value;
  }
  if (Number.isInteger(uid) && uid > 0) params.uid = uid;
  return params;
}

/** The account and IMAP path of a mailbox id: `0/folderINBOX/folderSub` gives ('0', 'INBOX/Sub'). */
export function parseMailboxId(id: string): { accountId: string; path: string } | null {
  const [accountId, ...segments] = id.split('/');
  if (accountId === undefined || !/^\d+$/.test(accountId)) return null;
  const parts: string[] = [];
  for (const segment of segments) {
    if (!segment.startsWith(FOLDER_PREFIX)) return null;
    parts.push(
      segment
        .slice(FOLDER_PREFIX.length)
        .replace(/^_(?=\d)/, '')
        .replace(/_(U|D|H|A|S|C|CO|SP|SQ|AM|P)_/g, (_match, key: string) => UNESCAPES[key] ?? key),
    );
  }
  return { accountId, path: parts.join('/') };
}

/** Where a draft is opened for editing. */
export function draftHref(accountId: string, mailboxPath: string, uid: number): string {
  return `/compose?mode=draft&folder=${encodeURIComponent(mailboxId(accountId, mailboxPath))}&uid=${uid}`;
}

/** The mail screen on one folder. */
export function folderHref(accountId: string, mailboxPath: string): string {
  return `/?folder=${encodeURIComponent(mailboxId(accountId, mailboxPath))}`;
}

/** Where an outbox item is edited. */
export function outboxEditHref(id: string): string {
  return `/compose?mode=new&outbox=${encodeURIComponent(id)}`;
}
