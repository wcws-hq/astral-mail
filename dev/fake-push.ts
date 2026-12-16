import { createPublicKey, randomBytes, randomUUID, verify, type KeyObject } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import http2, { type Http2Session, type ServerHttp2Stream } from 'node:http2';
import type { AddressInfo, Socket } from 'node:net';

const MAX_APNS_PAYLOAD_BYTES = 4096;
const MAX_COLLAPSE_ID_BYTES = 64;
const HOUR_S = 3600;
const MESSAGING_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

type PublicKeyInput = KeyObject | string;

function decodeSegment(segment: string | undefined): Record<string, unknown> | undefined {
  if (segment === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    request.on('error', () => {
      resolve('');
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// APNs

export interface FakeApnsReply {
  readonly status: number;
  readonly reason?: string;
  readonly timestamp?: number;
  /** Wait this long before answering. Larger than the provider's timeout, the answer never comes. */
  readonly delayMs?: number;
}

export interface FakeApnsOptions {
  readonly keyId: string;
  readonly teamId: string;
  readonly bundleId: string;
  /** The EC P-256 public key that matches the provider's private key. */
  readonly publicKey: PublicKeyInput;
  readonly port?: number;
  readonly now?: () => number;
}

interface ApnsRecord {
  readonly token: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
  readonly jwtVerified: boolean;
}

interface FcmAnswer {
  readonly status: number;
  readonly body: string;
  readonly retryAfter?: string;
  readonly delayMs?: number;
}

type JwtVerdict = 'ok' | 'invalid' | 'expired';

export interface FakeApns {
  readonly port: number;
  /** Give this to ApnsProvider as `origin`. */
  readonly origin: string;
  readonly requests: ApnsRecord[];
  readonly behavior: {
    /** Answers for a device token, used every time that token is pushed to. */
    tokens: Map<string, FakeApnsReply>;
    /** One-shot answers, consumed first, in order. */
    next: FakeApnsReply[];
  };
  /** How many HTTP/2 sessions have been opened so far. */
  readonly sessions: number;
  /** Ends every open session, as Apple does when it sends GOAWAY. */
  dropSessions(): void;
  close(): Promise<void>;
}

/** A cleartext HTTP/2 server that checks every request the way Apple's provider API does. */
export async function startFakeApns(options: FakeApnsOptions): Promise<FakeApns> {
  const publicKey = typeof options.publicKey === 'string' ? createPublicKey(options.publicKey) : options.publicKey;
  const now = options.now ?? Date.now;
  const requests: ApnsRecord[] = [];
  const behavior = {
    /** Answers for a device token, used every time that token is pushed to. */
    tokens: new Map<string, FakeApnsReply>(),
    /** One-shot answers, consumed first, in order. */
    next: [] as FakeApnsReply[],
  };
  const sessions = new Set<Http2Session>();
  const timers = new Set<NodeJS.Timeout>();
  const counters = { sessions: 0 };

  const checkJwt = (authorization: string | undefined): JwtVerdict => {
    const match = /^bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(authorization ?? '');
    const parts = match?.[1]?.split('.');
    const header = decodeSegment(parts?.[0]);
    const claims = decodeSegment(parts?.[1]);
    if (parts === undefined || header === undefined || claims === undefined) return 'invalid';
    if (header.alg !== 'ES256' || header.kid !== options.keyId || claims.iss !== options.teamId || typeof claims.iat !== 'number') return 'invalid';
    const signature = Buffer.from(parts[2] ?? '', 'base64url');
    if (!verify('sha256', Buffer.from(`${parts[0] ?? ''}.${parts[1] ?? ''}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature)) return 'invalid';
    const nowS = now() / 1000;
    if (claims.iat > nowS) return 'invalid';
    return nowS - claims.iat > HOUR_S ? 'expired' : 'ok';
  };

  const judge = (headers: Record<string, string>, token: string, verdict: JwtVerdict, raw: Buffer): FakeApnsReply => {
    if (headers[':method'] !== 'POST') return { status: 405, reason: 'MethodNotAllowed' };
    if (token.length === 0) return { status: 404, reason: 'BadPath' };
    if (verdict === 'expired') return { status: 403, reason: 'ExpiredProviderToken' };
    if (verdict === 'invalid') return { status: 403, reason: 'InvalidProviderToken' };
    const pushType = headers['apns-push-type'];
    if (pushType !== 'alert' && pushType !== 'background') return { status: 400, reason: 'InvalidPushType' };
    if (headers['apns-topic'] === undefined) return { status: 400, reason: 'MissingTopic' };
    if (headers['apns-topic'] !== options.bundleId) return { status: 400, reason: 'BadTopic' };
    const priority = headers['apns-priority'];
    if (pushType === 'background' ? priority !== '5' : priority !== '10' && priority !== '5') return { status: 400, reason: 'BadPriority' };
    const collapse = headers['apns-collapse-id'];
    if (collapse !== undefined && Buffer.byteLength(collapse) > MAX_COLLAPSE_ID_BYTES) return { status: 400, reason: 'BadCollapseId' };
    const expiration = headers['apns-expiration'];
    if (expiration !== undefined && !/^\d+$/.test(expiration)) return { status: 400, reason: 'BadExpirationDate' };
    if (raw.length > MAX_APNS_PAYLOAD_BYTES) return { status: 413, reason: 'PayloadTooLarge' };
    if (!isRecord(parseJson(raw.toString('utf8')))) return { status: 400, reason: 'PayloadEmpty' };
    return behavior.tokens.get(token) ?? { status: 200 };
  };

  const server = http2.createServer();
  server.on('session', (session) => {
    counters.sessions += 1;
    sessions.add(session);
    session.on('close', () => sessions.delete(session));
    session.on('error', () => undefined);
  });
  server.on('stream', (stream: ServerHttp2Stream, rawHeaders) => {
    stream.on('error', () => undefined);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(rawHeaders)) if (typeof value === 'string') headers[name.toLowerCase()] = value;
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => {
      const raw = Buffer.concat(chunks);
      const token = /^\/3\/device\/([0-9a-fA-F]+)$/.exec(headers[':path'] ?? '')?.[1] ?? '';
      const verdict = checkJwt(headers.authorization);
      requests.push({ token, headers, body: parseJson(raw.toString('utf8')), jwtVerified: verdict === 'ok' });
      const answer = behavior.next.shift() ?? judge(headers, token, verdict, raw);
      const send = (): void => {
        if (stream.destroyed || stream.closed) return;
        const body = answer.status === 200 ? '' : JSON.stringify({ reason: answer.reason ?? '', ...(answer.timestamp === undefined ? {} : { timestamp: answer.timestamp }) });
        stream.respond({ ':status': answer.status, 'apns-id': randomUUID(), ...(body === '' ? {} : { 'content-type': 'application/json' }) });
        stream.end(body);
      };
      if (answer.delayMs === undefined) {
        send();
        return;
      }
      const timer = setTimeout(() => {
        timers.delete(timer);
        send();
      }, answer.delayMs);
      timers.add(timer);
    });
  });

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    requests,
    behavior,
    /** How many HTTP/2 sessions have been opened so far. */
    get sessions(): number {
      return counters.sessions;
    },
    /** Ends every open session, as Apple does when it sends GOAWAY. */
    dropSessions(): void {
      for (const session of sessions) session.destroy();
    },
    async close(): Promise<void> {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const session of sessions) session.destroy();
      await new Promise<void>((resolve) => server.close(() => { resolve(); }));
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// FCM

export interface FakeFcmReply {
  readonly status: number;
  /** The FcmError errorCode detail, such as UNREGISTERED or SENDER_ID_MISMATCH. */
  readonly errorCode?: string;
  /** A BadRequest detail that names message.token as the invalid field. */
  readonly tokenViolation?: boolean;
  readonly retryAfter?: string;
  readonly delayMs?: number;
}

export interface FakeFcmOptions {
  readonly projectId: string;
  readonly clientEmail: string;
  /** The RSA public key that matches the service account's private key. */
  readonly publicKey: PublicKeyInput;
  readonly port?: number;
  readonly now?: () => number;
}

interface FcmRecord {
  readonly token: string;
  readonly authorization: string | undefined;
  readonly body: unknown;
}

const STATUS_NAMES: Readonly<Record<number, string>> = {
  400: 'INVALID_ARGUMENT',
  401: 'UNAUTHENTICATED',
  403: 'PERMISSION_DENIED',
  404: 'NOT_FOUND',
  429: 'RESOURCE_EXHAUSTED',
  500: 'INTERNAL',
  503: 'UNAVAILABLE',
};

function fcmErrorBody(reply: FakeFcmReply): string {
  const details: Record<string, unknown>[] = [];
  if (reply.errorCode !== undefined) details.push({ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: reply.errorCode });
  if (reply.tokenViolation === true) {
    details.push({ '@type': 'type.googleapis.com/google.rpc.BadRequest', fieldViolations: [{ field: 'message.token', description: 'The registration token is not a valid FCM registration token' }] });
  }
  return JSON.stringify({ error: { code: reply.status, status: STATUS_NAMES[reply.status] ?? 'UNKNOWN', message: 'fake error', ...(details.length > 0 ? { details } : {}) } });
}

export interface FakeFcm {
  readonly port: number;
  /** Give this to FcmProvider as `endpoint`. */
  readonly endpoint: string;
  /** Put this in the service account as `tokenUri`. */
  readonly tokenUri: string;
  readonly requests: FcmRecord[];
  readonly behavior: {
    /** Makes /token fail: 400 invalid_grant, or 500. */
    oauth: 'invalid_grant' | 'server_error' | undefined;
    /** The expires_in of the access tokens, in seconds. */
    expiresInS: number;
    /** Answers for a device token, used every time that token is pushed to. */
    tokens: Map<string, FakeFcmReply>;
    /** One-shot answers for /messages:send, consumed first, in order. */
    next: FakeFcmReply[];
  };
  /** How many times /token was called. */
  readonly tokenCalls: number;
  /** Forgets every access token issued so far, so the next send is answered 401. */
  revokeTokens(): void;
  close(): Promise<void>;
}

/** A Google OAuth token endpoint and an FCM HTTP v1 send endpoint on one local server. */
export async function startFakeFcm(options: FakeFcmOptions): Promise<FakeFcm> {
  const publicKey = typeof options.publicKey === 'string' ? createPublicKey(options.publicKey) : options.publicKey;
  const now = options.now ?? Date.now;
  const sockets = new Set<Socket>();
  const timers = new Set<NodeJS.Timeout>();
  const issued = new Map<string, number>();
  const requests: FcmRecord[] = [];
  const tokenCalls = { count: 0 };
  const behavior = {
    /** Makes /token fail: 400 invalid_grant, or 500. */
    oauth: undefined as 'invalid_grant' | 'server_error' | undefined,
    /** The expires_in of the access tokens, in seconds. */
    expiresInS: 3600,
    /** Answers for a device token, used every time that token is pushed to. */
    tokens: new Map<string, FakeFcmReply>(),
    /** One-shot answers for /messages:send, consumed first, in order. */
    next: [] as FakeFcmReply[],
  };
  let port = 0;

  const json = (response: ServerResponse, status: number, text: string, headers: Record<string, string> = {}): void => {
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(text);
  };

  const checkAssertion = (assertion: string): boolean => {
    const parts = assertion.split('.');
    const header = decodeSegment(parts[0]);
    const claims = decodeSegment(parts[1]);
    if (parts.length !== 3 || header === undefined || claims === undefined) return false;
    if (header.alg !== 'RS256' || claims.iss !== options.clientEmail || claims.scope !== MESSAGING_SCOPE) return false;
    if (claims.aud !== `http://127.0.0.1:${port}/token` || typeof claims.iat !== 'number' || typeof claims.exp !== 'number') return false;
    if (claims.exp - claims.iat > HOUR_S || claims.exp <= claims.iat) return false;
    return verify('sha256', Buffer.from(`${parts[0] ?? ''}.${parts[1] ?? ''}`), publicKey, Buffer.from(parts[2] ?? '', 'base64url'));
  };

  const validMessage = (body: unknown): string | undefined => {
    const message = isRecord(body) ? body.message : undefined;
    if (!isRecord(message) || typeof message.token !== 'string' || message.token === '') return undefined;
    const { data } = message;
    if (data !== undefined && (!isRecord(data) || !Object.values(data).every((value) => typeof value === 'string'))) return undefined;
    const { android } = message;
    if (!isRecord(android)) return undefined;
    if (android.priority !== 'HIGH' && android.priority !== 'NORMAL') return undefined;
    if (typeof android.ttl !== 'string' || !/^\d+s$/.test(android.ttl)) return undefined;
    if (typeof android.collapse_key !== 'string' || android.collapse_key === '') return undefined;
    return message.token;
  };

  const decide = (request: IncomingMessage, text: string): FcmAnswer => {
    if (request.method !== 'POST') return { status: 405, body: '{}' };
    if (request.url === '/token') {
      tokenCalls.count += 1;
      if (behavior.oauth === 'invalid_grant') return { status: 400, body: JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }) };
      if (behavior.oauth === 'server_error') return { status: 500, body: JSON.stringify({ error: 'server_error' }) };
      const form = new URLSearchParams(text);
      const assertion = form.get('assertion');
      if (form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer' || assertion === null || !checkAssertion(assertion)) {
        return { status: 400, body: JSON.stringify({ error: 'invalid_grant' }) };
      }
      const accessToken = `ya29.${randomBytes(12).toString('hex')}`;
      issued.set(accessToken, now() + behavior.expiresInS * 1000);
      return { status: 200, body: JSON.stringify({ access_token: accessToken, expires_in: behavior.expiresInS, token_type: 'Bearer' }) };
    }
    if (request.url !== `/v1/projects/${options.projectId}/messages:send`) return { status: 404, body: '{}' };
    const { authorization } = request.headers;
    const parsed = parseJson(text);
    const deviceToken = validMessage(parsed);
    requests.push({ token: deviceToken ?? '', authorization, body: parsed });
    const bearer = /^Bearer (.+)$/.exec(authorization ?? '')?.[1];
    const expiresAt = bearer === undefined ? undefined : issued.get(bearer);
    let reply: FakeFcmReply = { status: 200 };
    const scripted = behavior.next.shift();
    if (scripted !== undefined) reply = scripted;
    else if (expiresAt === undefined || now() >= expiresAt) reply = { status: 401 };
    else if (deviceToken === undefined) reply = { status: 400 };
    else reply = behavior.tokens.get(deviceToken) ?? reply;
    return {
      status: reply.status,
      body: reply.status === 200 ? JSON.stringify({ name: `projects/${options.projectId}/messages/${randomUUID()}` }) : fcmErrorBody(reply),
      ...(reply.retryAfter === undefined ? {} : { retryAfter: reply.retryAfter }),
      ...(reply.delayMs === undefined ? {} : { delayMs: reply.delayMs }),
    };
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const answer = decide(request, await readBody(request));
    const send = (): void => {
      if (response.destroyed) return;
      json(response, answer.status, answer.body, answer.retryAfter === undefined ? {} : { 'retry-after': answer.retryAfter });
    };
    if (answer.delayMs === undefined) {
      send();
      return;
    }
    const timer = setTimeout(() => {
      timers.delete(timer);
      send();
    }, answer.delayMs);
    timers.add(timer);
  };

  const server = http.createServer((request, response) => {
    void handle(request, response);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;

  return {
    port,
    /** Give this to FcmProvider as `endpoint`. */
    endpoint: `http://127.0.0.1:${port}`,
    /** Put this in the service account as `tokenUri`. */
    tokenUri: `http://127.0.0.1:${port}/token`,
    requests,
    behavior,
    /** How many times /token was called. */
    get tokenCalls(): number {
      return tokenCalls.count;
    },
    /** Forgets every access token issued so far, so the next send is answered 401. */
    revokeTokens(): void {
      issued.clear();
    },
    async close(): Promise<void> {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      const closed = new Promise<void>((resolve) => server.close(() => { resolve(); }));
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}
