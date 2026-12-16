/**
 * Settings, Import. The mail import runs against the dev stack's fake other provider (a Gmail-like IMAP server that the app
 * reaches through IMPORT_DEV_TARGETS) and the fake mailcow's sync job API, with a copy that takes a few seconds: what is checked
 * is what a person sees and what mailcow was asked to do (the folders left out, the saved connection removed at the end).
 * Contacts and calendars are files uploaded through the mock SOGo.
 *
 * Not covered: a real provider, a real mailcow, or the speed of a real copy.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { waitForToast } from './lib/app.js';
import { suite } from './lib/harness.js';
import { until } from './lib/wait.js';

const PROVIDER_USER = 'casey.rivera@gmail.com';
const PROVIDER_PASSWORD = 'abcdefghijklmnop';
/** What a Yahoo-style import copies from the fake account: everything except All Mail, Spam and Trash. */
const EXPECTED_MESSAGES = 158;

const text = (page, selector) => page.$eval(selector, (node) => node.textContent.trim());
const barRatio = (page) =>
  page.$eval('[data-import-job] [role="progressbar"]', (bar) => {
    const now = bar.getAttribute('aria-valuenow');
    return now === null ? null : Number(now) / Number(bar.getAttribute('aria-valuemax') ?? 100);
  });

suite('Import mail', { env: { MOCK_SYNC_QUEUE_MS: '1500', MOCK_SYNC_RUN_MS: '16000' } }, (scenario) => {
  scenario('checks a provider, copies the mail with a progress card, and removes the saved connection when it ends', { timeout: 120_000, allow: [/POST \/api\/import\/mail\/check -> 422/] }, async ({ page, open, mock, stack }) => {
    await open('#/settings/import');
    await page.waitForSelector('[data-import-card="mail"]');
    assert.equal(await page.$eval('[data-import-provider="outlook"]', (button) => button.disabled || button.getAttribute('aria-disabled') === 'true'), true, 'Outlook is shown, and cannot be chosen');

    await page.click('[data-import-provider="yahoo"]');
    await page.type('#importMailUser', PROVIDER_USER);
    await page.type('#importMailPassword', 'not-the-password');
    await page.click('[data-import-check]');
    await page.waitForFunction(() => /did not accept the sign-in/.test(document.querySelector('[data-import-card="mail"]').textContent), { timeout: 20_000 });

    await page.$eval('#importMailPassword', (input) => {
      input.value = '';
    });
    await page.type('#importMailPassword', PROVIDER_PASSWORD);
    await page.click('[data-import-check]');
    await page.waitForSelector('input[data-import-folder]', { timeout: 20_000 });
    const copied = await page.$$eval('input[data-import-folder]', (boxes) => Object.fromEntries(boxes.map((box) => [box.value, box.checked])));
    assert.equal(copied['INBOX'], true);
    assert.equal(copied['[Gmail]/All Mail'], false, 'All Mail would duplicate every message, so it is off');
    assert.equal(copied['[Gmail]/Spam'], false);
    assert.equal(copied['[Gmail]/Trash'], false);
    assert.equal(await page.$eval('#importRemoveWhenDone', (box) => box.checked), true, 'the saved connection is removed when done, unless the person says otherwise');

    await page.click('[data-import-start]');
    await page.waitForSelector('[data-import-job]');
    assert.equal(await page.$eval('#importMailPassword', (input) => input.value).catch(() => ''), '', 'the password is not kept in the form after the start');

    // The bar moves, and the counts follow the mailbox.
    const ratios = [];
    await until(
      async () => {
        const state = await page.$eval('[data-import-job]', (job) => job.dataset.state);
        if (state === 'running') ratios.push(await barRatio(page));
        return state === 'finished';
      },
      { timeout: 90_000, interval: 1_000, message: 'the import did not finish' },
    );
    const moving = ratios.filter((ratio) => ratio !== null && ratio > 0 && ratio < 1);
    assert.ok(moving.length >= 2, `the bar showed progress while it ran: ${JSON.stringify(ratios)}`);
    assert.deepEqual([...moving].sort((a, b) => a - b), moving, 'and only forward');

    assert.match(await text(page, '[data-import-job] [data-import-summary]'), new RegExp(String(EXPECTED_MESSAGES)));
    assert.equal(await page.$eval('[data-import-job] [role="progressbar"]', (bar) => bar.getAttribute('aria-valuenow')), '100');
    await waitForToast(page, /finished/i);
    assert.equal(await page.$eval('#importPill', (pill) => pill.hidden), true, 'the sidebar pill is gone when nothing is running');

    // What mailcow was asked to do, and what is left there.
    const server = await mock.state('mailServer');
    assert.deepEqual(server.syncJobs, [], 'the sync job, and the password in it, is deleted');
    assert.deepEqual(server.syncSources, []);
    assert.equal(server.mailboxMessages, 340 + EXPECTED_MESSAGES);
    const [sent] = server.syncAdded;
    assert.equal(sent.password1, '*');
    assert.match(sent.exclude, /All Mail/);
    assert.equal(sent.delete1, '0');
    assert.equal(sent.delete2, '0');
    assert.equal(sent.delete2duplicates, '0');
    assert.equal(sent.mins_interval, '43800');
    assert.equal(JSON.stringify(server).includes(PROVIDER_PASSWORD), false, 'the provider password is nowhere in what mailcow holds');

    // It survives a reload, and the entry can be taken off the list.
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('[data-import-job][data-state="finished"]');
    await page.click('[data-import-job] [data-import-remove]');
    await page.waitForFunction(() => document.querySelector('[data-import-job]') === null);
    assert.ok(stack.baseUrl.length > 0);
  });

  scenario('shows a failed copy in plain words, with the technical line folded away', { timeout: 120_000 }, async ({ page, open }) => {
    await open('#/settings/import');
    await page.waitForSelector('[data-import-card="mail"]');
    await page.click('[data-import-provider="yahoo"]');
    await page.type('#importMailUser', 'late-auth.casey@gmail.com');
    await page.type('#importMailPassword', PROVIDER_PASSWORD);
    await page.click('[data-import-check]');
    await page.waitForSelector('input[data-import-folder]', { timeout: 20_000 });
    await page.click('[data-import-start]');
    await page.waitForSelector('[data-import-job][data-state="failed"]', { timeout: 90_000 });
    const problem = await text(page, '[data-import-job] [data-import-problem]');
    assert.match(problem, /did not accept the sign-in/);
    assert.equal(await page.$eval('[data-import-job] [data-import-evidence], [data-import-job] .import-evidence', (node) => node.hasAttribute('open')), false, 'technical details start folded');
    assert.equal(await page.$eval('[data-import-job] .import-bar', (bar) => bar.classList.contains('is-indeterminate')), false, 'a failed copy does not look busy');
  });
});

suite('Import contacts and calendars', {}, (scenario) => {
  scenario('uploads a vCard file with a byte order mark and an .ics file into new books, and skips what is not either', async ({ page, open, mock }) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'astral-import-'));
    try {
      const card = (name, mail) => `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:${name}\r\nN:${name.split(' ').reverse().join(';')};;;\r\nEMAIL:${mail}\r\nEND:VCARD\r\n`;
      const vcf = path.join(directory, 'google-contacts.vcf');
      await writeFile(vcf, `\uFEFF${card('Ada Lovelace', 'ada@example.test')}${card('Grace Hopper', 'grace@example.test')}${card('Alan Turing', 'alan@example.test')}`);
      const notes = path.join(directory, 'notes.txt');
      await writeFile(notes, 'this is not a contact file');
      const event = (uid, title, day) => `BEGIN:VEVENT\r\nUID:${uid}@example.test\r\nDTSTAMP:20261101T000000Z\r\nDTSTART:2026121${day}T100000Z\r\nDTEND:2026121${day}T110000Z\r\nSUMMARY:${title}\r\nEND:VEVENT\r\n`;
      const ics = path.join(directory, 'calendar.ics');
      await writeFile(ics, `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//e2e//EN\r\n${event('one', 'Planning', 1)}${event('two', 'Review', 2)}END:VCALENDAR\r\n`);

      await open('#/settings/import');
      await page.waitForSelector('[data-import-card="contacts"]');

      await (await page.$('#importContactsFiles')).uploadFile(vcf, notes);
      await page.waitForFunction(() => document.querySelectorAll('[data-import-card="contacts"] [data-import-file]').length === 2);
      const preview = await page.$$eval('[data-import-card="contacts"] [data-import-file]', (rows) => rows.map((row) => row.textContent.trim()));
      assert.match(preview[0], /3 contacts/);
      assert.match(preview[1], /Choose a \.vcf/);
      assert.equal(await page.$eval('#importContactsTarget', (select) => select.value), '__new__', 'it goes to a new address book by default');
      await page.click('[data-import-upload="contacts"]');
      await page.waitForFunction(() => document.querySelector('[data-import-card="contacts"] [data-import-file][data-state="ok"]') !== null, { timeout: 20_000 });
      const results = await page.$$eval('[data-import-card="contacts"] [data-import-file]', (rows) => rows.map((row) => [row.dataset.state, row.textContent.trim()]));
      assert.equal(results[0][0], 'ok');
      assert.match(results[0][1], /3 contacts imported/);
      assert.notEqual(results[1][0], 'ok', 'the text file was not uploaded');
      const { books } = await mock.state('contacts');
      const created = books.find((book) => book.name === 'Imported contacts');
      assert.ok(created, 'a new address book was made');
      assert.equal(created.cards.length, 3);

      await (await page.$('#importCalendarFiles')).uploadFile(ics);
      await page.waitForFunction(() => document.querySelectorAll('[data-import-card="calendar"] [data-import-file]').length === 1);
      assert.match(await text(page, '[data-import-card="calendar"] [data-import-file]'), /2 events/);
      await page.click('[data-import-upload="calendar"]');
      await page.waitForFunction(() => document.querySelector('[data-import-card="calendar"] [data-import-file][data-state="ok"]') !== null, { timeout: 20_000 });
      assert.match(await text(page, '[data-import-card="calendar"] [data-import-file]'), /2 events and tasks imported/);
      const { calendars } = await mock.state('calendar');
      assert.ok(calendars.some((calendar) => calendar.name === 'Imported calendar'), 'a new calendar was made');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
