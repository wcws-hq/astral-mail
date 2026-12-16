import { ImapFlow } from 'imapflow';
import { ImapFailure, type ImapSettings } from './schedule-imap.ts';
import type { Preview } from './mobile-push.ts';

const INBOX = 'INBOX';
const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
/** IDLE is ended and started again this often, so a connection that a router forgot is noticed instead of waiting for ever. */
const IDLE_RESTART_MS = 9 * MINUTE_MS;
const DEFAULT_CONNECT_MS = 15 * SECOND_MS;
const MAX_PREVIEW_SENDER_CHARS = 120;
const MAX_PREVIEW_SUBJECT_CHARS = 240;

/** What a look at the inbox shows. Numbers only, never anything from a message. */
export interface MailSnapshot {
  readonly uidValidity: number;
  readonly uidNext: number;
  readonly messages: number;
  /** Not known from the answer to SELECT, only from STATUS. */
  readonly unseen: number | undefined;
  /** Present when the server supports CONDSTORE. Changes with every flag change, arrival and removal. */
  readonly highestModseq: string | undefined;
}

export interface MailPreview extends Preview {
  readonly uid: number;
}

export interface MailWatchEvents {
  /** New messages arrived: how many. */
  onNew(count: number): void;
  /** Something else changed in the inbox: a flag, a removal. */
  onOther(): void;
  /** The connection ended by itself. */
  onClosed(failure: ImapFailure): void;
}

/** One open IDLE connection to the inbox of one person. */
export interface MailWatch {
  readonly snapshot: MailSnapshot;
  /** The newest message with a uid of `sinceUid` or more: its sender and subject, read from the envelope only (nothing is marked as read). */
  preview(sinceUid: number): Promise<MailPreview | undefined>;
  close(): Promise<void>;
}

/** What the watcher needs from the mail server. Every method rejects with ImapFailure. */
export interface MailProbe {
  /** A short connection that asks STATUS for the inbox and leaves. */
  status(user: string, password: string): Promise<MailSnapshot>;
  /** A short connection for the newest message since `sinceUid`. */
  preview(user: string, password: string, sinceUid: number): Promise<MailPreview | undefined>;
  /** A long connection that stays in IDLE and reports what the server pushes. */
  watch(user: string, password: string, events: MailWatchEvents): Promise<MailWatch>;
}

function failureOf(error: unknown): ImapFailure {
  if (error instanceof ImapFailure) return error;
  if (typeof error === 'object' && error !== null && 'authenticationFailed' in error && error.authenticationFailed === true) {
    return new ImapFailure('auth', 'The mail server refused the app password for IMAP.');
  }
  return new ImapFailure('failed', 'The mail server could not be read.');
}

/** Letters of a header cut to a length, without line breaks. The push dispatcher cleans it again. */
function clip(text: string | undefined, max: number): string {
  return (text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** IMAP through imapflow. It never logs: the library logger is off, and no message text is read, only the envelope on request. */
export class ImapFlowWatcher implements MailProbe {
  private readonly settings: ImapSettings;

  public constructor(settings: ImapSettings) {
    this.settings = settings;
  }

  public async status(user: string, password: string): Promise<MailSnapshot> {
    const client = this.client(user, password, false);
    try {
      await client.connect();
      const answer = await client.status(INBOX, { messages: true, uidNext: true, uidValidity: true, unseen: true, highestModseq: true });
      if (answer === false) throw new ImapFailure('failed', 'The mail server did not answer STATUS.');
      await client.logout();
      return {
        uidValidity: Number(answer.uidValidity ?? 0),
        uidNext: answer.uidNext ?? 0,
        messages: answer.messages ?? 0,
        unseen: answer.unseen,
        highestModseq: answer.highestModseq === undefined ? undefined : String(answer.highestModseq),
      };
    } catch (error) {
      throw failureOf(error);
    } finally {
      client.close();
    }
  }

  public async preview(user: string, password: string, sinceUid: number): Promise<MailPreview | undefined> {
    const client = this.client(user, password, false);
    try {
      await client.connect();
      await client.mailboxOpen(INBOX, { readOnly: true });
      const found = await newest(client, sinceUid);
      await client.logout();
      return found;
    } catch (error) {
      throw failureOf(error);
    } finally {
      client.close();
    }
  }

  public async watch(user: string, password: string, events: MailWatchEvents): Promise<MailWatch> {
    const client = this.client(user, password, true);
    let closing = false;
    client.on('exists', ({ count, prevCount }: { count: number; prevCount: number }) => {
      if (count > prevCount) events.onNew(count - prevCount);
      else events.onOther();
    });
    client.on('expunge', () => {
      events.onOther();
    });
    client.on('flags', () => {
      events.onOther();
    });
    client.on('close', () => {
      if (!closing) events.onClosed(new ImapFailure('failed', 'The mail server closed the connection.'));
    });
    try {
      await client.connect();
      const mailbox = await client.mailboxOpen(INBOX, { readOnly: true });
      const snapshot: MailSnapshot = {
        uidValidity: Number(mailbox.uidValidity),
        uidNext: mailbox.uidNext,
        messages: mailbox.exists,
        unseen: undefined,
        highestModseq: mailbox.highestModseq === undefined ? undefined : String(mailbox.highestModseq),
      };
      return {
        snapshot,
        preview: async (sinceUid) => {
          try {
            return await newest(client, sinceUid);
          } catch (error) {
            throw failureOf(error);
          }
        },
        close: async () => {
          closing = true;
          await client.logout().catch(() => undefined);
          client.close();
        },
      };
    } catch (error) {
      closing = true;
      client.close();
      throw failureOf(error);
    }
  }

  private client(user: string, password: string, keepOpen: boolean): ImapFlow {
    const { host, port, security, rejectUnauthorized } = this.settings;
    const connectMs = this.settings.connectTimeoutMs ?? DEFAULT_CONNECT_MS;
    const client = new ImapFlow({
      host,
      port,
      secure: security === 'implicit',
      doSTARTTLS: security === 'starttls',
      auth: { user, pass: password },
      tls: { rejectUnauthorized, minVersion: 'TLSv1.2' },
      logger: false,
      // A short connection never idles; a watching one idles for as long as nothing else is asked of it.
      disableAutoIdle: !keepOpen,
      ...(keepOpen ? { autoIdleDelay: SECOND_MS, maxIdleTime: IDLE_RESTART_MS } : {}),
      connectionTimeout: connectMs,
      greetingTimeout: connectMs,
      socketTimeout: keepOpen ? 15 * MINUTE_MS : 2 * MINUTE_MS,
    });
    // A dropped connection is reported by the running call or by the close event; without a listener the event would crash the process.
    client.on('error', () => undefined);
    return client;
  }
}

async function newest(client: ImapFlow, sinceUid: number): Promise<MailPreview | undefined> {
  let best: MailPreview | undefined;
  // `n:*` always includes the last message, even when it is older than n, so older ones are skipped by uid.
  for await (const message of client.fetch(`${Math.max(1, sinceUid)}:*`, { uid: true, envelope: true }, { uid: true })) {
    if (message.uid < sinceUid || (best !== undefined && message.uid <= best.uid)) continue;
    const sender = message.envelope?.from?.[0];
    best = {
      uid: message.uid,
      from: clip(sender?.name || sender?.address, MAX_PREVIEW_SENDER_CHARS),
      subject: clip(message.envelope?.subject, MAX_PREVIEW_SUBJECT_CHARS),
    };
  }
  return best;
}
