/** What the import tests share: a fake other provider's IMAP answers, and a mailcow with a clock the test moves. */
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startFakeMailcow, type FakeMailcow } from '../dev/fake-mailcow.ts';
import { createFakeSyncJobs, type FakeSyncJobs, type FakeSyncModel, type RemoteFolder } from '../dev/fake-syncjobs.ts';
import type { SourceEndpoint, SourceFolder, SourceProbe, ProbeOutcome } from '../server/import-imap.ts';
import { ImportStore } from '../server/import-store.ts';
import { MailImport } from '../server/mail-import.ts';
import { MailcowApi } from '../server/mailcow-api.ts';
import { SignInLog } from '../server/audit.ts';
import { UNKNOWN_CLIENT } from '../server/audit.ts';
import type { Requester } from '../server/app-password.ts';

export const KEY = 'TESTKY-ABCDEF-123456-ZYXWVU-987654';
export const ALICE = 'alice@example.test';
export const MALLORY = 'mallory@example.test';
export const PASSWORD = 'abcdefghijklmnop';
export const START = Date.parse('2026-11-16T10:00:00Z');

/** A Gmail-like account: 105 messages in the folders a default import copies, plus the folders it leaves out. */
export const REMOTE: readonly RemoteFolder[] = [
  { path: 'INBOX', messages: 64 },
  { path: 'Work', messages: 22 },
  { path: '[Gmail]/All Mail', messages: 118 },
  { path: '[Gmail]/Sent Mail', messages: 19 },
  { path: '[Gmail]/Spam', messages: 4 },
  { path: '[Gmail]/Trash', messages: 7 },
];
const USES: Readonly<Record<string, SourceFolder['specialUse']>> = { '[Gmail]/All Mail': 'all', '[Gmail]/Sent Mail': 'sent', '[Gmail]/Spam': 'junk', '[Gmail]/Trash': 'trash' };
/** What a default import copies from REMOTE: INBOX, Work and Sent Mail. */
export const DEFAULT_TOTAL = 64 + 22 + 19;

export class StubProbe implements SourceProbe {
  public readonly calls: { endpoint: SourceEndpoint; userNames: readonly string[]; password: string }[] = [];
  public outcome: ProbeOutcome | undefined;

  public probe(endpoint: SourceEndpoint, userNames: readonly string[], password: string): Promise<ProbeOutcome> {
    this.calls.push({ endpoint, userNames, password });
    return Promise.resolve(
      this.outcome ?? {
        ok: true,
        folders: REMOTE.map((folder) => ({ path: folder.path, name: folder.path, specialUse: USES[folder.path] ?? null, messages: folder.messages })),
        unselectable: ['[Gmail]'],
        userName: userNames[0] ?? '',
      },
    );
  }
}

export interface Rig {
  readonly mailcow: FakeMailcow;
  readonly sync: FakeSyncJobs;
  readonly probe: StubProbe;
  readonly audit: SignInLog;
  readonly clock: { now: number };
  readonly lines: string[];
  readonly directory: string;
  /** Switches the delete and log calls to mailcow off, as a mailcow that is down for a moment. */
  readonly outage: { deletes: boolean; logs: boolean };
  readonly service: MailImport;
  /** A service on the same list of imports, as after a restart of the server. */
  restart(): Promise<MailImport>;
  who(username?: string): Requester;
}

export interface RigOptions {
  readonly model?: FakeSyncModel;
  readonly queueMs?: number;
  readonly runMs?: number;
  /** What the service signs in with instead of the stub (the SSRF tests use the real one). */
  readonly probe?: SourceProbe;
}

/** A mailcow, a list of imports in a temporary directory and a service that uses them, all on the clock `rig.clock`. */
export async function startRig(cleanups: (() => Promise<void>)[], options: RigOptions = {}): Promise<Rig> {
  const clock = { now: START };
  const sync = createFakeSyncJobs({
    model: options.model ?? 'sources',
    mailboxes: { [ALICE]: 100, [MALLORY]: 50 },
    remote: (_host, user) => (user.startsWith('nobody') ? undefined : REMOTE),
    queueMs: options.queueMs ?? 1_000,
    runMs: options.runMs ?? 120_000,
    now: () => clock.now,
  });
  const mailcow = await startFakeMailcow({ apiKey: KEY, mailboxes: [ALICE, MALLORY], syncjobs: sync });
  cleanups.push(() => mailcow.close());
  const outage = { deletes: false, logs: false };
  const fetchImpl: typeof fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const isDelete = url.includes('/delete/syncjob');
    const isLog = /\/get\/syncjobs\/[^/]+$/.test(url);
    if ((outage.deletes && isDelete) || (outage.logs && isLog)) return Promise.reject(new TypeError('down'));
    return fetch(input, init);
  };
  const directory = await mkdtemp(path.join(os.tmpdir(), 'import-rig-'));
  const audit = await SignInLog.open({ secret: 'test-secret-test-secret-test-secret-123', now: () => clock.now });
  const lines: string[] = [];
  const log = { info: (fields: object, message: string) => lines.push(`${message} ${JSON.stringify(fields)}`), warn: (fields: object, message: string) => lines.push(`${message} ${JSON.stringify(fields)}`) };
  const probe = new StubProbe();
  const build = async (): Promise<MailImport> =>
    new MailImport({
      api: new MailcowApi({ origin: mailcow.url, apiKey: KEY, timeoutMs: 2_000, fetchImpl, now: () => clock.now }),
      store: await ImportStore.open({ directory }),
      probe: options.probe ?? probe,
      audit,
      log,
      now: () => clock.now,
    });
  return {
    mailcow,
    sync,
    probe,
    audit,
    clock,
    lines,
    directory,
    outage,
    service: await build(),
    restart: build,
    who: (username = ALICE) => ({ username, ip: '198.51.100.7', client: UNKNOWN_CLIENT }),
  };
}
