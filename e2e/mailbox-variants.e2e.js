/** Mailboxes that are not the plain seed: mail that arrives while the app is open, conversation threads and a second mail account. */
import assert from 'node:assert/strict';
import { waitForToast } from './lib/app.js';
import { suite } from './lib/harness.js';

const INBOX_COUNT = '#mailFolders [data-folder-link="0/folderINBOX"] .nav-count';
const rowLabels = (page) => page.$$eval('.mail-row', (rows) => rows.map((row) => row.getAttribute('aria-label')));
const hasSubject = (page, subject) => page.waitForFunction((text) => [...document.querySelectorAll('.mail-row .mail-subject')].some((node) => node.textContent === text), {}, subject);

suite('New mail', {}, (scenario) => {
  scenario('mail that arrives shows at the top as unread, raises the unread counts and is announced', async ({ page, mock }) => {
    await page.waitForSelector('.mail-row');
    const before = Number(await page.$eval(INBOX_COUNT, (node) => node.textContent));
    assert.equal(before, (await mock.messages('INBOX')).filter((message) => !message.flags.includes('seen')).length, 'the sidebar shows the mock\'s unread count');
    assert.equal(await page.title(), `(${before}) Inbox | Astral Mail`);

    await mock.action('deliver', { count: 2, name: 'Priya Nair', subject: 'Fresh figures for Monday' });
    // The inbox is checked every minute; Refresh asks now.
    await page.locator('[data-tool="refresh"]').click();
    await hasSubject(page, 'Fresh figures for Monday');
    assert.deepEqual((await rowLabels(page)).slice(0, 2), ['Unread. Priya Nair: Fresh figures for Monday', 'Unread. Priya Nair: Fresh figures for Monday']);
    await page.waitForFunction((selector, expected) => document.querySelector(selector)?.textContent === expected, {}, INBOX_COUNT, String(before + 2));
    assert.equal(await page.title(), `(${before + 2}) Inbox | Astral Mail`);
    assert.equal(await waitForToast(page, 'new messages'), '2 new messages');

    // Opening one of them marks it read, here and on the server.
    await page.locator('.mail-row.unread[aria-label*="Fresh figures for Monday"]').click();
    await page.waitForFunction(() => document.querySelector('#mailPreview .md-subject')?.textContent === 'Fresh figures for Monday');
    await page.waitForFunction((selector, expected) => document.querySelector(selector)?.textContent === expected, {}, INBOX_COUNT, String(before + 1));
    await mock.waitFor('mail', (mail) => mail.messages.filter((message) => message.subject === 'Fresh figures for Monday' && message.flags.includes('seen')).length === 1);
  });
});

suite('Conversation threads', { env: { MOCK_THREADS: '1' } }, (scenario) => {
  scenario('a thread shows its replies indented under the newest message and can be collapsed', async ({ page, checkLayout }) => {
    await page.waitForSelector('.thread-toggle');
    const thread = () =>
      page.$$eval('.mail-row', (rows) =>
        rows
          .filter((row) => row.querySelector('.mail-subject').textContent.includes('Homepage redesign feedback'))
          .map((row) => ({ subject: row.querySelector('.mail-subject').textContent, indent: row.style.getPropertyValue('--indent').trim(), toggle: row.querySelector('.thread-toggle')?.textContent ?? null })),
      );
    assert.deepEqual(await thread(), [
      { subject: 'Re: Homepage redesign feedback', indent: '0', toggle: '-2' },
      { subject: 'Re: Homepage redesign feedback', indent: '1', toggle: null },
      { subject: 'Homepage redesign feedback', indent: '2', toggle: null },
    ]);
    assert.equal(await page.$$eval('.thread-toggle', (toggles) => toggles.length), 1, 'messages outside a thread have no toggle');
    assert.equal(await page.$eval('.thread-toggle', (toggle) => toggle.getAttribute('aria-label')), 'Hide 2 replies');
    const total = await page.$$eval('.mail-row', (rows) => rows.length);

    await page.locator('.thread-toggle').click();
    await page.waitForSelector('.thread-toggle[aria-expanded="false"]');
    assert.deepEqual(await thread(), [{ subject: 'Re: Homepage redesign feedback', indent: '0', toggle: '+2' }]);
    assert.equal(await page.$$eval('.mail-row', (rows) => rows.length), total - 2, 'only the two replies are hidden');
    await checkLayout();

    await page.locator('.thread-toggle').click();
    await page.waitForSelector('.thread-toggle[aria-expanded="true"]');
    assert.equal((await thread()).length, 3);
    // A reply inside the thread opens like any message.
    assert.equal(await page.$eval('.mail-row[aria-label^="Maya Chen: Homepage redesign feedback"]', (row) => row.style.getPropertyValue('--indent').trim()), '2');
    await page.locator('.mail-row[aria-label^="Maya Chen: Homepage redesign feedback"]').click();
    await page.waitForFunction(() => document.querySelector('#mailPreview .md-subject')?.textContent === 'Homepage redesign feedback');
  });
});

suite('A second mail account', { env: { MOCK_ACCOUNTS: '2' } }, (scenario) => {
  scenario('the other account has its own folder tree, opens its mail and offers the identities to write from', async ({ page, open, checkLayout }) => {
    await page.waitForSelector('#mailFolders section[data-account="1"]');
    assert.deepEqual(await page.$$eval('#mailFolders .nav-account-head span:not(.icon)', (nodes) => nodes.map((node) => node.textContent)), ['demo@example.test', 'Work account']);
    assert.equal(await page.$eval('[data-toggle-account="1"]', (button) => button.getAttribute('aria-expanded')), 'false', 'the second account starts closed');

    // Locators wait for the element to stop moving and try again when the sidebar is redrawn under them (unread counts arriving).
    await page.locator('[data-toggle-account="1"]').click();
    await page.waitForSelector('#mailFolders section[data-account="1"] a.nav-link');
    const folders = await page.$$eval('#mailFolders section[data-account="1"] a.nav-link .nav-name', (nodes) => nodes.map((node) => node.textContent));
    for (const name of ['Inbox', 'Sent', 'Drafts', 'Trash']) assert.ok(folders.includes(name), `${name} is listed for the second account`);

    await page.locator('#mailFolders section[data-account="1"] a.nav-link[href="#/mail/%401/Sent"]').click();
    await page.waitForFunction(() => document.querySelector('.mail-workspace')?.getAttribute('aria-label') === 'Sent messages');
    await page.waitForSelector('.mail-row[aria-label*="Website copy for review"]');
    assert.equal(await page.$eval('#mailFolders section[data-account="1"] a.nav-link.active .nav-name', (node) => node.textContent), 'Sent');
    await page.locator('.mail-row[aria-label*="Website copy for review"]').click();
    await page.waitForFunction(() => document.querySelector('#mailPreview .md-subject')?.textContent === 'Website copy for review');
    await page.waitForSelector('#mailPreview iframe.mail-frame');
    await checkLayout();

    await open('#/compose');
    await page.waitForSelector('select#composeFrom');
    assert.deepEqual(await page.$$eval('#composeFrom option', (options) => options.map((option) => option.value)), ['Demo User <demo@example.test>', 'Demo Support <support@example.test>']);
  });
});
