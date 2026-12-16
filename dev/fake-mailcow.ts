import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { FakeSyncJobs } from './fake-syncjobs.ts';

/**
 * A small in-process stand-in for the parts of mailcow's API that the app password integration uses, written from
 * mailcow's openapi.yaml and the PHP behind it (json_api.php, functions.app_passwd.inc.php, sessions.inc.php):
 *
 *   GET  /api/v1/get/status/version
 *   POST /api/v1/add/app-passwd              {active, username, app_name, app_passwd, app_passwd2, protocols}
 *   GET  /api/v1/get/app-passwd/all/{mailbox}
 *   POST /api/v1/delete/app-passwd           ["id", ...]
 *
 * It keeps mailcow's real quirks: refusals come back as HTTP 200 with `type: danger`, an empty list is `{}`, the add answer
 * carries no id, the list rows include the password hash, the key is an administrator's (it may touch any mailbox), a wrong
 * key or address is a 401 with `authentication failed`, a read-only key is a 403, and the name is stored HTML-escaped.
 */

const PROTOCOLS = ['imap_access', 'smtp_access', 'dav_access', 'eas_access', 'pop3_access', 'sieve_access'] as const;
type Protocol = (typeof PROTOCOLS)[number];

export interface FakeAppPassword {
  readonly id: number;
  readonly name: string;
  readonly mailbox: string;
  readonly active: boolean;
  readonly protocols: readonly Protocol[];
  /** The plain text, kept only so the fake mail servers can accept it. It is never in an answer. */
  readonly plain: string;
}

export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly apiKey: string | undefined;
  readonly contentType: string | undefined;
  readonly userAgent: string | undefined;
  readonly body: string;
}

/** Things to go wrong, set from a test. */
export interface FakeMailcowBehavior {
  /** A key with read-only access: add and delete answer 403. */
  readOnly: boolean;
  /** The key is right but this client's address is not in its allow list: 401 `api access denied`. */
  denyAddress: boolean;
  /** Answer every request in a way that is not what mailcow does. `hang` never answers. */
  fault: 'none' | 'redirect' | 'html' | 'huge' | 'hang' | 'invalid-json' | 'wrong-shape' | 'server-error';
  /** Refuse the next add with this mailcow message (still HTTP 200, `type: danger`). */
  refuseAdd: string | undefined;
  /** Accept the add (and keep the password) but then fail to answer. */
  dropAddAnswer: boolean;
  /** Fail every delete with a server error. */
  failDelete: boolean;
  /** Minimum password length of mailcow's password policy; a password needs a special character when `requireSpecial`. */
  minLength: number;
  requireSpecial: boolean;
  /** The authenticated SMTP and IMAP servers do not accept new app passwords (as if mailcow had not synced them). */
  mailServersIgnoreNew: boolean;
}

export interface FakeMailcow {
  readonly url: string;
  readonly port: number;
  readonly requests: RecordedRequest[];
  readonly behavior: FakeMailcowBehavior;
  /** Every app password of every mailbox, as mailcow holds them. */
  passwords(): readonly FakeAppPassword[];
  /** Adds an app password directly (a user's own, or one of another mailbox). */
  seed(entry: { name: string; mailbox: string; plain?: string; protocols?: readonly Protocol[] }): FakeAppPassword;
  /** Whether the mail servers would accept `password` for `user` over the given protocol. */
  accepts(protocol: 'smtp' | 'imap', user: string, password: string): boolean;
  close(): Promise<void>;
}

export interface FakeMailcowOptions {
  readonly apiKey: string;
  /** Mailboxes that exist. */
  readonly mailboxes: readonly string[];
  readonly port?: number;
  /** The sync job part of the API (dev/fake-syncjobs.ts). Without it every sync job route answers 404, as an older mailcow without it would. */
  readonly syncjobs?: FakeSyncJobs;
}

const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function startFakeMailcow(options: FakeMailcowOptions): Promise<FakeMailcow> {
  const rows: FakeAppPassword[] = [];
  const requests: RecordedRequest[] = [];
  const sockets = new Set<Socket>();
  const mailboxes = new Set(options.mailboxes.map((mailbox) => mailbox.toLowerCase()));
  const behavior: FakeMailcowBehavior = {
    readOnly: false,
    denyAddress: false,
    fault: 'none',
    refuseAdd: undefined,
    dropAddAnswer: false,
    failDelete: false,
    minLength: 6,
    requireSpecial: false,
    mailServersIgnoreNew: false,
  };
  let nextId = 1;

  const insert = (entry: { name: string; mailbox: string; plain: string; protocols: readonly Protocol[]; active?: boolean }): FakeAppPassword => {
    const row = { id: nextId, name: escapeHtml(entry.name.trim()), mailbox: entry.mailbox, active: entry.active ?? true, protocols: entry.protocols, plain: entry.plain };
    nextId += 1;
    rows.push(row);
    return row;
  };

  /** The row as `app_passwd('details')` returns it: SELECT * (including the hash), flags as 0 or 1. */
  const details = (row: FakeAppPassword): Record<string, unknown> => ({
    id: row.id,
    name: row.name,
    mailbox: row.mailbox,
    domain: row.mailbox.split('@')[1],
    password: '{BLF-CRYPT}$2y$10$not-a-real-hash',
    ...Object.fromEntries(PROTOCOLS.map((protocol) => [protocol, row.protocols.includes(protocol) ? 1 : 0])),
    active: row.active ? 1 : 0,
    created: '2026-01-01 10:00:00',
    modified: null,
  });

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://fake-mailcow');
    const body = await readBody(req);
    const header = (name: string): string | undefined => (typeof req.headers[name] === 'string' ? req.headers[name] : undefined);
    requests.push({ method: req.method ?? '', path: url.pathname, apiKey: header('x-api-key'), contentType: header('content-type'), userAgent: header('user-agent'), body });

    if (behavior.fault === 'hang') return;
    if (behavior.fault === 'redirect') {
      res.writeHead(302, { Location: 'http://127.0.0.1:1/elsewhere' }).end();
      return;
    }
    if (behavior.fault === 'html') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>login</html>');
      return;
    }
    if (behavior.fault === 'huge') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(`[${'1,'.repeat(400_000)}1]`);
      return;
    }
    if (behavior.fault === 'invalid-json') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{not json');
      return;
    }
    if (behavior.fault === 'wrong-shape') {
      send(res, 200, { unexpected: true });
      return;
    }
    if (behavior.fault === 'server-error') {
      res.writeHead(500).end('oops');
      return;
    }

    // sessions.inc.php: the key is compared after everything but letters, digits and hyphens is removed.
    const presented = (header('x-api-key') ?? '').replace(/[^a-zA-Z0-9-]/g, '');
    if (presented === '' || presented !== options.apiKey) {
      send(res, 401, { type: 'error', msg: 'authentication failed' });
      return;
    }
    if (behavior.denyAddress) {
      send(res, 401, { type: 'error', msg: 'api access denied for ip 127.0.0.1' });
      return;
    }
    // The Sec-Fetch-Dest guard at the top of json_api.php.
    const dest = header('sec-fetch-dest');
    if (dest !== undefined && dest !== 'empty') {
      res.writeHead(403).end();
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/v1/get/status/version') {
      send(res, 200, { version: '2026-01' });
      return;
    }

    const listMatch = /^\/api\/v1\/get\/app-passwd\/all\/([^/]+)$/.exec(url.pathname);
    if (req.method === 'GET' && listMatch) {
      const mailbox = decodeURIComponent(listMatch[1] ?? '');
      const own = rows.filter((row) => row.mailbox === mailbox);
      send(res, 200, own.length === 0 ? {} : own.map(details));
      return;
    }

    if (req.method === 'POST' && (url.pathname === '/api/v1/add/app-passwd' || url.pathname === '/api/v1/delete/app-passwd')) {
      if (behavior.readOnly) {
        send(res, 403, { type: 'error', msg: 'API read/write access denied' });
        return;
      }
      if (!(header('content-type') ?? '').includes('application/json')) {
        send(res, 200, { type: 'error', msg: 'Cannot find attributes in post data' });
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        send(res, 400, { type: 'error', msg: "Request body doesn't contain valid json!" });
        return;
      }
      if (url.pathname === '/api/v1/add/app-passwd') {
        add(res, parsed as Record<string, unknown>);
        return;
      }
      remove(res, parsed);
      return;
    }
    const sync = options.syncjobs?.handle({ method: req.method ?? '', pathname: url.pathname, body, readOnly: behavior.readOnly });
    if (sync) {
      send(res, sync.status, sync.json);
      return;
    }
    send(res, 404, { type: 'error', msg: 'route not found' });
  };

  const add = (res: ServerResponse, data: Record<string, unknown>): void => {
    const log = { ...data, ...(data['app_passwd'] === undefined ? {} : { app_passwd: '*' }), ...(data['app_passwd2'] === undefined ? {} : { app_passwd2: '*' }) };
    const refuse = (msg: string): void => {
      send(res, 200, [{ type: 'danger', log: ['app_passwd', 'add', log], msg }]);
    };
    const mailbox = typeof data['username'] === 'string' ? data['username'] : '';
    if (behavior.refuseAdd !== undefined) {
      refuse(behavior.refuseAdd);
      return;
    }
    if (!mailboxes.has(mailbox)) {
      refuse('access_denied');
      return;
    }
    const name = typeof data['app_name'] === 'string' ? data['app_name'].trim() : '';
    if (name === '') {
      refuse('app_name_empty');
      return;
    }
    const password = typeof data['app_passwd'] === 'string' ? data['app_passwd'] : '';
    if (password === '' || password !== data['app_passwd2']) {
      refuse('password_complexity');
      return;
    }
    if (password.length < behavior.minLength || (behavior.requireSpecial && !/[^a-zA-Z\d]/.test(password))) {
      refuse('password_complexity');
      return;
    }
    const protocols = (Array.isArray(data['protocols']) ? data['protocols'] : []).filter((protocol): protocol is Protocol => PROTOCOLS.includes(protocol as Protocol));
    const active = Number(data['active']) === 1 || data['active'] === true;
    insert({ name, mailbox, plain: password, protocols, active });
    if (behavior.dropAddAnswer) {
      res.destroy();
      return;
    }
    send(res, 200, [{ type: 'success', log: ['app_passwd', 'add', log], msg: 'app_passwd_added' }]);
  };

  const remove = (res: ServerResponse, ids: unknown): void => {
    if (behavior.failDelete) {
      res.writeHead(500).end('oops');
      return;
    }
    const log = { id: ids };
    for (const id of Array.isArray(ids) ? ids : []) {
      const index = rows.findIndex((row) => String(row.id) === String(id));
      if (index === -1) {
        send(res, 200, [{ type: 'danger', log: ['app_passwd', 'delete', log], msg: 'app_passwd_id_invalid' }]);
        return;
      }
      rows.splice(index, 1);
    }
    const firstId: unknown = Array.isArray(ids) ? ids[0] : undefined;
    send(res, 200, [{ type: 'success', log: ['app_passwd', 'delete', log], msg: ['app_passwd_removed', typeof firstId === 'string' ? firstId : ''] }]);
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    behavior,
    passwords: () => rows,
    seed: (entry) => insert({ name: entry.name, mailbox: entry.mailbox, plain: entry.plain ?? 'seeded-password', protocols: entry.protocols ?? ['imap_access', 'smtp_access'] }),
    accepts: (protocol, user, password) =>
      !behavior.mailServersIgnoreNew && password !== '' && rows.some((row) => row.active && row.mailbox === user && row.plain === password && row.protocols.includes(protocol === 'smtp' ? 'smtp_access' : 'imap_access')),
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
