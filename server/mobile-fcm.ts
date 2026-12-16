import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import type { FcmConfig } from './mobile-config.ts';
import { syncFields, type PushMessage, type PushOutcome, type PushProvider } from './mobile-push.ts';

const DEFAULT_ENDPOINT = 'https://fcm.googleapis.com';
const MESSAGING_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
/** Google: an assertion is valid for at most one hour after it was issued. */
const ASSERTION_LIFETIME_S = 3_600;
const EXPIRY_MARGIN_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_RETRY_AFTER_MS = 5 * 60_000;
/** FCM: use exponential backoff with a minimum initial delay of one minute after QUOTA_EXCEEDED. */
const QUOTA_BACKOFF_MS = 60_000;
/** An access token this young that is refused is a problem with the service account, not an expired token. */
const FRESH_TOKEN_MS = 5_000;

export interface FcmOptions {
  readonly config: FcmConfig;
  /** The FCM host. Tests point it at a local server; the configuration never sets it. */
  readonly endpoint?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}

type Access = { readonly ok: true; readonly value: string } | { readonly ok: false; readonly outcome: PushOutcome };

interface CachedToken {
  readonly value: string;
  readonly mintedAt: number;
  readonly expiresAt: number;
}

/**
 * Push through Firebase Cloud Messaging's HTTP v1 API, written from Google's documentation (see docs/mobile-server.md): a service
 * account signs a JWT (RS256) that is exchanged at its token_uri for a short-lived OAuth access token with the
 * firebase.messaging scope, and each push is POST /v1/projects/<project>/messages:send with `Authorization: Bearer`. Only node:crypto
 * and fetch are used; there is no SDK. The private key is read once, never logged and never leaves this class.
 */
export class FcmProvider implements PushProvider {
  private readonly config: FcmConfig;
  private readonly key: KeyObject;
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private cached: CachedToken | undefined;
  private minting: Promise<Access> | undefined;

  public constructor(options: FcmOptions) {
    this.config = options.config;
    this.key = createPrivateKey(options.config.privateKey);
    this.endpoint = options.endpoint ?? DEFAULT_ENDPOINT;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  public async send(token: string, message: PushMessage): Promise<PushOutcome> {
    const access = await this.accessToken();
    if (!access.ok) return access.outcome;
    let response: Response;
    try {
      response = await this.fetchImpl(new URL(`/v1/projects/${encodeURIComponent(this.config.projectId)}/messages:send`, this.endpoint), {
        method: 'POST',
        headers: { authorization: `Bearer ${access.value}`, 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ message: fcmMessage(token, message) }),
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return { kind: 'retry', afterMs: undefined, reason: 'unreachable' };
    }
    const text = await readCapped(response);
    return this.outcome(response.status, response.headers.get('retry-after'), text);
  }

  public close(): Promise<void> {
    return Promise.resolve();
  }

  private outcome(status: number, retryAfter: string | null, text: string): PushOutcome {
    if (status === 200) return { kind: 'delivered' };
    const error = parseError(text);
    // FCM: UNREGISTERED (404) means the token is no longer valid; SENDER_ID_MISMATCH (403) that it belongs to another project.
    if (error.code === 'UNREGISTERED' || error.code === 'SENDER_ID_MISMATCH' || status === 404 || (status === 400 && error.tokenViolation)) return { kind: 'invalid_token' };
    if (status === 401) {
      if (this.cached !== undefined && this.now() - this.cached.mintedAt > FRESH_TOKEN_MS) {
        this.cached = undefined;
        return { kind: 'retry', afterMs: 0, reason: 'access_token_refused' };
      }
      return { kind: 'misconfigured', reason: error.code === '' ? 'unauthenticated' : error.code };
    }
    if (status === 403) return { kind: 'misconfigured', reason: error.code === '' ? 'permission_denied' : error.code };
    if (status === 429) return { kind: 'retry', afterMs: waitOf(retryAfter) ?? QUOTA_BACKOFF_MS, reason: error.code === '' ? 'quota_exceeded' : error.code };
    if (status >= 500) return { kind: 'retry', afterMs: waitOf(retryAfter), reason: error.code === '' ? `http_${status}` : error.code };
    return { kind: 'rejected', reason: error.code === '' ? `http_${status}` : error.code };
  }

  /** An access token, from the cache or from one exchange that every waiting push shares. */
  private accessToken(): Promise<Access> {
    const { cached } = this;
    if (cached !== undefined && cached.expiresAt - this.now() > EXPIRY_MARGIN_MS) return Promise.resolve({ ok: true, value: cached.value });
    this.minting ??= this.mint().finally(() => {
      this.minting = undefined;
    });
    return this.minting;
  }

  private async mint(): Promise<Access> {
    const issuedAt = Math.floor(this.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(this.config.privateKeyId === undefined ? {} : { kid: this.config.privateKeyId }) })).toString('base64url');
    const claims = Buffer.from(
      JSON.stringify({ iss: this.config.clientEmail, scope: MESSAGING_SCOPE, aud: this.config.tokenUri, iat: issuedAt, exp: issuedAt + ASSERTION_LIFETIME_S }),
    ).toString('base64url');
    const assertion = `${header}.${claims}.${sign('sha256', Buffer.from(`${header}.${claims}`), this.key).toString('base64url')}`;
    let response: Response;
    try {
      response = await this.fetchImpl(this.config.tokenUri, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: GRANT_TYPE, assertion }).toString(),
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return { ok: false, outcome: { kind: 'retry', afterMs: undefined, reason: 'oauth_unreachable' } };
    }
    const text = await readCapped(response);
    if (response.status === 429 || response.status >= 500) return { ok: false, outcome: { kind: 'retry', afterMs: waitOf(response.headers.get('retry-after')), reason: `oauth_http_${response.status}` } };
    const answer = parseToken(text);
    if (response.status !== 200 || answer === undefined) return { ok: false, outcome: { kind: 'misconfigured', reason: `oauth_http_${response.status}` } };
    const now = this.now();
    this.cached = { value: answer.accessToken, mintedAt: now, expiresAt: now + answer.expiresInS * 1000 };
    return { ok: true, value: answer.accessToken };
  }
}

/** The request body of one push. `data` values must be strings (FCM), and `ttl` is a duration such as "900s". */
function fcmMessage(token: string, message: PushMessage): Record<string, unknown> {
  const fields = syncFields(message);
  const data: Record<string, string> = { v: String(fields.v), sync: fields.sync, ...(fields.count === undefined ? {} : { count: String(fields.count) }) };
  const alert = message.mode === 'alert' ? message.alert : undefined;
  return {
    token,
    data,
    android: {
      // FCM: normal priority suits new mail and data to sync; high priority wakes the phone for something the person must see now.
      priority: alert ? 'HIGH' : 'NORMAL',
      // At most four collapse keys may be in use at once; the three kinds of change are three keys.
      collapse_key: message.hint,
      ttl: `${message.ttlSeconds}s`,
      ...(alert ? { notification: { title: alert.title, ...(alert.body === undefined ? {} : { body: alert.body }), channel_id: message.hint, tag: message.hint } } : {}),
    },
  };
}

interface ParsedError {
  readonly code: string;
  /** A BadRequest detail names the token as the invalid field. */
  readonly tokenViolation: boolean;
}

function parseError(text: string): ParsedError {
  let code = '';
  let tokenViolation = false;
  try {
    const parsed: unknown = JSON.parse(text);
    const error = typeof parsed === 'object' && parsed !== null && 'error' in parsed ? parsed.error : undefined;
    if (typeof error === 'object' && error !== null) {
      if ('status' in error && typeof error.status === 'string') code = error.status;
      const details: unknown = 'details' in error ? error.details : undefined;
      for (const detail of Array.isArray(details) ? (details as unknown[]) : []) {
        if (typeof detail !== 'object' || detail === null) continue;
        if ('errorCode' in detail && typeof detail.errorCode === 'string') code = detail.errorCode;
        const violations: unknown = 'fieldViolations' in detail ? detail.fieldViolations : undefined;
        for (const violation of Array.isArray(violations) ? (violations as unknown[]) : []) {
          if (typeof violation === 'object' && violation !== null && 'field' in violation && typeof violation.field === 'string' && /token/i.test(violation.field)) tokenViolation = true;
        }
      }
    }
  } catch {
    return { code: '', tokenViolation: false };
  }
  return { code: code.slice(0, 64), tokenViolation };
}

function parseToken(text: string): { readonly accessToken: string; readonly expiresInS: number } | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || !('access_token' in parsed) || typeof parsed.access_token !== 'string' || parsed.access_token === '') return undefined;
    const expires = 'expires_in' in parsed && typeof parsed.expires_in === 'number' && parsed.expires_in > 0 ? parsed.expires_in : ASSERTION_LIFETIME_S;
    return { accessToken: parsed.access_token, expiresInS: expires };
  } catch {
    return undefined;
  }
}

/** Retry-After as milliseconds (seconds or an HTTP date), or undefined. At most five minutes. */
function waitOf(header: string | null): number | undefined {
  if (header === null) return undefined;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : undefined;
}

async function readCapped(response: Response): Promise<string> {
  if (response.body === null) return '';
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        return '';
      }
      chunks.push(value);
    }
  } catch {
    return '';
  }
  return Buffer.concat(chunks).toString('utf8');
}
