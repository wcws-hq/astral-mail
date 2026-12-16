/**
 * Development-only stand-in for mailcow with SOGo, so the webmail can run without a real mail server.
 * It mimics the pieces this app relies on: mailcow's user login (dev/mock-mailcow-login.ts: login page, CSRF token,
 * MCSESSID, the two-factor step, sogo-auth.php, logout), the SOGo API behind that session, and per-area handlers loaded
 * from dev/mock/*.ts. Like the real mailcow, POST /SOGo/connect is not served.
 *
 *   node dev/mock-sogo.ts      # listens on :8025 (MOCK_PORT to change)
 *   Demo login: demo@example.test / demo-password   (MOCK_TOTP=1 also asks for code 123456)
 *   /api/v1/ is forwarded to the fake mailcow API when MOCK_MAILCOW_API_PORT is set (see dev/mock-mail.ts).
 *
 * Response shapes were derived from SOGo 5.12.13 source and have NOT been compared with a live server.
 */
import { readdir } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MockMailcow, type MockMailcowMode } from './mock-mailcow-login.ts';
import { runAction, stateJson } from './mock-inspect.ts';

const DEMO_USER = 'demo@example.test';
const DEMO_PASSWORD = 'demo-password';
const DEMO_TOTP = '123456';

export interface MockContext {
  /** Uid of the signed-in user for this request. */
  readonly uid: string;
  /** Uid addressed in the URL (/SOGo/so/<owner>/...); differs from uid for other users' shared folders. */
  readonly owner: string;
  /** Path segments after /SOGo/so/<uid>/, decoded. */
  readonly segments: readonly string[];
  readBody(): Promise<string>;
  json(status: number, body: unknown): void;
  empty(status: number): void;
}

/** Return true when the request was handled. */
export type MockHandler = (req: IncomingMessage, res: ServerResponse, ctx: MockContext, url: URL) => Promise<boolean> | boolean;

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
}

async function loadHandlers(): Promise<MockHandler[]> {
  const directory = path.join(path.dirname(fileURLToPath(import.meta.url)), 'mock');
  const files = (await readdir(directory).catch(() => [])).filter((name) => name.endsWith('.ts')).sort();
  const handlers: MockHandler[] = [];
  for (const file of files) {
    // Handlers are discovered at runtime from dev/mock/*.ts, so the module path cannot be static.
    const module = (await import(pathToFileURL(path.join(directory, file)).href)) as { handle?: MockHandler };
    if (module.handle) handlers.push(module.handle);
  }
  return handlers;
}

/** mailcow serves its API on the same origin as SOGo; here it is the fake mailcow API that dev/mock-mail.ts runs. */
async function forwardApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const port = process.env['MOCK_MAILCOW_API_PORT'];
  if (port === undefined) {
    res.writeHead(404).end();
    return;
  }
  const headers: Record<string, string> = {};
  for (const name of ['x-api-key', 'content-type', 'user-agent', 'accept']) {
    const value = req.headers[name];
    if (typeof value === 'string') headers[name] = value;
  }
  const body = req.method === 'GET' ? undefined : await readBody(req);
  try {
    const answer = await fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, { method: req.method ?? 'GET', headers, redirect: 'manual', ...(body === undefined ? {} : { body }) });
    res.writeHead(answer.status, { 'Content-Type': answer.headers.get('content-type') ?? 'application/json' });
    res.end(Buffer.from(await answer.arrayBuffer()));
  } catch {
    res.writeHead(502).end();
  }
}

const MAILCOW_MODES: readonly MockMailcowMode[] = ['normal', 'blocked', 'rate_limited', 'maintenance'];

/** What the fake SMTP, IMAP and mailcow API recorded (dev/mock-mail.ts serves it when MOCK_MAIL_INSPECT_PORT is set). */
async function mailServerState(): Promise<unknown> {
  const port = process.env['MOCK_MAIL_INSPECT_PORT'];
  if (port === undefined) return null;
  try {
    return await (await fetch(`http://127.0.0.1:${port}/`)).json();
  } catch {
    return null;
  }
}

/**
 * Dev only, for the browser end-to-end suite (see dev/mock-inspect.ts): GET /__mock/state reads the mock's state,
 * POST /__mock/revoke-sessions ends every mailcow session (as a mailcow restart does), POST /__mock/mailcow-mode
 * {"mode": "blocked"} changes how the login page answers, and any other POST runs an action a mock module registered.
 */
async function inspect(req: IncomingMessage, res: ServerResponse, url: URL, mailcow: MockMailcow): Promise<void> {
  const name = url.pathname.slice('/__mock/'.length);
  if (req.method === 'GET' && name === 'state') {
    const part = url.searchParams.get('part');
    const extra = { mailcow: { signedIn: mailcow.signedIn, sessions: mailcow.sessionCount, mode: mailcow.mode }, mailServer: part === null || part === 'mailServer' ? await mailServerState() : null };
    const text = stateJson(part, extra);
    res.writeHead(text === undefined ? 404 : 200, { 'Content-Type': 'application/json; charset=utf-8' }).end(text ?? '{}');
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(404).end();
    return;
  }
  const body = JSON.parse((await readBody(req)) || '{}') as Record<string, unknown>;
  if (name === 'revoke-sessions') {
    mailcow.revokeAll();
    sendJson(res, 200, { result: { revoked: true } });
    return;
  }
  if (name === 'mailcow-mode') {
    const mode = MAILCOW_MODES.find((candidate) => candidate === body['mode']);
    if (mode) mailcow.mode = mode;
    sendJson(res, mode ? 200 : 400, { result: { mode: mailcow.mode } });
    return;
  }
  const done = runAction(name, body);
  sendJson(res, done ? 200 : 404, done ?? {});
}

async function main(): Promise<void> {
  const handlers = await loadHandlers();
  const mailcow = new MockMailcow({
    mailboxes: {
      [DEMO_USER]: {
        password: DEMO_PASSWORD,
        ...(process.env['MOCK_TOTP'] === '1' ? { tfa: [{ id: 1, authmech: 'totp' as const, keyId: 'Demo phone', code: DEMO_TOTP }] } : {}),
      },
    },
  });
  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://mock');
      if (url.pathname.startsWith('/api/v1/')) return forwardApi(req, res, url);
      if (url.pathname.startsWith('/__mock/')) return inspect(req, res, url, mailcow);
      if (await mailcow.handle(req, res)) return;
      if (url.pathname === '/SOGo/' || url.pathname === '/SOGo') {
        res.writeHead(200).end();
        return;
      }
      const match = /^\/SOGo\/so\/([^/]+)\/(.*)$/.exec(url.pathname);
      const uid = mailcow.authenticate(req);
      if (uid === undefined) {
        // No mailcow session (never signed in, expired, signed out or revoked): nginx's auth_request gives SOGo no user.
        res.writeHead(302, { Location: '/' }).end();
        return;
      }
      if (!match) {
        res.writeHead(404).end();
        return;
      }
      const owner = decodeURIComponent(match[1] ?? '');
      const ctx: MockContext = {
        uid,
        owner,
        segments: (match[2] ?? '').split('/').filter(Boolean).map(decodeURIComponent),
        readBody: () => readBody(req),
        json: (status, body) => {
          sendJson(res, status, body);
        },
        empty: (status) => {
          res.writeHead(status).end();
        },
      };
      for (const handler of handlers) {
        if (await handler(req, res, ctx, url)) return;
      }
      res.writeHead(404).end();
    })().catch((error: unknown) => {
      console.error(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  const port = Number(process.env['MOCK_PORT'] ?? 8025);
  server.listen(port, '127.0.0.1', () => {
    console.log(`mock mailcow and SOGo on http://127.0.0.1:${port}  login: ${DEMO_USER} / ${DEMO_PASSWORD}`);
  });
}

await main();
