import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import fastifyRateLimit from '@fastify/rate-limit';
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import fastifyStatic from '@fastify/static';
import { z } from 'zod';
import type { Config } from './config.ts';
import { registerSecurityRoutes, signInAlert } from './audit-routes.ts';
import { describeClient, SignInLog, type SignInInput } from './audit.ts';
import { computeBuildId } from './build-id.ts';
import { csrfToken, isValidCsrfToken } from './csrf.ts';
import type { MailboxJobs } from './mailbox-jobs.ts';
import { registerAssociationRoutes } from './mobile-association.ts';
import { registerMobileRoutes } from './mobile-routes.ts';
import type { Mobile } from './mobile-setup.ts';
import type { PhoneSync } from './phone-sync.ts';
import { registerPhoneSyncRoutes } from './phone-sync-routes.ts';
import { registerImportRoutes } from './import-routes.ts';
import type { MailImport } from './mail-import.ts';
import { registerReminderRoutes } from './mailbox-jobs-routes.ts';
import { registerAppPasswordRoutes } from './app-password-routes.ts';
import { requesterOf, type AppPasswords } from './app-password.ts';
import type { AutoSetup } from './auto-setup.ts';
import { registerScheduleRoutes } from './schedule-routes.ts';
import type { Scheduler } from './scheduler.ts';
import type { Session, SessionInit, SessionStore } from './sessions.ts';
import { loginRefusal, type SogoClient } from './sogo.ts';
import { isDownloadPath, isEmbeddablePath, resolveSogoPath } from './sogo-path.ts';
import { registerPasskeyRoutes } from './passkey-routes.ts';
import { registerIdentityVerificationRoutes } from './identity-verify-routes.ts';
import type { IdentityVerifier } from './identity-verify.ts';
import { registerSignatureRoutes } from './signature-routes.ts';
import type { SignatureImages } from './signature-images.ts';
import type { PasskeyService } from './passkeys.ts';
import type { LoginThrottle } from './throttle.ts';
import { registerCardRoutes } from './email-cards/routes.ts';
import { registerUnsubscribeRoutes } from './unsubscribe.ts';

export interface AppDeps {
  readonly config: Config;
  readonly sessions: SessionStore;
  readonly throttle: LoginThrottle;
  readonly sogo: SogoClient;
  /** Sends queued messages later. Present exactly when config.scheduledSend.enabled; its routes exist only then. */
  readonly scheduler: Scheduler | undefined;
  /** Snoozed messages and follow-up reminders. Present exactly when the scheduler is; its routes exist only then. */
  readonly reminders?: MailboxJobs | undefined;
  /** Creates and revokes the app password through the mailcow API. Present only with the scheduler and MAILCOW_API_KEY; its routes exist only then. */
  readonly appPasswords?: AppPasswords | undefined;
  /** Sets the app password up in the background after sign-in. Present only with appPasswords and BACKGROUND_ACCESS_AUTO_SETUP. */
  readonly autoSetup?: AutoSetup | undefined;
  /** Passkey sign-in. Present exactly when config.passkeys.enabled; its routes exist only then. */
  readonly passkeys: PasskeyService | undefined;
  /** Phone app support: the registry of phones, push and the change watcher. Present exactly when MOBILE_DEVICE_STORE_PATH is set; without it only the status route exists. */
  readonly mobile?: Mobile | undefined;
  /** Calendar and contacts for an iPhone through an Exchange ActiveSync profile. Present only with MAILCOW_API_KEY; its routes exist only then. */
  readonly phoneSync?: PhoneSync | undefined;
  /** Copies mail in from another provider through a mailcow sync job. Present only with MAILCOW_API_KEY; its routes exist only then. */
  readonly mailImport?: MailImport | undefined;
  /** Public hosting of signature images. Present exactly when config.signatureImages.enabled; its routes exist only then. */
  readonly signatureImages?: SignatureImages | undefined;
  /** Emails a code to an address a person wants to use as a From address. Present exactly when scheduled send is on (it sends with the stored app password); its routes exist only then. */
  readonly identityVerifier?: IdentityVerifier | undefined;
  /** Sign-in log. Without one the app keeps an in-memory log of its own (no file, emptied by a restart). */
  readonly audit?: SignInLog;
  readonly webRoot: string;
  /** URL prefix (e.g. /vendor/dompurify/) mapped to a directory of third-party static files. */
  readonly vendorRoots: Readonly<Record<string, string>>;
  readonly logger: NonNullable<FastifyServerOptions['logger']>;
}

const SESSION_COOKIE_SECURE = '__Host-wm_sid';
const SESSION_COOKIE_PLAIN = 'wm_sid';
const API_PREFIX = '/api/sogo/';
const MS_PER_SECOND = 1_000;
const HTTP_UNAUTHORIZED = 401;
const READY_CACHE_MS = 10_000;
const MAX_QUERY_LENGTH = 4_096;
const API_RATE_LIMIT = { max: 600, timeWindow: '1 minute' } as const;
const LOGIN_RATE_LIMIT = { max: 10, timeWindow: '1 minute' } as const;
const PROXY_METHODS = ['GET', 'POST', 'PUT', 'DELETE'] as const;
const SAFE_METHODS: readonly string[] = ['GET', 'HEAD', 'OPTIONS'];
const FORWARDED_REQUEST_HEADERS = ['accept', 'content-type', 'range'] as const;
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'content-disposition'] as const;
const ONE_YEAR_SECONDS = 31_536_000;
/** Scripts, styles, the worker and the vendored files of a build are served under /b/<build id>/ and nowhere else. */
const BUILD_PREFIX = '/b/';
/** The files of the web root that are code: they exist only under the build prefix. */
const CODE_PATH = /^\/(?:js|css)\/|^\/sw\.js$/;
/** Where a page names its entry script and stylesheet (href="/css/..." or src="/js/..."), to be put under the build prefix. */
const PAGE_CODE_LINK = /\b(href|src)="\/(js|css)\//g;
// Anything that is not JSON (attachments, message source) is served inert: no scripts, no origin.
const INERT_CONTENT_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";
// A PDF shown by the browser's own viewer inside this page's <iframe> (the attachment preview) does not use `sandbox`: some
// browsers do not start their built-in PDF viewer in a sandboxed document. It still cannot load or run anything
// (default-src 'none') and only this origin may frame it. Every other response, and every PDF not requested by an <iframe>,
// keeps INERT_CONTENT_CSP.
const FRAMED_PDF_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'";
const PDF_TYPE = /^application\/pdf\s*(?:;|$)/;
// Content types that are safe to show inline from this origin; everything else is forced to download. SVG is only safe
// because INERT_CONTENT_CSP's sandbox stops its scripts when it is opened on its own; as an <img> it never runs any.
const INLINE_SAFE_TYPE = /^(?:(?:image\/(?:png|jpe?g|gif|webp|bmp|avif|svg\+xml)|application\/pdf|text\/plain)(?=\s*(?:;|$))|audio\/|video\/)/;

const loginBody = z.object({
  username: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(1024),
  verificationCode: z
    .string()
    .regex(/^\d{6}$/)
    .optional(),
});

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, sessions, throttle, sogo, scheduler, reminders, appPasswords, autoSetup, passkeys, mobile, phoneSync } = deps;
  const audit = deps.audit ?? (await SignInLog.open({ secret: config.sessionSecret }));
  const buildId = await computeBuildId(deps.webRoot, Object.values(deps.vendorRoots));
  const cookieName = config.cookieSecure ? SESSION_COOKIE_SECURE : SESSION_COOKIE_PLAIN;
  const assets = `${BUILD_PREFIX}${buildId}`;
  const app = Fastify({
    logger: deps.logger,
    trustProxy: (_address: string, hop: number) => hop < config.trustProxyHops,
    bodyLimit: 64 * 1024,
    requestTimeout: 120_000,
    keepAliveTimeout: 65_000,
  });

  // Set before any route exists: a route keeps the error handler that was in place when it was added, so one set at
  // the end would leave every route with Fastify's own, which sends the message of an unexpected error to the browser.
  app.setErrorHandler((error: FastifyError, req, reply) => {
    const statusCode = typeof error.statusCode === 'number' && error.statusCode >= 400 ? error.statusCode : 500;
    if (statusCode >= 500) req.log.error({ err: error }, 'request failed');
    const message = statusCode >= 500 ? 'Something went wrong.' : error.message;
    return reply.code(statusCode).send(apiError(statusCode === 429 ? 'rate_limited' : 'request_failed', message, req.id));
  });

  await app.register(fastifyCookie);
  await app.register(fastifyRateLimit, { global: false });
  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        // data: is for the message frame, which carries its own copy of Inter (web/js/views/mail/body-renderer.js): a
        // srcdoc frame also obeys this policy, and it is sandboxed, so 'self' never matches there.
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        frameSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        // The service worker and the install manifest are this site's own files and nothing else may run as a worker.
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        // helmet adds this directive on its own; over plain http (local runs) it has to be taken out again.
        upgradeInsecureRequests: config.cookieSecure ? [] : null,
      },
    },
    hsts: config.cookieSecure,
    referrerPolicy: { policy: 'no-referrer' },
  });

  // API answers carry session details and mail data: never let a browser or proxy keep them.
  app.addHook('onRequest', (req, reply, done) => {
    if (req.url.startsWith('/api/')) void reply.header('cache-control', 'no-store');
    done();
  });

  app.addHook('onClose', () => audit.flush());

  const currentSession = (req: FastifyRequest): Session | undefined => {
    const id = req.cookies[cookieName];
    return id === undefined ? undefined : sessions.get(id);
  };

  const clearSessionCookie = (reply: FastifyReply): void => {
    void reply.clearCookie(cookieName, { path: '/', httpOnly: true, secure: config.cookieSecure, sameSite: 'strict' });
  };

  /** Opens an app session and puts its cookie on the reply: what signing in does, and what a phone resuming a stored session does. */
  const startSession = (reply: FastifyReply, init: SessionInit): Session => {
    const session = sessions.create(init);
    void reply.setCookie(cookieName, session.id, {
      path: '/',
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'strict',
      maxAge: Math.floor(config.sessionMaxMs / MS_PER_SECOND),
    });
    return session;
  };

  /** Returns the session, or answers 401/403 itself and returns undefined. */
  const authorize = (req: FastifyRequest, reply: FastifyReply): Session | undefined => {
    const session = currentSession(req);
    if (!session) {
      void reply.code(401).send(apiError('unauthenticated', 'Sign in to continue.', req.id));
      return undefined;
    }
    // Browsers label requests with where they came from. Only this page itself (or a direct visit) may use the API,
    // which also stops a sibling subdomain from triggering GET requests that SOGo treats as actions.
    const fetchSite = req.headers['sec-fetch-site'];
    if (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      void reply.code(403).send(apiError('csrf_rejected', 'Request rejected.', req.id));
      return undefined;
    }
    if (!SAFE_METHODS.includes(req.method) && !passesCsrf(req, session, config.sessionSecret)) {
      void reply.code(403).send(apiError('csrf_rejected', 'Request rejected.', req.id));
      return undefined;
    }
    return session;
  };

  app.get('/healthz', () => ({ status: 'ok' }));

  // Which deployment is live: pages compare it with the one they loaded to offer a reload.
  app.get('/api/app-version', () => ({ build: buildId }));

  let readyCheckedAt = 0;
  let ready = false;
  app.get('/readyz', async (_req, reply) => {
    const now = Date.now();
    if (now - readyCheckedAt > READY_CACHE_MS) {
      ready = await sogo.reachable();
      readyCheckedAt = now;
    }
    return reply.code(ready ? 200 : 503).send({ status: ready ? 'ready' : 'upstream_unreachable' });
  });

  // The two pages. Each names its script and stylesheet under this build's own prefix, /b/<build id>/, and every import
  // inside them is relative. So all the code a page runs comes from the deployment that served the page, however long
  // a browser or a CDN keeps a file: the next deployment has other addresses. The pages themselves are never kept.
  const sendPage = async (reply: FastifyReply, file: string): Promise<FastifyReply> => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- webRoot is fixed startup configuration
    const html = await readFile(path.join(deps.webRoot, file), 'utf8');
    return reply.type('text/html; charset=utf-8').header('cache-control', 'no-cache').send(html.replaceAll(PAGE_CODE_LINK, `$1="${assets}/$2/`));
  };
  app.get('/', (_req, reply) => sendPage(reply, 'index.html'));
  app.get('/index.html', (_req, reply) => reply.redirect('/', 301));
  // The sign-in page lives at /login; the .html address only redirects there.
  app.get('/login', (_req, reply) => sendPage(reply, 'login.html'));
  app.get('/login.html', (_req, reply) => reply.redirect('/login', 301));

  app.post('/api/auth/login', { config: { rateLimit: LOGIN_RATE_LIMIT } }, async (req, reply) => {
    const parsed = loginBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send(apiError('invalid_request', 'Enter your email address and password.', req.id));
    }
    const { username, password, verificationCode } = parsed.data;
    const attempt: SignInInput = { method: audit.methodFor(req.ip), client: describeClient(req.headers['user-agent'], req.ip) };

    const reservation = throttle.reserve(req.ip, username);
    if (!reservation.allowed) {
      req.log.warn({ scope: reservation.scope }, 'login blocked by throttle');
      audit.recordFailure(username, 'blocked', attempt);
      return reply
        .code(429)
        .header('Retry-After', String(reservation.retryAfterSeconds))
        .send(apiError('too_many_attempts', 'Too many sign-in attempts. Try again later.', req.id));
    }

    const result = await sogo.login(username, password, verificationCode);
    switch (result.kind) {
      case 'ok': {
        reservation.release();
        audit.spendProof(req.ip);
        const recorded = audit.recordSuccess(result.username, attempt);
        const session = startSession(reply, { ...result, client: attempt.client, signInEventId: recorded.event.id });
        // Background access is set up after the answer is on its way: the mailbox password is not passed on (it was checked above and is not needed), and nothing here can fail the sign-in.
        autoSetup?.onSignIn(requesterOf(req, result.username), req.id);
        return sessionPayload(session, config, audit, { phoneSync: phoneSync !== undefined, identityVerification: deps.identityVerifier !== undefined, mailImport: deps.mailImport !== undefined });
      }
      case 'totp_required':
        reservation.release();
        return reply.send({ status: 'totp_required' });
      case 'invalid_totp':
        audit.recordFailure(username, 'failure', attempt);
        return reply.code(401).send(apiError('invalid_totp', 'That verification code is not valid.', req.id));
      case 'invalid_credentials':
        audit.recordFailure(username, 'failure', attempt);
        return reply.code(401).send(apiError('invalid_credentials', 'Incorrect email address or password.', req.id));
      case 'rate_limited':
      case 'tfa_unsupported':
      case 'not_allowed': {
        reservation.release();
        const refusal = loginRefusal(result);
        return reply.code(refusal.status).send(apiError(refusal.code, refusal.message, req.id));
      }
      case 'unavailable':
        reservation.release();
        req.log.error('mailcow login unavailable');
        return reply.code(502).send(apiError('upstream_unavailable', 'The mail server is not reachable.', req.id));
    }
  });

  app.get('/api/auth/session', { config: { rateLimit: API_RATE_LIMIT } }, (req, reply) => {
    const session = authorize(req, reply);
    return session ? sessionPayload(session, config, audit, { phoneSync: phoneSync !== undefined, identityVerification: deps.identityVerifier !== undefined, mailImport: deps.mailImport !== undefined }) : reply;
  });

  app.post('/api/auth/logout', { config: { rateLimit: API_RATE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    await sogo.logout(session);
    // Signing out is also signing the phone out of notifications: its push token goes with the session.
    await mobile?.sessionEnded(session, describeClient(req.headers['user-agent'], req.ip));
    sessions.destroy(session.id);
    clearSessionCookie(reply);
    return reply.code(204).send();
  });

  const endSession = (req: FastifyRequest, reply: FastifyReply, session: Session): FastifyReply => {
    req.log.warn('mailcow session no longer valid');
    sessions.destroy(session.id);
    clearSessionCookie(reply);
    return reply.code(401).send(apiError('session_expired', 'Your session has ended. Sign in again.', req.id));
  };
  if (scheduler && config.scheduledSend.enabled) {
    registerScheduleRoutes({
      app,
      scheduler,
      appPasswords,
      autoSetup,
      throttle,
      maxMessageBytes: config.scheduledSend.limits.maxMessageBytes,
      authorize,
      apiError,
      endSession,
    });
    if (appPasswords) registerAppPasswordRoutes({ app, appPasswords, autoSetup, sogo, throttle, authorize, apiError });
    if (reminders) registerReminderRoutes({ app, jobs: reminders, authorize, apiError });
  }
  registerSecurityRoutes({
    app,
    audit,
    sessions,
    sogo,
    sessionSecret: config.sessionSecret,
    authorize,
    clearSessionCookie,
    apiError,
    ...(mobile ? { onSessionEnded: mobile.sessionEnded } : {}),
  });
  registerMobileRoutes({ app, mobile, pushRequested: config.mobile.pushRequested, audit, sessionSecret: config.sessionSecret, authorize, apiError, startSession });
  if (phoneSync) registerPhoneSyncRoutes({ app, phoneSync, authorize, apiError });
  if (deps.mailImport) registerImportRoutes({ app, mailImport: deps.mailImport, authorize, apiError });
  registerAssociationRoutes(app, config.mobile.association);
  if (passkeys && config.passkeys.enabled) {
    // A passkey check that succeeded is what lets the password sign-in right after it be labelled a passkey sign-in.
    app.addHook('onResponse', (req, reply, done) => {
      if (req.routeOptions.url === '/api/passkey/verify' && reply.statusCode === 200) audit.noteProof(req.ip);
      done();
    });
    registerPasskeyRoutes({ app, passkeys, sogo, throttle, authorize, apiError, origin: config.passkeys.origin });
  }
  registerUnsubscribeRoutes({ app, sogo, authorize, apiError, endSession });
  registerCardRoutes({ app, sogo, authorize, apiError, endSession, secret: config.sessionSecret });
  if (deps.identityVerifier) registerIdentityVerificationRoutes({ app, verifier: deps.identityVerifier, authorize, apiError });
  // The social icons are files of the app and are always served; uploaded pictures need a directory (SIGNATURE_IMAGE_PATH).
  await registerSignatureRoutes({ app, images: deps.signatureImages, iconDirectory: path.join(deps.webRoot, 'img', 'signature'), authorize, apiError });

  // Fastify plugins are async by convention; this one only registers routes.
  // eslint-disable-next-line @typescript-eslint/require-await
  await app.register(async (proxy) => {
    proxy.removeAllContentTypeParsers();
    proxy.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: config.maxUploadBytes }, (_req, body, done) => {
      done(null, body);
    });

    proxy.route({
      method: [...PROXY_METHODS],
      url: `${API_PREFIX}*`,
      bodyLimit: config.maxUploadBytes,
      config: { rateLimit: API_RATE_LIMIT },
      // Check the session before the body is read, so anonymous clients cannot make us buffer large uploads.
      onRequest: (req, reply, done) => {
        if (authorize(req, reply)) done();
      },
      handler: async (req, reply) => {
        const session = authorize(req, reply);
        if (!session) return reply;

        const rawUrl = req.raw.url ?? '';
        const queryStart = rawUrl.indexOf('?');
        const pathname = queryStart === -1 ? rawUrl : rawUrl.slice(0, queryStart);
        const search = queryStart === -1 ? '' : rawUrl.slice(queryStart);
        const resolved = resolveSogoPath(pathname.slice(API_PREFIX.length), session.username);
        if (!resolved.ok || search.length > MAX_QUERY_LENGTH) {
          return reply.code(400).send(apiError('invalid_path', 'That request is not allowed.', req.id));
        }
        if (resolved.readOnly && req.method !== 'GET') {
          return reply.code(405).send(apiError('method_not_allowed', 'That request is not allowed.', req.id));
        }
        // SOGo runs many of its actions on a plain GET (mark a folder as read, empty the trash, delete a folder), so only
        // this app's own fetch calls may reach one. What an element loads (mail can embed <img src>, pages can prefetch)
        // must be a message part or a contact photo. A navigation (an address someone typed or opened from another
        // program, a link drawn from message data, a download link) must be one of those or a download the app links to.
        // A browser too old to label its requests has to show the CSRF token, which the app's fetch calls always carry.
        const dest = req.headers['sec-fetch-dest'];
        const mode = req.headers['sec-fetch-mode'];
        const unlabelled = mode === undefined && dest === undefined;
        const fromFetch = unlabelled
          ? passesCsrf(req, session, config.sessionSecret)
          : (mode === undefined || mode === 'cors' || mode === 'same-origin') && (dest === undefined || dest === 'empty');
        if (!fromFetch) {
          const navigation = unlabelled || (mode === 'navigate' && (dest === 'document' || dest === 'empty'));
          if (!isEmbeddablePath(resolved.path) && !(navigation && isDownloadPath(resolved.path))) {
            return reply.code(403).send(apiError('invalid_path', 'That request is not allowed.', req.id));
          }
        }

        const headers: Record<string, string> = {};
        for (const name of FORWARDED_REQUEST_HEADERS) {
          const value = req.headers[name];
          if (typeof value === 'string') headers[name] = value;
        }

        let upstream: Response;
        try {
          upstream = await sogo.request(session, {
            method: req.method,
            path: resolved.path,
            search,
            headers,
            ...(Buffer.isBuffer(req.body) ? { body: req.body } : {}),
          });
        } catch (error) {
          const timedOut = error instanceof Error && error.name === 'TimeoutError';
          req.log.error({ timedOut }, 'mailcow request failed');
          return reply
            .code(timedOut ? 504 : 502)
            .send(apiError(timedOut ? 'upstream_timeout' : 'upstream_unavailable', 'The mail server did not respond.', req.id));
        }

        const endSession = (): FastifyReply => {
          req.log.warn({ upstreamStatus: upstream.status }, 'mailcow session no longer valid');
          sessions.destroy(session.id);
          clearSessionCookie(reply);
          return reply.code(401).send(apiError('session_expired', 'Your session has ended. Sign in again.', req.id));
        };
        if (upstream.status === HTTP_UNAUTHORIZED && resolved.path.endsWith('/reload')) {
          // SOGo answers 401 {"error":"need-auth"} when a subscribed web calendar needs a login.
          // That is an expected answer about the calendar, not a lost session.
          const text = await upstream.text();
          if (isNeedAuthBody(text)) {
            return reply.code(HTTP_UNAUTHORIZED).type('application/json; charset=utf-8').header('cache-control', 'private, no-store').send(text);
          }
          return endSession();
        }
        if (upstream.status === HTTP_UNAUTHORIZED || (upstream.status >= 300 && upstream.status < 400)) {
          void upstream.body?.cancel();
          return endSession();
        }

        void reply.code(upstream.status).header('cache-control', 'private, no-store');
        for (const name of FORWARDED_RESPONSE_HEADERS) {
          const value = upstream.headers.get(name);
          if (value !== null) void reply.header(name, value);
        }
        const contentType = (upstream.headers.get('content-type') ?? '').toLowerCase();
        if (!contentType.startsWith('application/json')) {
          if (PDF_TYPE.test(contentType) && req.headers['sec-fetch-dest'] === 'iframe') {
            void reply.header('content-security-policy', FRAMED_PDF_CSP).header('content-disposition', dispositionAs('inline', upstream.headers.get('content-disposition')));
          } else {
            void reply.header('content-security-policy', INERT_CONTENT_CSP);
            if (!INLINE_SAFE_TYPE.test(contentType)) {
              // Anything that is not a plain image, PDF, text or media file is only ever offered as a download.
              void reply
                .header('content-type', 'application/octet-stream')
                .header('content-disposition', dispositionAs('attachment', upstream.headers.get('content-disposition')));
            }
          }
        }
        return reply.send(upstream.body ? Readable.fromWeb(upstream.body) : null);
      },
    });
  });

  // Pictures, icons, sounds and the manifest keep their plain addresses. Scripts, styles and the worker do not: they are
  // served under the build's prefix only, so an address left over from an earlier deployment answers 404 instead of a
  // file of this one (a page running a mix of two deployments is what breaks after a deploy).
  await app.register(fastifyStatic, {
    root: deps.webRoot,
    prefix: '/',
    decorateReply: false,
    index: false,
    allowedPath: (pathName) => !CODE_PATH.test(pathName) && !pathName.endsWith('.html'),
    setHeaders: (res, filePath) => {
      const immutable = /\.(woff2?|png|svg|ico)$/.test(filePath);
      void res.header('Cache-Control', immutable ? `public, max-age=${ONE_YEAR_SECONDS}, immutable` : 'no-cache');
    },
  });
  // A build's files never change under their address, so in production a browser and a CDN may keep them for good (a CDN
  // that lengthens short lifetimes, as Cloudflare's browser cache setting does, leaves a long one alone). Outside
  // production they are revalidated, so an edit shows on reload without a restart.
  const versionedCache = config.isProduction ? `public, max-age=${ONE_YEAR_SECONDS}, immutable` : 'no-cache';
  const serviceWorkerPath = path.resolve(deps.webRoot, 'sw.js');
  await app.register(fastifyStatic, {
    root: deps.webRoot,
    prefix: `${assets}/`,
    decorateReply: false,
    index: false,
    allowedPath: (pathName) => CODE_PATH.test(pathName),
    setHeaders: (res, filePath) => {
      void res.header('Cache-Control', versionedCache);
      // The worker's file sits under the build prefix, and it may control the whole site.
      if (path.resolve(filePath) === serviceWorkerPath) void res.header('Service-Worker-Allowed', '/');
    },
  });
  // The vendored files (the sanitiser is code the page trusts, the font is drawn by the styles) are a build's files too:
  // an updated package has a new address at once.
  for (const [prefix, root] of Object.entries(deps.vendorRoots)) {
    await app.register(fastifyStatic, {
      root,
      prefix: `${assets}${prefix}`,
      decorateReply: false,
      index: false,
      setHeaders: (res) => {
        void res.header('Cache-Control', versionedCache);
      },
    });
  }

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) {
      return reply.code(404).send(apiError('not_found', 'Not found.', req.id));
    }
    // A file of another build, or of none: never kept, so a CDN cannot hand an old "not found" to the pages of the next deployment.
    if (req.url.startsWith(BUILD_PREFIX)) void reply.header('cache-control', 'no-store');
    return reply.code(404).type('text/plain').send('Not found');
  });

  return app;
}

function sessionPayload(
  session: Session,
  config: Config,
  audit: SignInLog,
  features: { readonly phoneSync: boolean; readonly identityVerification: boolean; readonly mailImport: boolean },
): Record<string, string | number | boolean | object | null> {
  return {
    username: session.username,
    displayName: session.displayName,
    csrfToken: csrfToken(config.sessionSecret, session.id),
    mailcowUiUrl: config.mailcowUiUrl,
    maxUploadBytes: config.maxUploadBytes,
    scheduledSend: config.scheduledSend.enabled,
    signatureImages: config.signatureImages.enabled,
    publicOrigin: config.publicOrigin ?? null,
    identityVerification: features.identityVerification,
    scheduleMaxHours: config.scheduledSend.maxMs / 3_600_000,
    passkeys: config.passkeys.enabled,
    mobileDevices: config.mobile.storePath !== undefined,
    phoneSync: features.phoneSync,
    mailImport: features.mailImport,
    offlineAuto: config.offlineAutoEnable,
    signInAlert: signInAlert(audit, session),
  };
}

function apiError(code: string, message: string, requestId: string): { error: string; message: string; requestId: string } {
  return { error: code, message, requestId };
}

/** State-changing requests need the session's CSRF token and, when sent, an Origin header that matches the request host. */
function passesCsrf(req: FastifyRequest, session: Session, secret: string): boolean {
  const token = req.headers['x-csrf-token'];
  if (typeof token !== 'string' || !isValidCsrfToken(secret, session.id, token)) return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === req.host;
  } catch {
    return false;
  }
}

function isNeedAuthBody(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as { error?: unknown } | null;
    return parsed?.error === 'need-auth';
  } catch {
    return false;
  }
}

/** The upstream Content-Disposition with its type replaced (a PDF the page frames must be inline, any other download an attachment), so the file name survives. */
function dispositionAs(type: 'attachment' | 'inline', upstream: string | null): string {
  return upstream?.includes(';') ? `${type};${upstream.slice(upstream.indexOf(';') + 1)}` : type;
}
