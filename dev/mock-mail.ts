/**
 * Development-only stand-in for the mail server's SMTP submission and IMAP ports, so scheduled send can be tried without
 * a real mailcow. Both speak TLS from the first byte with a throwaway self-signed certificate (the dev stack switches
 * certificate checks off for them, which production never allows). Messages are only logged, not delivered.
 *
 *   node dev/mock-mail.ts     # SMTP on :8465 (MOCK_SMTP_PORT), IMAP on :8993 (MOCK_IMAP_PORT)
 *   App password for demo@example.test: demo-app-password   (fake)
 *
 * It also runs a fake mailcow API (dev/fake-mailcow.ts) on :8444 (MOCK_MAILCOW_API_PORT) that the mock SOGo forwards /api/v1/ to,
 * and the fake SMTP and IMAP accept the app passwords created there. MOCK_MAILCOW_MODE=denied|readonly|unreachable|delete-fails
 * makes it misbehave, to see how Settings, Scheduled send looks when the API key is refused, read-only or mailcow is down.
 *
 * The mail import (Settings, Import) is tried against a fake other provider too: a Gmail-like IMAP server on :8994 (MOCK_IMPORT_IMAP_PORT)
 * that the app reaches through IMPORT_DEV_TARGETS (see dev/stack.ts), and the sync job part of the fake mailcow API
 * (dev/fake-syncjobs.ts). MOCK_SYNC_MODEL=legacy answers like mailcow 2026-10 (the remote server in the job itself) instead of 2026-11
 * (sync sources); MOCK_SYNC_QUEUE_MS and MOCK_SYNC_RUN_MS set how long a job waits and runs. Account casey.rivera@gmail.com, password abcdefghijklmnop (fake).
 */
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startFakeImap, startFakeSmtp } from './fake-mail.ts';
import { startFakeImportSource } from './fake-import-source.ts';
import { startFakeMailcow } from './fake-mailcow.ts';
import { createFakeSyncJobs } from './fake-syncjobs.ts';

const DEMO_USER = 'demo@example.test';
const DEMO_APP_PASSWORD = 'demo-app-password';
const smtpPort = Number(process.env['MOCK_SMTP_PORT'] ?? 8465);
const imapPort = Number(process.env['MOCK_IMAP_PORT'] ?? 8993);
const apiPort = Number(process.env['MOCK_MAILCOW_API_PORT'] ?? 8444);
const importPort = Number(process.env['MOCK_IMPORT_IMAP_PORT'] ?? 8994);
const envMs = (name: string): number | undefined => (process.env[name] === undefined ? undefined : Number(process.env[name]));
/** The fake mailcow accepts this key (it is not a secret). */
const DEV_API_KEY = 'DEV000-DEV000-DEV000-DEV000-DEV000';

const directory = await mkdtemp(path.join(os.tmpdir(), 'astral-mail-dev-tls-'));
execFileSync(
  'openssl',
  ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', 'key.pem', '-out', 'cert.pem'],
  { cwd: directory, stdio: 'ignore' },
);
// eslint-disable-next-line security/detect-non-literal-fs-filename -- paths are inside a directory this script just created
const implicitTls = { key: await readFile(path.join(directory, 'key.pem'), 'utf8'), cert: await readFile(path.join(directory, 'cert.pem'), 'utf8') };
await rm(directory, { recursive: true, force: true });

const source = await startFakeImportSource({ implicitTls, port: importPort });
const queueMs = envMs('MOCK_SYNC_QUEUE_MS');
const runMs = envMs('MOCK_SYNC_RUN_MS');
const syncjobs = createFakeSyncJobs({
  model: process.env['MOCK_SYNC_MODEL'] === 'legacy' ? 'legacy' : 'sources',
  mailboxes: { [DEMO_USER]: 340 },
  remote: (host, user) => source.remote(host, user),
  ...(queueMs === undefined ? {} : { queueMs }),
  ...(runMs === undefined ? {} : { runMs }),
});
const mailcow = await startFakeMailcow({ apiKey: DEV_API_KEY, mailboxes: [DEMO_USER], port: apiPort, syncjobs });
const mode = process.env['MOCK_MAILCOW_MODE'];
if (mode === 'denied') mailcow.behavior.denyAddress = true;
if (mode === 'readonly') mailcow.behavior.readOnly = true;
if (mode === 'unreachable') mailcow.behavior.fault = 'server-error';
if (mode === 'delete-fails') mailcow.behavior.failDelete = true;
const authenticate = (protocol: 'smtp' | 'imap') => (user: string, password: string): boolean =>
  (user === DEMO_USER && password === DEMO_APP_PASSWORD) || mailcow.accepts(protocol, user, password);
const subjectOf = (raw: string): string => /^Subject: (.*)$/m.exec(raw)?.[1] ?? '';
const smtp = await startFakeSmtp({
  authenticate: authenticate('smtp'),
  implicitTls,
  port: smtpPort,
  onData: (delivery) => {
    console.log(`[mock smtp] ${delivery.user ?? '?'} sent "${subjectOf(delivery.data)}" to ${delivery.recipients.length} recipient(s), ${delivery.data.length} bytes`);
    return undefined;
  },
});
const imap = await startFakeImap({ authenticate: authenticate('imap'), folders: ['INBOX', 'Drafts', 'Sent', 'Trash'], implicitTls, port: imapPort });
console.log(`mock mailcow API on 127.0.0.1:${mailcow.port} (key ${DEV_API_KEY}${mode ? `, mode ${mode}` : ''})`);
console.log(`mock mail: SMTP on 127.0.0.1:${smtp.port}, IMAP on 127.0.0.1:${imap.port}, app password for ${DEMO_USER}: ${DEMO_APP_PASSWORD}`);
console.log(`mock import source (a fake other provider): IMAP on 127.0.0.1:${source.imap.port}`);

/**
 * Dev only, for the browser end-to-end suite: with MOCK_MAIL_INSPECT_PORT set, a GET on that port answers what these fake
 * servers recorded (messages submitted, copies filed, logins tried, app passwords without their text). The mock SOGo
 * includes it in GET /__mock/state as `mailServer` (see dev/mock-inspect.ts).
 */
const inspectPort = process.env['MOCK_MAIL_INSPECT_PORT'];
const SOURCE_PREVIEW = 16_384;
const inspector =
  inspectPort === undefined
    ? undefined
    : http
        .createServer((_req, res) => {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(
            JSON.stringify({
              smtp: {
                deliveries: smtp.deliveries.map((delivery) => ({ user: delivery.user, from: delivery.from, recipients: delivery.recipients, subject: subjectOf(delivery.data), bytes: delivery.data.length, source: delivery.data.slice(0, SOURCE_PREVIEW) })),
                authAttempts: smtp.authAttempts,
              },
              imap: {
                appends: imap.appends.map((append) => ({ user: append.user, folder: append.folder, flags: append.flags, subject: subjectOf(append.raw) })),
                authAttempts: imap.authAttempts,
              },
              appPasswords: mailcow.passwords().map((entry) => ({ id: entry.id, name: entry.name, mailbox: entry.mailbox, active: entry.active, protocols: entry.protocols })),
              // The sync jobs without passwords, what the app sent to create them (password masked), and how many messages the mailbox holds now.
              syncJobs: syncjobs.jobs(),
              syncSources: syncjobs.sources(),
              syncAdded: syncjobs.added,
              mailboxMessages: syncjobs.messages(DEMO_USER),
              importSourceLogins: source.imap.authAttempts,
            }),
          );
        })
        .listen(Number(inspectPort), '127.0.0.1');

const stop = (): void => {
  inspector?.close();
  void Promise.all([smtp.close(), imap.close(), mailcow.close(), source.close()]).then(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
