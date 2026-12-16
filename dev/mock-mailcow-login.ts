/**
 * Stand-in for mailcow's user login, shared by dev/mock-sogo.ts and the tests. It follows data/web/index.php,
 * inc/triggers.user.inc.php, inc/sessions.inc.php and sogo-auth.php of mailcow-dockerized:
 *
 *  - GET / starts a PHP session (MCSESSID, HttpOnly) and renders the login form. The CSRF token is put into the page by an
 *    inline script, the logout form is part of every page, and alerts are passed to mailcow_alert_box() escaped for JavaScript.
 *  - POST / with login_user and pass_user: a wrong password renders the login page again with a danger alert; a mailbox with
 *    two-factor authentication renders the page with the ConfirmTFAModal (no redirect); success regenerates the session id
 *    and answers 302 to /SOGo/so/ (to /user without SOGo access, to / while a setup step is pending).
 *  - POST / with verify_tfa_login, tfa_method, id and token completes the second step. A wrong code ends the pending login.
 *  - POST / with a logout field destroys the session and redirects to /.
 *  - GET /sogo-auth.php?login=<mailbox> is the hop that lets the session into SOGo. Only requests of a session that has
 *    been through it are authenticated for the SOGo API (see authenticate()).
 *  - A session expires after the idle lifetime (mailcow default 10800 seconds); any authenticated request refreshes it.
 *
 * mailcow does not check the CSRF token of a form that is posted without being signed in. This mock does, so that a client
 * that stops sending it is noticed.
 *
 * Written from the mailcow source and checked against nothing else: the shapes are as the source and a live page showed them.
 */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface MockTfaMethod {
  readonly id: number;
  readonly authmech: 'totp' | 'webauthn' | 'yubi_otp';
  readonly keyId: string;
  /** The code that passes (totp only). */
  readonly code?: string;
}

export interface MockMailbox {
  readonly password: string;
  readonly tfa?: readonly MockTfaMethod[];
  /** false: a successful login goes to /user instead of SOGo. */
  readonly sogoAccess?: boolean;
  /** true: mailcow wants a setup step (forced two-factor setup or password change) and answers 302 to /. */
  readonly pendingSetup?: boolean;
}

/** How the whole server behaves: normal, or one of the ways it can be unusable. */
export type MockMailcowMode = 'normal' | 'blocked' | 'rate_limited' | 'maintenance';

export interface MockMailcowOptions {
  readonly mailboxes: Readonly<Record<string, MockMailbox>>;
  /** Idle lifetime of a session. mailcow's $SESSION_LIFETIME is 10800 seconds. */
  readonly sessionLifetimeMs?: number;
  readonly now?: () => number;
}

interface Session {
  readonly csrf: string;
  readonly agent: string;
  lastActivity: number;
  user: string | undefined;
  pending: { user: string; methods: readonly MockTfaMethod[] } | undefined;
  ssoAllowed: Set<string>;
  flash: { type: 'danger' | 'info'; message: string }[];
}

const SESSION_COOKIE = 'MCSESSID';
const DEFAULT_LIFETIME_MS = 10_800_000;
const TFA_MAX_FAILS = 10;
const HTTP_OK = 200;
const HTTP_FOUND = 302;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAVAILABLE = 503;

export class MockMailcow {
  /** Settable: how the server answers every request to / from now on. */
  public mode: MockMailcowMode = 'normal';
  /** Requests seen, as "METHOD /path", for tests that count calls. */
  public readonly requests: string[] = [];
  private readonly mailboxes: MockMailcowOptions['mailboxes'];
  private readonly lifetimeMs: number;
  private readonly now: () => number;
  private readonly sessions = new Map<string, Session>();
  private readonly tfaFails = new Map<string, number>();

  public constructor(options: MockMailcowOptions) {
    this.mailboxes = options.mailboxes;
    this.lifetimeMs = options.sessionLifetimeMs ?? DEFAULT_LIFETIME_MS;
    this.now = options.now ?? Date.now;
  }

  /** Sessions that are signed in as a mailbox and let into SOGo. */
  public get signedIn(): number {
    return [...this.sessions.values()].filter((session) => session.user !== undefined && session.ssoAllowed.size > 0).length;
  }

  /** Every session, signed in or not. */
  public get sessionCount(): number {
    return this.sessions.size;
  }

  /** Ends every session, as mailcow does when it restarts or a session is revoked there. */
  public revokeAll(): void {
    this.sessions.clear();
  }

  /** Forgets everything: sessions and the failed second-factor counters. */
  public reset(): void {
    this.sessions.clear();
    this.tfaFails.clear();
  }

  /** The mailbox this request may use SOGo as, or undefined (no session, expired, not signed in, or no hop yet). Counts as activity. */
  public authenticate(req: IncomingMessage): string | undefined {
    const found = this.sessionOf(req);
    const user = found?.session.user;
    if (!found || user === undefined || !found.session.ssoAllowed.has(user)) return undefined;
    found.session.lastActivity = this.now();
    return user;
  }

  /** Handles the mailcow pages this mock implements; false when the request is for something else. `body` is the request body when the caller has already read it. */
  public async handle(req: IncomingMessage, res: ServerResponse, body?: string): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://mock');
    if (url.pathname !== '/' && url.pathname !== '/sogo-auth.php') return false;
    this.requests.push(`${req.method ?? 'GET'} ${url.pathname}`);
    if (url.pathname === '/sogo-auth.php') {
      this.hop(req, res, url);
      return true;
    }
    if (this.mode === 'blocked' || this.mode === 'rate_limited') {
      res.writeHead(this.mode === 'blocked' ? HTTP_FORBIDDEN : HTTP_TOO_MANY_REQUESTS, { 'Content-Type': 'text/html' }).end('<h1>Too many requests</h1>');
      return true;
    }
    if (this.mode === 'maintenance') {
      res.writeHead(HTTP_UNAVAILABLE, { 'Content-Type': 'text/html' }).end('<h1>Maintenance</h1>');
      return true;
    }
    if (req.method === 'POST') this.post(req, res, body ?? (await readBody(req)));
    else this.get(req, res);
    return true;
  }

  private get(req: IncomingMessage, res: ServerResponse): void {
    const { id, session } = this.session(req);
    const headers: Record<string, string> = id === undefined ? {} : { 'Set-Cookie': sessionCookie(id) };
    if (session.user !== undefined && session.pending === undefined) {
      res.writeHead(HTTP_FOUND, { ...headers, Location: '/SOGo/so/' }).end();
      return;
    }
    this.render(res, session, headers);
  }

  private post(req: IncomingMessage, res: ServerResponse, body: string): void {
    const form = new URLSearchParams(body);
    const { id: freshId, session } = this.session(req);
    const headers: Record<string, string> = freshId === undefined ? {} : { 'Set-Cookie': sessionCookie(freshId) };
    if (form.has('logout')) {
      this.destroy(req);
      res.writeHead(HTTP_FOUND, { Location: '/' }).end();
      return;
    }
    if (form.get('csrf_token') !== session.csrf) {
      this.reject(res, session, headers, 'Form token invalid: Token mismatch');
      return;
    }
    if (session.agent !== (req.headers['user-agent'] ?? '')) {
      this.reject(res, session, headers, 'Form token invalid: User-Agent validation error');
      return;
    }
    if (form.has('verify_tfa_login')) {
      this.verifyTfa(req, res, session, form);
      return;
    }
    const login = form.get('login_user');
    const pass = form.get('pass_user');
    if (login === null || pass === null) {
      res.writeHead(HTTP_BAD_REQUEST).end();
      return;
    }
    const user = login.trim().toLowerCase();
    const mailbox = this.mailboxes[user];
    if (!mailbox || mailbox.password !== pass) {
      this.reject(res, session, headers, 'Login failed');
      return;
    }
    if (mailbox.tfa && mailbox.tfa.length > 0) {
      session.pending = { user, methods: mailbox.tfa };
      session.flash.push({ type: 'info', message: 'Awaiting confirmation of two-factor authentication' });
      this.render(res, session, headers);
      return;
    }
    this.finish(req, res, user, mailbox);
  }

  private verifyTfa(req: IncomingMessage, res: ServerResponse, session: Session, form: URLSearchParams): void {
    const pending = session.pending;
    session.pending = undefined;
    const fails = this.tfaFails.get(pending?.user ?? '') ?? 0;
    if (!pending) {
      this.render(res, session, {});
      return;
    }
    if (fails >= TFA_MAX_FAILS) {
      this.reject(res, session, {}, 'Too many failed two-factor logins, please try again later');
      return;
    }
    const method = pending.methods.find((candidate) => String(candidate.id) === form.get('id') && candidate.authmech === form.get('tfa_method'));
    if (method?.authmech !== 'totp' || method.code === undefined || method.code !== form.get('token')) {
      this.tfaFails.set(pending.user, fails + 1);
      this.reject(res, session, {}, 'TOTP verification failed');
      return;
    }
    this.tfaFails.delete(pending.user);
    this.finish(req, res, pending.user, this.mailboxes[pending.user] ?? { password: '' });
  }

  /** Renders the login page again with a danger alert, as every refused login does. */
  private reject(res: ServerResponse, session: Session, headers: Record<string, string>, message: string): void {
    session.flash.push({ type: 'danger', message });
    this.render(res, session, headers);
  }

  /** set_user_loggedin_session() and the redirect that follows it. */
  private finish(req: IncomingMessage, res: ServerResponse, user: string, mailbox: MockMailbox): void {
    const old = cookieOf(req);
    const session = old === undefined ? undefined : this.sessions.get(old);
    if (old !== undefined) this.sessions.delete(old);
    const id = randomBytes(16).toString('hex');
    this.sessions.set(id, {
      csrf: session?.csrf ?? randomBytes(32).toString('hex'),
      agent: session?.agent ?? '',
      lastActivity: this.now(),
      user,
      pending: undefined,
      ssoAllowed: new Set(),
      flash: [],
    });
    const location = mailbox.pendingSetup === true ? '/' : mailbox.sogoAccess === false ? '/user' : '/SOGo/so/';
    res.writeHead(HTTP_FOUND, { 'Set-Cookie': sessionCookie(id), Location: location }).end();
  }

  private hop(req: IncomingMessage, res: ServerResponse, url: URL): void {
    const found = this.sessionOf(req);
    const login = decodeURIComponent(url.searchParams.get('login') ?? '');
    const user = found?.session.user;
    const mailbox = user === undefined ? undefined : this.mailboxes[user];
    if (found && user !== undefined && user === login && mailbox?.pendingSetup !== true) {
      found.session.ssoAllowed.add(login);
      found.session.lastActivity = this.now();
      res.writeHead(HTTP_FOUND, { Location: '/SOGo/so/' }).end();
      return;
    }
    res.writeHead(HTTP_FOUND, { Location: '/' }).end();
  }

  private render(res: ServerResponse, session: Session, headers: Record<string, string>): void {
    const flash = session.flash.splice(0);
    res.writeHead(HTTP_OK, { 'Content-Type': 'text/html; charset=UTF-8', ...headers }).end(loginPage(session.csrf, flash, session.pending?.methods));
  }

  private sessionOf(req: IncomingMessage): { id: string; session: Session } | undefined {
    const id = cookieOf(req);
    const session = id === undefined ? undefined : this.sessions.get(id);
    if (id === undefined || !session) return undefined;
    if (this.now() - session.lastActivity > this.lifetimeMs) {
      this.sessions.delete(id);
      return undefined;
    }
    return { id, session };
  }

  /** The request's live session, or a new one (with the id to send as a cookie). */
  private session(req: IncomingMessage): { id: string | undefined; session: Session } {
    const found = this.sessionOf(req);
    if (found) return { id: undefined, session: found.session };
    const id = randomBytes(16).toString('hex');
    const session: Session = {
      csrf: randomBytes(32).toString('hex'),
      agent: req.headers['user-agent'] ?? '',
      lastActivity: this.now(),
      user: undefined,
      pending: undefined,
      ssoAllowed: new Set(),
      flash: [],
    };
    this.sessions.set(id, session);
    return { id, session };
  }

  private destroy(req: IncomingMessage): void {
    const id = cookieOf(req);
    if (id !== undefined) this.sessions.delete(id);
  }
}

function sessionCookie(id: string): string {
  return `${SESSION_COOKIE}=${id}; path=/; HttpOnly; SameSite=Lax`;
}

function cookieOf(req: IncomingMessage): string | undefined {
  for (const pair of (req.headers.cookie ?? '').split(';')) {
    const index = pair.indexOf('=');
    if (index > 0 && pair.slice(0, index).trim() === SESSION_COOKIE) return pair.slice(index + 1).trim();
  }
  return undefined;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

/** Twig's escape("js"): everything but letters, digits and ",._" becomes \xHH (or \uHHHH above 0xFF). */
function escapeJs(text: string): string {
  return text.replace(/[^A-Za-z0-9,._]/g, (char) => {
    const code = char.charCodeAt(0);
    return code < 256 ? `\\x${code.toString(16).toUpperCase().padStart(2, '0')}` : `\\u${code.toString(16).toUpperCase().padStart(4, '0')}`;
  });
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function secondStep(methods: readonly MockTfaMethod[]): string {
  const entries = (mech: MockTfaMethod['authmech']): string =>
    methods
      .filter((method) => method.authmech === mech)
      .map(
        (method) =>
          `<a href="#" class="list-group-item ${mech === 'yubi_otp' ? 'yubi' : mech}-authenticator-selection">\n  <i class="bi bi-key-fill" style="margin-right: 5px"></i>\n  <span>${escapeHtml(method.keyId)}</span>\n  <input type="hidden" value="${method.id}" />\n</a>`,
      )
      .join('\n');
  const tab = (mech: MockTfaMethod['authmech'], label: string): string =>
    methods.some((method) => method.authmech === mech)
      ? `<li class="nav-item"><a class="nav-link" href="#tfa_tab_${mech}" data-bs-toggle="tab" id="pending_tfa_tab_${mech}">${label}</a></li>`
      : '';
  return `<div class="modal fade" id="ConfirmTFAModal" tabindex="-1" role="dialog" aria-labelledby="ConfirmTFAModalLabel">
  <div class="modal-dialog" role="document"><div class="modal-content">
    <div class="modal-header"><h3 class="modal-title">Two-factor authentication</h3></div>
    <div class="modal-body p-0 pt-4">
      <ul class="nav nav-tabs px-1" id="tabContent">${tab('webauthn', 'WebAuthn')}${tab('yubi_otp', 'Yubi OTP')}${tab('totp', 'Time-based OTP')}</ul>
      <div class="tab-content">
        <div role="tabpanel" class="tab-pane" id="tfa_tab_webauthn"><div class="list-group">\n${entries('webauthn')}\n</div></div>
        <div role="tabpanel" class="tab-pane" id="tfa_tab_totp">
          <form role="form" method="post"><div class="list-group">\n${entries('totp')}\n</div>
            <div class="collapse pending-tfa-collapse" id="collapseTotpTFA">
              <input type="number" min="000000" max="999999" name="token" class="form-control" placeholder="123456" autocomplete="one-time-code">
              <input type="hidden" name="tfa_method" value="totp"><input type="hidden" name="id" id="totp_selected_id" />
              <button class="mt-4 btn btn-sm btn-secondary" type="submit" name="verify_tfa_login">Login</button>
            </div>
          </form>
        </div>
        <div role="tabpanel" class="tab-pane" id="tfa_tab_yubi_otp"><div class="list-group">\n${entries('yubi_otp')}\n</div></div>
      </div>
    </div>
  </div></div>
</div>`;
}

function loginPage(csrf: string, flash: readonly { type: string; message: string }[], pending: readonly MockTfaMethod[] | undefined): string {
  const alerts = flash.map((alert) => `    mailcow_alert_box('${escapeJs(alert.message)}', '${alert.type}');`).join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>mailcow UI</title></head>
<body>
<div class="card login-card login-user">
  <div class="card-body">
    <form method="post" autofill="off">
      <input name="login_user" autocorrect="off" autocapitalize="none" type="text" id="login_user" class="form-control" placeholder="Email" required="" autofocus="" autocomplete="username">
      <input name="pass_user" type="password" id="pass_user" class="form-control" placeholder="Password" required="" autocomplete="current-password">
      <button type="submit" class="btn btn-xs-lg btn-success w-100 mt-2 mx-auto" value="Login">Login</button>
    </form>
  </div>
</div>
<form action="/" method="post" id="logout"><input type="hidden" name="logout"></form>
${pending ? secondStep(pending) : ''}
<script>
  $(document).ready(function() {
    // TFA, CSRF, Alerts in footer.inc.php
${alerts}
${pending ? '    new bootstrap.Modal(document.getElementById("ConfirmTFAModal"), { backdrop: \'static\', keyboard: false }).show();\n    $(".totp-authenticator-selection").click(function(){ $("#totp_selected_id").val($(this).children(\'input\').first().val()); });' : ''}
  });
  $('<input type="hidden" value="${csrf}">').attr('name', 'csrf_token').appendTo('form');
</script>
</body>
</html>
`;
}
