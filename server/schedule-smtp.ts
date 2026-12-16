import { Readable } from 'node:stream';
import SMTPConnection, { type SMTPConnectionOptions } from 'nodemailer/lib/smtp-connection';

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const SMTP_TEMPORARY_MIN = 400;
const SMTP_TEMPORARY_MAX = 499;
const MAX_REASON_CHARS = 200;

export interface SmtpSettings {
  readonly host: string;
  readonly port: number;
  /**
   * `implicit`: TLS from the first byte (port 465). `starttls`: the connection must upgrade to TLS before anything secret
   * is sent, or the attempt fails. `none` exists only so tests can talk to an in-process server; the configuration never produces it.
   */
  readonly security: 'implicit' | 'starttls' | 'none';
  /** Check the server certificate. Switched off only by the development escape hatch SMTP_TLS_REJECT_UNAUTHORIZED=false. */
  readonly rejectUnauthorized: boolean;
  /** Give up connecting, and waiting for the greeting, after this long. */
  readonly connectTimeoutMs?: number;
  /** Give up when the server says nothing for this long. */
  readonly idleTimeoutMs?: number;
}

/**
 * Why a send or a login check failed:
 * - `auth`: the server refused the user name or app password.
 * - `unreachable`: nothing was sent and it may work later (connection refused, a timeout while connecting, a 4xx answer
 *   such as greylisting, all before the message itself was offered). Safe to try again.
 * - `rejected`: the server refused and nothing was delivered: a final answer, or an answer to the finished transfer that says the message was not taken.
 * - `unsure`: the message was being transferred when the connection failed, or the end of the transfer was never answered.
 *   The server may or may not have accepted it, so it must never be sent again automatically.
 */
export type SmtpFailureKind = 'auth' | 'unreachable' | 'rejected' | 'unsure';

export class SmtpFailure extends Error {
  public readonly kind: SmtpFailureKind;
  /** SMTP reply code when the server gave one. */
  public readonly code: number | undefined;

  public constructor(kind: SmtpFailureKind, message: string, code?: number) {
    super(message);
    this.name = 'SmtpFailure';
    this.kind = kind;
    this.code = code;
  }
}

export interface OutgoingMessage {
  readonly user: string;
  readonly password: string;
  readonly from: string;
  readonly recipients: readonly string[];
  readonly raw: Buffer;
}

export interface SendResult {
  /** Recipients the server refused while taking the message for the others. Empty when everyone was accepted. */
  readonly refused: readonly string[];
}

/** The seam between the scheduler and a mail server. Both methods reject with SmtpFailure. */
export interface MailTransport {
  /** Opens a connection and authenticates, nothing else. No message is sent. */
  verify(user: string, password: string): Promise<void>;
  send(message: OutgoingMessage): Promise<SendResult>;
}

interface NodemailerFailure {
  readonly code?: unknown;
  readonly responseCode?: unknown;
  readonly response?: unknown;
}

/** The message as a stream that notices when the connection first asks for it, which only happens once the server has agreed to receive it. */
class OfferedMessage extends Readable {
  public offered = false;
  private readonly content: Buffer;

  public constructor(content: Buffer) {
    super();
    this.content = content;
  }

  public override _read(): void {
    this.offered = true;
    this.push(this.content);
    this.push(null);
  }
}

/**
 * Turns what nodemailer reports into a SmtpFailure. `offered` says whether the message body had started to be
 * transferred: before that, nothing can have been delivered, whatever went wrong. Server text is cut to one short line.
 */
export function classifySmtpError(error: unknown, offered: boolean): SmtpFailure {
  const info: NodemailerFailure = typeof error === 'object' && error !== null ? error : {};
  const code = typeof info.code === 'string' ? info.code : '';
  const reply = typeof info.responseCode === 'number' ? info.responseCode : undefined;
  const reason = firstLine(info.response);
  if (code === 'EAUTH') return new SmtpFailure('auth', 'The mail server refused the app password.', reply);
  if (code === 'ETLS' || code === 'ESTARTTLS') {
    return new SmtpFailure('rejected', 'The mail server does not offer a secure connection this server accepts, so nothing was sent.', reply);
  }
  if (!offered) {
    if (reply === undefined) return new SmtpFailure('unreachable', 'The mail server could not be reached.');
    if (reply >= SMTP_TEMPORARY_MIN && reply <= SMTP_TEMPORARY_MAX) return new SmtpFailure('unreachable', `The mail server asked to try again later${reason}.`, reply);
    return new SmtpFailure('rejected', `The mail server refused the message${reason}.`, reply);
  }
  // The server answered after the whole message was offered. Both 4xx and 5xx mean it did not take the message.
  if (code === 'EMESSAGE' && reply !== undefined) return new SmtpFailure('rejected', `The mail server did not accept the message${reason}.`, reply);
  return new SmtpFailure('unsure', 'The connection to the mail server was lost while sending, so it is not certain the message was sent.', reply);
}

function firstLine(response: unknown): string {
  if (typeof response !== 'string') return '';
  // Server text can name addresses and is only ever shown to the person who sent the message; keep it short and plain.
  // eslint-disable-next-line no-control-regex -- strip control characters from server text
  const line = (response.split('\n')[0] ?? '').replace(/^\d{3}[ -]/, '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_REASON_CHARS);
  return line === '' ? '' : ` (${line})`;
}

/** SMTP submission through nodemailer's connection class. Opens a fresh connection per call and always closes it. */
export class NodemailerTransport implements MailTransport {
  private readonly settings: SmtpSettings;

  public constructor(settings: SmtpSettings) {
    this.settings = settings;
  }

  public async verify(user: string, password: string): Promise<void> {
    await this.session(user, password, () => Promise.resolve(undefined), false);
  }

  public send(message: OutgoingMessage): Promise<SendResult> {
    const content = new OfferedMessage(message.raw);
    return this.session(
      message.user,
      message.password,
      (connection, step) =>
        step<{ rejected?: string[] }>((done) => {
          connection.send({ from: message.from, to: [...message.recipients] }, content, done);
        }).then((info) => ({ refused: Array.isArray(info.rejected) ? info.rejected : [] })),
      () => content.offered,
    );
  }

  private async session<T>(
    user: string,
    password: string,
    work: (connection: SMTPConnection, step: <R>(call: (done: (error: Error | null, value?: R) => void) => void) => Promise<R>) => Promise<T>,
    offered: boolean | (() => boolean),
  ): Promise<T> {
    const { host, port, security, rejectUnauthorized } = this.settings;
    const options: SMTPConnectionOptions = {
      host,
      port,
      secure: security === 'implicit',
      requireTLS: security === 'starttls',
      ignoreTLS: security === 'none',
      tls: { rejectUnauthorized, minVersion: 'TLSv1.2' },
      connectionTimeout: this.settings.connectTimeoutMs ?? 15 * SECOND_MS,
      greetingTimeout: this.settings.connectTimeoutMs ?? 15 * SECOND_MS,
      socketTimeout: this.settings.idleTimeoutMs ?? 2 * MINUTE_MS,
      logger: false,
    };
    const connection = new SMTPConnection(options);
    // Socket errors arrive as events; whichever step is running when one arrives fails with it.
    const broken = new Promise<never>((_resolve, reject) => {
      connection.on('error', reject);
    });
    broken.catch(() => undefined);
    const step = <R>(call: (done: (error: Error | null, value?: R) => void) => void): Promise<R> =>
      Promise.race([
        new Promise<R>((resolve, reject) => {
          call((error, value) => {
            if (error) reject(error);
            else resolve(value as R);
          });
        }),
        broken,
      ]);
    try {
      await step<undefined>((done) => {
        connection.connect(() => {
          done(null, undefined);
        });
      });
      await step<undefined>((done) => {
        connection.login({ user, pass: password }, (error) => {
          done(error ?? null, undefined);
        });
      });
      return await work(connection, step);
    } catch (error) {
      throw classifySmtpError(error, typeof offered === 'function' ? offered() : offered);
    } finally {
      connection.close();
    }
  }
}
