/* eslint-disable security/detect-non-literal-regexp -- the patterns under test are built from fixed strings of this file */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { ALICE, DEFAULT_TOTAL, MALLORY, PASSWORD, startRig, type Rig } from './import-fakes.ts';
import type { MailImport, StartInput } from '../server/mail-import.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const SKIP = ['[Gmail]/All Mail', '[Gmail]/Spam', '[Gmail]/Trash'];
const input = (overrides: Partial<StartInput> = {}): StartInput => ({
  preset: 'yahoo',
  username: 'casey@yahoo.test',
  password: PASSWORD,
  skipFolders: SKIP,
  maxAgeMonths: null,
  removeWhenDone: true,
  ...overrides,
});

async function begin(rig: Rig, overrides: Partial<StartInput> = {}, user = ALICE): Promise<string> {
  const result = await rig.service.begin(rig.who(user), input(overrides));
  assert.ok(result.ok, JSON.stringify(result));
  return result.job.id;
}

const jobOf = async (service: MailImport, rig: Rig, id: string, user = ALICE) => (await service.list(rig.who(user))).find((job) => job.id === id);
const kinds = (rig: Rig, user = ALICE): string[] => rig.audit.actions(user).map((action) => action.kind).reverse();

describe('progress', () => {
  it('waits, then counts the messages that arrived, then ends with the figures of the log and the saved connection removed', async () => {
    const rig = await startRig(cleanups);
    const id = await begin(rig);
    let job = await jobOf(rig.service, rig, id);
    assert.equal(job?.state, 'waiting');
    assert.equal(job?.progress, 0);
    assert.equal(job?.messagesTotal, DEFAULT_TOTAL);
    assert.equal(job?.connectionSaved, true);

    rig.clock.now += 16_000;
    await rig.service.tick();
    job = await jobOf(rig.service, rig, id);
    assert.equal(job?.state, 'running');
    assert.equal(job?.progressKind, 'estimate');
    assert.ok((job?.messagesDone ?? 0) > 0 && (job?.messagesDone ?? 0) < DEFAULT_TOTAL);
    assert.ok((job?.progress ?? 0) > 0 && (job?.progress ?? 1) < 1);
    assert.equal(job?.etaSeconds, null, 'one count is not enough to say how long it takes');

    rig.clock.now += 200_000;
    await rig.service.tick();
    job = await jobOf(rig.service, rig, id);
    assert.equal(job?.state, 'finished');
    assert.equal(job?.progress, 1);
    assert.equal(job?.progressKind, 'final');
    assert.equal(job?.messagesDone, DEFAULT_TOTAL);
    assert.equal(job?.summary?.transferred, DEFAULT_TOTAL);
    assert.equal(job?.foldersDone, 3);
    assert.equal(job?.foldersTotal, 3);
    assert.equal(job?.connectionSaved, false);
    assert.equal(job?.problem, null);
    assert.deepEqual(rig.sync.jobs(), [], 'the sync job, and the password in it, is gone from mailcow');
    assert.deepEqual(rig.sync.sources(), []);
    assert.equal(rig.sync.messages(ALICE), 100 + DEFAULT_TOTAL);
    assert.deepEqual(kinds(rig), ['import_started', 'import_finished']);
  });

  it('says how long is left only after three counts over half a minute, and keeps it plausible', async () => {
    const rig = await startRig(cleanups);
    const id = await begin(rig);
    const etas: (number | null)[] = [];
    for (const step of [2_000, 14_000, 15_000, 15_000]) {
      rig.clock.now += step;
      await rig.service.tick();
      etas.push((await jobOf(rig.service, rig, id))?.etaSeconds ?? null);
    }
    assert.deepEqual(etas.slice(0, 2), [null, null]);
    const last = etas.at(-1);
    assert.ok(last !== null && last !== undefined && last >= 50 && last <= 120, `eta ${String(last)}`);
  });

  it('gives Gmail counts but no percentage or total, because it copies a message once however many labels hold it', async () => {
    const rig = await startRig(cleanups);
    const id = await begin(rig, { preset: 'gmail' });
    rig.clock.now += 20_000;
    await rig.service.tick();
    const job = await jobOf(rig.service, rig, id);
    assert.equal(job?.state, 'running');
    assert.equal(job?.progress, null);
    assert.equal(job?.messagesTotal, null);
    assert.ok((job?.messagesDone ?? 0) > 0);
    const [sent] = rig.sync.added;
    assert.equal(sent?.['skipcrossduplicates'], '1');
    assert.equal(sent?.['maxbytespersecond'], '300000');
    assert.match(String(sent?.['exclude']), /All Mail/);
    assert.match(String(sent?.['exclude']), /\^\\\[Gmail\\\]\$/, 'the folder that only holds others is left out too');
    assert.equal(rig.probe.calls[0]?.endpoint.host, 'imap.gmail.com');
  });

  it('turns an age limit into days and shows no percentage for it', async () => {
    const rig = await startRig(cleanups);
    await begin(rig, { maxAgeMonths: 6 });
    assert.equal(rig.sync.added[0]?.['maxage'], '183');
    const job = (await rig.service.list(rig.who()))[0];
    assert.equal(job?.messagesTotal, null);
  });
});

describe('importing only the new mail', () => {
  const DAY = 86_400_000;
  const finish = async (rig: Rig): Promise<void> => {
    rig.clock.now += 16_000;
    await rig.service.tick();
    rig.clock.now += 200_000;
    await rig.service.tick();
  };

  it('looks only at mail since the earlier import began, with a margin, and shows no percentage', async () => {
    const rig = await startRig(cleanups);
    const first = await begin(rig);
    await finish(rig);
    assert.equal((await jobOf(rig.service, rig, first))?.state, 'finished');
    rig.clock.now += 10 * DAY;

    const second = await begin(rig, { sinceImportId: first });
    // 10 days and 216 seconds since the first began: 11 days rounded up, plus 2 days of margin.
    assert.equal(rig.sync.added[1]?.['maxage'], '13');
    assert.equal(rig.sync.added[1]?.['delete2'], '0');
    const job = await jobOf(rig.service, rig, second);
    assert.equal(job?.messagesTotal, null, 'the provider counts everything, not what is new');
    assert.equal(job?.progress, null);
  });

  it('refuses an import that is not finished, not the same account, another person\'s, or combined with an age limit', async () => {
    const rig = await startRig(cleanups);
    const running = await begin(rig);
    assert.deepEqual(await rig.service.begin(rig.who(), input({ username: 'other@yahoo.test', sinceImportId: running })), { ok: false, reason: 'since_unavailable' });
    await finish(rig);

    assert.deepEqual(await rig.service.begin(rig.who(), input({ username: 'someone@else.test', sinceImportId: running })), { ok: false, reason: 'since_other_account' });
    assert.deepEqual(await rig.service.begin(rig.who(MALLORY), input({ sinceImportId: running })), { ok: false, reason: 'since_unavailable' });
    assert.deepEqual(await rig.service.begin(rig.who(), input({ maxAgeMonths: 6, sinceImportId: running })), { ok: false, reason: 'invalid_request' });
    assert.deepEqual(await rig.service.begin(rig.who(), input({ preset: 'fastmail', sinceImportId: running })), { ok: false, reason: 'since_unavailable' });
    assert.deepEqual(await rig.service.begin(rig.who(), input({ sinceImportId: 'does-not-exist-0000' })), { ok: false, reason: 'since_unavailable' });
    assert.equal(rig.sync.jobs().length, 0, 'nothing was created in mailcow by any of them');
  });
});

describe('what goes wrong', () => {
  it('maps a failed run to its plain-language reason and the line that shows it', async () => {
    const rig = await startRig(cleanups);
    const cases: [string, string, RegExp][] = [
      ['late-auth.casey@x.test', 'wrong_password', /did not accept the sign-in/],
      ['late-quota.casey@x.test', 'quota', /Your mailbox here is full/],
      ['late-partial.casey@x.test', 'partial', /not all of it/],
    ];
    for (const [user, code, title] of cases) {
      const id = await begin(rig, { username: user, removeWhenDone: true });
      rig.clock.now += 200_000;
      await rig.service.tick();
      const job = await jobOf(rig.service, rig, id);
      assert.equal(job?.state, 'failed', user);
      assert.equal(job?.problem?.code, code);
      assert.match(job?.problem?.title ?? '', title);
      assert.doesNotMatch(JSON.stringify(job), new RegExp(PASSWORD));
      assert.equal(job?.connectionSaved, false, 'a failed import does not leave the password in mailcow either');
    }
    assert.ok(kinds(rig).includes('import_failed'));
    const authFailed = (await rig.service.list(rig.who())).find((job) => job.problem?.code === 'wrong_password');
    assert.match(authFailed?.problem?.evidence ?? '', /AUTHENTICATIONFAILED/);
  });

  it('still ends a run whose log cannot be read, from the status mailcow keeps', async () => {
    const rig = await startRig(cleanups);
    const id = await begin(rig, { username: 'late-auth.casey@x.test' });
    rig.outage.logs = true;
    rig.clock.now += 200_000;
    await rig.service.tick();
    const job = await jobOf(rig.service, rig, id);
    assert.equal(job?.state, 'failed');
    assert.equal(job?.problem?.code, 'wrong_password', 'from exit_status, without the log');
  });

  it('notices a sync job that someone removed in mailcow', async () => {
    const rig = await startRig(cleanups);
    const id = await begin(rig);
    const [row] = rig.sync.jobs();
    const response = await fetch(`${rig.mailcow.url}/api/v1/delete/syncjob`, { method: 'POST', headers: { 'X-API-Key': 'TESTKY-ABCDEF-123456-ZYXWVU-987654', 'Content-Type': 'application/json' }, body: JSON.stringify([String(row?.['id'])]) });
    assert.equal(response.status, 200);
    await rig.service.tick();
    const job = await jobOf(rig.service, rig, id);
    assert.equal(job?.state, 'cancelled');
    assert.match(job?.stage ?? '', /removed in mailcow/);
    assert.equal(job?.connectionSaved, false);
  });

  it('refuses before creating anything: a wrong password, no folders, a folder the account does not have', async () => {
    const rig = await startRig(cleanups);
    rig.probe.outcome = { ok: false, reason: 'wrong_password' };
    assert.deepEqual(await rig.service.begin(rig.who(), input()), { ok: false, reason: 'wrong_password', preset: 'yahoo' });
    rig.probe.outcome = undefined;
    const everything = ['INBOX', 'Work', '[Gmail]/All Mail', '[Gmail]/Sent Mail', '[Gmail]/Spam', '[Gmail]/Trash'];
    assert.equal((await rig.service.begin(rig.who(), input({ skipFolders: everything }))).ok, false);
    assert.deepEqual(await rig.service.begin(rig.who(), input({ skipFolders: ['Nope'] })), { ok: false, reason: 'invalid_request' });
    assert.deepEqual(await rig.service.begin(rig.who(), input({ preset: 'outlook' })), { ok: false, reason: 'preset_unavailable', preset: 'outlook' });
    assert.deepEqual(await rig.service.begin(rig.who(), input({ maxAgeMonths: 0 })), { ok: false, reason: 'invalid_request' });
    assert.equal(rig.sync.jobs().length, 0);
    assert.equal(rig.sync.sources().length, 0);
    assert.equal(rig.mailcow.requests.filter((request) => request.path.includes('/add/')).length, 0);
  });

  it('reports a mailcow that refuses, and a folder list too long for mailcow\'s exclude column', async () => {
    const rig = await startRig(cleanups);
    rig.mailcow.behavior.readOnly = true;
    assert.deepEqual(await rig.service.begin(rig.who(), input()), { ok: false, reason: 'key_read_only' });
    rig.mailcow.behavior.readOnly = false;
    rig.probe.outcome = {
      ok: true,
      folders: [{ path: 'INBOX', name: 'INBOX', specialUse: null, messages: 10 }, ...Array.from({ length: 100 }, (_, index) => ({ path: `Long folder name ${index}`, name: `Long folder name ${index}`, specialUse: null, messages: 1 }))],
      unselectable: [],
      userName: 'casey',
    };
    const skipMany = Array.from({ length: 100 }, (_, index) => `Long folder name ${index}`);
    assert.deepEqual(await rig.service.begin(rig.who(), input({ skipFolders: skipMany })), { ok: false, reason: 'exclude_too_long' });
    assert.equal(rig.sync.jobs().length, 0);
  });
});

describe('cancelling and removing', () => {
  it('cancelling a waiting import deletes the job and its source in mailcow', async () => {
    const rig = await startRig(cleanups);
    const id = await begin(rig);
    const result = await rig.service.cancel(rig.who(), id);
    assert.ok(result.ok);
    assert.equal(result.job.state, 'cancelled');
    assert.equal(result.job.connectionSaved, false);
    assert.deepEqual(rig.sync.jobs(), []);
    assert.deepEqual(rig.sync.sources(), []);
    assert.deepEqual(kinds(rig), ['import_started', 'import_cancelled']);
    rig.clock.now += 300_000;
    assert.equal(rig.sync.messages(ALICE), 100, 'a job removed before it started never copies anything');
  });

  it('a running copy cannot be stopped inside mailcow: the saved connection goes, the copy still ends', async () => {
    const rig = await startRig(cleanups);
    const id = await begin(rig);
    rig.clock.now += 30_000;
    const result = await rig.service.cancel(rig.who(), id);
    assert.ok(result.ok);
    assert.equal(result.job.state, 'cancelled');
    assert.deepEqual(rig.sync.jobs(), []);
    rig.clock.now += 300_000;
    assert.equal(rig.sync.messages(ALICE), 100 + DEFAULT_TOTAL, 'what mailcow had started finishes');
  });

  it('keeps an ended import with its connection when asked to, and cancel then removes only the connection', async () => {
    const rig = await startRig(cleanups);
    const id = await begin(rig, { removeWhenDone: false });
    rig.clock.now += 200_000;
    await rig.service.tick();
    let job = await jobOf(rig.service, rig, id);
    assert.equal(job?.state, 'finished');
    assert.equal(job?.connectionSaved, true);
    assert.equal(rig.sync.jobs().length, 1);
    const result = await rig.service.cancel(rig.who(), id);
    assert.ok(result.ok);
    assert.equal(result.job.state, 'finished', 'the result stays');
    assert.equal(result.job.connectionSaved, false);
    assert.deepEqual(rig.sync.jobs(), []);
    assert.deepEqual(rig.sync.sources(), []);
    assert.equal(kinds(rig).includes('import_cancelled'), false, 'taking away a connection after the copy is not a cancelled import');
    job = await jobOf(rig.service, rig, id);
    assert.equal(job?.connectionSaved, false);
  });

  it('removes an ended import from the list, and refuses one that is still going', async () => {
    const rig = await startRig(cleanups);
    const id = await begin(rig);
    assert.deepEqual(await rig.service.remove(rig.who(), id), { ok: false, reason: 'still_active' });
    rig.clock.now += 200_000;
    await rig.service.tick();
    assert.deepEqual(await rig.service.remove(rig.who(), id), { ok: true });
    assert.deepEqual(await rig.service.list(rig.who()), []);
    assert.deepEqual(await rig.service.remove(rig.who(), id), { ok: false, reason: 'not_found' });
  });

  it('tries again to remove a saved connection that mailcow would not delete, and keeps saying it is saved until it is gone', async () => {
    const rig = await startRig(cleanups);
    const id = await begin(rig);
    rig.outage.deletes = true;
    rig.clock.now += 200_000;
    await rig.service.tick();
    let job = await jobOf(rig.service, rig, id);
    assert.equal(job?.state, 'finished');
    assert.equal(job?.connectionSaved, true, 'the password is still in mailcow, and the page says so');
    assert.equal(rig.sync.jobs().length, 1);
    assert.ok(rig.lines.some((line) => line.includes('is tried again')));
    rig.outage.deletes = false;
    await rig.service.tick();
    job = await jobOf(rig.service, rig, id);
    assert.equal(job?.connectionSaved, false);
    assert.deepEqual(rig.sync.jobs(), []);
    assert.deepEqual(rig.sync.sources(), []);
  });

  it('a cancel that mailcow cannot carry out leaves the import as it was', async () => {
    const rig = await startRig(cleanups);
    const id = await begin(rig);
    rig.outage.deletes = true;
    assert.deepEqual(await rig.service.cancel(rig.who(), id), { ok: false, reason: 'mailcow_unavailable' });
    assert.equal((await jobOf(rig.service, rig, id))?.state, 'waiting');
  });
});

describe('after a restart', () => {
  it('picks the import up from the saved list and carries on to the end', async () => {
    const rig = await startRig(cleanups);
    const id = await begin(rig);
    rig.clock.now += 20_000;
    await rig.service.tick();
    const restarted = await rig.restart();
    const during = await jobOf(restarted, rig, id);
    assert.equal(during?.state, 'running');
    assert.equal(during?.messagesTotal, DEFAULT_TOTAL, 'the totals come from the saved record');
    rig.clock.now += 200_000;
    await restarted.tick();
    const after = await jobOf(restarted, rig, id);
    assert.equal(after?.state, 'finished');
    assert.deepEqual(rig.sync.jobs(), []);
  });

  it('keeps nothing secret in the saved list and in the log lines', async () => {
    const rig = await startRig(cleanups);
    await begin(rig, { username: 'late-auth.casey@x.test' });
    rig.clock.now += 200_000;
    await rig.service.tick();
    const saved = await readFile(path.join(rig.directory, 'imports.json'), 'utf8');
    assert.doesNotMatch(saved, new RegExp(PASSWORD));
    assert.doesNotMatch(saved, /TESTKY/);
    assert.doesNotMatch(rig.lines.join('\n'), new RegExp(`${PASSWORD}|TESTKY`));
    const sent = JSON.stringify(rig.sync.added);
    assert.doesNotMatch(sent, new RegExp(PASSWORD), 'even what the fake recorded of the request has the password masked');
  });
});

describe('one person never reaches another\'s imports', () => {
  it('lists, cancels and removes only the signed-in person\'s own', async () => {
    const rig = await startRig(cleanups);
    const mine = await begin(rig, {}, ALICE);
    const theirs = await begin(rig, { username: 'mal@yahoo.test' }, MALLORY);
    assert.deepEqual((await rig.service.list(rig.who(ALICE))).map((job) => job.id), [mine]);
    assert.deepEqual((await rig.service.list(rig.who(MALLORY))).map((job) => job.id), [theirs]);
    assert.deepEqual(await rig.service.cancel(rig.who(MALLORY), mine), { ok: false, reason: 'not_found' });
    assert.deepEqual(await rig.service.remove(rig.who(MALLORY), mine), { ok: false, reason: 'not_found' });
    assert.equal((await rig.service.list(rig.who(ALICE)))[0]?.state, 'waiting');
    assert.equal(rig.sync.jobs().length, 2, 'both jobs are still in mailcow');
    const mailboxes = rig.sync.jobs().map((job) => job['mailbox']);
    assert.deepEqual(mailboxes.sort(), [ALICE, MALLORY]);
    assert.equal(rig.sync.sources().length, 2);
  });

  it('treats the same address in another letter case as the same person', async () => {
    const rig = await startRig(cleanups);
    const id = await begin(rig, {}, 'Alice@Example.Test');
    assert.equal((await rig.service.list(rig.who(ALICE)))[0]?.id, id);
  });

  it('writes audit entries for the person who started it, not another', async () => {
    const rig = await startRig(cleanups);
    await begin(rig, {}, ALICE);
    assert.deepEqual(kinds(rig, MALLORY), []);
    assert.deepEqual(kinds(rig, ALICE), ['import_started']);
  });
});

describe('limits and the provider\'s server', () => {
  it('allows two imports at a time and says so for a third', async () => {
    const rig = await startRig(cleanups);
    await begin(rig, { username: 'one@y.test' });
    await begin(rig, { username: 'two@y.test' });
    assert.deepEqual(await rig.service.begin(rig.who(), input({ username: 'three@y.test' })), { ok: false, reason: 'too_many_imports' });
  });

  it('allows five starts an hour', async () => {
    const rig = await startRig(cleanups);
    for (let index = 0; index < 5; index += 1) {
      await begin(rig, { username: `u${index}@y.test` });
      const [job] = await rig.service.list(rig.who());
      assert.ok(job);
      await rig.service.cancel(rig.who(), job.id);
      await rig.service.remove(rig.who(), job.id);
    }
    const sixth = await rig.service.begin(rig.who(), input({ username: 'u6@y.test' }));
    assert.deepEqual(sixth, { ok: false, reason: 'rate_limited', retryAfterSeconds: 3_600 });
  });

  it('allows ten checks in ten minutes', async () => {
    const rig = await startRig(cleanups);
    for (let index = 0; index < 10; index += 1) assert.equal((await rig.service.check(rig.who(), { preset: 'yahoo', username: 'a@y.test', password: PASSWORD })).ok, true);
    assert.deepEqual(await rig.service.check(rig.who(), { preset: 'yahoo', username: 'a@y.test', password: PASSWORD }), { ok: false, reason: 'rate_limited', retryAfterSeconds: 600 });
    rig.clock.now += 11 * 60_000;
    assert.equal((await rig.service.check(rig.who(), { preset: 'yahoo', username: 'a@y.test', password: PASSWORD })).ok, true);
  });

  it('takes the server of a named provider from the preset, never from the form', async () => {
    const rig = await startRig(cleanups);
    await rig.service.check(rig.who(), { preset: 'gmail', host: 'evil.example.org', port: 143, security: 'starttls', username: 'a@gmail.com', password: PASSWORD });
    assert.deepEqual(rig.probe.calls[0]?.endpoint, { host: 'imap.gmail.com', port: 993, security: 'ssl' });
    await rig.service.check(rig.who(), { preset: 'custom', host: ' Mail.Example.org ', security: 'starttls', username: 'a@x.test', password: PASSWORD });
    assert.deepEqual(rig.probe.calls[1]?.endpoint, { host: 'mail.example.org', port: 143, security: 'starttls' });
    assert.deepEqual(await rig.service.check(rig.who(), { preset: 'custom', username: 'a@x.test', password: PASSWORD }), { ok: false, reason: 'invalid_request', preset: 'custom' });
  });

  it('marks the folders to skip by default, with the reason, and totals the messages', async () => {
    const rig = await startRig(cleanups);
    const result = await rig.service.check(rig.who(), { preset: 'gmail', username: 'a@gmail.com', password: PASSWORD });
    assert.ok(result.ok);
    assert.equal(result.totalMessages, 64 + 22 + 118 + 19 + 4 + 7);
    const skipped = result.folders.filter((folder) => folder.skip).map((folder) => folder.path);
    assert.deepEqual(skipped, SKIP);
    assert.match(result.folders.find((folder) => folder.path === '[Gmail]/All Mail')?.skipReason ?? '', /duplicate your mail/);
  });

  it('tries the short name first for iCloud', async () => {
    const rig = await startRig(cleanups);
    await rig.service.check(rig.who(), { preset: 'icloud', username: 'casey@icloud.com', password: PASSWORD });
    assert.deepEqual(rig.probe.calls[0]?.userNames, ['casey', 'casey@icloud.com']);
  });
});

describe('mailcow 2026-10 (the legacy model)', () => {
  it('runs the same flow with the server in the job and no source', async () => {
    const rig = await startRig(cleanups, { model: 'legacy' });
    const id = await begin(rig, { preset: 'gmail' });
    assert.equal(rig.sync.added[0]?.['host1'], 'imap.gmail.com');
    assert.equal(rig.sync.added[0]?.['custom_params'], '--maxbytesafter=3000000000 --maxsleep=2');
    assert.deepEqual(rig.sync.sources(), []);
    rig.clock.now += 200_000;
    await rig.service.tick();
    const job = await jobOf(rig.service, rig, id);
    assert.equal(job?.state, 'finished');
    assert.deepEqual(rig.sync.jobs(), []);
  });
});
