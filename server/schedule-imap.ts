import { ImapFlow, type SearchObject } from 'imapflow';
import { normalizeSubject, parseHeaderBlock, parseMessageIds, type ReplyCandidate } from './mailbox-jobs-model.ts';

const INBOX = 'INBOX';
const DAY_MS = 86_400_000;
/** Folders looked at for a reply, the inbox first, so a mailbox with hundreds of folders stays cheap. */
const MAX_SEARCHED_FOLDERS = 30;
const MAX_SEARCHED_ADDRESSES = 10;
const MAX_CANDIDATES_PER_FOLDER = 50;
/** Header bytes read per message when looking for replies (the first part of the header block: References, In-Reply-To and Message-ID sit well inside it). */
const MAX_HEADER_BYTES = 64 * 1024;
const SKIPPED_USES: readonly string[] = ['\\Sent', '\\Drafts', '\\Trash', '\\Junk'];
const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;

export interface ImapSettings {
  readonly host: string;
  readonly port: number;
  /** `implicit`: TLS from the first byte (port 993). `starttls`: must upgrade to TLS. `none`: tests only; the configuration never produces it. */
  readonly security: 'implicit' | 'starttls' | 'none';
  readonly rejectUnauthorized: boolean;
  readonly connectTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
}

/** `auth`: the server refused the app password (it may lack the IMAP scope). `failed`: anything else. */
export type ImapFailureKind = 'auth' | 'failed' | 'no_folder';

export class ImapFailure extends Error {
  public readonly kind: ImapFailureKind;

  public constructor(kind: ImapFailureKind, message: string) {
    super(message);
    this.name = 'ImapFailure';
    this.kind = kind;
  }
}

export interface SentCopy {
  readonly user: string;
  readonly password: string;
  /** Mailbox path as SOGo lists it (for example "Sent"). */
  readonly folder: string;
  readonly raw: Buffer;
  /** Internal date of the copy: when the message was sent. */
  readonly date: Date;
}

/** Files a copy of a sent message in the user's Sent folder. Both methods reject with ImapFailure. */
export interface SentFiler {
  /** Logs in and out, nothing else. */
  verify(user: string, password: string): Promise<void>;
  append(copy: SentCopy): Promise<void>;
}

export interface ReturnRequest {
  readonly user: string;
  readonly password: string;
  /** The Snoozed folder. */
  readonly folder: string;
  /** Where the message goes back to. */
  readonly destination: string;
  readonly messageId?: string | undefined;
  /** Where the message was seen in the Snoozed folder; used only when there is no Message-ID. */
  readonly uid?: number | undefined;
  /** Star the message as well. */
  readonly flag: boolean;
}

export interface ReplySearch {
  readonly user: string;
  readonly password: string;
  /** When the message was sent (epoch ms). */
  readonly since: number;
  readonly messageId?: string | undefined;
  /** Plain addresses the message went to. */
  readonly recipients: readonly string[];
  readonly subject: string;
  /** Folders that are not searched (the Snoozed folder). */
  readonly skipFolders: readonly string[];
}

/** What the reminder worker needs from the mail server. Both methods reject with ImapFailure. */
export interface MailboxAccess {
  returnSnoozed(request: ReturnRequest): Promise<'moved' | 'missing'>;
  findReplies(search: ReplySearch): Promise<ReplyCandidate[]>;
}

/** IMAP through imapflow, one short connection per call. Never logs: the library logger is off. */
export class ImapFlowFiler implements SentFiler, MailboxAccess {
  private readonly settings: ImapSettings;

  public constructor(settings: ImapSettings) {
    this.settings = settings;
  }

  public async verify(user: string, password: string): Promise<void> {
    const client = this.client(user, password, true);
    try {
      await client.connect();
    } catch (error) {
      throw toFailure(error);
    } finally {
      client.close();
    }
  }

  public async append(copy: SentCopy): Promise<void> {
    const client = this.client(copy.user, copy.password, false);
    try {
      await client.connect();
      const result = await client.append(copy.folder, copy.raw, ['\\Seen'], copy.date);
      if (result === false) throw new ImapFailure('failed', 'The mail server did not file the copy.');
      await client.logout();
    } catch (error) {
      throw toFailure(error);
    } finally {
      client.close();
    }
  }

  /**
   * Moves a snoozed message out of the Snoozed folder, found by its Message-ID (or by its uid when it has none), marks it
   * unread (and stars it if asked) and puts it in `destination`; when that folder is gone it goes to the inbox. A message
   * that is not in the Snoozed folder any more is "missing": someone moved it by hand, so there is nothing to do.
   *
   * A repeat after a failure is harmless: a message that already moved is not found again, so it is never moved twice.
   */
  public async returnSnoozed(request: ReturnRequest): Promise<'moved' | 'missing'> {
    const client = this.client(request.user, request.password, false);
    try {
      await client.connect();
      const lock = await client.getMailboxLock(request.folder).catch((error: unknown) => {
        throw isMissingMailbox(error) ? new ImapFailure('no_folder', 'The Snoozed folder does not exist.') : error;
      });
      try {
        const query = request.messageId === undefined ? (request.uid === undefined ? undefined : { uid: String(request.uid) }) : { header: { 'message-id': request.messageId } };
        const found = query === undefined ? [] : await client.search(query, { uid: true });
        if (found === false || found === undefined) throw new ImapFailure('failed', 'The mail server could not search the Snoozed folder.');
        const uid = request.uid !== undefined && found.includes(request.uid) ? request.uid : [...found].sort((a, b) => a - b)[0];
        if (uid === undefined) return 'missing';
        await client.messageFlagsRemove(String(uid), ['\\Seen'], { uid: true });
        if (request.flag) await client.messageFlagsAdd(String(uid), ['\\Flagged'], { uid: true });
        const moved = await client.messageMove(String(uid), await destinationOrInbox(client, request.destination), { uid: true });
        if (moved === false) throw new ImapFailure('failed', 'The mail server did not move the message.');
        await client.logout();
        return 'moved';
      } finally {
        lock.release();
      }
    } catch (error) {
      throw toFailure(error, 'The mail server could not bring the message back.');
    } finally {
      client.close();
    }
  }

  /**
   * Messages that may answer a sent message, from the inbox and the user's other folders (not Sent, Drafts, Trash, Junk or
   * the Snoozed folder; at most MAX_SEARCHED_FOLDERS). Each folder is asked for messages that arrived since the day before
   * `since` and either answer the Message-ID (In-Reply-To or References) or come from a recipient with the same subject.
   * The caller decides which of them really is a reply. A folder that cannot be searched fails the whole call, because
   * "no reply" must never be concluded from a partial look.
   */
  public async findReplies(search: ReplySearch): Promise<ReplyCandidate[]> {
    const client = this.client(search.user, search.password, false);
    try {
      await client.connect();
      const stem = normalizeSubject(search.subject);
      const alternatives: SearchObject[] = [];
      if (search.messageId !== undefined) alternatives.push({ header: { 'in-reply-to': search.messageId } }, { header: { references: search.messageId } });
      if (stem !== '') for (const address of search.recipients.slice(0, MAX_SEARCHED_ADDRESSES)) alternatives.push({ from: address, subject: stem });
      if (alternatives.length === 0) return [];
      const first = alternatives[0];
      const query: SearchObject = { since: new Date(search.since - DAY_MS), ...(alternatives.length === 1 && first ? first : { or: alternatives }) };
      const skipped = new Set(search.skipFolders);
      const listed = await client.list();
      const folders = listed
        .filter((entry) => !entry.flags.has('\\Noselect') && !entry.flags.has('\\NonExistent') && !skipped.has(entry.path) && !SKIPPED_USES.includes(entry.specialUse ?? ''))
        .map((entry) => entry.path)
        .sort((a, b) => Number(b === INBOX) - Number(a === INBOX))
        .slice(0, MAX_SEARCHED_FOLDERS);
      const found: ReplyCandidate[] = [];
      for (const folder of folders) {
        const lock = await client.getMailboxLock(folder, { readOnly: true });
        try {
          const uids = await client.search(query, { uid: true });
          if (uids === false || uids === undefined) throw new ImapFailure('failed', 'The mail server could not search a folder.');
          if (uids.length === 0) continue;
          const range = uids.slice(-MAX_CANDIDATES_PER_FOLDER).join(',');
          for (const message of await client.fetchAll(range, { uid: true, envelope: true, internalDate: true, bodyParts: [{ key: 'HEADER', maxLength: MAX_HEADER_BYTES }] }, { uid: true })) {
            const headers = parseHeaderBlock(message.headers?.toString('utf8') ?? '');
            const receivedAt = timeOf(message.internalDate) ?? timeOf(message.envelope?.date);
            if (receivedAt === undefined) continue;
            found.push({
              messageId: message.envelope?.messageId ?? headers.get('message-id'),
              inReplyTo: headers.get('in-reply-to') ?? message.envelope?.inReplyTo,
              references: parseMessageIds(headers.get('references')),
              from: addressesOf(message.envelope?.from),
              subject: message.envelope?.subject ?? '',
              receivedAt,
            });
          }
        } finally {
          lock.release();
        }
      }
      await client.logout();
      return found;
    } catch (error) {
      throw toFailure(error, 'The mail server could not look for replies.');
    } finally {
      client.close();
    }
  }

  private client(user: string, password: string, verifyOnly: boolean): ImapFlow {
    const { host, port, security, rejectUnauthorized } = this.settings;
    const client = new ImapFlow({
      host,
      port,
      secure: security === 'implicit',
      doSTARTTLS: security === 'starttls',
      auth: { user, pass: password },
      tls: { rejectUnauthorized, minVersion: 'TLSv1.2' },
      logger: false,
      verifyOnly,
      disableAutoIdle: true,
      connectionTimeout: this.settings.connectTimeoutMs ?? 15 * SECOND_MS,
      greetingTimeout: this.settings.connectTimeoutMs ?? 15 * SECOND_MS,
      socketTimeout: this.settings.idleTimeoutMs ?? 2 * MINUTE_MS,
    });
    // A dropped connection is reported by the running call; without a listener the event would crash the process.
    client.on('error', () => undefined);
    return client;
  }
}

function toFailure(error: unknown, message = 'The mail server could not file the copy.'): ImapFailure {
  if (error instanceof ImapFailure) return error;
  if (typeof error === 'object' && error !== null && 'authenticationFailed' in error && error.authenticationFailed === true) {
    return new ImapFailure('auth', 'The mail server refused the app password for IMAP.');
  }
  return new ImapFailure('failed', message);
}

/** True when the server said the mailbox does not exist (SELECT or COPY/MOVE to a name it does not have). */
function isMissingMailbox(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = 'serverResponseCode' in error ? String(error.serverResponseCode) : '';
  const reason = 'responseText' in error ? String(error.responseText) : '';
  return code === 'NONEXISTENT' || code === 'TRYCREATE' || /nonexistent|trycreate|does not exist|doesn't exist|no such mailbox|unknown mailbox/i.test(reason);
}

/** The folder a snoozed message goes back to, or the inbox when that folder cannot be found any more (deleted meanwhile). */
async function destinationOrInbox(client: ImapFlow, wanted: string): Promise<string> {
  if (wanted === INBOX) return wanted;
  try {
    // imapflow answers false, not an error, when the server says the mailbox does not exist.
    return (await client.status(wanted, { messages: true })) === false ? INBOX : wanted;
  } catch (error) {
    if (isMissingMailbox(error)) return INBOX;
    throw error;
  }
}

function addressesOf(list: readonly { address?: string | undefined }[] | undefined): string[] {
  return (list ?? []).map((entry) => entry.address?.trim().toLowerCase() ?? '').filter((address) => address !== '');
}

function timeOf(value: Date | string | undefined): number | undefined {
  const time = value === undefined ? Number.NaN : new Date(value).getTime();
  return Number.isFinite(time) ? time : undefined;
}
