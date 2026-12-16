/* eslint-disable security/detect-non-literal-regexp -- the patterns under test are built from fixed strings of this file */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { startFakeMailcow, type FakeMailcow } from '../dev/fake-mailcow.ts';
import { createFakeSyncJobs, type FakeSyncJobs, type FakeSyncModel } from '../dev/fake-syncjobs.ts';
import { excludePattern, monthsToDays, MAX_EXCLUDE_CHARS } from '../server/import-exclude.ts';
import { endpointProblem, ImapSourceProbe } from '../server/import-imap.ts';
import { describeProblem } from '../server/import-problems.ts';
import { findPreset, PRESETS, presetView, skipReason } from '../server/import-presets.ts';
import { MailcowApi, MailcowApiError } from '../server/mailcow-api.ts';
import type { NewSyncJob } from '../server/mailcow-syncjobs.ts';

const KEY = 'TESTKY-ABCDEF-123456-ZYXWVU-987654';
const ALICE = 'alice@example.test';
const MALLORY = 'mallory@example.test';

describe('presets (hosts and ports from the providers\' own help pages, see docs/import.md)', () => {
  it('has the documented servers, all over TLS on the standard ports', () => {
    const expected: Record<string, [string, number]> = {
      gmail: ['imap.gmail.com', 993],
      yahoo: ['imap.mail.yahoo.com', 993],
      icloud: ['imap.mail.me.com', 993],
      fastmail: ['imap.fastmail.com', 993],
    };
    for (const [id, [host, port]] of Object.entries(expected)) {
      const preset = findPreset(id);
      assert.equal(preset?.host, host);
      assert.equal(preset?.port, port);
      assert.equal(preset?.security, 'ssl');
      assert.equal(preset?.available, true);
    }
    assert.equal(findPreset('custom')?.host, null, 'another server is typed by the person');
  });

  it('offers Outlook only as unavailable, with Microsoft\'s reason', () => {
    const outlook = findPreset('outlook');
    assert.equal(outlook?.available, false);
    assert.match(outlook?.unavailableReason ?? '', /no longer/);
  });

  it('skips All Mail for every provider, and Gmail also Important, Spam and Trash', () => {
    for (const preset of PRESETS) assert.ok(skipReason(preset, 'all') !== null, `${preset.id} skips \\All`);
    const gmail = findPreset('gmail');
    assert.ok(gmail);
    for (const use of ['all', 'important', 'junk', 'trash'] as const) assert.ok(skipReason(gmail, use) !== null, use);
    for (const use of ['sent', 'drafts', 'flagged'] as const) assert.equal(skipReason(gmail, use), null, use);
    assert.equal(skipReason(gmail, null), null);
    assert.equal(gmail.skipCrossDuplicates, true);
    assert.equal(findPreset('yahoo')?.skipCrossDuplicates, false);
  });

  it('tries the short name first for iCloud only', () => {
    assert.equal(findPreset('icloud')?.userNames, 'local-part-first');
    assert.equal(findPreset('gmail')?.userNames, 'typed');
  });

  it('shows the browser nothing the server alone uses, only https links, and no dashes or emoji in the words', () => {
    for (const preset of PRESETS) {
      const view = presetView(preset) as unknown as Record<string, unknown>;
      assert.equal('skipByDefault' in view, false);
      assert.equal('throttle' in view, false);
      for (const link of preset.links) assert.match(link.url, /^https:\/\//);
      const words = [preset.name, preset.unavailableReason ?? '', ...preset.steps, ...preset.notes, ...preset.links.map((link) => link.label)].join(' ');
      assert.doesNotMatch(words, /[\u2013\u2014]|\p{Extended_Pictographic}/u, preset.id);
    }
  });

  it('words every problem in plain language, with the provider\'s own advice about the password', () => {
    assert.match(describeProblem('wrong_password', 'gmail').detail, /app password/);
    assert.match(describeProblem('wrong_password', 'fastmail').detail, /Basic plans/);
    assert.doesNotMatch(describeProblem('wrong_password', 'custom').detail, /Google|Yahoo|Apple|Fastmail/);
    for (const code of ['quota', 'partial', 'interrupted', 'unknown', 'provider_limit'] as const) assert.ok(describeProblem(code, 'custom').title.length > 10);
  });
});

describe('the folders an import leaves out', () => {
  it('writes each name as an exact, escaped pattern that PHP and Perl both accept', () => {
    const pattern = excludePattern(['[Gmail]/All Mail', '[Gmail]']);
    assert.equal(pattern, '^\\[Gmail\\]\\/All Mail$|^\\[Gmail\\]$');
    const matcher = new RegExp(pattern ?? '');
    assert.equal(matcher.test('[Gmail]/All Mail'), true);
    assert.equal(matcher.test('[Gmail]'), true);
    assert.equal(matcher.test('[Gmail]/All Mail/2020'), false, 'a subfolder is not left out');
    assert.equal(matcher.test('My [Gmail]/All Mail'), false);
    assert.doesNotMatch(pattern ?? '', /(^|[^\\])\//, 'no bare slash: PHP wraps the pattern in slashes');
  });

  it('escapes every character that means something in a pattern', () => {
    const name = 'a.b*c+d?e(f)g|h{i}j^k$l\\m';
    assert.equal(new RegExp(excludePattern([name]) ?? '').test(name), true);
    assert.equal(new RegExp(excludePattern([name]) ?? '').test('aXb'), false);
  });

  it('is empty for no folders, and refuses what does not fit mailcow\'s 500 characters or has a control character', () => {
    assert.equal(excludePattern([]), '');
    assert.equal(excludePattern(Array.from({ length: 100 }, (_, index) => `Folder number ${index}`)), undefined);
    assert.ok((excludePattern(['x'.repeat(100)]) ?? '').length <= MAX_EXCLUDE_CHARS);
    assert.equal(excludePattern(['bad\nname']), undefined);
    assert.equal(excludePattern(['']), undefined);
  });

  it('turns months into days within mailcow\'s 1 to 32000', () => {
    assert.equal(monthsToDays(null), 0);
    assert.equal(monthsToDays(1), 30);
    assert.equal(monthsToDays(12), 365);
    assert.equal(monthsToDays(120), 3653);
  });
});

describe('what the server will contact (SSRF)', () => {
  const ssl = (host: string, port = 993): Parameters<typeof endpointProblem>[0] => ({ host, port, security: 'ssl' });

  it('allows a public name on the standard port for its security', () => {
    assert.equal(endpointProblem(ssl('imap.gmail.com')), undefined);
    assert.equal(endpointProblem({ host: 'mail.example.org', port: 143, security: 'starttls' }), undefined);
  });

  it('refuses other ports, and a port that does not fit the security', () => {
    for (const port of [22, 25, 80, 110, 143, 465, 587, 995, 8080]) assert.equal(endpointProblem(ssl('imap.gmail.com', port)), 'host_not_allowed', String(port));
    assert.equal(endpointProblem({ host: 'imap.gmail.com', port: 993, security: 'starttls' }), 'host_not_allowed');
  });

  it('refuses IP addresses, single words, private suffixes and odd names', () => {
    for (const host of ['127.0.0.1', '10.0.0.5', '169.254.169.254', '[::1]', '::1', 'localhost', 'intranet', 'mail.internal', 'nas.local', 'host.home.arpa', 'a b.example.org', 'imap_gmail.example.org', 'ex\u00e4mple.org', '-x.example.org', '']) {
      assert.equal(endpointProblem(ssl(host)), 'host_not_allowed', JSON.stringify(host));
    }
  });

  it('a development target is the only way around, and only for its exact host and port', () => {
    const target = { host: 'imap.gmail.com', port: 993, connectHost: '127.0.0.1', connectPort: 4906 };
    assert.equal(endpointProblem(ssl('imap.gmail.com'), [target]), undefined);
    assert.equal(endpointProblem(ssl('127.0.0.1'), [target]), 'host_not_allowed');
    assert.equal(endpointProblem(ssl('imap.gmail.com', 143), [target]), 'host_not_allowed');
  });

  it('refuses a name that resolves to a private address, even when another answer is public, and reports a name that does not resolve', async () => {
    const answers: Record<string, string[]> = {
      'private.example.org': ['10.1.2.3'],
      'mixed.example.org': ['93.184.216.34', '192.168.0.9'],
      'metadata.example.org': ['169.254.169.254'],
      'v6.example.org': ['fd00::1'],
    };
    const probe = new ImapSourceProbe({
      resolve: (host) => {
        const found = answers[host];
        return found ? Promise.resolve(found) : Promise.reject(new Error('no answer'));
      },
    });
    for (const host of Object.keys(answers)) assert.deepEqual(await probe.probe(ssl(host), ['a'], 'b'), { ok: false, reason: 'host_not_allowed' }, host);
    assert.deepEqual(await probe.probe(ssl('missing.example.org'), ['a'], 'b'), { ok: false, reason: 'dns' });
  });
});

describe('the mailcow sync job calls (checked against both models)', () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  const job = (overrides: Partial<NewSyncJob> = {}): NewSyncJob => ({
    host: 'imap.gmail.com',
    port: 993,
    encryption: 'SSL',
    user: 'casey@gmail.com',
    password: 'abcdefghijklmnop',
    exclude: '^\\[Gmail\\]\\/All Mail$',
    maxAgeDays: 183,
    skipCrossDuplicates: true,
    bytesPerSecond: 300_000,
    options: [
      { name: 'maxbytesafter', value: '3000000000' },
      { name: 'maxsleep', value: '2' },
    ],
    ...overrides,
  });

  async function start(model: FakeSyncModel): Promise<{ mailcow: FakeMailcow; api: MailcowApi; sync: FakeSyncJobs; clock: { now: number } }> {
    const clock = { now: Date.parse('2026-11-16T10:00:00Z') };
    const sync = createFakeSyncJobs({
      model,
      mailboxes: { [ALICE]: 100, [MALLORY]: 50 },
      remote: () => [
        { path: 'INBOX', messages: 5 },
        { path: '[Gmail]/All Mail', messages: 9 },
      ],
      queueMs: 0,
      runMs: 1_000,
      now: () => clock.now,
    });
    const mailcow = await startFakeMailcow({ apiKey: KEY, mailboxes: [ALICE, MALLORY], syncjobs: sync });
    cleanups.push(() => mailcow.close());
    return { mailcow, api: new MailcowApi({ origin: mailcow.url, apiKey: KEY, timeoutMs: 2000 }), sync, clock };
  }

  it('sources model: creates a source only this mailbox sees, then the job that uses it, with the options as {o, v} pairs', async () => {
    const { api, sync, mailcow } = await start('sources');
    const created = await api.createSyncJob(ALICE, job());
    assert.ok(created.sourceId !== undefined);
    const [source] = sync.sources();
    assert.deepEqual(source?.users, [ALICE]);
    assert.equal(source?.prefixed, true);
    const [sent] = sync.added;
    assert.equal(sent?.['source_id'], String(created.sourceId));
    assert.equal(sent?.['password1'], '*', 'the fake masks it as mailcow does in its log');
    assert.equal(sent?.['mins_interval'], '43800');
    assert.equal(sent?.['maxage'], '183');
    assert.equal(sent?.['maxbytespersecond'], '300000');
    assert.equal(sent?.['skipcrossduplicates'], '1');
    assert.equal(sent?.['delete1'], '0');
    assert.equal(sent?.['delete2'], '0');
    assert.equal(sent?.['delete2duplicates'], '0', 'nothing is ever deleted');
    assert.deepEqual(sent?.['custom_params'], [{ o: 'maxbytesafter', v: '3000000000' }, { o: 'maxsleep', v: '2' }]);
    assert.equal('host1' in (sent ?? {}), false, 'the remote server lives in the source');
    const post = mailcow.requests.find((request) => request.path === '/api/v1/add/syncjob');
    assert.equal(post?.apiKey, KEY);
  });

  it('legacy model: the server is in the job and custom_params is one string of --name=value words', async () => {
    const { api, sync } = await start('legacy');
    const created = await api.createSyncJob(ALICE, job());
    assert.equal(created.sourceId, undefined);
    const [sent] = sync.added;
    assert.equal(sent?.['host1'], 'imap.gmail.com');
    assert.equal(sent?.['port1'], '993');
    assert.equal(sent?.['enc1'], 'SSL');
    assert.equal(sent?.['custom_params'], '--maxbytesafter=3000000000 --maxsleep=2');
    assert.equal('source_id' in (sent ?? {}), false);
    assert.deepEqual(sync.sources(), []);
  });

  it('an exclude pattern with a bare slash is refused by mailcow (PHP), so the builder\'s escaped one is what works', async () => {
    const { api } = await start('legacy');
    await assert.rejects(api.createSyncJob(ALICE, job({ exclude: '^\\[Gmail\\]/All Mail$' })), (error: unknown) => error instanceof MailcowApiError && error.kind === 'rejected');
  });

  it('removes the source again when the job cannot be created', async () => {
    const { api, sync } = await start('sources');
    await assert.rejects(api.createSyncJob(ALICE, job({ exclude: `^${'x'.repeat(600)}$` })));
    assert.deepEqual(sync.sources(), [], 'no source is left behind');
  });

  it('a second job for the same account is refused as already existing', async () => {
    const { api } = await start('legacy');
    await api.createSyncJob(ALICE, job());
    await assert.rejects(api.createSyncJob(ALICE, job()), (error: unknown) => error instanceof MailcowApiError && error.reason === 'exists');
  });

  it('lists and deletes only the jobs of the mailbox it is asked about', async () => {
    const { api, sync } = await start('sources');
    const mine = await api.createSyncJob(ALICE, job({ user: 'a@gmail.com' }));
    const theirs = await api.createSyncJob(MALLORY, job({ user: 'm@gmail.com' }));
    assert.deepEqual((await api.listSyncJobs(ALICE, { log: false })).map((row) => row.id), [mine.id]);
    assert.equal(await api.deleteSyncJob(ALICE, theirs.id), false, 'a job of another mailbox is not even sent to mailcow');
    assert.equal(sync.jobs().length, 2);
    assert.equal(await api.deleteSyncJob(ALICE, mine.id), true);
    assert.equal(await api.deleteSyncJob(ALICE, mine.id), false, 'already gone');
    assert.equal(sync.jobs().length, 1);
  });

  it('deletes a source only when this app made it for that mailbox', async () => {
    const { api, sync } = await start('sources');
    const mine = await api.createSyncJob(ALICE, job());
    const theirs = await api.createSyncJob(MALLORY, job({ user: 'm@gmail.com' }));
    await api.deleteSyncJob(ALICE, mine.id);
    assert.equal(await api.deleteSyncSource(ALICE, theirs.sourceId ?? 0), false, 'a source of another mailbox is left alone');
    assert.equal(await api.deleteSyncSource(ALICE, mine.sourceId ?? 0), true);
    assert.equal(sync.sources().length, 1);
    await assert.rejects(api.deleteSyncSource(ALICE, 0));
  });

  it('reads the log only once the run has ended, and the mailbox\'s message count', async () => {
    const { api, clock } = await start('legacy');
    await api.createSyncJob(ALICE, job({ skipCrossDuplicates: false }));
    clock.now += 2_000;
    const [row] = await api.listSyncJobs(ALICE, { log: true });
    assert.equal(row?.success, true);
    assert.equal(row?.exitStatus, 'EX_OK');
    assert.match(row?.log ?? '', /Exiting with return value 0/);
    const [quiet] = await api.listSyncJobs(ALICE, { log: false });
    assert.equal(quiet?.log, '');
    assert.equal((await api.mailboxStats(ALICE)).messages, 105, '100 before, 5 copied (the All Mail folder is excluded)');
  });

  it('never puts the password or the key into an error', async () => {
    const { api } = await start('legacy');
    await api.createSyncJob(ALICE, job());
    try {
      await api.createSyncJob(ALICE, job());
    } catch (error) {
      assert.ok(error instanceof MailcowApiError);
      assert.doesNotMatch(`${error.message} ${JSON.stringify(error)}`, /abcdefghijklmnop|TESTKY/);
    }
  });
});
