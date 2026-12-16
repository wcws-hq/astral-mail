import type { SignInLog, ClientInfo } from './audit.ts';
import { sessionLabel } from './audit-routes.ts';
import type { Config } from './config.ts';
import { ApnsProvider } from './mobile-apns.ts';
import { systemClock, type Clock } from './mobile-clock.ts';
import { DavClient } from './mobile-dav.ts';
import { DeviceStore } from './mobile-devices.ts';
import { FcmProvider } from './mobile-fcm.ts';
import { ImapFlowWatcher } from './mobile-imap.ts';
import { PushDispatcher, type DispatcherLimits, type PushProvider } from './mobile-push.ts';
import { DEFAULT_KEEPALIVE_TIMING, ResumeService, type JarState, type KeepaliveTiming } from './mobile-resume.ts';
import { ResumeStore } from './mobile-resume-store.ts';
import { ChangeWorker, type WatchTiming } from './mobile-watch.ts';
import type { ImapSettings } from './schedule-imap.ts';
import type { Scheduling } from './schedule-setup.ts';
import { ScheduleCrypto } from './schedule-crypto.ts';
import type { Session } from './sessions.ts';
import type { SogoClient } from './sogo.ts';
import type { LoginThrottle } from './throttle.ts';

interface Log {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

/** Where the pieces talk to, and how fast they run. Only tests pass this: the server always uses what the configuration and the push services say. */
export interface MobileEndpoints {
  readonly imap?: ImapSettings;
  readonly apnsOrigin?: string;
  readonly fcmEndpoint?: string;
  readonly timing?: WatchTiming;
  readonly dispatch?: DispatcherLimits;
  readonly keepalive?: KeepaliveTiming;
  /** The clock of the keepalive and of the expiry of stored sessions. */
  readonly resumeClock?: Clock;
}

/** What the server runs for the phone app: the registry of phones and, when push is switched on and set up, the dispatcher and the change watcher. */
export interface Mobile {
  readonly devices: DeviceStore;
  /** Present exactly when MOBILE_PUSH_ENABLED is set and at least one provider is configured. */
  readonly dispatcher: PushDispatcher | undefined;
  readonly worker: ChangeWorker | undefined;
  /** Present exactly when MOBILE_RESUME_STORE_PATH and MOBILE_RESUME_ENCRYPTION_KEY are set: phones that stay signed in. */
  readonly resume: ResumeService | undefined;
  /** A sign-in session ended on purpose (sign-out, or ended from the Security centre): its phones are removed with their push tokens. Never throws. */
  readonly sessionEnded: (session: Session, client: ClientInfo) => Promise<void>;
  start(): void;
  /** Stops the watcher and the dispatcher, then writes what the registry still holds in memory. */
  stop(): Promise<void>;
}

/**
 * Builds the phone support from the configuration. Returns undefined when MOBILE_DEVICE_STORE_PATH is not set, so no route beyond the
 * status route, no file and no timer exists. Opening the registry fails startup when its file is damaged or not writable.
 */
export async function createMobile(
  config: Config,
  scheduling: Pick<Scheduling, 'store'> | undefined,
  throttle: LoginThrottle,
  audit: SignInLog,
  sogo: SogoClient,
  log: Log,
  endpoints: MobileEndpoints = {},
): Promise<Mobile | undefined> {
  const { mobile } = config;
  if (mobile.storePath === undefined) return undefined;
  const crypto = ScheduleCrypto.fromEnvironment({ encryptionKey: mobile.encryptionKey, sessionSecret: config.sessionSecret });
  const devices = await DeviceStore.open({ path: mobile.storePath, crypto });

  let dispatcher: PushDispatcher | undefined;
  let worker: ChangeWorker | undefined;
  const imap = endpoints.imap ?? (config.scheduledSend.enabled ? config.scheduledSend.imap : undefined);
  if (mobile.pushActive && scheduling !== undefined && imap !== undefined) {
    const providers: Partial<Record<'ios' | 'android', PushProvider>> = {
      ...(mobile.apns ? { ios: new ApnsProvider({ config: mobile.apns, ...(endpoints.apnsOrigin === undefined ? {} : { origin: endpoints.apnsOrigin }) }) } : {}),
      ...(mobile.fcm ? { android: new FcmProvider({ config: mobile.fcm, ...(endpoints.fcmEndpoint === undefined ? {} : { endpoint: endpoints.fcmEndpoint }) }) } : {}),
    };
    dispatcher = new PushDispatcher({ store: devices, providers, audit, clock: systemClock, log, ...(endpoints.dispatch ? { limits: endpoints.dispatch } : {}) });
    const { store } = scheduling;
    worker = new ChangeWorker({
      store: devices,
      credentials: {
        info: (user) => store.credential(user),
        password: (user) => store.readPassword(user),
        markImapRejected: async (user) => {
          await store.updateCredential(user, { imap: 'rejected' });
        },
      },
      mail: new ImapFlowWatcher(imap),
      dav: new DavClient({ origin: config.mailcowOrigin, timeoutMs: config.upstreamTimeoutMs }),
      notifier: dispatcher,
      throttle,
      clock: systemClock,
      limits: mobile.limits,
      ...(endpoints.timing ? { timing: endpoints.timing } : {}),
      log,
    });
  }

  let resume: ResumeService | undefined;
  if (mobile.resume) {
    const store = await ResumeStore.open({
      path: mobile.resume.storePath,
      crypto: ScheduleCrypto.fromEnvironment({ encryptionKey: mobile.resume.encryptionKey, sessionSecret: config.sessionSecret }),
      ...(endpoints.resumeClock ? { now: () => endpoints.resumeClock?.now() ?? Date.now() } : {}),
    });
    resume = new ResumeService({
      store,
      probe: (username, jar) => probeJar(sogo, username, jar),
      devices,
      audit,
      clock: endpoints.resumeClock ?? systemClock,
      days: mobile.resume.days,
      timing: endpoints.keepalive ?? DEFAULT_KEEPALIVE_TIMING,
      log,
    });
  }

  return {
    devices,
    dispatcher,
    worker,
    resume,
    sessionEnded: async (session, client) => {
      try {
        const removed = await devices.removeForSession(session.username, sessionLabel(config.sessionSecret, session.id));
        await resume?.sync();
        if (removed > 0) audit.recordAction(session.username, 'device_removed', client);
      } catch {
        log.warn({}, 'the phones of an ended session could not be removed');
      }
    },
    start: () => {
      worker?.start();
      resume?.start();
    },
    stop: async () => {
      await resume?.stop();
      await worker?.stop();
      await dispatcher?.stop();
      await devices.close();
    },
  };
}

/** One cheap authenticated SOGo request (the call the sign-in ends with) tells whether mailcow still knows the session: 401 or a redirect means it does not. */
async function probeJar(sogo: SogoClient, username: string, jar: Map<string, string>): Promise<JarState> {
  if (jar.size === 0) return 'dead';
  try {
    const response = await sogo.requestWithCookies(jar, {
      method: 'POST',
      path: `/SOGo/so/${encodeURIComponent(username)}/Preferences/jsonDefaults`,
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: '{}',
    });
    void response.body?.cancel();
    if (response.status === 401 || (response.status >= 300 && response.status < 400)) return 'dead';
    return response.status === 200 ? 'alive' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}
