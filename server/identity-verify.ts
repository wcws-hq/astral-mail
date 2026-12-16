import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import MailComposer from 'nodemailer/lib/mail-composer';
import { parseMailbox } from './schedule-message.ts';
import { readLimited, type SogoReader } from './schedule-source.ts';
import { SmtpFailure, type MailTransport } from './schedule-smtp.ts';
import type { Session } from './sessions.ts';
import { resolveSogoPath } from './sogo-path.ts';
import type { LoginThrottle } from './throttle.ts';

/** How long an emailed code can be used. */
export const CODE_LIFETIME_MS = 15 * 60_000;
/** Wrong codes allowed for one emailed code; the fifth wrong one throws the code away. */
export const MAX_CODE_ATTEMPTS = 5;
/** How long a "verified" proof stays good: long enough to finish the dialog and save, short enough that it cannot be kept around. */
export const PROOF_LIFETIME_MS = 30 * 60_000;
/** Shortest time between two codes for one person, which is also what the dialog waits before offering "Send a new code". */
export const RESEND_AFTER_MS = 60_000;
/** Codes per hour: for one person, to one address (whoever asked), and for the whole server. They bound the mail this feature can make anyone send. */
export const HOURLY_LIMITS = { perUser: 5, perAddress: 3, global: 100 } as const;

const HOUR_MS = 3_600_000;
const CODE_DIGITS = 6;
const CODE_FORMAT = /^\d{6}$/;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const THROTTLE_CLIENT = 'identity-verify';
const CODE_KEY_CONTEXT = 'astral-identity-code-v1';
const PROOF_KEY_CONTEXT = 'astral-identity-proof-v1';
/** SOGo writes the addresses of the signed-in user's mailbox, its aliases and alias domains into its Preferences page as `var defaultEmailAddresses = [...]` (UIxPreferences.m, allEmails). */
const DEFAULT_ADDRESSES = /^[ \t]*var defaultEmailAddresses = (.*?);?[ \t]*$/m;

export interface Proof {
  /** Opaque and signed: it names the person, the address and how it was verified, and stops working at `expiresAt`. */
  readonly token: string;
  /** Milliseconds since 1970. */
  readonly expiresAt: number;
}

export type StartRefusal = 'invalid_address' | 'no_background_access' | 'background_access_rejected' | 'mail_unreachable' | 'send_refused';
export type ConfirmRefusal = 'invalid_address' | 'invalid_code' | 'no_code' | 'expired' | 'too_many_attempts';

export type StartResult =
  | { readonly ok: true; readonly status: 'not_required'; readonly proof: Proof }
  | { readonly ok: true; readonly status: 'sent'; readonly expiresAt: number; readonly resendAfterMs: number }
  | { readonly ok: false; readonly reason: StartRefusal }
  | { readonly ok: false; readonly reason: 'rate_limited'; readonly retryAfterSeconds: number };

export type ConfirmResult =
  | { readonly ok: true; readonly proof: Proof }
  | { readonly ok: false; readonly reason: ConfirmRefusal }
  | { readonly ok: false; readonly reason: 'wrong_code'; readonly attemptsLeft: number };

/** What the verifier needs of the stored app password (the scheduled-send credential): whether there is a usable one, and its value. */
interface BackgroundAccess {
  credential(user: string): { readonly readable: boolean; readonly rejected: boolean } | undefined;
  readPassword(user: string): string | undefined;
}

export interface IdentityVerifierOptions {
  /** SESSION_SECRET: keys the code hashes and the signature of proofs. Never stored or sent anywhere. */
  readonly secret: string;
  readonly access: BackgroundAccess;
  /** The mail server submission the scheduled send uses. Only `send` is used. */
  readonly mail: Pick<MailTransport, 'send'>;
  /** The signed-in person's SOGo session, to read which addresses the mailbox already owns. */
  readonly sogo: SogoReader;
  /** The login limits shared with every other use of an app password, so a revoked one cannot get this server's address banned by mailcow. */
  readonly throttle: LoginThrottle;
  readonly now?: () => number;
  /** Makes the six digits. Tests give fixed ones. */
  readonly newCode?: () => string;
}

interface PendingCode {
  /** HMAC of the person, the address and the code. The code itself is never kept. */
  readonly hash: Buffer;
  readonly expiresAt: number;
  attemptsLeft: number;
}

interface ProofClaims {
  /** The person (lower case mailbox login). */
  readonly u: string;
  /** The address (lower case). */
  readonly a: string;
  /** How it was verified: the mailbox already owns it, or the person entered the emailed code. */
  readonly m: 'mailcow' | 'code';
  /** Expiry in milliseconds since 1970. */
  readonly e: number;
}

/** Timestamps per key, kept for one window: how many events a key may have in it, and when the next one is allowed. */
class SlidingWindow {
  private readonly hits = new Map<string, number[]>();
  private readonly limit: number;
  private readonly windowMs: number;

  public constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  /** 0 when `key` may have another event now, otherwise how many milliseconds until it may. */
  public wait(key: string, now: number): number {
    const recent = this.recent(key, now);
    return recent.length < this.limit ? 0 : (recent[0] ?? now) + this.windowMs - now;
  }

  public record(key: string, now: number): void {
    this.hits.set(key, [...this.recent(key, now), now]);
  }

  /** Forgets keys with nothing left in the window, so the map cannot grow without end. */
  public sweep(now: number): void {
    for (const key of [...this.hits.keys()]) this.recent(key, now);
  }

  private recent(key: string, now: number): number[] {
    const kept = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
    if (kept.length === 0) this.hits.delete(key);
    else this.hits.set(key, kept);
    return kept;
  }
}

const GLOBAL_KEY = '*';

/**
 * Proves that a person controls an email address they want to use as a From address: a short code is emailed to the
 * address and the person types it back. What comes out is a signed, short-lived proof the web page needs before it lets
 * the identity be saved.
 *
 * What this does and does not do: SOGo saves the identity straight from the browser, so nothing here can stop an
 * identity from being saved without it, and mailcow, not this server, decides who may send as which address. The proof
 * is how this app's own page holds a person to the check; see "Identity verification" in docs/reference.md.
 *
 * Everything lives in memory, like sessions: a restart forgets the codes (the person asks for a new one) and proofs
 * stay valid until they expire, because they are signed rather than stored.
 */
export class IdentityVerifier {
  private readonly options: IdentityVerifierOptions;
  private readonly now: () => number;
  private readonly codeKey: Buffer;
  private readonly proofKey: Buffer;
  private readonly pending = new Map<string, PendingCode>();
  private readonly cooldown = new SlidingWindow(1, RESEND_AFTER_MS);
  private readonly perUser = new SlidingWindow(HOURLY_LIMITS.perUser, HOUR_MS);
  private readonly perAddress = new SlidingWindow(HOURLY_LIMITS.perAddress, HOUR_MS);
  private readonly everyone = new SlidingWindow(HOURLY_LIMITS.global, HOUR_MS);

  public constructor(options: IdentityVerifierOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.codeKey = createHmac('sha256', options.secret).update(CODE_KEY_CONTEXT).digest();
    this.proofKey = createHmac('sha256', options.secret).update(PROOF_KEY_CONTEXT).digest();
  }

  /**
   * Starts verifying `rawAddress` for this person. An address the mailbox already owns (its own address, an alias) needs
   * no code and gets its proof at once. Any other gets a code by email, sent with the person's own app password.
   */
  public async start(session: Session, rawAddress: string): Promise<StartResult> {
    const address = canonicalAddress(rawAddress);
    const sender = parseMailbox(session.username);
    if (address === undefined) return { ok: false, reason: 'invalid_address' };
    const user = session.username.trim().toLowerCase();
    const key = `${user}\0${address}`;
    if ((await this.ownAddresses(session)).has(address)) return { ok: true, status: 'not_required', proof: this.issueProof(user, address, 'mailcow') };

    // From here to the send there is no await, so two requests cannot both pass a limit before either is counted.
    const access = this.options.access.credential(user);
    const password = this.options.access.readPassword(user);
    if (sender === undefined || access === undefined || !access.readable || password === undefined) return { ok: false, reason: 'no_background_access' };
    if (access.rejected) return { ok: false, reason: 'background_access_rejected' };
    const now = this.now();
    this.sweep(now);
    const waitMs = Math.max(this.cooldown.wait(user, now), this.perUser.wait(user, now), this.perAddress.wait(address, now), this.everyone.wait(GLOBAL_KEY, now));
    if (waitMs > 0) return { ok: false, reason: 'rate_limited', retryAfterSeconds: Math.ceil(waitMs / 1000) };
    const slot = this.options.throttle.reserve(THROTTLE_CLIENT, user);
    if (!slot.allowed) return { ok: false, reason: 'rate_limited', retryAfterSeconds: slot.retryAfterSeconds };
    for (const limiter of [this.cooldown, this.perUser]) limiter.record(user, now);
    this.perAddress.record(address, now);
    this.everyone.record(GLOBAL_KEY, now);

    const code = (this.options.newCode ?? randomCode)();
    this.pending.set(key, { hash: this.hashCode(user, address, code), expiresAt: now + CODE_LIFETIME_MS, attemptsLeft: MAX_CODE_ATTEMPTS });
    let authRefused = false;
    try {
      await this.options.mail.send({ user, password, from: sender.address, recipients: [address], raw: await codeMessage(sender.address, address, code, now) });
    } catch (error) {
      this.pending.delete(key);
      authRefused = error instanceof SmtpFailure && error.kind === 'auth';
      return { ok: false, reason: failureReason(error) };
    } finally {
      // A refused app password counts as a failed login at mailcow, so that slot stays counted.
      if (!authRefused) slot.release();
    }
    return { ok: true, status: 'sent', expiresAt: now + CODE_LIFETIME_MS, resendAfterMs: RESEND_AFTER_MS };
  }

  /** Checks a code the person typed. A right code gives the proof and is used up; a wrong one costs one of five tries. */
  public confirm(session: Session, rawAddress: string, rawCode: string): ConfirmResult {
    const address = canonicalAddress(rawAddress);
    if (address === undefined) return { ok: false, reason: 'invalid_address' };
    if (!CODE_FORMAT.test(rawCode)) return { ok: false, reason: 'invalid_code' };
    const user = session.username.trim().toLowerCase();
    const key = `${user}\0${address}`;
    const now = this.now();
    const entry = this.pending.get(key);
    if (entry === undefined) return { ok: false, reason: 'no_code' };
    if (entry.expiresAt <= now) {
      this.pending.delete(key);
      return { ok: false, reason: 'expired' };
    }
    if (timingSafeEqual(entry.hash, this.hashCode(user, address, rawCode))) {
      this.pending.delete(key);
      return { ok: true, proof: this.issueProof(user, address, 'code') };
    }
    entry.attemptsLeft -= 1;
    if (entry.attemptsLeft > 0) return { ok: false, reason: 'wrong_code', attemptsLeft: entry.attemptsLeft };
    this.pending.delete(key);
    return { ok: false, reason: 'too_many_attempts' };
  }

  /** Whether `token` is a proof this server issued, for this person and this address, that has not run out. */
  public checkProof(session: Session, rawAddress: string, token: string): boolean {
    const address = canonicalAddress(rawAddress);
    const parts = token.split('.');
    const [body, signature] = parts;
    if (address === undefined || parts.length !== 2 || body === undefined || signature === undefined) return false;
    const expected = createHmac('sha256', this.proofKey).update(body).digest();
    const given = Buffer.from(signature, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
    try {
      const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<ProofClaims>;
      return claims.u === session.username.trim().toLowerCase() && claims.a === address && typeof claims.e === 'number' && claims.e > this.now();
    } catch {
      return false;
    }
  }

  private issueProof(user: string, address: string, method: ProofClaims['m']): Proof {
    const claims: ProofClaims = { u: user, a: address, m: method, e: this.now() + PROOF_LIFETIME_MS };
    const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const signature = createHmac('sha256', this.proofKey).update(body).digest('base64url');
    return { token: `${body}.${signature}`, expiresAt: claims.e };
  }

  /** Bound to the person and the address: a code for one pair never checks out for another. */
  private hashCode(user: string, address: string, code: string): Buffer {
    return createHmac('sha256', this.codeKey).update(`${user}\0${address}\0${code}`).digest();
  }

  private sweep(now: number): void {
    for (const [key, entry] of this.pending) if (entry.expiresAt <= now) this.pending.delete(key);
    for (const limiter of [this.cooldown, this.perUser, this.perAddress, this.everyone]) limiter.sweep(now);
  }

  /**
   * The addresses mailcow already lets this mailbox send from: the login, and what SOGo lists as the mailbox's own
   * addresses. When SOGo cannot be read the list is just the login, so the address is verified by code like any other.
   */
  private async ownAddresses(session: Session): Promise<ReadonlySet<string>> {
    const own = new Set([session.username.trim().toLowerCase()]);
    const resolved = resolveSogoPath('me/Preferences', session.username);
    if (!resolved.ok) return own;
    try {
      const response = await this.options.sogo.request(session, { method: 'GET', path: resolved.path, headers: { accept: 'text/html' } });
      if (response.status !== 200) {
        void response.body?.cancel();
        return own;
      }
      for (const address of defaultEmailAddresses((await readLimited(response, MAX_PAGE_BYTES)).toString('utf8'))) own.add(address.trim().toLowerCase());
    } catch {
      // SOGo did not answer or the page was too large: nothing more is known to be the mailbox's own.
    }
    return own;
  }
}

/** The address in lower case, or undefined when it is not one plain address (no name part, nothing around it). */
function canonicalAddress(raw: string): string | undefined {
  const mailbox = parseMailbox(raw);
  return mailbox === undefined || mailbox.name !== '' || /[<>]/.test(raw) ? undefined : mailbox.address.toLowerCase();
}

function randomCode(): string {
  return String(randomInt(0, 10 ** CODE_DIGITS)).padStart(CODE_DIGITS, '0');
}

function defaultEmailAddresses(page: string): string[] {
  const literal = DEFAULT_ADDRESSES.exec(page)?.[1];
  if (literal === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(literal);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function failureReason(error: unknown): 'background_access_rejected' | 'mail_unreachable' | 'send_refused' {
  if (!(error instanceof SmtpFailure)) return 'mail_unreachable';
  if (error.kind === 'auth') return 'background_access_rejected';
  return error.kind === 'unreachable' ? 'mail_unreachable' : 'send_refused';
}

/** The message: plain text, from the person's own mailbox to the address being checked. */
function codeMessage(from: string, to: string, code: string, sentAt: number): Promise<Buffer> {
  const minutes = CODE_LIFETIME_MS / 60_000;
  const text = [
    `Your Astral Mail verification code is ${code}`,
    '',
    `Someone signed in to Astral Mail as ${from} and asked to use this address (${to}) as a From address.`,
    `Enter the code there within ${minutes} minutes to confirm that the address is theirs.`,
    '',
    'If you did not expect this, ignore this message. Nothing changes unless the code is entered.',
    '',
  ].join('\n');
  return new MailComposer({
    from: { name: '', address: from },
    to: { name: '', address: to },
    subject: 'Confirm this address for Astral Mail',
    text,
    date: new Date(sentAt),
    headers: { 'Auto-Submitted': 'auto-generated' },
  })
    .compile()
    .build();
}
