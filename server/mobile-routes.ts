import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requesterOf } from './app-password.ts';
import { describeClient, type ClientInfo, type SignInLog } from './audit.ts';
import { sessionLabel } from './audit-routes.ts';
import { csrfToken } from './csrf.ts';
import {
  appVersion,
  capabilities,
  DEFAULT_NOTIFICATIONS,
  deviceName,
  locale,
  MAX_DEVICES_PER_USER,
  mergeNotifications,
  notificationPatch,
  pushTokenSchema,
  timeZone,
  type DeviceView,
} from './mobile-devices.ts';
import type { Mobile } from './mobile-setup.ts';
import type { Session } from './sessions.ts';
import { clientKey } from './throttle.ts';
import { WindowLimiter } from './window-limiter.ts';

export interface MobileRouteDeps {
  readonly app: FastifyInstance;
  /** The phone registry and what hangs on it. Undefined when MOBILE_DEVICE_STORE_PATH is not set: then only the status route exists. */
  readonly mobile: Mobile | undefined;
  readonly pushRequested: boolean;
  readonly audit: SignInLog;
  readonly sessionSecret: string;
  /** Answers 401/403 itself and returns undefined when there is no valid signed-in session with CSRF. */
  readonly authorize: (req: FastifyRequest, reply: FastifyReply) => Session | undefined;
  readonly apiError: (code: string, message: string, requestId: string) => { error: string; message: string; requestId: string };
  /** Opens an app session for these cookies and sets the app's session cookie on the reply, exactly as signing in does. */
  readonly startSession: (reply: FastifyReply, init: { readonly username: string; readonly displayName: string; readonly cookies: Map<string, string>; readonly client: ClientInfo }) => Session;
}

/** Counted per client address (an IPv6 client per /64), on top of the per-person limit on registrations. */
const keyGenerator = (req: FastifyRequest): string => clientKey(req.ip);
const READ_LIMIT = { max: 120, timeWindow: '1 minute', keyGenerator } as const;
const WRITE_LIMIT = { max: 30, timeWindow: '1 minute', keyGenerator } as const;
/** The app tells the server it is in use every few minutes; a phone that does it faster than this gets the limit. */
const SEEN_LIMIT = { max: 60, timeWindow: '1 minute', keyGenerator } as const;
/** Resuming is the one public route that opens a session: per client address a few a minute, and a failure budget per client and per phone. */
const RESUME_LIMIT = { max: 10, timeWindow: '1 minute', keyGenerator } as const;
const RESUME_WINDOW_MS = 600_000;
const RESUME_FAILURES_PER_CLIENT = 20;
const RESUME_FAILURES_PER_DEVICE = 5;
const REGISTRATIONS_PER_HOUR = 20;
const HOUR_MS = 3_600_000;
const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

const platform = z.enum(['ios', 'android']);
const registerBody = z.strictObject({
  platform,
  pushToken: z.string().max(4096).nullable().optional(),
  appVersion,
  deviceName,
  locale,
  timeZone,
  capabilities: capabilities.optional(),
  notifications: notificationPatch.optional(),
});
const patchBody = z.strictObject({
  deviceName: deviceName.optional(),
  pushToken: z.string().max(4096).nullable().optional(),
  appVersion: appVersion.optional(),
  locale: locale.optional(),
  timeZone: timeZone.optional(),
  capabilities: capabilities.optional(),
  notifications: notificationPatch.optional(),
});
const idParams = z.strictObject({ id: z.string().regex(ID_PATTERN) });
const emptyBody = z.strictObject({});
const resumeBody = z.strictObject({ deviceId: z.string().regex(ID_PATTERN), deviceToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });

/**
 * The routes the native phone app uses to say it exists and to learn what the server does for it.
 *
 * - `GET /api/mobile/status`: always there, for a signed-in session. What push is set up, and what is watched for this person.
 * - `GET/POST /api/mobile/devices`, `PATCH/DELETE /api/mobile/devices/:id`, `POST /api/mobile/devices/:id/seen`: the phone registry,
 *   only when MOBILE_DEVICE_STORE_PATH is set.
 *
 * Every route needs a session and every change the CSRF token, and each only ever sees the signed-in person's own phones. A phone
 * is named by an opaque id the server made. Push tokens are accepted and replaced here but never returned.
 */
export function registerMobileRoutes(deps: MobileRouteDeps): void {
  const { app, mobile, pushRequested, audit, sessionSecret, authorize, apiError, startSession } = deps;

  app.get('/api/mobile/status', { config: { rateLimit: READ_LIMIT } }, (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const dispatcher = mobile?.dispatcher;
    const pushState = !pushRequested ? 'off' : dispatcher?.enabled === true ? 'ready' : 'no_provider';
    return {
      registry: mobile !== undefined,
      staySignedIn: mobile?.resume !== undefined,
      maxDevices: MAX_DEVICES_PER_USER,
      devices: mobile?.devices.list(session.username).length ?? 0,
      push: {
        state: pushState,
        ios: dispatcher?.platformState('ios') ?? 'unconfigured',
        android: dispatcher?.platformState('android') ?? 'unconfigured',
      },
      watch: mobile?.worker?.view(session.username) ?? null,
      serverTime: Date.now(),
    };
  });

  if (!mobile) return;
  const { devices, resume } = mobile;
  const registrations = new WindowLimiter(REGISTRATIONS_PER_HOUR, HOUR_MS, Date.now);
  /** A phone as its owner sees it: with the date until which it stays signed in, if it does. */
  const present = (owner: string, device: DeviceView): DeviceView & { staysSignedInUntil: number | null } => ({ ...device, staysSignedInUntil: mobile.resume?.stayUntil(owner, device.id) ?? null });

  app.get('/api/mobile/devices', { config: { rateLimit: READ_LIMIT } }, (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    return { devices: devices.list(session.username).map((device) => present(session.username, device)), max: MAX_DEVICES_PER_USER };
  });

  app.post('/api/mobile/devices', { config: { rateLimit: WRITE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const parsed = registerBody.safeParse(req.body);
    const token = parsed.success && parsed.data.pushToken !== undefined && parsed.data.pushToken !== null ? pushTokenSchema(parsed.data.platform).safeParse(parsed.data.pushToken) : undefined;
    const notifications = parsed.success ? mergeNotifications(DEFAULT_NOTIFICATIONS, parsed.data.notifications) : undefined;
    if (!parsed.success || token?.success === false || notifications === undefined) {
      return reply.code(400).send(apiError('invalid_request', 'Those device details are not valid.', req.id));
    }
    if (!registrations.take(session.username)) {
      return reply.code(429).header('Retry-After', '3600').send(apiError('too_many_requests', 'This account registered too many phones in the last hour. Try again later.', req.id));
    }
    const result = await devices.register(session.username, {
      platform: parsed.data.platform,
      pushToken: token?.data ?? null,
      name: parsed.data.deviceName,
      appVersion: parsed.data.appVersion,
      locale: parsed.data.locale,
      timeZone: parsed.data.timeZone,
      capabilities: parsed.data.capabilities ?? [],
      notifications,
      session: sessionLabel(sessionSecret, session.id),
    });
    if (!result.ok) {
      const message = result.reason === 'user_limit' ? `You can register up to ${MAX_DEVICES_PER_USER} phones. Remove one first.` : 'This server cannot register more phones.';
      return reply.code(409).send(apiError('device_limit', message, req.id));
    }
    if (result.created) audit.recordAction(session.username, 'device_added', requesterOf(req, session.username).client);
    return reply.code(result.created ? 201 : 200).send({ device: present(session.username, result.device), created: result.created });
  });

  app.patch('/api/mobile/devices/:id', { config: { rateLimit: WRITE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const params = idParams.safeParse(req.params);
    const current = params.success ? devices.get(session.username, params.data.id) : undefined;
    if (!params.success || !current) return reply.code(404).send(apiError('not_found', 'That phone is not registered.', req.id));
    const parsed = patchBody.safeParse(req.body);
    const token = parsed.success && parsed.data.pushToken !== undefined && parsed.data.pushToken !== null ? pushTokenSchema(current.platform).safeParse(parsed.data.pushToken) : undefined;
    if (!parsed.success || token?.success === false) return reply.code(400).send(apiError('invalid_request', 'Those device details are not valid.', req.id));
    const { data } = parsed;
    const updated = await devices.update(session.username, params.data.id, {
      ...(data.deviceName === undefined ? {} : { name: data.deviceName }),
      ...(data.pushToken === undefined ? {} : { pushToken: token?.data ?? null }),
      ...(data.appVersion === undefined ? {} : { appVersion: data.appVersion }),
      ...(data.locale === undefined ? {} : { locale: data.locale }),
      ...(data.timeZone === undefined ? {} : { timeZone: data.timeZone }),
      ...(data.capabilities === undefined ? {} : { capabilities: data.capabilities }),
      ...(data.notifications === undefined ? {} : { notifications: data.notifications }),
      session: sessionLabel(sessionSecret, session.id),
    });
    if (!updated) return reply.code(400).send(apiError('invalid_request', 'Those notification settings are not valid.', req.id));
    return { device: present(session.username, updated) };
  });

  app.delete('/api/mobile/devices/:id', { config: { rateLimit: WRITE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const params = idParams.safeParse(req.params);
    if (!params.success || !(await devices.remove(session.username, params.data.id))) {
      return reply.code(404).send(apiError('not_found', 'That phone is not registered.', req.id));
    }
    await resume?.revoke(params.data.id);
    audit.recordAction(session.username, 'device_removed', requesterOf(req, session.username).client);
    return reply.code(204).send();
  });

  /** The phone tells the server it is in use now. While one is, the inbox is held open for it. Nothing is written to disk each time. */
  app.post('/api/mobile/devices/:id/seen', { config: { rateLimit: SEEN_LIMIT } }, (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const params = idParams.safeParse(req.params);
    if (!params.success || !devices.touch(session.username, params.data.id)) {
      return reply.code(404).send(apiError('not_found', 'That phone is not registered.', req.id));
    }
    return reply.code(204).send();
  });

  if (!resume) return;
  const failuresByClient = new WindowLimiter(RESUME_FAILURES_PER_CLIENT, RESUME_WINDOW_MS, Date.now);
  const failuresByDevice = new WindowLimiter(RESUME_FAILURES_PER_DEVICE, RESUME_WINDOW_MS, Date.now);

  /**
   * The phone chooses to stay signed in: the mailcow session of this sign-in is kept (encrypted) and the phone gets a one-time token for
   * it. The token is shown here once and is replaced at every use of POST /api/mobile/session/resume.
   */
  app.post('/api/mobile/devices/:id/stay-signed-in', { config: { rateLimit: WRITE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const params = idParams.safeParse(req.params);
    if (!params.success || !emptyBody.safeParse(req.body ?? {}).success) {
      return reply.code(params.success ? 400 : 404).send(params.success ? apiError('invalid_request', 'That request is not valid.', req.id) : apiError('not_found', 'That phone is not registered.', req.id));
    }
    const result = await resume.enable(session, params.data.id, requesterOf(req, session.username).client);
    if (result.kind === 'no_device') return reply.code(404).send(apiError('not_found', 'That phone is not registered.', req.id));
    if (result.kind === 'full') return reply.code(503).send(apiError('resume_full', 'This server cannot keep more phones signed in.', req.id));
    return { deviceToken: result.deviceToken, expiresAt: result.expiresAt };
  });

  /**
   * Public: a phone signs in again with its id and its token, without the mailbox password. Browsers are refused (it is only for the native
   * app), the tries are limited per client and per phone, and every answer that is not a success looks the same for an unknown phone and a wrong token.
   */
  app.post('/api/mobile/session/resume', { config: { rateLimit: RESUME_LIMIT } }, async (req, reply) => {
    if (!nativeOnly(req)) return reply.code(403).send(apiError('request_rejected', 'Request rejected.', req.id));
    const parsed = resumeBody.safeParse(req.body);
    const client = clientKey(req.ip);
    const deviceKey = `${parsed.success ? parsed.data.deviceId : ''}|${client}`;
    if (failuresByClient.spent(client) || failuresByDevice.spent(deviceKey)) {
      return reply.code(429).header('Retry-After', String(RESUME_WINDOW_MS / 1000)).send(apiError('too_many_attempts', 'Too many attempts. Try again later.', req.id));
    }
    const refuse = (status: number, code: 'invalid_token' | 'session_expired', message: string): FastifyReply => reply.code(status).send({ ...apiError(code, message, req.id), code });
    if (!parsed.success) {
      failuresByClient.take(client);
      failuresByDevice.take(deviceKey);
      return refuse(401, 'invalid_token', 'That sign-in is not valid.');
    }
    const result = await resume.resume(parsed.data.deviceId, parsed.data.deviceToken);
    if (result.kind === 'invalid') {
      failuresByClient.take(client);
      failuresByDevice.take(deviceKey);
      return refuse(401, 'invalid_token', 'That sign-in is not valid.');
    }
    if (result.kind === 'expired') return refuse(401, 'session_expired', 'Your session has ended. Sign in again.');
    if (result.kind === 'unavailable') return reply.code(502).send(apiError('upstream_unavailable', 'The mail server is not reachable.', req.id));
    const session = startSession(reply, { username: result.owner, displayName: result.displayName, cookies: result.jar, client: describeClient(req.headers['user-agent'], req.ip) });
    // The phone's registration follows its new session, so signing that session out removes the phone like any other.
    await devices.update(result.owner, parsed.data.deviceId, { session: sessionLabel(sessionSecret, session.id) });
    return { csrfToken: csrfToken(sessionSecret, session.id), deviceToken: result.deviceToken, expiresAt: result.expiresAt };
  });
}

/** Browsers are not what this is for: a request a browser marks as cross-site, or that names another origin, is refused. A native client sends neither. */
function nativeOnly(req: FastifyRequest): boolean {
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
  const { origin } = req.headers;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === req.host;
  } catch {
    return false;
  }
}
