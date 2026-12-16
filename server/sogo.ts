import { z } from 'zod';
import { asksToWait, classifyLoginPage } from './mailcow-login-page.ts';
import type { Session } from './sessions.ts';

const HTTP_OK = 200;
const HTTP_REDIRECT_MIN = 300;
const HTTP_REDIRECT_MAX = 399;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FOUND = 302;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY_REQUESTS = 429;
const SOGO_ENTRY = '/SOGo/so';
const MAILCOW_USER_AREA = '/user';
const MAILCOW_LOGIN = '/';
const SSO_HOP = '/sogo-auth.php';
/** A login page is a few tens of kilobytes; the preferences that hold the display name can carry signatures with pictures. */
const MAX_PAGE_BYTES = 1_048_576;
const MAX_DEFAULTS_BYTES = 8 * 1_048_576;
const MAX_DISPLAY_NAME_CHARS = 100;
/** mailcow keeps the browser's User-Agent in the session and rejects a form from a session whose agent changed. */
const USER_AGENT = 'AstralMail/1.0';
/**
 * SOGo answers its own HTML pages (the Preferences page, the main modules) with a "your browser is not supported" page
 * when the User-Agent is not one it recognises, and that page has none of the settings the app reads from it. Those
 * page requests say they are a Chrome-compatible client and still name this app.
 */
const PAGE_USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 AstralMail/1.0';
const MODULE_PAGE = /^\/SOGo\/so\/[^/]+\/(?:Mail|Calendar|Contacts|Preferences)\/?$/;

function isModulePage(req: UpstreamRequest): boolean {
  return req.method === 'GET' && MODULE_PAGE.test(req.path);
}

export type LoginResult =
  | {
      readonly kind: 'ok';
      readonly username: string;
      readonly displayName: string;
      /** The mailcow session cookies (MCSESSID and whatever else mailcow set). No password is ever part of this. */
      readonly cookies: Map<string, string>;
    }
  /** The mailbox has two-step verification with a time-based code: ask for it and sign in again with it. */
  | { readonly kind: 'totp_required' }
  | { readonly kind: 'invalid_totp' }
  | { readonly kind: 'invalid_credentials' }
  /** The mailbox's second step is a security key, Yubikey or another type this app cannot ask for. */
  | { readonly kind: 'tfa_unsupported' }
  /** The password was right but mailcow does not let this mailbox into webmail yet. */
  | { readonly kind: 'not_allowed'; readonly reason: 'no_webmail_access' | 'setup_required' }
  /** mailcow (or something in front of it) asked for a pause: fail2ban, a rate limit or a locked second step. */
  | { readonly kind: 'rate_limited' }
  | { readonly kind: 'unavailable' };

export type PasswordCheck = Exclude<LoginResult, { kind: 'ok' }> | { readonly kind: 'ok' };

type Refusal = Exclude<LoginResult, { kind: 'ok' | 'totp_required' | 'invalid_totp' | 'invalid_credentials' | 'unavailable' }>;

/** The answer for a login that mailcow refused in one of the ways that is neither a wrong password nor a missing code. */
export function loginRefusal(result: Refusal): { readonly status: number; readonly code: string; readonly message: string } {
  switch (result.kind) {
    case 'rate_limited':
      return { status: HTTP_TOO_MANY_REQUESTS, code: 'try_again_later', message: 'The mail server asked for a pause. Try again in a few minutes.' };
    case 'tfa_unsupported':
      return {
        status: HTTP_FORBIDDEN,
        code: 'tfa_unsupported',
        message:
          'This mailbox uses a second step that Astral Mail cannot ask for here (a security key, a Yubikey or another type). Add a time-based code in the mailcow account page, or ask your administrator, then sign in with that code.',
      };
    case 'not_allowed':
      return result.reason === 'no_webmail_access'
        ? { status: HTTP_FORBIDDEN, code: 'webmail_not_allowed', message: 'This mailbox is not allowed to use webmail. Ask your administrator to turn on SOGo access.' }
        : {
            status: HTTP_FORBIDDEN,
            code: 'account_setup_required',
            message: 'mailcow needs you to finish a step first, such as setting up two-step verification or changing your password. Do that in the mailcow account page, then sign in here again.',
          };
  }
}

export interface UpstreamRequest {
  readonly method: string;
  /** Absolute path on the mailcow host, already validated, e.g. /SOGo/so/<uid>/Mail/... */
  readonly path: string;
  readonly search?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Buffer | string;
}

/** What one form post to mailcow's login page led to. */
type Posted =
  | { readonly kind: 'redirect'; readonly location: string }
  | { readonly kind: 'second_step'; readonly csrfToken: string; readonly totpIds: readonly string[] }
  | { readonly kind: 'refused' }
  | { readonly kind: 'rate_limited' }
  | { readonly kind: 'unavailable' };

type PageLoad = { readonly kind: 'ready'; readonly csrfToken: string } | { readonly kind: 'rate_limited' } | { readonly kind: 'unavailable' };

const identitySchema = z.looseObject({ fullName: z.string().optional(), email: z.string().optional(), isDefault: z.unknown().optional() });
const defaultsSchema = z.looseObject({ AuxiliaryMailAccounts: z.array(z.looseObject({ identities: z.array(identitySchema).optional() })).min(1) });

/**
 * Talks to mailcow the way a browser does. mailcow turns SOGo's own login off (POST /SOGo/connect always answers 403),
 * so a person signs in through mailcow's user login, and mailcow's nginx then lets that session into SOGo.
 *
 * The password goes into one form post and is dropped; the only thing kept is the mailcow session cookie jar. A session
 * lives until mailcow ends it (it is idle for three hours by default, and every proxied request counts as activity),
 * until the person signs out or until this app's own limits end it.
 */
export class SogoClient {
  private readonly origin: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  public constructor(origin: string, timeoutMs: number, fetchImpl: typeof fetch = fetch) {
    this.origin = origin;
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
  }

  /** Signs in as the mailbox owner. The username is taken as typed, lowercased and trimmed, which is how mailcow reads it too. */
  public async login(email: string, password: string, verificationCode?: string): Promise<LoginResult> {
    const username = email.trim().toLowerCase();
    try {
      return await this.signIn(username, password, verificationCode);
    } catch {
      // Nothing from the failure is kept or reported: an error here could only describe the request, which carries the password.
      return { kind: 'unavailable' };
    }
  }

  /**
   * Checks a password with mailcow without keeping anything: the mailcow session the check opens is ended again straight away.
   * Used where the person proves they know the password again while already signed in.
   */
  public async verifyPassword(email: string, password: string, verificationCode?: string): Promise<PasswordCheck> {
    const result = await this.login(email, password, verificationCode);
    if (result.kind !== 'ok') return result;
    await this.endMailcowSession(result.cookies);
    return { kind: 'ok' };
  }

  /** Best-effort: ends the mailcow session. Errors are ignored because our own session is destroyed regardless. */
  public logout(session: Session): Promise<void> {
    return this.endMailcowSession(session.cookies);
  }

  /** Sends a request as the session's user and keeps the session's mailcow cookies current. */
  public request(session: Session, req: UpstreamRequest): Promise<Response> {
    return this.send(session.cookies, req);
  }

  /** The same with a cookie jar that does not belong to a session (a phone's stored mailcow session). The jar is kept current. */
  public requestWithCookies(cookies: Map<string, string>, req: UpstreamRequest): Promise<Response> {
    return this.send(cookies, req);
  }

  /** Cheap reachability check for the readiness probe. */
  public async reachable(): Promise<boolean> {
    try {
      const response = await this.fetchImpl(`${this.origin}/SOGo/`, {
        method: 'HEAD',
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      return response.status < 500;
    } catch {
      return false;
    }
  }

  private async signIn(username: string, password: string, verificationCode: string | undefined): Promise<LoginResult> {
    let jar = new Map<string, string>();
    const first = await this.submitCredentials(jar, username, password);
    if (first.kind === 'redirect') return this.openSogo(jar, username, first.location);
    if (first.kind === 'refused') return { kind: 'invalid_credentials' };
    if (first.kind !== 'second_step') return first;

    // The password was right and mailcow wants its second step. Without a code the pending login is cancelled and the
    // caller asks for one; nothing is kept in between, so the next request signs in from the start.
    if (first.totpIds.length === 0) {
      await this.endMailcowSession(jar);
      return { kind: 'tfa_unsupported' };
    }
    if (verificationCode === undefined) {
      await this.endMailcowSession(jar);
      return { kind: 'totp_required' };
    }

    // mailcow checks the code against the one authenticator named in the form, and a wrong code ends the pending login.
    // An account with several time-based authenticators is therefore tried one at a time, each from a fresh login.
    let step: Posted = first;
    for (const [index, id] of first.totpIds.entries()) {
      if (index > 0) {
        jar = new Map<string, string>();
        step = await this.submitCredentials(jar, username, password);
      }
      if (step.kind === 'redirect') return this.openSogo(jar, username, step.location);
      if (step.kind !== 'second_step') return step.kind === 'refused' ? { kind: 'invalid_credentials' } : step;
      const verdict = await this.postForm(jar, { verify_tfa_login: '', tfa_method: 'totp', id, token: verificationCode }, step.csrfToken);
      if (verdict.kind === 'redirect') return this.openSogo(jar, username, verdict.location);
      await this.endMailcowSession(jar);
      if (verdict.kind === 'rate_limited' || verdict.kind === 'unavailable') return verdict;
    }
    return { kind: 'invalid_totp' };
  }

  /** Loads the login page (session cookie and CSRF token) and posts the credentials in the same cookie jar. */
  private async submitCredentials(jar: Map<string, string>, username: string, password: string): Promise<Posted> {
    const page = await this.loadLoginPage(jar);
    if (page.kind !== 'ready') return page;
    return this.postForm(jar, { login_user: username, pass_user: password }, page.csrfToken);
  }

  private async loadLoginPage(jar: Map<string, string>): Promise<PageLoad> {
    const response = await this.send(jar, { method: 'GET', path: MAILCOW_LOGIN, headers: { accept: 'text/html' } });
    if (isPause(response.status)) {
      void response.body?.cancel();
      return { kind: 'rate_limited' };
    }
    if (response.status !== HTTP_OK) {
      void response.body?.cancel();
      return { kind: 'unavailable' };
    }
    const html = await readPage(response);
    const page = html === undefined ? undefined : classifyLoginPage(html);
    // Anything but the login form with a token in it (a maintenance page, a proxy's challenge, a changed layout) fails closed.
    return page?.kind === 'login' && page.csrfToken !== undefined ? { kind: 'ready', csrfToken: page.csrfToken } : { kind: 'unavailable' };
  }

  private async postForm(jar: Map<string, string>, fields: Record<string, string>, csrfToken: string): Promise<Posted> {
    const response = await this.send(jar, {
      method: 'POST',
      path: MAILCOW_LOGIN,
      headers: { accept: 'text/html', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...fields, csrf_token: csrfToken }).toString(),
    });
    if (response.status === HTTP_FOUND) {
      void response.body?.cancel();
      const location = response.headers.get('location');
      return location === null ? { kind: 'unavailable' } : { kind: 'redirect', location };
    }
    if (isPause(response.status)) {
      void response.body?.cancel();
      return { kind: 'rate_limited' };
    }
    if (response.status !== HTTP_OK) {
      void response.body?.cancel();
      return { kind: 'unavailable' };
    }
    const html = await readPage(response);
    const page = html === undefined ? undefined : classifyLoginPage(html);
    if (page?.kind === 'second_step') return { kind: 'second_step', csrfToken: page.csrfToken ?? csrfToken, totpIds: page.totpIds };
    if (page?.kind === 'login') return asksToWait(page.alerts) ? { kind: 'rate_limited' } : { kind: 'refused' };
    return { kind: 'unavailable' };
  }

  /** The login worked. Lets the session into SOGo (the hop creates the permission in the mailcow session), then proves it. */
  private async openSogo(jar: Map<string, string>, username: string, location: string): Promise<LoginResult> {
    const landing = pathOf(location);
    if (landing === MAILCOW_USER_AREA || landing === MAILCOW_LOGIN) {
      await this.endMailcowSession(jar);
      return { kind: 'not_allowed', reason: landing === MAILCOW_USER_AREA ? 'no_webmail_access' : 'setup_required' };
    }
    if (!isSogoEntry(landing)) return this.discard(jar);

    const hop = await this.send(jar, { method: 'GET', path: SSO_HOP, search: `?login=${encodeURIComponent(username)}` });
    void hop.body?.cancel();
    const hopLocation = hop.headers.get('location');
    if (hop.status !== HTTP_FOUND || hopLocation === null || !isSogoEntry(pathOf(hopLocation))) return this.discard(jar);

    const defaults = await this.send(jar, {
      method: 'POST',
      path: `${SOGO_ENTRY}/${encodeURIComponent(username)}/Preferences/jsonDefaults`,
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: '{}',
    });
    if (defaults.status === HTTP_UNAUTHORIZED || (defaults.status >= HTTP_REDIRECT_MIN && defaults.status <= HTTP_REDIRECT_MAX)) {
      void defaults.body?.cancel();
      return this.discard(jar);
    }
    const displayName = defaults.status === HTTP_OK ? displayNameFrom(await readJson(defaults), username) : username;
    if (defaults.status !== HTTP_OK) void defaults.body?.cancel();
    return { kind: 'ok', username, displayName, cookies: jar };
  }

  private async discard(jar: Map<string, string>): Promise<LoginResult> {
    await this.endMailcowSession(jar);
    return { kind: 'unavailable' };
  }

  /** mailcow's logout is any POST to a page with a "logout" field: it destroys the session. */
  private async endMailcowSession(jar: Map<string, string>): Promise<void> {
    if (jar.size === 0) return;
    try {
      const response = await this.send(jar, {
        method: 'POST',
        path: MAILCOW_LOGIN,
        headers: { accept: 'text/html', 'content-type': 'application/x-www-form-urlencoded' },
        body: 'logout=',
      });
      void response.body?.cancel();
    } catch {
      // mailcow unreachable or the session already gone: nothing more to clean up
    }
    jar.clear();
  }

  private async send(cookies: Map<string, string>, req: UpstreamRequest): Promise<Response> {
    const headers = new Headers(req.headers);
    if (cookies.size > 0) headers.set('Cookie', cookieHeader(cookies));
    headers.set('User-Agent', isModulePage(req) ? PAGE_USER_AGENT : USER_AGENT);
    const init: RequestInit = {
      method: req.method,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(this.timeoutMs),
    };
    if (req.body !== undefined) {
      init.body = req.body;
    }
    const response = await this.fetchImpl(`${this.origin}${req.path}${req.search ?? ''}`, init);
    storeCookies(cookies, response);
    return response;
  }
}

/** 403 and 429 from the front of mailcow mean "blocked for now"; 503 does only when it says when to come back. */
function isPause(status: number): boolean {
  return status === HTTP_FORBIDDEN || status === HTTP_TOO_MANY_REQUESTS;
}

function pathOf(location: string): string {
  try {
    return new URL(location, 'http://mailcow.invalid').pathname;
  } catch {
    return '';
  }
}

function isSogoEntry(pathname: string): boolean {
  return pathname === SOGO_ENTRY || pathname.startsWith(`${SOGO_ENTRY}/`);
}

/**
 * The body as text, read no further than `maxBytes`: undefined when it is longer or cannot be read. An answer is never
 * taken whole into memory first, because a body that does not end would fill it within the request's time limit.
 */
async function readText(response: Response, maxBytes: number): Promise<string | undefined> {
  if (!response.body) return '';
  const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks).toString('utf8');
      size += value.byteLength;
      if (size > maxBytes) return undefined;
      chunks.push(value);
    }
  } catch {
    return undefined;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

function readPage(response: Response): Promise<string | undefined> {
  return readText(response, MAX_PAGE_BYTES);
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return JSON.parse((await readText(response, MAX_DEFAULTS_BYTES)) ?? '') as unknown;
  } catch {
    return undefined;
  }
}

/** The mailbox owner's name as SOGo's own identity for them says it, or the email address when there is none. */
function displayNameFrom(body: unknown, username: string): string {
  const parsed = defaultsSchema.safeParse(body);
  const identities = (parsed.success ? (parsed.data.AuxiliaryMailAccounts[0]?.identities ?? []) : []).filter((identity) => (identity.fullName ?? '').trim() !== '');
  const chosen =
    identities.find((identity) => identity.isDefault === true || identity.isDefault === 1) ??
    identities.find((identity) => identity.email?.trim().toLowerCase() === username) ??
    identities[0];
  const name = chosen?.fullName?.trim().slice(0, MAX_DISPLAY_NAME_CHARS) ?? '';
  return name === '' ? username : name;
}

function cookieHeader(cookies: ReadonlyMap<string, string>): string {
  return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
}

/** mailcow sets one session cookie and SOGo at most a few more. The jar is kept in memory for every session and sent with every request, so it stays small. */
const MAX_JAR_COOKIES = 32;
const MAX_COOKIE_CHARS = 4096;

/** Applies Set-Cookie headers from an upstream response to a cookie jar. A cookie too long to be one, or one more than the jar holds, is not kept. */
function storeCookies(jar: Map<string, string>, response: Response): void {
  for (const line of response.headers.getSetCookie()) {
    const [pair = '', ...attributes] = line.split(';');
    const separator = pair.indexOf('=');
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    const expired = attributes.some(isExpiryAttribute);
    if (expired || value === '' || value === 'deleted') jar.delete(name);
    else if (name.length + value.length <= MAX_COOKIE_CHARS && (jar.has(name) || jar.size < MAX_JAR_COOKIES)) jar.set(name, value);
  }
}

function isExpiryAttribute(attribute: string): boolean {
  const [rawName = '', ...rest] = attribute.split('=');
  const name = rawName.trim().toLowerCase();
  const value = rest.join('=').trim();
  if (name === 'max-age') return Number(value) <= 0;
  if (name === 'expires') return Date.parse(value) < Date.now();
  return false;
}
