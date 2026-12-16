/**
 * Starts the mock SOGo and the webmail server together for local development and screenshots.
 *   node dev/stack.ts            # app on http://127.0.0.1:3917, mock SOGo on :8025
 * Environment: APP_PORT, MOCK_PORT, MOCK_TOTP=1 (also require the 2FA code 123456). Passkeys are on, with their file in the temp directory.
 * MOCK_MAILCOW_MODE=denied|readonly|unreachable|delete-fails and MOCK_NO_API_KEY=1 show the other states of Settings, Scheduled send.
 * Scheduled send is on too: dev/mock-mail.ts stands in for the mail server's SMTP and IMAP ports (TLS with a throwaway certificate).
 * MOCK_AUTO_SETUP=1 also turns on BACKGROUND_ACCESS_AUTO_SETUP: signing in sets the app password up in the background (it needs the API key, so not with MOCK_NO_API_KEY=1).
 * MOCK_DEEPFOLDERS=1 seeds a mailbox with very many nested folders and an unsubscribed branch (dev/mock/deep-folders.ts).
 * MOCK_SCHEDULED=<count> and MOCK_REMINDERS=<count> fill the Scheduled and Reminders screens with that many items (dev/seed-jobs.ts).
 * The phone registry is on (MOBILE_DEVICE_STORE_PATH in the temp directory): the native app can register against /api/mobile/devices and read /api/mobile/status.
 * Push is not: the push services are fixed addresses, so the stack reports `push.state: off`; test/mobile-integration.test.ts runs the whole path against fakes.
 * The mail import (Settings, Import) runs against a fake other provider (dev/fake-import-source.ts, account casey.rivera@gmail.com, app password abcdefghijklmnop):
 * IMPORT_DEV_TARGETS makes imap.gmail.com, imap.mail.yahoo.com and mail.provider.test (for "another IMAP server") answer there, so nothing leaves this machine.
 * MOCK_SYNC_MODEL=legacy makes the fake mailcow answer like 2026-10; MOCK_SYNC_QUEUE_MS and MOCK_SYNC_RUN_MS set how long a copy waits and runs.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { seedJobs } from './seed-jobs.ts';

const appPort = process.env['APP_PORT'] ?? '3917';
const mockPort = process.env['MOCK_PORT'] ?? '8025';
const smtpPort = process.env['MOCK_SMTP_PORT'] ?? '8465';
const imapPort = process.env['MOCK_IMAP_PORT'] ?? '8993';
const apiPort = process.env['MOCK_MAILCOW_API_PORT'] ?? '8444';
const importPort = process.env['MOCK_IMPORT_IMAP_PORT'] ?? '8994';
/** The fake mailcow API accepts this key (it is not a secret). MOCK_NO_API_KEY=1 starts the app without one, so only pasting an app password is offered. */
const DEV_API_KEY = 'DEV000-DEV000-DEV000-DEV000-DEV000';
/** The fake mail server accepts this as the demo user's app password (it is not a secret). */
const DEMO_APP_PASSWORD = 'demo-app-password';
const SESSION_SECRET = 'dev-only-secret-dev-only-secret-dev-only-secret';
const scheduleDirectory = path.join(os.tmpdir(), `astral-mail-dev-schedule-${appPort}`);

const seededScheduled = Number(process.env['MOCK_SCHEDULED'] ?? 0);
const seededReminders = Number(process.env['MOCK_REMINDERS'] ?? 0);
if (seededScheduled > 0 || seededReminders > 0) {
  await seedJobs({ directory: scheduleDirectory, sessionSecret: SESSION_SECRET, owner: 'demo@example.test', scheduled: seededScheduled, reminders: seededReminders });
  console.log(`seeded ${seededScheduled} scheduled messages and ${seededReminders} reminders for demo@example.test`);
}

const children: ChildProcess[] = [
  spawn(process.execPath, ['dev/mock-sogo.ts'], { stdio: 'inherit', env: { ...process.env, MOCK_PORT: mockPort, MOCK_MAILCOW_API_PORT: apiPort } }),
  spawn(process.execPath, ['dev/mock-mail.ts'], { stdio: 'inherit', env: { ...process.env, MOCK_SMTP_PORT: smtpPort, MOCK_IMAP_PORT: imapPort, MOCK_IMPORT_IMAP_PORT: importPort, MOCK_MAILCOW_API_PORT: apiPort } }),
  spawn(process.execPath, ['server/index.ts'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      PORT: appPort,
      NODE_ENV: 'development',
      COOKIE_SECURE: 'false',
      MAILCOW_URL: `http://127.0.0.1:${mockPort}`,
      SESSION_SECRET,
      PASSKEYS_ENABLED: 'true',
      PASSKEY_STORE_PATH: path.join(os.tmpdir(), `astral-mail-dev-passkeys-${appPort}.json`),
      PUBLIC_URL: `http://localhost:${appPort}`,
      SCHEDULED_SEND_ENABLED: 'true',
      SCHEDULE_STORE_PATH: scheduleDirectory,
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: smtpPort,
      SMTP_SECURE: 'implicit',
      SMTP_TLS_REJECT_UNAUTHORIZED: 'false',
      IMAP_HOST: '127.0.0.1',
      IMAP_PORT: imapPort,
      IMAP_SECURE: 'implicit',
      IMAP_TLS_REJECT_UNAUTHORIZED: 'false',
      // The profile for the iPhone's calendar and contacts needs the API key. The mock's address has a port, so the profile host is given here; it installs in the simulator but cannot sync there.
      ...(process.env['MOCK_NO_API_KEY'] === '1'
        ? {}
        : {
            MAILCOW_API_KEY: DEV_API_KEY,
            MOBILE_EAS_HOST: '127.0.0.1',
            MOBILE_EAS_SSL: 'false',
            IMPORT_DEV_TARGETS: ['imap.gmail.com', 'imap.mail.yahoo.com', 'mail.provider.test'].map((host) => `${host}:993=127.0.0.1:${importPort}`).join(','),
          }),
      ...(process.env['MOCK_AUTO_SETUP'] === '1' ? { BACKGROUND_ACCESS_AUTO_SETUP: 'true' } : {}),
      AUDIT_STORE_PATH: path.join(os.tmpdir(), `astral-mail-dev-signins-${appPort}.json`),
      SIGNATURE_IMAGE_PATH: path.join(os.tmpdir(), `astral-mail-dev-signature-images-${appPort}`),
      MOBILE_DEVICE_STORE_PATH: path.join(os.tmpdir(), `astral-mail-dev-mobile-${appPort}.json`),
    },
  }),
];

console.log(`webmail: http://127.0.0.1:${appPort}   sign in with demo@example.test / demo-password`);
console.log(`passkeys: open http://localhost:${appPort} instead (browsers do not allow passkeys on an IP address)`);
console.log(`automatic app password: ${process.env['MOCK_NO_API_KEY'] === '1' ? 'off (no API key)' : `on, fake mailcow API :${apiPort}`}; the Set this up for me dialog asks for demo-password`);
console.log(`scheduled send: Settings, Scheduled send, app password ${DEMO_APP_PASSWORD} (fake SMTP :${smtpPort} and IMAP :${imapPort}, messages are only logged)`);

const stop = (): void => {
  for (const child of children) child.kill('SIGTERM');
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const child of children) child.on('exit', stop);
