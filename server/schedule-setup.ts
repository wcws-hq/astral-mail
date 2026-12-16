import { AppPasswords } from './app-password.ts';
import type { SignInLog } from './audit.ts';
import { AutoSetup } from './auto-setup.ts';
import type { Config } from './config.ts';
import { MailcowApi } from './mailcow-api.ts';
import { MailboxJobs } from './mailbox-jobs.ts';
import { ReminderStore } from './mailbox-jobs-store.ts';
import { ImapFlowFiler } from './schedule-imap.ts';
import { ScheduleCrypto } from './schedule-crypto.ts';
import { NodemailerTransport } from './schedule-smtp.ts';
import { ScheduleStore } from './schedule-store.ts';
import { Scheduler, type SchedulerOptions } from './scheduler.ts';
import { easEndpoint, PhoneSync } from './phone-sync.ts';
import type { SogoClient } from './sogo.ts';
import type { LoginThrottle } from './throttle.ts';

/** Pending messages the whole server holds at once. */
const MAX_PENDING_TOTAL = 500;

/** What the server keeps running in the background: scheduled sends, and snoozed messages and follow-ups. */
export interface Scheduling {
  readonly scheduler: Scheduler;
  /** The encrypted queue and the one app password each person has; the phone app's change watcher reads that password from it. */
  readonly store: ScheduleStore;
  readonly reminders: MailboxJobs;
  /** Creates and revokes the app password through the mailcow API; present only when MAILCOW_API_KEY is set. */
  readonly appPasswords: AppPasswords | undefined;
  /** Sets the app password up after sign-in; present only with appPasswords and BACKGROUND_ACCESS_AUTO_SETUP. */
  readonly autoSetup: AutoSetup | undefined;
  /** Calendar and contacts for an iPhone through Exchange ActiveSync; present only when MAILCOW_API_KEY is set and MAILCOW_URL can be used as the profile's host. */
  readonly phoneSync: PhoneSync | undefined;
  /** The mailcow API client that the app passwords, the phone sync and the mail import all share, so one refused key pauses all of them; present only when MAILCOW_API_KEY is set. */
  readonly api: MailcowApi | undefined;
}

/**
 * Builds the background workers when scheduled send is enabled: opens (or creates) the encrypted queue and the reminders
 * next to it, which fails startup when the directory is not writable or a file is damaged, and connects the SMTP and
 * optional IMAP settings. Both workers use the one app password a user stores. Returns undefined when the feature is
 * switched off, so no route and no timer exists.
 */
export async function createScheduling(
  config: Config,
  sogo: SogoClient,
  throttle: LoginThrottle,
  audit: SignInLog,
  log: NonNullable<SchedulerOptions['log']>,
): Promise<Scheduling | undefined> {
  const { scheduledSend } = config;
  if (!scheduledSend.enabled) return undefined;
  const crypto = ScheduleCrypto.fromEnvironment({ encryptionKey: scheduledSend.encryptionKey, sessionSecret: config.sessionSecret });
  const store = await ScheduleStore.open({
    directory: scheduledSend.storePath,
    crypto,
    limits: { ...scheduledSend.limits, maxPendingTotal: MAX_PENDING_TOTAL },
  });
  const imap = scheduledSend.imap ? new ImapFlowFiler(scheduledSend.imap) : undefined;
  const scheduler = new Scheduler({
    store,
    mail: new NodemailerTransport(scheduledSend.smtp),
    ...(imap ? { filer: imap } : {}),
    sogo,
    throttle,
    limits: { maxHorizonMs: scheduledSend.maxMs, maxMessageBytes: scheduledSend.limits.maxMessageBytes },
    log,
  });
  const reminders = new MailboxJobs({
    store: await ReminderStore.open({ directory: scheduledSend.storePath, crypto }),
    credentials: store,
    ...(imap ? { access: imap } : {}),
    throttle,
    log,
  });
  const api = config.mailcowApiKey === undefined ? undefined : new MailcowApi({ origin: config.mailcowOrigin, apiKey: config.mailcowApiKey, timeoutMs: config.upstreamTimeoutMs });
  const appPasswords =
    api === undefined
      ? undefined
      : new AppPasswords({
          api,
          store,
          scheduler,
          throttle,
          audit,
          log,
          // The phone app's change watcher reads calendars and address books with this password, so it also gets DAV access, and only when that watcher runs.
          dav: config.mobile.pushActive,
        });
  const autoSetup = appPasswords && config.backgroundAccessAutoSetup ? new AutoSetup({ passwords: appPasswords, store, throttle, log }) : undefined;
  const endpoint = easEndpoint(config.mailcowOrigin, config.easEndpoint);
  // The same client as the app passwords use, so one refused key pauses both.
  const phoneSync = api && endpoint ? new PhoneSync({ api, audit, log, endpoint }) : undefined;
  return { scheduler, store, reminders, appPasswords, autoSetup, phoneSync, api };
}
