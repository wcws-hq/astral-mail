/**
 * Typed client for the phone sync account routes of the Astral server (/api/mobile/exchange-profile). The server makes a
 * dedicated mailcow app password that is limited to Exchange ActiveSync, puts it into an iOS configuration profile held
 * in memory, and hands out a one-time download path. The password is never in any JSON answer: this client never sees it.
 */
import { getApi } from '@/core/runtime';
import { ApiError, SessionEndedError, describeError, isOfflineError } from '@/core/errors';

/** One of the person's phone sync app passwords in mailcow. The password itself is never returned. */
export interface PhonePassword {
  id: number;
  name: string;
}

export interface ExchangeStatus {
  /** The Exchange host the profile uses. */
  host: string;
  ssl: boolean;
  passwords: PhonePassword[];
  /** How many phone sync passwords one mailbox may have at the same time. */
  max: number;
}

export interface ExchangeProfile {
  /** Path on the server of the one-time download of the profile; open it in Safari. */
  path: string;
  expiresInSeconds: number;
  password: PhonePassword;
}

export type ExchangeFailure =
  'limit' | 'key-refused' | 'unavailable' | 'rate-limited' | 'offline' | 'unsupported' | 'not-found' | 'other';

/** A failed request, with the cause sorted and worded for a person. */
export class ExchangeError extends Error {
  readonly kind: ExchangeFailure;

  constructor(kind: ExchangeFailure, message: string) {
    super(message);
    this.name = 'ExchangeError';
    this.kind = kind;
  }
}

const WORDS = {
  limit:
    'This mailbox already has as many phone sync accounts as it is allowed. Remove one in the list below, then try again.',
  keyRefused:
    'The server cannot create phone sync accounts right now: its connection to the mail system is not set up for it. An administrator needs to check it.',
  unavailable: 'The mail system did not answer properly. Try again in a moment.',
  refused:
    'The mail system did not create the password. Its password rules or the settings of your account may not allow it.',
  rateLimited: 'Too many tries in a short time. Wait a while and try again.',
  offline: 'The server could not be reached. Check your connection and try again.',
  unsupported: 'This mail server does not offer phone sync accounts yet.',
  notFound: 'That password is already gone.',
} as const;

/** Where a 404 means "this server has no such feature" and where it means "no such password". */
type NotFound = 'unsupported' | 'not-found';

function classify(error: unknown, notFound: NotFound): ExchangeError {
  if (isOfflineError(error)) return new ExchangeError('offline', WORDS.offline);
  if (error instanceof ApiError) {
    if (error.status === 404) {
      return notFound === 'not-found'
        ? new ExchangeError('not-found', WORDS.notFound)
        : new ExchangeError('unsupported', WORDS.unsupported);
    }
    if (error.status === 501) return new ExchangeError('unsupported', WORDS.unsupported);
    if (error.code === 'exchange_limit') return new ExchangeError('limit', WORDS.limit);
    if (error.status === 429) return new ExchangeError('rate-limited', WORDS.rateLimited);
    if (error.code === 'mailcow_key_refused' || error.code === 'mailcow_key_read_only') {
      return new ExchangeError('key-refused', WORDS.keyRefused);
    }
    if (error.code === 'mailcow_refused') return new ExchangeError('unavailable', WORDS.refused);
    if (error.status >= 500) return new ExchangeError('unavailable', WORDS.unavailable);
  }
  return new ExchangeError('other', describeError(error));
}

/** Runs a request and gives back only typed failures. A session that ended is the app's business, not this screen's. */
async function call<T>(notFound: NotFound, request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    if (error instanceof SessionEndedError) throw error;
    throw classify(error, notFound);
  }
}

/** What an answer may hold before it is checked: every field is looked at with `typeof` before it is used. */
type Unchecked<T> = { [K in keyof T]?: unknown } | null;

function checkedPassword(value: unknown): PhonePassword | null {
  const candidate = value as Unchecked<PhonePassword> | undefined;
  if (typeof candidate?.id !== 'number' || !Number.isInteger(candidate.id)) return null;
  if (typeof candidate.name !== 'string') return null;
  return { id: candidate.id, name: candidate.name };
}

function malformed(): ExchangeError {
  return new ExchangeError('other', 'The server answered in a way this version of the app does not understand.');
}

const BASE = '/api/mobile/exchange-profile';

export function fetchExchangeStatus(): Promise<ExchangeStatus> {
  return call('unsupported', async () => {
    const body = await getApi().request<Unchecked<ExchangeStatus>>(BASE);
    if (typeof body?.host !== 'string' || typeof body.ssl !== 'boolean' || typeof body.max !== 'number') {
      throw malformed();
    }
    if (!Array.isArray(body.passwords)) throw malformed();
    const passwords: PhonePassword[] = [];
    for (const entry of body.passwords) {
      const password = checkedPassword(entry);
      if (password === null) throw malformed();
      passwords.push(password);
    }
    return { host: body.host, ssl: body.ssl, max: body.max, passwords };
  });
}

/** Makes the app password and the profile. The profile is downloaded from `path`, once, within `expiresInSeconds`. */
export function createExchangeProfile(): Promise<ExchangeProfile> {
  return call('unsupported', async () => {
    const body = await getApi().request<Unchecked<ExchangeProfile>>(BASE, { method: 'POST' });
    const password = checkedPassword(body?.password);
    if (typeof body?.path !== 'string' || !body.path.startsWith('/') || typeof body.expiresInSeconds !== 'number') {
      throw malformed();
    }
    if (password === null) throw malformed();
    return { path: body.path, expiresInSeconds: body.expiresInSeconds, password };
  });
}

/** Revokes one of the person's phone sync passwords in mailcow; the Exchange account that uses it stops working. */
export function revokeExchangePassword(id: number): Promise<void> {
  return call('not-found', async () => {
    await getApi().request(`${BASE}/${String(id)}`, { method: 'DELETE' });
  });
}
