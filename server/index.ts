import { createRequire } from 'node:module';
import path from 'node:path';
import { SignInLog } from './audit.ts';
import { buildApp } from './app.ts';
import { ConfigError, loadConfigFromProcess } from './config.ts';
import { PasskeyStore } from './passkey-store.ts';
import { PasskeyService } from './passkeys.ts';
import { createMobile } from './mobile-setup.ts';
import { IdentityVerifier } from './identity-verify.ts';
import { createMailImport } from './import-setup.ts';
import { SignatureImages } from './signature-images.ts';
import { createScheduling } from './schedule-setup.ts';
import { NodemailerTransport } from './schedule-smtp.ts';
import { SessionStore } from './sessions.ts';
import { SogoClient } from './sogo.ts';
import { LoginThrottle } from './throttle.ts';

const SWEEP_INTERVAL_MS = 60_000;
const SHUTDOWN_GRACE_MS = 10_000;
const HOST = '0.0.0.0';

const require = createRequire(import.meta.url);
/** Directory holding a package's main entry file (not every package exports package.json). */
const entryDir = (name: string): string => path.dirname(require.resolve(name));

async function main(): Promise<void> {
  const config = loadConfigFromProcess();
  const sessions = new SessionStore({ idleMs: config.sessionIdleMs, maxMs: config.sessionMaxMs });
  const sogo = new SogoClient(config.mailcowOrigin, config.upstreamTimeoutMs);
  const throttle = new LoginThrottle(config.login);
  const audit = await SignInLog.open({
    secret: config.sessionSecret,
    path: config.audit.storePath,
    onWriteError: (code) => {
      app.log.warn({ code }, 'sign-in log could not be written');
    },
  });
  const log = {
    info: (fields: Record<string, unknown>, message: string): void => {
      app.log.info(fields, message);
    },
    warn: (fields: Record<string, unknown>, message: string): void => {
      app.log.warn(fields, message);
    },
  };
  const scheduling = await createScheduling(config, sogo, throttle, audit, log);
  const mobile = await createMobile(config, scheduling, throttle, audit, sogo, log);
  const scheduler = scheduling?.scheduler;
  const reminders = scheduling?.reminders;
  const appPasswords = scheduling?.appPasswords;
  const autoSetup = scheduling?.autoSetup;
  const phoneSync = scheduling?.phoneSync;
  const passkeys = config.passkeys.enabled
    ? new PasskeyService(config.passkeys, await PasskeyStore.open(config.passkeys.storePath), config.login)
    : undefined;
  const signatureImages = config.signatureImages.enabled ? await SignatureImages.open(config.signatureImages.directory, config.sessionSecret) : undefined;
  const identityVerifier =
    scheduling && config.scheduledSend.enabled
      ? new IdentityVerifier({ secret: config.sessionSecret, access: scheduling.store, mail: new NodemailerTransport(config.scheduledSend.smtp), sogo, throttle })
      : undefined;
  const mailImport = await createMailImport(config, scheduling, audit, log);
  const app = await buildApp({
    config,
    sessions,
    throttle,
    sogo,
    scheduler,
    reminders,
    appPasswords,
    autoSetup,
    phoneSync,
    mailImport,
    passkeys,
    mobile,
    signatureImages,
    identityVerifier,
    audit,
    webRoot: path.resolve('web'),
    vendorRoots: {
      '/vendor/dompurify/': entryDir('dompurify'),
      '/vendor/fonts/inter/': path.join(entryDir('@fontsource-variable/inter'), 'files'),
    },
    logger: { level: 'info', redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'] },
  });

  const sweeper = setInterval(() => sessions.sweep(), SWEEP_INTERVAL_MS);
  sweeper.unref();

  const shutdown = (signal: string): void => {
    app.log.info({ signal }, 'shutting down');
    scheduler?.stop();
    reminders?.stop();
    appPasswords?.stop();
    mailImport?.stop();
    const forceExit = setTimeout(() => process.exit(1), SHUTDOWN_GRACE_MS);
    forceExit.unref();
    void (async () => {
      try {
        await app.close();
        await mobile?.stop();
        await autoSetup?.idle();
        process.exit(0);
      } catch {
        process.exit(1);
      }
    })();
  };
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });

  await app.listen({ port: config.port, host: HOST });
  scheduler?.start();
  reminders?.start();
  appPasswords?.start();
  void appPasswords?.selfCheck();
  mailImport?.start();
  mobile?.start();
  if (autoSetup) app.log.info('background access is set up automatically when people sign in (BACKGROUND_ACCESS_AUTO_SETUP)');
  if (config.mailcowApiKey !== undefined && !phoneSync) {
    app.log.warn('calendar and contacts sync for iPhone (the Exchange ActiveSync profile) is off: MAILCOW_URL needs a plain host name and no port, or set MOBILE_EAS_HOST');
  }
  if (config.mobile.pushRequested && !mobile?.dispatcher) {
    app.log.warn('MOBILE_PUSH_ENABLED is set but no push provider is configured (APNS_* or FCM_SERVICE_ACCOUNT_*): phones can register but nothing is sent');
  }
}

main().catch((error: unknown) => {
  const message = error instanceof ConfigError ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
