import { createPrivateKey, randomUUID, sign, type KeyObject } from 'node:crypto';
import http2, { type ClientHttp2Session } from 'node:http2';
import type { ApnsConfig } from './mobile-config.ts';
import { syncFields, type PushMessage, type PushOutcome, type PushProvider } from './mobile-push.ts';

const PRODUCTION_ORIGIN = 'https://api.push.apple.com';
const SANDBOX_ORIGIN = 'https://api.sandbox.push.apple.com';
const MINUTE_MS = 60_000;
/** Apple: refresh the provider token no more than once every 20 minutes and no less than once every 60 minutes. */
const TOKEN_LIFETIME_MS = 50 * MINUTE_MS;
const MIN_TOKEN_AGE_FOR_REFRESH_MS = 20 * MINUTE_MS;
/** Apple: a payload is at most 4096 bytes. */
const MAX_PAYLOAD_BYTES = 4096;
const MAX_RESPONSE_BYTES = 4096;
const IDLE_CLOSE_MS = 10 * MINUTE_MS;
const DEFAULT_TIMEOUT_MS = 10_000;
/** The retry advice for the answers that ask for patience. Apple gives no Retry-After. */
const TOO_MANY_REQUESTS_MS = 30_000;
const TOKEN_UPDATES_MS = 20 * MINUTE_MS;

export interface ApnsOptions {
  readonly config: ApnsConfig;
  /** The server to connect to. Tests point it at a local server; the configuration never sets it. */
  readonly origin?: string;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}

interface Answer {
  readonly status: number;
  readonly reason: string;
}

/**
 * Push through Apple's HTTP/2 provider API with a token (the .p8 key), written from Apple's documentation (see
 * docs/mobile-server.md): POST /3/device/<token>, `authorization: bearer <ES256 JWT>`, `apns-push-type`, `apns-topic`,
 * `apns-priority`, `apns-expiration` and `apns-collapse-id`, a payload of at most 4 KB, and Apple's response codes. One session is
 * reused for as long as it lives and opened again after it ends. The key is read once, never logged and never leaves this class.
 */
export class ApnsProvider implements PushProvider {
  private readonly config: ApnsConfig;
  private readonly key: KeyObject;
  private readonly origin: string;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private session: ClientHttp2Session | undefined;
  private providerToken: { readonly value: string; readonly issuedAt: number } | undefined;

  public constructor(options: ApnsOptions) {
    this.config = options.config;
    this.key = createPrivateKey(options.config.key);
    this.origin = options.origin ?? (options.config.environment === 'sandbox' ? SANDBOX_ORIGIN : PRODUCTION_ORIGIN);
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  public async send(token: string, message: PushMessage): Promise<PushOutcome> {
    const body = Buffer.from(JSON.stringify(apnsPayload(message)));
    if (body.length > MAX_PAYLOAD_BYTES) return { kind: 'rejected', reason: 'payload_too_large' };
    const alert = message.mode === 'alert';
    const headers = {
      ':method': 'POST',
      ':path': `/3/device/${encodeURIComponent(token)}`,
      authorization: `bearer ${this.currentToken()}`,
      'apns-id': randomUUID(),
      'apns-push-type': alert ? 'alert' : 'background',
      'apns-topic': this.config.bundleId,
      // Apple: 10 sends at once, 5 weighs the phone's power use, and a background push must always be 5.
      'apns-priority': alert ? '10' : '5',
      'apns-expiration': String(Math.floor(this.now() / 1000) + message.ttlSeconds),
      'apns-collapse-id': message.hint,
      'content-type': 'application/json',
    };
    let answer: Answer;
    try {
      answer = await this.request(headers, body);
    } catch {
      return { kind: 'retry', afterMs: undefined, reason: 'unreachable' };
    }
    return this.outcome(answer);
  }

  public close(): Promise<void> {
    const { session } = this;
    this.session = undefined;
    if (session === undefined || session.destroyed) return Promise.resolve();
    return new Promise((resolve) => {
      session.close(() => {
        resolve();
      });
      // A session with a request that never answers would keep close() waiting.
      setTimeout(() => {
        session.destroy();
        resolve();
      }, 1_000).unref();
    });
  }

  /** The provider token, created again once it is old enough (Apple wants it refreshed between 20 and 60 minutes). */
  private currentToken(): string {
    const now = this.now();
    if (this.providerToken === undefined || now - this.providerToken.issuedAt >= TOKEN_LIFETIME_MS) {
      const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: this.config.keyId })).toString('base64url');
      const claims = Buffer.from(JSON.stringify({ iss: this.config.teamId, iat: Math.floor(now / 1000) })).toString('base64url');
      const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key: this.key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      this.providerToken = { value: `${header}.${claims}.${signature}`, issuedAt: now };
    }
    return this.providerToken.value;
  }

  private outcome({ status, reason }: Answer): PushOutcome {
    if (status === 200) return { kind: 'delivered' };
    // Apple: do not retry BadDeviceToken, DeviceTokenNotForTopic, Forbidden, ExpiredToken, Unregistered or PayloadTooLarge.
    if (status === 410 || reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic' || reason === 'Unregistered' || reason === 'ExpiredToken') {
      return { kind: 'invalid_token' };
    }
    if (status === 403) {
      if (reason === 'ExpiredProviderToken' && this.providerToken !== undefined && this.now() - this.providerToken.issuedAt >= MIN_TOKEN_AGE_FOR_REFRESH_MS) {
        this.providerToken = undefined;
        return { kind: 'retry', afterMs: 0, reason };
      }
      if (reason === 'UnrelatedKeyIdInToken') {
        this.session?.destroy();
        this.session = undefined;
        return { kind: 'retry', afterMs: 0, reason };
      }
      return { kind: 'misconfigured', reason: reason === '' ? 'forbidden' : reason };
    }
    if (status === 400 && (reason === 'BadTopic' || reason === 'TopicDisallowed' || reason === 'MissingTopic')) return { kind: 'misconfigured', reason };
    if (status === 429) return { kind: 'retry', afterMs: reason === 'TooManyProviderTokenUpdates' ? TOKEN_UPDATES_MS : TOO_MANY_REQUESTS_MS, reason: reason === '' ? 'too_many_requests' : reason };
    if (status >= 500) return { kind: 'retry', afterMs: undefined, reason: reason === '' ? `http_${status}` : reason };
    return { kind: 'rejected', reason: reason === '' ? `http_${status}` : reason };
  }

  private connection(): ClientHttp2Session {
    if (this.session && !this.session.destroyed && !this.session.closed) return this.session;
    const session = http2.connect(this.origin, { minVersion: 'TLSv1.2' });
    session.setTimeout(IDLE_CLOSE_MS, () => {
      session.close();
    });
    const forget = (): void => {
      if (this.session === session) this.session = undefined;
    };
    // A session that fails or is ended by Apple (GOAWAY) is replaced by the next request.
    session.on('error', forget);
    session.on('close', forget);
    session.on('goaway', forget);
    session.unref();
    this.session = session;
    return session;
  }

  private request(headers: Record<string, string>, body: Buffer): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const session = this.connection();
      const stream = session.request(headers, { endStream: false });
      const chunks: Buffer[] = [];
      let length = 0;
      let status = 0;
      const timer = setTimeout(() => {
        stream.close(http2.constants.NGHTTP2_CANCEL);
        reject(new Error('timeout'));
      }, this.timeoutMs);
      stream.on('response', (response) => {
        status = response[':status'] ?? 0;
      });
      stream.on('data', (chunk: Buffer) => {
        length += chunk.length;
        if (length <= MAX_RESPONSE_BYTES) chunks.push(chunk);
      });
      stream.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      stream.on('close', () => {
        clearTimeout(timer);
        if (status === 0) {
          reject(new Error('closed'));
          return;
        }
        resolve({ status, reason: reasonOf(Buffer.concat(chunks)) });
      });
      stream.end(body);
    });
  }
}

/** The JSON body of one push. Apple's `aps` dictionary says what the phone does; the other keys are for the app. */
function apnsPayload(message: PushMessage): Record<string, unknown> {
  if (message.mode === 'alert' && message.alert) {
    return {
      aps: {
        alert: { title: message.alert.title, ...(message.alert.body === undefined ? {} : { body: message.alert.body }) },
        sound: 'default',
        'thread-id': message.hint,
        // The app also wakes to sync, so the list is already current when the notification is opened.
        'content-available': 1,
      },
      ...syncFields(message),
    };
  }
  // A background notification: only `content-available`, no alert, no sound, no badge (Apple, "Pushing background updates to your app").
  return { aps: { 'content-available': 1 }, ...syncFields(message) };
}

function reasonOf(body: Buffer): string {
  try {
    const parsed: unknown = JSON.parse(body.toString('utf8'));
    if (typeof parsed === 'object' && parsed !== null && 'reason' in parsed && typeof parsed.reason === 'string') return parsed.reason.slice(0, 64);
  } catch {
    return '';
  }
  return '';
}
