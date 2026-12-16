import { mkdtemp, writeFile } from 'node:fs/promises';
import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { AppPasswords } from '../server/app-password.ts';
import type { AutoSetup } from '../server/auto-setup.ts';
import { buildApp } from '../server/app.ts';
import { SignInLog } from '../server/audit.ts';
import { loadConfig, type Config } from '../server/config.ts';
import { PasskeyStore } from '../server/passkey-store.ts';
import { PasskeyService } from '../server/passkeys.ts';
import type { MailboxJobs } from '../server/mailbox-jobs.ts';
import type { IdentityVerifier } from '../server/identity-verify.ts';
import type { Mobile } from '../server/mobile-setup.ts';
import type { PhoneSync } from '../server/phone-sync.ts';
import type { MailImport } from '../server/mail-import.ts';
import type { Scheduler } from '../server/scheduler.ts';
import { SignatureImages } from '../server/signature-images.ts';
import { SessionStore } from '../server/sessions.ts';
import { SogoClient } from '../server/sogo.ts';
import { MockMailcow } from '../dev/mock-mailcow-login.ts';
import { LoginThrottle } from '../server/throttle.ts';

export const SECRET = 'test-secret-test-secret-test-secret-123';
export const GOOD_USER = 'alice@example.test';
export const GOOD_PASSWORD = 'correct horse';
export const TOTP_USER = 'totp@example.test';
export const TOTP_CODE = '123456';
/** Second step is a security key only: the app cannot ask for it. */
export const KEY_USER = 'key@example.test';
/** Two time-based authenticators; each accepts only its own code. */
export const MULTI_USER = 'multi@example.test';
export const MULTI_CODES = ['111111', '222222'] as const;
/** SOGo access is switched off for this mailbox. */
export const NO_WEBMAIL_USER = 'nosogo@example.test';
/** A mailbox SOGo knows no name for. */
export const NAMELESS_USER = 'plain@example.test';
/** mailcow wants a setup step first. */
export const SETUP_USER = 'setup@example.test';
/** The Set-Cookie the fake sends back on ordinary SOGo answers, to prove the jar follows renewed cookies. */
export const RENEWED_COOKIE = 'Renewed';
/** What a browser attaches to a fetch call made by the app's own page. The proxy lets only such a request reach a SOGo action. */
export const FROM_PAGE = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' } as const;
const NAMES: Readonly<Record<string, string>> = { [GOOD_USER]: 'Alice Example', [TOTP_USER]: 'Tina Totp', [MULTI_USER]: 'Max Multi' };

export interface Upstream {
  readonly url: string;
  readonly seen: { path: string; method: string; cookie: string | undefined; body: string }[];
  /** The fake mailcow login: change `mode`, read its session counts, revoke sessions. */
  readonly mailcow: MockMailcow;
  close(): Promise<void>;
}

async function readText(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

/** A tiny fake of the SOGo endpoints the backend talks to. */
export type UpstreamHook = (request: { path: string; method: string; body: string }) => { status: number; type?: string; body: string | Buffer } | undefined;

/** Attachment parts the fake SOGo serves at .../file-<name>, with the headers SOGo would send. */
const SAMPLE_FILES: Readonly<Record<string, Record<string, string>>> = {
  pdf: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="Report Q3.pdf"' },
  pdfparams: { 'Content-Type': 'Application/PDF; name="a.pdf"' },
  fakepdf: { 'Content-Type': 'application/pdfx' },
  svg: { 'Content-Type': 'image/svg+xml' },
  csv: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'inline; filename="data.csv"' },
};

function jsonDefaultsFor(user: string): unknown {
  return { AuxiliaryMailAccounts: [{ name: user, identities: [{ fullName: NAMES[user] ?? '', email: user, isDefault: true }] }] };
}

export async function startUpstream(hook?: UpstreamHook): Promise<Upstream> {
  const seen: Upstream['seen'] = [];
  let renewals = 0;
  const mailcow = new MockMailcow({
    mailboxes: {
      [GOOD_USER]: { password: GOOD_PASSWORD },
      [TOTP_USER]: { password: GOOD_PASSWORD, tfa: [{ id: 7, authmech: 'totp', keyId: 'Phone', code: TOTP_CODE }] },
      [KEY_USER]: { password: GOOD_PASSWORD, tfa: [{ id: 3, authmech: 'webauthn', keyId: 'Security key' }] },
      [MULTI_USER]: {
        password: GOOD_PASSWORD,
        tfa: [
          { id: 11, authmech: 'totp', keyId: 'Phone', code: MULTI_CODES[0] },
          { id: 12, authmech: 'totp', keyId: 'Tablet', code: MULTI_CODES[1] },
        ],
      },
      [NO_WEBMAIL_USER]: { password: GOOD_PASSWORD, sogoAccess: false },
      [NAMELESS_USER]: { password: GOOD_PASSWORD },
      [SETUP_USER]: { password: GOOD_PASSWORD, pendingSetup: true },
    },
  });
  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://upstream');
      const body = await readText(req);
      seen.push({ path: url.pathname + url.search, method: req.method ?? '', cookie: req.headers.cookie, body });
      const hooked = hook?.({ path: url.pathname, method: req.method ?? '', body });
      if (hooked) return void res.writeHead(hooked.status, { 'Content-Type': hooked.type ?? 'application/json' }).end(hooked.body);
      if (await mailcow.handle(req, res, body)) return;
      if (url.pathname === '/SOGo/' || url.pathname === '/SOGo') return void res.writeHead(200).end();
      const user = mailcow.authenticate(req);
      if (user === undefined) return void res.writeHead(302, { Location: '/' }).end();
      if (url.pathname.endsWith('/Calendar/web/reload')) {
        return void res.writeHead(401, { 'Content-Type': 'application/json' }).end('{"error":"need-auth"}');
      }
      if (url.pathname.endsWith('/Calendar/gone/reload')) return void res.writeHead(401).end();
      if (url.pathname.endsWith('/Mail/expired')) return void res.writeHead(401).end();
      if (url.pathname.endsWith('/Mail/redirect')) return void res.writeHead(302, { Location: '/SOGo/' }).end();
      if (url.pathname.endsWith('/Mail/image')) return void res.writeHead(200, { 'Content-Type': 'image/png' }).end('x');
      const sample = SAMPLE_FILES[/\/file-(\w+)$/.exec(url.pathname)?.[1] ?? ''];
      if (sample) return void res.writeHead(200, sample).end('x');
      if (url.pathname.endsWith('/Mail/page')) {
        return void res.writeHead(200, { 'Content-Type': 'text/html' }).end('<script>alert(1)</script>');
      }
      if (url.pathname.endsWith('/Preferences/jsonDefaults')) {
        return void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(jsonDefaultsFor(user)));
      }
      renewals += 1;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': `${RENEWED_COOKIE}=${renewals}; path=/` });
      res.end(JSON.stringify({ ok: true }));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    mailcow,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

export function testConfig(upstreamUrl: string, overrides: Record<string, string> = {}): Config {
  return loadConfig({
    MAILCOW_URL: upstreamUrl,
    SESSION_SECRET: SECRET,
    NODE_ENV: 'test',
    COOKIE_SECURE: 'false',
    ...overrides,
  });
}

export interface TestApp {
  readonly app: FastifyInstance;
  readonly sessions: SessionStore;
  readonly scheduler: Scheduler | undefined;
  readonly passkeys: PasskeyService | undefined;
  readonly audit: SignInLog;
  /** The directory the app serves its pages and icons from. */
  readonly webRoot: string;
  readonly upstream: Upstream;
  close(): Promise<void>;
}

export interface StartExtras {
  /** Answers some SOGo paths before the defaults do. */
  readonly hook?: UpstreamHook;
  /** Builds the scheduler for the app (scheduled send tests). */
  readonly scheduler?: (sogo: SogoClient, config: Config, throttle: LoginThrottle) => Scheduler | Promise<Scheduler>;
  /** Returns the reminders for the app (snooze and follow-up tests); called right after the scheduler is built. */
  readonly reminders?: () => MailboxJobs | undefined;
  /** Builds the automatic app password setup (mailcow API tests); called right after the scheduler is built. */
  readonly appPasswords?: (audit: SignInLog, throttle: LoginThrottle) => AppPasswords | undefined;
  /** Builds the setup that runs after sign-in; called right after the app passwords are built, with them (undefined without a mailcow API key). */
  readonly autoSetup?: (appPasswords: AppPasswords | undefined, throttle: LoginThrottle) => AutoSetup | undefined;
  /** Where the app writes its log lines (as JSON, one per line) instead of discarding them. */
  readonly logger?: { readonly level: string; readonly stream: { write(line: string): void } };
  /** Builds the phone app support (device registry, push, watcher) for the app. */
  readonly mobile?: (config: Config, audit: SignInLog, throttle: LoginThrottle, sogo: SogoClient) => Mobile | undefined | Promise<Mobile | undefined>;
  /** Builds the Exchange ActiveSync profile service (calendar and contacts for an iPhone); called with the audit log, as the app passwords are. */
  readonly phoneSync?: (audit: SignInLog) => PhoneSync | undefined;
  /** Builds the mail import (Settings, Import); called with the audit log, as the app passwords are. */
  readonly mailImport?: (audit: SignInLog) => MailImport | undefined;
  /** Builds the identity verification (emailed codes for new From addresses); called with the app's SOGo client and login throttle. */
  readonly identityVerifier?: (sogo: SogoClient, throttle: LoginThrottle) => IdentityVerifier | undefined;
}

export async function startApp(overrides: Record<string, string> = {}, extras: StartExtras = {}): Promise<TestApp> {
  const upstream = await startUpstream(extras.hook);
  const config = testConfig(upstream.url, overrides);
  const sessions = new SessionStore({ idleMs: config.sessionIdleMs, maxMs: config.sessionMaxMs });
  const sogo = new SogoClient(config.mailcowOrigin, config.upstreamTimeoutMs);
  const throttle = new LoginThrottle(config.login);
  const scheduler = await extras.scheduler?.(sogo, config, throttle);
  const reminders = extras.reminders?.();
  const audit = await SignInLog.open({ secret: SECRET });
  const appPasswords = extras.appPasswords?.(audit, throttle);
  const autoSetup = extras.autoSetup?.(appPasswords, throttle);
  const mobile = await extras.mobile?.(config, audit, throttle, sogo);
  const phoneSync = extras.phoneSync?.(audit);
  const mailImport = extras.mailImport?.(audit);
  const identityVerifier = extras.identityVerifier?.(sogo, throttle);
  const passkeys = config.passkeys.enabled
    ? new PasskeyService(config.passkeys, await PasskeyStore.open(config.passkeys.storePath), config.login)
    : undefined;
  const signatureImages = config.signatureImages.enabled ? await SignatureImages.open(config.signatureImages.directory, config.sessionSecret) : undefined;
  const webRoot = await mkdtemp(path.join(os.tmpdir(), 'webmail-test-'));
  await writeFile(path.join(webRoot, 'index.html'), '<!doctype html><title>test</title>');
  await writeFile(path.join(webRoot, 'login.html'), '<!doctype html><title>sign in</title>');
  const app = await buildApp({
    config,
    sessions,
    throttle,
    sogo,
    scheduler,
    reminders,
    appPasswords,
    autoSetup,
    mobile,
    phoneSync,
    mailImport,
    passkeys,
    signatureImages,
    identityVerifier,
    audit,
    webRoot,
    vendorRoots: {},
    logger: extras.logger ?? false,
  });
  await app.ready();
  return {
    app,
    sessions,
    scheduler,
    passkeys,
    audit,
    webRoot,
    upstream,
    close: async () => {
      await app.close();
      await upstream.close();
    },
  };
}

/** How many credential posts reached the fake mailcow login (the password check itself, not the page loads). */
export function loginPosts(upstream: Upstream): number {
  return upstream.seen.filter((entry) => entry.method === 'POST' && entry.path === '/' && entry.body.includes('login_user=')).length;
}

/** Signs in through the API and returns the cookie and CSRF token for later requests. */
export async function signIn(test: TestApp, username = GOOD_USER, password = GOOD_PASSWORD): Promise<{ cookie: string; csrf: string }> {
  const response = await test.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
  const set = response.cookies[0];
  if (response.statusCode !== 200 || !set) throw new Error(`sign-in failed: ${response.statusCode} ${response.body}`);
  const body = response.json<{ csrfToken: string }>();
  return { cookie: `${set.name}=${set.value}`, csrf: body.csrfToken };
}
