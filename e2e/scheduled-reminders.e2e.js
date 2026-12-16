/**
 * Schedule send, the app password it needs, and reminders (snooze and "Remind me if no reply").
 *
 * Two worlds, named in every scenario that depends on one:
 *  - "server path": an app password is stored, so this webmail's server sends scheduled mail over the fake SMTP, files the
 *    copy over the fake IMAP and keeps the reminders to do them itself.
 *  - "browser path": no app password, so the open app brings snoozed messages back and checks follow-ups through SOGo.
 *
 * Two scenarios wait for a real product timer and are slow by nature: a scheduled message going out and a snooze coming
 * due. The composer and the snooze dialog take whole minutes and ask for at least a minute of lead (the server itself
 * accepts 15 seconds), and the open app looks for due snoozes once a minute. Each has a suite of its own, and the suites
 * of this file run side by side, so the file takes as long as the slower of the two.
 *
 * Date and time fields are filled by setting their value and sending the input event: what has to be typed into a date
 * field depends on the language of the browser.
 *
 * Not tested, and why:
 *  - The server bringing a snoozed message back with the app password. The fake IMAP's mailboxes are not the mock SOGo's,
 *    so a message snoozed through SOGo is not there for the server to move. The server path scenario stops at what can
 *    be seen: the reminder is kept for the server, and Unsnooze brings the message back at once.
 *  - A follow-up of one's own coming due (the shortest wait is a day). The actions of a due follow-up are tried on the
 *    seeded ones (MOCK_REMINDERS).
 *  - Unsnooze and Open message on seeded snoozes: the seeded snoozed messages are not in the mock mailbox.
 *  - The Snooze button of the Classic layout's message toolbar: the layout is a saved preference, and in the default
 *    (Modern) layout the same dialog opens from the message's More menu, the row's hover button, the right-click menu
 *    and the selection bar, which are all used here.
 */
import assert from 'node:assert/strict';
import { describe } from 'node:test';
import { DEMO_PASSWORD, DEMO_USER, waitForToast } from './lib/app.js';
import { PHONE, suite } from './lib/harness.js';
import { until } from './lib/wait.js';

/** The fake mail server accepts this as the demo user's app password (dev/stack.ts). */
const APP_PASSWORD = 'demo-app-password';
const SETTINGS = '#/settings/scheduled-send';
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** The dialogs refuse a time less than a minute ahead when the button is pressed; this leaves room for the clicks in between. */
const LEAD_MS = MINUTE_MS + 3_000;
const NUDGE_TEXT = 'Hello, I wanted to follow up on my message below. Could you let me know where things stand? Thank you.';
const FALLBACK_NOTE = 'Snoozed messages come back when you open Astral Mail, because background access is not set up.';
/** Order does not matter for what is compared with this. */
const sorted = (list) => [...list].sort();

// ---------- small tools ----------

/** Waits for an element matching `selector` whose text is exactly `text`. */
async function byText(page, selector, text) {
  const handle = await page.waitForFunction((css, wanted) => [...document.querySelectorAll(css)].find((node) => node.textContent.trim() === wanted) ?? false, {}, selector, text);
  return handle.asElement();
}

/** Clicks it; when the app redrew the element in between, looks for it again. */
async function clickText(page, selector, text) {
  await until(async () => {
    await (await byText(page, selector, text)).click();
    return true;
  }, { message: `"${text}" could not be clicked` });
}

const textOf = (page, selector) => page.$eval(selector, (node) => node.textContent.trim());

/** Waits for the open dialog with this title. */
const dialog = (page, title) => page.waitForFunction((wanted) => document.querySelector('#modalRoot .modal-panel h3')?.textContent === wanted, {}, title);
const dialogGone = (page) => page.waitForFunction(() => document.querySelector('#modalRoot .modal-panel') === null);
const dialogText = (page) => page.$eval('#modalRoot .modal-body', (node) => node.innerText);
const dialogError = (page, text) => page.waitForFunction((wanted) => {
  const box = document.querySelector('#modalRoot .modal-error');
  return box !== null && !box.hidden && box.textContent.includes(wanted);
}, {}, text);
const pressDialogButton = (page) => page.locator('#modalRoot .form-actions button.primary, #modalRoot .form-actions button.danger').click();

async function confirmDialog(page) {
  await pressDialogButton(page);
  await dialogGone(page);
}

/** Chooses an item of the popup menu that is open. */
async function chooseMenuItem(page, label) {
  await page.waitForSelector('#mailMenu');
  await clickText(page, '#mailMenu [role="menuitem"]', label);
}

/** Sets a date or time field the way the browser's own picker does: the value, then the input event. */
async function setField(page, selector, value) {
  await page.$eval(selector, (input, next) => {
    input.value = next;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

/** A moment as the date and time fields want it. The mock's SOGo time zone is UTC, and the dialogs say so. */
const fieldsOf = (at) => ({ date: new Date(at).toISOString().slice(0, 10), time: new Date(at).toISOString().slice(11, 16) });
/** The first whole minute that is at least `lead` ms away: the earliest time the dialogs accept. */
const earliestMinute = (lead = LEAD_MS) => Math.ceil((Date.now() + lead) / MINUTE_MS) * MINUTE_MS;
/** "08:00 AM", as the app writes a time of day with the mock's preferences. */
const clock = (at) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(at));
/** "Monday, November 16, 2026". */
const longDate = (at) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(at));
/** 08:00 tomorrow in UTC: what "Tomorrow morning" means in both dialogs. */
function tomorrowMorning() {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 8);
}

/** What this webmail's server keeps for the signed-in person (the mock cannot see its queue). */
const serverJobs = (page, endpoint) => page.evaluate(async (url) => (await (await fetch(url)).json()).jobs, endpoint);
const scheduledJobs = (page) => serverJobs(page, '/api/scheduled');
const reminderJobs = (page) => serverJobs(page, '/api/reminders');

const sidebarCount = (page, route) => page.$eval(`#mailFolders a[href="#/mail/${route}"]`, (link) => link.querySelector('.nav-count')?.textContent.trim() ?? '');
const waitSidebarCount = (page, route, count) => page.waitForFunction(
  (href, wanted) => (document.querySelector(`#mailFolders a[href="${href}"] .nav-count`)?.textContent.trim() ?? '') === wanted,
  {},
  `#/mail/${route}`,
  count,
);

// ---------- Settings, Scheduled send ----------

const cardState = (page) => page.$eval('#settingsPanel .schedule-state', (node) => ({ tone: [...node.classList].find((name) => name.startsWith('is-')).slice(3), title: node.querySelector('b').textContent, detail: node.querySelector('p').textContent }));
const waitCard = (page, tone) => page.waitForSelector(`#settingsPanel .schedule-state.is-${tone}`);

/** Fills in the "Set this up for me" (or Rotate) dialog and waits for the new app password. */
async function createAppPassword(page, title) {
  await page.locator('#settingsPanel [data-auto-setup]').click();
  await dialog(page, title);
  await page.type('#autoSetupPassword', DEMO_PASSWORD);
  await pressDialogButton(page);
  await waitForToast(page, 'App password created and checked. Scheduled send is ready.');
  await dialogGone(page);
  await waitCard(page, 'ok');
}

/**
 * Opens the card and waits until it shows what the server knows. The card is drawn at once as "Not set up" and filled in
 * when the server has answered, so the wait is for the state the server reports, and for the Set this up for me button
 * when the server offers it. Resolves to the app password status.
 */
async function openSettingsCard(page, open) {
  await open(SETTINGS);
  const known = await page.evaluate(async () => (await fetch('/api/scheduled')).json());
  await waitCard(page, known.credential.configured ? 'ok' : 'off');
  if (known.autoSetup) await page.waitForSelector('#settingsPanel [data-auto-setup]');
  return known.credential;
}

/** Makes sure an app password is stored (server path), through Settings like a person would. */
async function ensureAppPassword(page, open) {
  const credential = await openSettingsCard(page, open);
  if (!credential.configured) await createAppPassword(page, 'Set this up for me');
}

// ---------- the composer ----------

async function addRecipient(page, address) {
  const before = await page.$$eval('#toHost .recipient-chip', (chips) => chips.length);
  await page.type('#composeTo', `${address},`);
  await page.waitForFunction((count) => document.querySelectorAll('#toHost .recipient-chip').length === count, {}, before + 1);
}

/** Opens a new message and fills it in. */
async function writeMessage(page, { to, subject, body }) {
  await page.locator('a.sidebar-compose').click();
  await page.waitForSelector('#composeForm');
  for (const address of to) await addRecipient(page, address);
  await page.type('#composeSubject', subject);
  await page.locator('#composeEditor').click();
  await page.keyboard.down('Control');
  await page.keyboard.press('Home');
  await page.keyboard.up('Control');
  await page.keyboard.type(body);
}

/** Presses "Schedule send" and waits for the dialog with the times. */
async function openScheduleDialog(page) {
  await page.locator('#scheduleButton').click();
  await dialog(page, 'Schedule send');
  await page.waitForSelector('#scheduleDate');
}

/** Confirms the schedule dialog and waits until the composer has handed the message over. */
async function confirmSchedule(page) {
  await pressDialogButton(page);
  const toast = await waitForToast(page, /^Scheduled for /);
  await page.waitForFunction(() => window.location.hash.startsWith('#/mail'));
  return toast;
}

/** Writes a message and schedules it for "Tomorrow morning". */
async function scheduleForTomorrow(page, message) {
  await writeMessage(page, message);
  await openScheduleDialog(page);
  await page.locator('input[name="scheduleChoice"][value="tomorrow"]').click();
  await confirmSchedule(page);
}

// ---------- the Scheduled and Reminders screens ----------

async function openJobs(page, route) {
  await page.locator(`#mailFolders a[href="#/mail/${route}"]`).click();
  await page.waitForSelector(`.mail-workspace[aria-label="${route === '~scheduled' ? 'Scheduled' : 'Reminders'}"]`);
  await page.waitForFunction(() => document.querySelector('#mailList .mail-rows, #mailList .list-empty') !== null);
}

/** Every row on screen: who, what, the chip and its color, the time, and what a screen reader hears. */
const jobRows = (page) => page.$$eval('#mailList .job-row', (rows) => rows.map((row) => ({
  key: row.dataset.key,
  sender: row.querySelector('.mail-from').textContent,
  subject: row.querySelector('.mail-subject').textContent,
  chip: row.querySelector('.mail-tag').textContent,
  tone: [...row.querySelector('.mail-tag').classList].find((name) => name.startsWith('job-tone-')).slice('job-tone-'.length),
  time: row.querySelector('.mail-time').textContent,
  at: row.querySelector('.mail-time').dateTime,
  label: row.getAttribute('aria-label'),
  urgent: row.classList.contains('unread'),
})));

const rowWith = async (page, subject) => (await jobRows(page)).find((row) => row.subject === subject);
const waitRow = (page, subject) => page.waitForFunction((wanted) => [...document.querySelectorAll('#mailList .job-row .mail-subject')].some((node) => node.textContent === wanted), {}, subject);
const waitRowGone = (page, subject) => page.waitForFunction((wanted) => document.querySelector('#mailList .mail-rows, #mailList .list-empty') !== null && ![...document.querySelectorAll('#mailList .job-row .mail-subject')].some((node) => node.textContent === wanted), {}, subject);
const waitRowChip = (page, subject, chip) => page.waitForFunction(
  (wanted, label) => [...document.querySelectorAll('#mailList .job-row')].some((row) => row.querySelector('.mail-subject').textContent === wanted && row.querySelector('.mail-tag').textContent === label),
  {},
  subject,
  chip,
);
const rowSelector = (key) => `#mailList .job-row[data-key="${key}"]`;

/** The reading pane (or, on a phone, the page) of the open item. */
const detail = (page) => page.$eval('.job-detail', (root) => ({
  title: root.querySelector('h1, h2').textContent,
  chips: [...root.querySelectorAll('.message-tags .mail-tag')].map((node) => node.textContent),
  facts: Object.fromEntries([...root.querySelectorAll('.job-fact')].map((fact) => [
    fact.querySelector('dt').textContent,
    { text: fact.querySelector('dd > span:not(.job-hint)')?.textContent ?? '', hint: fact.querySelector('.job-hint')?.textContent ?? '', people: [...fact.querySelectorAll('.job-people li')].map((node) => node.textContent) },
  ])),
  notes: [...root.querySelectorAll('.job-note')].map((node) => node.textContent),
  footnote: root.querySelector('.job-footnote')?.textContent ?? '',
  actions: [...root.querySelectorAll('.job-actions > *')].map((node) => node.textContent),
}));

/** Opens the row of an item (by its key) in the reading pane. */
async function openJob(page, key) {
  await page.locator(`${rowSelector(key)} .mail-subject`).click();
  await page.waitForSelector(`${rowSelector(key)}.selected`);
  await page.waitForSelector('#mailPreview .job-detail');
  return detail(page);
}

async function openJobBySubject(page, subject) {
  await waitRow(page, subject);
  return openJob(page, (await rowWith(page, subject)).key);
}

const pressJobAction = (page, id) => page.locator(`#mailPreview .job-detail [data-job-action="${id}"]`).click();

/** Nothing of an element sticks out of the box that holds it. */
async function assertInside(page, selector, boxSelector) {
  const out = await page.evaluate((inner, outer) => {
    const box = document.querySelector(outer).getBoundingClientRect();
    return [...document.querySelectorAll(inner)].filter((node) => {
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && (rect.left < box.left - 1 || rect.right > box.right + 1);
    }).length;
  }, selector, boxSelector);
  assert.equal(out, 0, `${selector} stays inside ${boxSelector}`);
}

// ---------- the mail list and the snooze dialog ----------

/**
 * The selector of a message's row in the mail list, found by its subject once the list shows it. The row is brought to
 * the middle of the list, so that anything shown over an edge of the window (a toast, a notice) cannot cover it.
 */
async function mailRow(page, subject) {
  const handle = await page.waitForFunction((wanted) => [...document.querySelectorAll('#mailList .mail-row[data-uid]')].find((row) => row.querySelector('.mail-subject')?.textContent === wanted)?.dataset.uid ?? false, {}, subject);
  const selector = `#mailList .mail-row[data-uid="${await handle.jsonValue()}"]`;
  await page.$eval(selector, (row) => row.scrollIntoView({ block: 'center' }));
  return selector;
}

/** Waits until the mail list shows the message as unread. */
const unreadRow = (page, subject) => page.waitForFunction((wanted) => [...document.querySelectorAll('#mailList .mail-row.unread[data-uid]')].some((row) => row.querySelector('.mail-subject')?.textContent === wanted), {}, subject);

const mailRowGone = (page, subject) => page.waitForFunction((wanted) => ![...document.querySelectorAll('#mailList .mail-row[data-uid] .mail-subject')].some((node) => node.textContent === wanted), {}, subject);

/** Where the mock holds a message, by its subject. */
async function mockMessage(mock, subject) {
  const found = (await mock.messages()).filter((message) => message.subject === subject);
  assert.equal(found.length, 1, `one message called "${subject}"`);
  return found[0];
}

const waitInFolder = (mock, subject, folder, options) => mock.waitFor('mail', (state) => state.messages.find((message) => message.subject === subject && message.folder === folder), options);

/** Presses Snooze in the open snooze dialog and waits for the toast. */
async function confirmSnooze(page) {
  await pressDialogButton(page);
  const toast = await waitForToast(page, /^Snoozed until /);
  await dialogGone(page);
  return toast;
}

// ---------- scenarios ----------

// The suites start together (three stacks at most): the two that wait for a timer, and the quick ones one after another.
describe('Scheduled send and reminders', { concurrency: 3 }, () => {
  suite('A scheduled message goes out (server path)', {}, (scenario) => {
    scenario('a message scheduled for the earliest time is sent over SMTP at that time, filed in Sent over IMAP and leaves the Scheduled list', { timeout: 240_000 }, async ({ page, mock, open, checkLayout }) => {
      const subject = 'Goes out on its own';
      await ensureAppPassword(page, open);
      await writeMessage(page, { to: ['dana@example.test', 'Marcus Chen <marcus@example.test>'], subject, body: 'Sent by the server at the chosen minute.' });
      await openScheduleDialog(page);
      const sendAt = earliestMinute();
      const { date, time } = fieldsOf(sendAt);
      await setField(page, '#scheduleDate', date);
      await setField(page, '#scheduleTime', time);
      assert.equal(await textOf(page, '#scheduleSummary'), `Will be sent ${longDate(sendAt)} at ${clock(sendAt)} UTC.`);
      assert.match(await confirmSchedule(page), new RegExp(`${clock(sendAt)} UTC$`));

      const queued = (await scheduledJobs(page)).find((job) => job.summary.subject === subject);
      assert.equal(queued.status, 'pending');
      assert.equal(queued.sendAt, new Date(sendAt).toISOString());
      assert.deepEqual((await mock.state('mailServer')).smtp.deliveries, [], 'nothing is sent when it is scheduled');

      await openJobs(page, '~scheduled');
      await waitRowChip(page, subject, 'Scheduled');
      await checkLayout();

      // The product timer under test: the server's send loop. Nothing here sleeps; the mock is asked until the mail is there.
      const delivery = await mock.waitFor('mailServer', (state) => state.smtp.deliveries.find((entry) => entry.subject === subject), { timeout: 200_000, interval: 250, message: 'the scheduled message was not delivered' });
      assert.ok(Date.now() >= sendAt, 'it did not go out before its time');
      assert.equal(delivery.user, DEMO_USER);
      assert.equal(delivery.from, DEMO_USER);
      assert.deepEqual(sorted(delivery.recipients), ['dana@example.test', 'marcus@example.test']);
      assert.match(delivery.source, /^To: dana@example\.test, (?:"Marcus Chen"|Marcus Chen) <marcus@example\.test>\r?$/m);
      assert.match(delivery.source, /Sent by the server at the chosen minute\./);

      const copy = await mock.waitFor('mailServer', (state) => state.imap.appends.find((entry) => entry.subject === subject), { timeout: 30_000, message: 'no copy was filed over IMAP' });
      assert.equal(copy.folder, 'Sent');
      assert.equal(copy.user, DEMO_USER);
      assert.ok(copy.flags.includes('\\Seen'), 'the copy is filed as read');
      assert.equal((await mock.state('mailServer')).smtp.deliveries.filter((entry) => entry.subject === subject).length, 1, 'sent once');

      // The list asks again every 15 seconds; the Refresh button asks now.
      await page.locator('#listToolbar [data-tool="refresh"]').click();
      // Sent and filed in Sent with nothing to report: it leaves this list, the copy is in the Sent folder.
      await page.waitForFunction((text) => ![...document.querySelectorAll('#mailList .job-row')].some((entry) => entry.textContent?.includes(text)), {}, subject);
      assert.equal((await page.$$('#mailList .job-row')).length, 0, 'nothing else is listed');
      await waitSidebarCount(page, '~scheduled', '');
      await checkLayout();
      // The draft is still in Drafts: the server has no SOGo session when it sends, so it cannot delete it.
      assert.equal((await mockMessage(mock, subject)).folder, 'Drafts');
    });
  });

  suite('A snooze comes due while the app is open (browser path)', {}, (scenario) => {
    scenario('browser path: a snooze set for the earliest time returns to the inbox on its own, unread, with a toast', { timeout: 300_000 }, async ({ page, mock, checkLayout }) => {
      const subject = 'Weekly report 18';
      assert.ok((await mockMessage(mock, subject)).flags.includes('seen'), 'the message starts as read');
      const row = await mailRow(page, subject);
      await page.locator(row).hover();
      await page.locator(`${row} [data-row-act="snooze"]`).click();
      await dialog(page, 'Snooze');
      assert.ok((await dialogText(page)).includes(FALLBACK_NOTE));
      const dueAt = earliestMinute();
      const { date, time } = fieldsOf(dueAt);
      await setField(page, '#snoozeDate', date);
      await setField(page, '#snoozeTime', time);
      assert.equal(await textOf(page, '#snoozeSummary'), `${longDate(dueAt)} at ${clock(dueAt)} UTC`);
      assert.match(await confirmSnooze(page), new RegExp(`${clock(dueAt)} UTC$`));
      await mailRowGone(page, subject);
      await waitInFolder(mock, subject, 'Snoozed');
      const [job] = await reminderJobs(page);
      assert.equal(job.dueAt, new Date(dueAt).toISOString());
      assert.equal(job.status, 'waiting');

      // The product timer under test: the open app looks for due snoozes once a minute. Nothing reloads and nothing is clicked.
      const [toast, back] = await Promise.all([
        waitForToast(page, `Back in your inbox: ${subject}`, 250_000),
        waitInFolder(mock, subject, 'INBOX', { timeout: 250_000, interval: 250, message: 'the snoozed message did not come back' }),
      ]);
      assert.ok(Date.now() >= dueAt, 'it did not come back before its time');
      assert.equal(toast, `Back in your inbox: ${subject}`);
      assert.ok(!back.flags.includes('seen'), 'it comes back unread');
      assert.equal((await mockMessage(mock, subject)).folder, 'INBOX');
      await unreadRow(page, subject);
      assert.deepEqual(await reminderJobs(page), [], 'the reminder is done');
      await checkLayout();
    });
  });

  describe('Quick suites', { concurrency: false }, () => {
    suite('With a mailcow API key: the app password made for me, and the server path', {}, (scenario) => {
      scenario('Set this up for me asks for the mailbox password, creates an app password for SMTP and IMAP only in mailcow, and the card says ready', async ({ page, guard, mock, open, checkLayout }) => {
        await openSettingsCard(page, open);
        assert.deepEqual(await cardState(page), { tone: 'off', title: 'Not set up', detail: 'Choose Set this up for me below, or add an app password by hand to turn on scheduled send. Until then the Schedule send button explains what is missing.' });
        assert.deepEqual((await mock.state('mailServer')).appPasswords, []);
        await checkLayout();

        await page.locator('#settingsPanel [data-auto-setup]').click();
        await dialog(page, 'Set this up for me');
        const explained = await dialogText(page);
        assert.ok(explained.includes('This creates a limited password named astral-mail scheduled send followed by a short code in your mailcow account.'));
        assert.ok(explained.includes('It can send and read mail over SMTP and IMAP only, it cannot open the mailcow admin or webmail, and you can remove it at any time.'));
        await checkLayout();

        // A wrong mailbox password creates nothing and keeps the dialog open.
        guard.allow(/POST \/api\/scheduled\/app-password -> 401/);
        await page.type('#autoSetupPassword', 'not-my-password');
        await pressDialogButton(page);
        await dialogError(page, 'That is not your mailbox password.');
        assert.deepEqual((await mock.state('mailServer')).appPasswords, []);

        await page.$eval('#autoSetupPassword', (input) => {
          input.value = '';
        });
        await page.type('#autoSetupPassword', DEMO_PASSWORD);
        await pressDialogButton(page);
        await waitForToast(page, 'App password created and checked. Scheduled send is ready.');
        await dialogGone(page);
        await waitCard(page, 'ok');
        const card = await cardState(page);
        assert.equal(card.title, 'Ready');
        assert.match(card.detail, /^Added .+\. Scheduled messages are sent by this server with this app password, even when you are signed out\. It was created for you in mailcow and this server manages it\.$/);
        assert.equal(await textOf(page, '#settingsPanel .schedule-imap'), 'After a scheduled message goes out, a copy is filed in your Sent folder.');
        assert.equal(await textOf(page, '#settingsPanel [data-auto-setup]'), 'Rotate');
        assert.equal(await textOf(page, '#settingsPanel [data-remove]'), 'Remove');
        await checkLayout();

        const { appPasswords, smtp, imap } = await mock.state('mailServer');
        assert.equal(appPasswords.length, 1);
        assert.match(appPasswords[0].name, /^astral-mail scheduled send [0-9a-z]+$/);
        assert.equal(appPasswords[0].mailbox, DEMO_USER);
        assert.equal(appPasswords[0].active, true);
        assert.deepEqual(sorted(appPasswords[0].protocols), ['imap_access', 'smtp_access']);
        // The server tried the new password on both before it kept it.
        assert.deepEqual(smtp.authAttempts, [`${DEMO_USER}:accepted`]);
        assert.deepEqual(imap.authAttempts, [`${DEMO_USER}:accepted`]);
      });

      scenario('Rotate makes a new app password and deletes the old one in mailcow', async ({ page, mock, open }) => {
        await ensureAppPassword(page, open);
        const [before] = (await mock.state('mailServer')).appPasswords;
        await createAppPassword(page, 'Rotate the app password');
        const after = (await mock.state('mailServer')).appPasswords;
        assert.equal(after.length, 1, 'only the new one is left in mailcow');
        assert.notEqual(after[0].id, before.id);
        assert.notEqual(after[0].name, before.name);
        assert.deepEqual(sorted(after[0].protocols), ['imap_access', 'smtp_access']);
        assert.equal((await cardState(page)).title, 'Ready');
      });

      scenario('Schedule send with a preset: the message waits in Scheduled with its recipients, subject, send time and chip, and opens in the reading pane', async ({ page, mock, open, checkLayout }) => {
        const subject = 'Numbers for the board';
        await ensureAppPassword(page, open);
        const waitingBefore = (await scheduledJobs(page)).filter((job) => job.status === 'pending').length;
        await writeMessage(page, { to: ['dana@example.test', 'Marcus Chen <marcus@example.test>'], subject, body: 'The numbers are attached to my next message.' });
        await openScheduleDialog(page);
        const sendAt = tomorrowMorning();
        assert.ok((await dialogText(page)).includes('Pick a time to send this message. Times are in your time zone, UTC.'));
        assert.equal(await page.$eval('input[name="scheduleChoice"]:checked', (input) => input.value), 'tomorrow', 'Tomorrow morning is the suggestion');
        assert.equal(await textOf(page, '#scheduleSummary'), `Will be sent ${longDate(sendAt)} at ${clock(sendAt)} UTC.`);
        assert.ok(!(await dialogText(page)).includes('It will not appear in your Sent folder'), 'with IMAP allowed the copy is filed in Sent');
        await checkLayout();
        assert.match(await confirmSchedule(page), new RegExp(`^Scheduled for .+ ${clock(sendAt)} UTC$`));

        await waitSidebarCount(page, '~scheduled', String(waitingBefore + 1));
        await openJobs(page, '~scheduled');
        await waitRow(page, subject);
        const row = await rowWith(page, subject);
        assert.equal(row.sender, 'To: dana@example.test, Marcus Chen');
        assert.equal(row.chip, 'Scheduled');
        assert.equal(row.tone, 'blue');
        assert.equal(row.at, new Date(sendAt).toISOString());
        assert.equal(row.time, `Tomorrow ${clock(sendAt)}`);
        assert.match(row.label, /^To: dana@example\.test, Marcus Chen: Numbers for the board\. Scheduled, in \d+ (?:hours?|minutes?)$/);
        assert.equal(await textOf(page, '#jobsBadge'), `${waitingBefore + 1} waiting`);
        await checkLayout();

        const pane = await openJob(page, row.key);
        assert.equal(pane.title, subject);
        assert.deepEqual(pane.chips, ['Scheduled']);
        assert.deepEqual(pane.facts['To (2)'].people, ['dana@example.test', 'Marcus Chen']);
        assert.equal(pane.facts['Send time'].text, `${longDate(sendAt)} at ${clock(sendAt)} UTC`);
        assert.match(pane.facts['Send time'].hint, /^in \d+ (?:hours?|minutes?)$/);
        assert.equal(pane.facts['Status'].text, 'Waiting for its time. This server sends it, even when you are signed out or your browser is closed.');
        assert.equal(pane.footnote, 'The text of this message is kept encrypted on the server, so it cannot be shown here.');
        assert.deepEqual(pane.actions, ['Open draft', 'Cancel scheduled send']);
        await checkLayout();

        const [job] = (await scheduledJobs(page)).filter((entry) => entry.summary.subject === subject);
        assert.equal(job.status, 'pending');
        assert.equal(job.sendAt, new Date(sendAt).toISOString());
        assert.equal((await mockMessage(mock, subject)).folder, 'Drafts', 'the draft stays in Drafts');
        assert.deepEqual((await mock.state('mailServer')).smtp.deliveries.filter((entry) => entry.subject === subject), []);
      });

      scenario('Schedule send with a date and time of my own: a time less than a minute away is refused, a later one is kept exactly', async ({ page, guard, open, checkLayout }) => {
        const subject = 'Agenda for the offsite';
        await ensureAppPassword(page, open);
        await writeMessage(page, { to: ['priya@example.test'], subject, body: 'Three topics so far.' });
        await openScheduleDialog(page);

        const tooSoon = fieldsOf(Date.now());
        await setField(page, '#scheduleDate', tooSoon.date);
        await setField(page, '#scheduleTime', tooSoon.time);
        assert.equal(await page.$eval('input[name="scheduleChoice"]:checked', (input) => input.value), 'custom', 'typing a time chooses "Pick a date and time"');
        assert.equal(await textOf(page, '#scheduleSummary'), 'Choose a time at least a minute from now.');
        assert.ok(await page.$eval('#scheduleSummary', (node) => node.classList.contains('error')));
        await pressDialogButton(page);
        await dialogError(page, 'Choose a time at least a minute from now.');
        assert.equal(guard.requests().filter((request) => request === 'POST /api/scheduled').length, 0, 'nothing was sent to the server');
        await checkLayout();

        // Three days ahead at 14:45, whatever today is.
        const day = new Date(Date.now() + 3 * DAY_MS);
        const sendAt = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 14, 45);
        await setField(page, '#scheduleDate', fieldsOf(sendAt).date);
        await setField(page, '#scheduleTime', fieldsOf(sendAt).time);
        assert.equal(await textOf(page, '#scheduleSummary'), `Will be sent ${longDate(sendAt)} at 02:45 PM UTC.`);
        assert.match(await confirmSchedule(page), /02:45 PM UTC$/);

        await openJobs(page, '~scheduled');
        await waitRow(page, subject);
        const row = await rowWith(page, subject);
        assert.equal(row.at, new Date(sendAt).toISOString());
        assert.match(row.time, /^[A-Z][a-z]{2} 02:45 PM$/);
        assert.equal(row.chip, 'Scheduled');
        const pane = await openJob(page, row.key);
        assert.deepEqual(pane.facts['To'].people, ['priya@example.test']);
        assert.equal(pane.facts['Send time'].text, `${longDate(sendAt)} at 02:45 PM UTC`);
        assert.equal(pane.facts['Send time'].hint, 'in 3 days');
        assert.equal((await scheduledJobs(page)).find((job) => job.summary.subject === subject).sendAt, new Date(sendAt).toISOString());
      });

      scenario('Cancel scheduled send, from the reading pane and from the toolbar, takes the message off the list and nothing is delivered', async ({ page, mock, open, checkLayout }) => {
        const first = 'Cancelled from the reading pane';
        const second = 'Cancelled from the toolbar';
        await ensureAppPassword(page, open);
        await scheduleForTomorrow(page, { to: ['dana@example.test'], subject: first, body: 'Not after all.' });
        await scheduleForTomorrow(page, { to: ['luca@example.test'], subject: second, body: 'Not this one either.' });
        const waiting = Number(await sidebarCount(page, '~scheduled'));
        await openJobs(page, '~scheduled');

        await openJobBySubject(page, first);
        await pressJobAction(page, 'remove');
        await waitForToast(page, 'Scheduled send cancelled. The draft is still in Drafts.');
        await waitRowGone(page, first);
        await waitSidebarCount(page, '~scheduled', String(waiting - 1));

        // The checkbox of the row, then the toolbar button, which is named after what it will do.
        const row = await rowWith(page, second);
        await page.locator(`${rowSelector(row.key)} [data-select]`).click();
        await byText(page, '#listToolbar .md-count-text', '1 selected');
        assert.equal(await page.$eval('#listToolbar [data-bulk="remove"]', (button) => button.title), 'Cancel scheduled send');
        await page.locator('#listToolbar [data-bulk="remove"]').click();
        await waitRowGone(page, second);
        await waitSidebarCount(page, '~scheduled', waiting - 2 === 0 ? '' : String(waiting - 2));
        await checkLayout();

        const left = (await scheduledJobs(page)).map((job) => job.summary.subject);
        assert.ok(!left.includes(first) && !left.includes(second), 'the server forgot both');
        assert.deepEqual((await mock.state('mailServer')).smtp.deliveries.filter((entry) => entry.subject === first || entry.subject === second), [], 'nothing was delivered');
        assert.equal((await mockMessage(mock, first)).folder, 'Drafts');
        assert.equal((await mockMessage(mock, second)).folder, 'Drafts');
      });

      scenario('Open draft asks first, cancels the scheduled send and reopens the draft in the composer', async ({ page, mock, open, checkLayout }) => {
        const subject = 'Second thoughts';
        await ensureAppPassword(page, open);
        await scheduleForTomorrow(page, { to: ['hana@example.test'], subject, body: 'I may want to change this.' });
        await openJobs(page, '~scheduled');
        await openJobBySubject(page, subject);

        // Cancel in the question keeps the message scheduled.
        await pressJobAction(page, 'open-draft');
        await dialog(page, 'Open this draft?');
        assert.equal(await dialogText(page), 'Opening the draft cancels the scheduled send. You can schedule it again when you are done.');
        await clickText(page, '#modalRoot .form-actions button', 'Cancel');
        await dialogGone(page);
        assert.equal((await rowWith(page, subject)).chip, 'Scheduled');

        await pressJobAction(page, 'open-draft');
        await dialog(page, 'Open this draft?');
        await clickText(page, '#modalRoot .form-actions button', 'Cancel send and open');
        await page.waitForSelector('#composeForm');
        assert.match(await page.evaluate(() => window.location.hash), /^#\/compose\?draft=1&account=0&folder=Drafts&uid=\d+$/);
        await page.waitForFunction((wanted) => document.querySelector('#composeSubject')?.value === wanted, {}, subject);
        assert.deepEqual(await page.$$eval('#toHost .recipient-chip', (chips) => chips.map((chip) => chip.title)), ['hana@example.test']);
        assert.ok((await page.$eval('#composeEditor', (editor) => editor.innerText)).includes('I may want to change this.'));
        await checkLayout();

        assert.equal((await scheduledJobs(page)).some((job) => job.summary.subject === subject), false, 'the scheduled send is cancelled');
        assert.deepEqual((await mock.state('mailServer')).smtp.deliveries.filter((entry) => entry.subject === subject), []);
        // The draft can be scheduled again from here.
        assert.equal(await page.$eval('#scheduleButton', (button) => button.disabled), false);
      });

      scenario('server path: a snooze is kept for the server to bring back, Reminders lists it without the fallback notice, and Unsnooze returns it at once, unread', async ({ page, mock, open, checkLayout }) => {
        const subject = 'Weekly report 12';
        await ensureAppPassword(page, open);
        const original = await mockMessage(mock, subject);
        assert.ok(original.flags.includes('seen'));
        // In the Modern layout the message's own Snooze sits in its More menu.
        await open(`#/mail/INBOX/${original.uid}`);
        await byText(page, '.message-layout .md-subject', subject);
        await page.locator('.message-layout [data-act="more"]').click();
        await chooseMenuItem(page, 'Snooze...');
        await dialog(page, 'Snooze');
        const said = await dialogText(page);
        assert.ok(said.includes('This webmail server does it at that time, even when you are signed out.'));
        assert.ok(!said.includes(FALLBACK_NOTE));
        await confirmSnooze(page);
        await waitInFolder(mock, subject, 'Snoozed');

        const [job] = (await reminderJobs(page)).filter((entry) => entry.subject === subject);
        assert.equal(job.kind, 'snooze');
        assert.equal(job.folder, 'INBOX');
        assert.equal(job.dueAt, new Date(tomorrowMorning()).toISOString());
        assert.deepEqual(await page.evaluate(async () => (await (await fetch('/api/reminders')).json()).background), { ready: true, reason: 'ready' });

        await openJobs(page, '~reminders');
        await waitRow(page, subject);
        assert.equal(await page.$('#mailList .job-notices .notice'), null, 'no "comes back when you open Astral Mail" notice');
        const row = await rowWith(page, subject);
        assert.equal(row.chip, 'Snoozed');
        await checkLayout();

        // Unsnooze uses the live SOGo session in both worlds.
        await openJob(page, row.key);
        await pressJobAction(page, 'unsnooze');
        await waitForToast(page, 'Back in your inbox');
        await waitRowGone(page, subject);
        const back = await mockMessage(mock, subject);
        assert.equal(back.folder, 'INBOX');
        assert.ok(!back.flags.includes('seen'), 'it returns unread');
        assert.equal((await reminderJobs(page)).some((entry) => entry.subject === subject), false);
      });

      scenario('Remove deletes the app password in mailcow, cancels what was waiting with it, and the card says not set up', async ({ page, mock, open, checkLayout }) => {
        const subject = 'Cancelled with the app password';
        await ensureAppPassword(page, open);
        await scheduleForTomorrow(page, { to: ['dana@example.test'], subject, body: 'This one never goes out.' });
        // Earlier scenarios of this suite may have left messages waiting: they are cancelled with it.
        const waiting = (await scheduledJobs(page)).filter((job) => job.status === 'pending').length;
        await openSettingsCard(page, open);
        await byText(page, '#settingsPanel .section-note', `${waiting === 1 ? '1 message is' : `${waiting} messages are`} waiting to be sent with this app password. Removing it cancels ${waiting === 1 ? 'it' : 'them'}.`);

        await page.locator('#settingsPanel [data-remove]').click();
        await dialog(page, 'Remove the app password');
        assert.equal(await dialogText(page), `This deletes the app password in your mailcow account and removes it from this server, and scheduled send stops working until you set it up again. ${waiting === 1 ? '1 waiting message is' : `${waiting} waiting messages are`} cancelled; the drafts stay in Drafts.`);
        await confirmDialog(page);
        await waitForToast(page, 'App password removed and deleted in mailcow.');
        await waitCard(page, 'off');
        assert.equal((await cardState(page)).title, 'Not set up');
        assert.equal(await page.$('#settingsPanel [data-remove]'), null);
        await checkLayout();

        const { appPasswords, smtp } = await mock.state('mailServer');
        assert.deepEqual(appPasswords, [], 'mailcow holds no app password any more');
        assert.deepEqual(smtp.deliveries, []);
        const [cancelled] = (await scheduledJobs(page)).filter((job) => job.summary.subject === subject);
        assert.equal(cancelled.status, 'failed', 'the waiting message was cancelled');
        assert.equal((await mockMessage(mock, subject)).folder, 'Drafts');
        // Scheduled keeps it, marked as not sent, with the reason.
        await openJobs(page, '~scheduled');
        const pane = await openJobBySubject(page, subject);
        assert.equal((await rowWith(page, subject)).chip, 'Not sent');
        assert.deepEqual(pane.chips, ['Not sent']);
        assert.deepEqual(pane.notes, ['The app password was removed, so the message was not sent.']);
        assert.deepEqual(pane.actions, ['Open draft', 'Dismiss']);
        assert.equal(await sidebarCount(page, '~scheduled'), '', 'nothing is waiting any more');
        await checkLayout();
      });
    });

    suite('Seeded Scheduled and Reminders lists', { env: { MOCK_SCHEDULED: '12', MOCK_REMINDERS: '20' } }, (scenario) => {
      // dev/seed-jobs.ts with 12 scheduled messages: six waiting, three sent, three not sent and one that cannot be read (13 rows).
      // With 20 reminders: six snoozed, six waiting for a reply, two without a reply, two with a possible reply and four that need attention.

      scenario('Scheduled lists what was not sent first, then what is waiting, then what was sent, each with its chip; the unreadable one says so', async ({ page, checkLayout }) => {
        await waitForToast(page, '4 scheduled messages were not sent. Open Scheduled to see why.');
        assert.equal(await sidebarCount(page, '~scheduled'), '6');
        await openJobs(page, '~scheduled');
        await page.waitForSelector('#mailList .job-row');
        const rows = await jobRows(page);
        assert.deepEqual(rows.map((row) => `${row.chip}/${row.tone}`), [
          'Needs attention/red',
          ...Array.from({ length: 3 }, () => 'Not sent/red'),
          ...Array.from({ length: 6 }, () => 'Scheduled/blue'),
          ...Array.from({ length: 2 }, () => 'Sent/green'),
        ]);
        assert.deepEqual(rows.map((row) => row.urgent), [true, true, true, true, ...Array.from({ length: 8 }, () => false)], 'what was not sent stands out');
        const waiting = rows.filter((row) => row.chip === 'Scheduled').map((row) => Date.parse(row.at));
        assert.deepEqual(waiting, [...waiting].sort((a, b) => a - b), 'the next one to go out is first');
        assert.ok(rows.filter((row) => row.chip === 'Scheduled').every((row) => / Scheduled, in \d+ (?:minutes?|hours?)$/.test(row.label)));
        assert.equal(await textOf(page, '#listToolbar .md-count-text'), '12 scheduled messages');
        assert.equal(await textOf(page, '#jobsBadge'), '6 waiting');
        // Seeding empties the store, so there is no app password: the list says what the waiting messages need.
        assert.equal(await textOf(page, '#mailList .job-notices .notice span'), 'Scheduled send needs an app password from your mail server. You add it once in Settings, under Scheduled send.');
        assert.equal(rows.find((row) => row.subject === '(no subject)').chip, 'Scheduled', 'a message without a subject is listed as such');
        await checkLayout();

        const unreadable = rows[0];
        assert.equal(unreadable.sender, 'Message that cannot be read');
        assert.equal(unreadable.subject, 'The stored message cannot be read');
        const sealed = await openJob(page, unreadable.key);
        assert.equal(sealed.title, 'Message that cannot be read');
        assert.equal(sealed.facts['Status'].text, 'Cannot be sent. The stored message cannot be read, for example after a change of the encryption key on the server. Remove it and schedule the message again from its draft.');
        assert.equal(sealed.facts['To'], undefined, 'nobody is named: the recipients are sealed too');
        assert.deepEqual(sealed.actions, ['Remove']);

        const refused = await openJobBySubject(page, 'Invitation: design review');
        assert.deepEqual(refused.chips, ['Not sent']);
        assert.deepEqual(refused.facts['To (2)'].people, ['Tomas Berg', 'hana.okafor@example.test']);
        assert.equal(refused.facts['Status'].text, 'Not sent.');
        assert.deepEqual(refused.notes, ['The mail server did not accept the message: 550 5.1.1 Recipient address rejected: User unknown.']);
        assert.deepEqual(refused.actions, ['Open draft', 'Dismiss']);

        const sent = await openJobBySubject(page, 'Lunch on Thursday?');
        assert.deepEqual(sent.chips, ['Sent']);
        assert.deepEqual(sent.notes, ['The server refused one recipient: nora.lindqvist@example.test.', 'A copy is in Sent.']);
        assert.deepEqual(sent.actions, ['Dismiss']);
        assert.deepEqual((await openJobBySubject(page, 'Invoice 2041')).notes, ['The copy could not be filed in Sent.']);
        await checkLayout();

        // The filter menu narrows the list and the counter says so.
        await page.locator('#listToolbar [data-tool="filter"]').click();
        await page.waitForSelector('#mailMenu');
        await clickText(page, '#mailMenu [role="menuitemcheckbox"], #mailMenu [role="menuitem"]', 'Not sent');
        await byText(page, '#listToolbar .md-count-text', '4 of 12');
        assert.deepEqual((await jobRows(page)).map((row) => row.chip), ['Needs attention', 'Not sent', 'Not sent', 'Not sent']);
        await page.locator('#filterRow .link-button[data-filter-clear]').click();
        await byText(page, '#listToolbar .md-count-text', '12 scheduled messages');
      });

      scenario('the row with forty recipients and the row with a very long subject fit the list and the reading pane', async ({ page, checkLayout }) => {
        await openJobs(page, '~scheduled');
        await page.waitForSelector('#mailList .job-row');
        const rows = await jobRows(page);
        const crowd = rows.find((row) => row.subject === 'Contract draft v3');
        assert.equal(crowd.sender, 'To: Priya Nair, Tomas Berg, Hana Okafor and 37 more');
        const long = rows.find((row) => row.subject.startsWith('A very long subject'));
        assert.ok(long.subject.length > 140);
        await assertInside(page, '#mailList .job-row, #mailList .job-row *', '#mailList');
        await checkLayout();

        const everyone = await openJob(page, crowd.key);
        assert.equal(everyone.facts['To (40)'].people.length, 40);
        await assertInside(page, '#mailPreview .job-detail *', '#mailPreview');
        await checkLayout();

        const wordy = await openJob(page, long.key);
        assert.equal(wordy.title, long.subject);
        await assertInside(page, '#mailPreview .job-detail *', '#mailPreview');
        await checkLayout();
      });

      scenario('on a phone the same two messages fit the list and their own page', { viewport: PHONE, route: '#/mail/~scheduled' }, async ({ page, open, checkLayout }) => {
        await page.waitForSelector('#mailList .job-row');
        assert.equal((await jobRows(page)).length, 12);
        await assertInside(page, '#mailList .job-row, #mailList .job-row *', '#mailList');
        await checkLayout();
        for (const subject of ['Contract draft v3', 'A very long subject that goes on and on']) {
          const row = (await jobRows(page)).find((entry) => entry.subject.startsWith(subject));
          await page.locator(`${rowSelector(row.key)} .mail-subject`).click();
          await page.waitForSelector('#view .message-layout .job-detail');
          assert.equal(await page.evaluate(() => window.location.hash), `#/mail/~scheduled/${row.key}`);
          assert.equal((await detail(page)).title, row.subject);
          await assertInside(page, '#view .job-detail *', '#view');
          await checkLayout();
          await open('#/mail/~scheduled');
          await page.waitForSelector('#mailList .job-row');
        }
      });

      scenario('Reminders shows every kind: snoozed, waiting for a reply, no reply, a possible reply and needs attention', async ({ page, checkLayout }) => {
        await waitForToast(page, '4 reminders are ready. Open Reminders to see them.');
        assert.equal(await sidebarCount(page, '~reminders'), '8');
        await openJobs(page, '~reminders');
        await page.waitForSelector('#mailList .job-row');
        const rows = await jobRows(page);
        const count = (chip, tone) => rows.filter((row) => row.chip === chip && row.tone === tone).length;
        assert.equal(rows.length, 20);
        assert.equal(count('Snoozed', 'purple'), 6);
        assert.equal(count('Waiting for a reply', 'blue'), 6);
        assert.equal(count('No reply', 'amber'), 2);
        assert.equal(count('Possible reply', 'amber'), 2);
        assert.equal(count('Needs attention', 'red'), 4);
        // What needs the person comes first, then the snoozed messages, then the follow-ups still waiting.
        assert.deepEqual(rows.map((row) => row.urgent), [...Array.from({ length: 8 }, () => true), ...Array.from({ length: 12 }, () => false)]);
        assert.deepEqual(rows.slice(8).map((row) => row.chip), [...Array.from({ length: 6 }, () => 'Snoozed'), ...Array.from({ length: 6 }, () => 'Waiting for a reply')]);
        assert.equal(await textOf(page, '#listToolbar .md-count-text'), '20 reminders');
        assert.equal(await textOf(page, '#jobsBadge'), '8 need attention');
        assert.equal(await textOf(page, '#mailList .job-notices .notice span'), FALLBACK_NOTE);
        await assertInside(page, '#mailList .job-row, #mailList .job-row *', '#mailList');
        await checkLayout();

        const paneOf = (chip, kind) => openJob(page, rows.find((row) => row.chip === chip && row.sender.startsWith('To: ') === (kind === 'followup')).key);
        const snoozed = await paneOf('Snoozed', 'snooze');
        assert.deepEqual(snoozed.chips, ['Snoozed']);
        assert.equal(snoozed.facts['Returns to'].text.replace(', starred', ''), 'Inbox');
        assert.match(snoozed.facts['State'].text, /^Waiting in the Snoozed folder\. It returns to Inbox(?:, starred,)? as unread at the time shown\.$/);
        assert.deepEqual(snoozed.actions, ['Unsnooze', 'Change time', 'Open message']);

        const waiting = await paneOf('Waiting for a reply', 'followup');
        assert.equal(waiting.facts['State'].text, 'Checked at the time shown. If nobody has replied by then, it moves to Needs attention.');
        assert.deepEqual(waiting.actions, ['Open sent message', 'Cancel reminder']);

        const unanswered = await paneOf('No reply', 'followup');
        assert.match(unanswered.facts['State'].text, /^No reply from \S+@example\.test to ".+" after \d days?$/);
        assert.deepEqual(unanswered.actions, ['Send a nudge', 'Remind me again', 'Mark as replied', 'Open sent message', 'Dismiss']);

        const possible = await paneOf('Possible reply', 'followup');
        assert.match(possible.facts['State'].text, /^A reply that looks like it came from \S+@example\.test arrived \(to ".+"\)$/);
        assert.deepEqual(possible.notes, ['It could not be confirmed as an answer to your message, because the sender of an email can be faked. Mark it as replied if it is the reply you wanted.']);
        assert.deepEqual(possible.actions, ['Send a nudge', 'Remind me again', 'Mark as replied', 'Open sent message', 'Dismiss']);

        const stuckSnooze = await paneOf('Needs attention', 'snooze');
        assert.equal(stuckSnooze.facts['State'].text, 'It could not be brought back just now.');
        assert.deepEqual(stuckSnooze.notes, ['The Snoozed folder no longer exists, so this message could not be brought back. Create the folder again and choose Try again.']);
        assert.deepEqual(stuckSnooze.actions, ['Try again', 'Open Snoozed', 'Remove']);

        const stuckFollowUp = await paneOf('Needs attention', 'followup');
        assert.equal(stuckFollowUp.facts['State'].text, 'The reply check could not be done.');
        assert.deepEqual(stuckFollowUp.actions, ['Try again', 'Open sent message', 'Remove']);
        await assertInside(page, '#mailPreview .job-detail *', '#mailPreview');
        await checkLayout();

        await page.locator('#listToolbar [data-tool="filter"]').click();
        await page.waitForSelector('#mailMenu');
        await clickText(page, '#mailMenu [role="menuitemcheckbox"], #mailMenu [role="menuitem"]', 'Snoozed');
        await byText(page, '#listToolbar .md-count-text', '6 of 20');
        assert.ok((await jobRows(page)).every((row) => row.chip === 'Snoozed'));
      });

      // The follow-ups that came due: two have no reply and two have a possible reply, and every scenario takes one of its own.
      const dueRow = async (page, chip) => {
        await openJobs(page, '~reminders');
        await page.waitForSelector('#mailList .job-row');
        const row = (await jobRows(page)).find((entry) => entry.chip === chip);
        assert.ok(row, `a follow-up with "${chip}" is listed`);
        return row;
      };
      const remindersCount = async (page) => Number(await sidebarCount(page, '~reminders'));

      scenario('Send a nudge opens a reply to the sent message, addressed to its recipient, that starts with the nudge text', async ({ page, mock, checkLayout }) => {
        const row = await dueRow(page, 'No reply');
        const pane = await openJob(page, row.key);
        const [recipient] = pane.facts['To'].people;
        const sentCopy = (await mock.messages('Sent')).find((message) => message.subject === row.subject);
        assert.ok(sentCopy, 'the mock mailbox holds the sent message the follow-up is about');
        await clickText(page, '#mailPreview .job-detail .job-actions a', 'Send a nudge');
        await page.waitForSelector('#composeForm');
        assert.equal(await page.evaluate(() => window.location.hash), `#/compose?action=reply&account=0&folder=Sent&uid=${sentCopy.uid}&nudge=1`);
        assert.equal(await textOf(page, '.compose-top b'), 'Reply');
        assert.equal(await page.$eval('#composeSubject', (input) => input.value), `Re: ${row.subject}`);
        assert.deepEqual(await page.$$eval('#toHost .recipient-chip', (chips) => chips.map((chip) => chip.title)), [recipient]);
        const body = await page.$eval('#composeEditor', (editor) => editor.innerText);
        assert.ok(body.startsWith(NUDGE_TEXT), 'the nudge is the first thing in the reply');
        assert.ok(body.includes(sentCopy.text), 'the sent message is quoted below it');
        await checkLayout();
        // Nothing was changed by opening the reply: the follow-up is still due.
        assert.equal((await reminderJobs(page)).find((job) => job.id === row.key).status, 'due');
      });

      scenario('Remind me again puts a follow-up nobody answered back to waiting until the chosen time', async ({ page, checkLayout }) => {
        const row = await dueRow(page, 'No reply');
        const before = await remindersCount(page);
        await openJob(page, row.key);
        await pressJobAction(page, 'snooze-again');
        await dialog(page, 'Remind me again');
        assert.ok((await dialogText(page)).includes('Check again for a reply, and remind me if there is none.'));
        await checkLayout();
        const again = tomorrowMorning();
        await page.locator('input[name="snoozeChoice"][value="tomorrow"]').click();
        await pressDialogButton(page);
        assert.match(await waitForToast(page, /^Reminder set for /), new RegExp(`${clock(again)} UTC$`));
        await dialogGone(page);
        await page.waitForFunction((selector) => document.querySelector(`${selector} .mail-tag`)?.textContent === 'Waiting for a reply', {}, rowSelector(row.key));
        const moved = (await jobRows(page)).find((entry) => entry.key === row.key);
        assert.equal(moved.tone, 'blue');
        assert.equal(moved.at, new Date(again).toISOString());
        assert.equal(moved.urgent, false);
        await waitSidebarCount(page, '~reminders', String(before - 1));
        const job = (await reminderJobs(page)).find((entry) => entry.id === row.key);
        assert.equal(job.status, 'waiting');
        assert.equal(job.dueAt, new Date(again).toISOString());
        assert.deepEqual((await detail(page)).actions, ['Open sent message', 'Cancel reminder']);
      });

      scenario('Mark as replied takes a follow-up with a possible reply off the list', async ({ page }) => {
        const row = await dueRow(page, 'Possible reply');
        const before = await remindersCount(page);
        await openJob(page, row.key);
        await pressJobAction(page, 'replied');
        await waitForToast(page, 'Marked as replied');
        await page.waitForFunction((selector) => document.querySelector(selector) === null, {}, rowSelector(row.key));
        await waitSidebarCount(page, '~reminders', String(before - 1));
        assert.equal((await reminderJobs(page)).some((job) => job.id === row.key), false);
        assert.ok(await page.$('#mailPreview .pane-empty'), 'the reading pane is empty again');
      });

      scenario('Dismiss, from the reading pane and from the toolbar, removes due follow-ups', async ({ page, checkLayout }) => {
        const row = await dueRow(page, 'Possible reply');
        const other = (await jobRows(page)).find((entry) => entry.chip === 'No reply');
        assert.ok(other, 'a follow-up without a reply is listed');
        const before = await remindersCount(page);
        const pane = await openJob(page, row.key);
        assert.equal(pane.actions.at(-1), 'Dismiss');
        await pressJobAction(page, 'remove');
        await page.waitForFunction((selector) => document.querySelector(selector) === null, {}, rowSelector(row.key));
        await waitSidebarCount(page, '~reminders', String(before - 1));

        await page.locator(`${rowSelector(other.key)} [data-select]`).click();
        await byText(page, '#listToolbar .md-count-text', '1 selected');
        assert.equal(await page.$eval('#listToolbar [data-bulk="remove"]', (button) => button.title), 'Dismiss');
        await page.locator('#listToolbar [data-bulk="remove"]').click();
        await page.waitForFunction((selector) => document.querySelector(selector) === null, {}, rowSelector(other.key));
        await waitSidebarCount(page, '~reminders', String(before - 2));
        const left = (await reminderJobs(page)).map((job) => job.id);
        assert.ok(!left.includes(row.key) && !left.includes(other.key));
        await checkLayout();
      });
    });

    suite('Without a mailcow API key: the app password pasted by hand, and the browser path', { env: { MOCK_NO_API_KEY: '1' } }, (scenario) => {
      scenario('only the manual way is offered, and a password the mail server refuses is not stored', async ({ page, guard, mock, open, checkLayout }) => {
        await openSettingsCard(page, open);
        assert.equal(await page.$('#settingsPanel [data-auto-setup]'), null, 'no Set this up for me without an API key');
        assert.deepEqual(await cardState(page), { tone: 'off', title: 'Not set up', detail: 'Add an app password below to turn on scheduled send. Until then the Schedule send button explains what is missing.' });
        assert.equal(await textOf(page, '#settingsPanel .schedule-heading'), 'Add an app password');
        await checkLayout();

        await page.locator('#settingsPanel [data-credential-form] button[type="submit"]').click();
        await byText(page, '#settingsPanel [data-result]', 'Paste the app password from mailcow.');

        guard.allow(/POST \/api\/scheduled\/credential -> 400/);
        await page.type('#schedulePassword', 'not-an-app-password');
        await page.keyboard.press('Enter');
        await byText(page, '#settingsPanel [data-result].is-error', 'The mail server did not accept that app password for sending. Check that it allows SMTP, and that it is not your mailbox password.');
        assert.equal((await cardState(page)).title, 'Not set up');
        assert.deepEqual((await mock.state('mailServer')).smtp.authAttempts, [`${DEMO_USER}:rejected`]);
        await checkLayout();
      });

      scenario('the pasted app password is checked with the mail server and stored, Test checks it again, and Remove forgets it', async ({ page, mock, open, checkLayout }) => {
        await openSettingsCard(page, open);
        const before = (await mock.state('mailServer')).smtp.authAttempts.length;
        await page.type('#schedulePassword', APP_PASSWORD);
        await page.locator('#settingsPanel [data-credential-form] button[type="submit"]').click();
        await byText(page, '#settingsPanel [data-result].is-ok', 'Your mail server accepted the app password. It is stored encrypted and you can now schedule messages.');
        await waitCard(page, 'ok');
        const card = await cardState(page);
        assert.equal(card.title, 'Ready');
        assert.match(card.detail, /^Added .+\. Scheduled messages are sent by this server with this app password, even when you are signed out\.$/);
        assert.equal(await page.$eval('#schedulePassword', (input) => input.value), '', 'the password is not left in the field');
        assert.equal(await textOf(page, '#settingsPanel .schedule-imap'), 'After a scheduled message goes out, a copy is filed in your Sent folder.');
        await checkLayout();
        const saved = await mock.state('mailServer');
        assert.deepEqual(saved.smtp.authAttempts.slice(before), [`${DEMO_USER}:accepted`]);
        assert.equal(saved.imap.authAttempts.at(-1), `${DEMO_USER}:accepted`);
        assert.deepEqual(saved.appPasswords, [], 'nothing was created in mailcow');

        await page.locator('#settingsPanel [data-test]').click();
        await byText(page, '#settingsPanel [data-result].is-ok', 'The app password works for sending. After a scheduled message goes out, a copy is filed in your Sent folder.');
        assert.equal((await mock.state('mailServer')).smtp.authAttempts.length, before + 2, 'Test logged in once more');

        await page.locator('#settingsPanel [data-remove]').click();
        await dialog(page, 'Remove the app password');
        assert.equal(await dialogText(page), 'This server will forget the app password, and scheduled send stops working until you add one again. You can also delete the app password in mailcow.');
        await confirmDialog(page);
        await waitForToast(page, 'App password removed.');
        await waitCard(page, 'off');
        assert.equal((await cardState(page)).title, 'Not set up');
        assert.equal(await page.$('#settingsPanel [data-test]'), null);
        await checkLayout();
      });

      scenario('browser path: Snooze in the More menu of the open message, with a preset, moves it to Snoozed, Reminders lists it, and Unsnooze returns it to the inbox, unread', async ({ page, mock, checkLayout }) => {
        const subject = 'Weekly report 14';
        const original = await mockMessage(mock, subject);
        assert.equal(original.folder, 'INBOX');
        assert.ok(original.flags.includes('seen'));
        // The message is opened in the reading pane; in the Modern layout its Snooze sits in the More menu of the message.
        await page.locator(await mailRow(page, subject)).click();
        await byText(page, '#mailPreview .md-subject', subject);
        await page.locator('#mailPreview [data-act="more"]').click();
        await chooseMenuItem(page, 'Snooze...');
        await dialog(page, 'Snooze');
        const said = await dialogText(page);
        assert.ok(said.includes('Bring this message back to the top of your inbox, unread. Times are in your time zone, UTC.'));
        assert.ok(said.includes(FALLBACK_NOTE), 'the dialog says who will bring it back');
        const dueAt = tomorrowMorning();
        assert.equal(await page.$eval('input[name="snoozeChoice"]:checked', (input) => input.value), 'tomorrow');
        assert.equal(await textOf(page, '#snoozeSummary'), `${longDate(dueAt)} at ${clock(dueAt)} UTC`);
        await checkLayout();
        assert.match(await confirmSnooze(page), new RegExp(`^Snoozed until .+ ${clock(dueAt)} UTC$`));

        const snoozed = await waitInFolder(mock, subject, 'Snoozed');
        assert.ok((await mock.state('mail')).folders.some((folder) => folder.path === 'Snoozed'), 'the Snoozed folder exists');
        assert.equal((await mock.messages('INBOX')).some((message) => message.subject === subject), false);

        await openJobs(page, '~reminders');
        await waitRow(page, subject);
        assert.equal(await textOf(page, '#mailList .job-notices .notice span'), FALLBACK_NOTE);
        const row = await rowWith(page, subject);
        assert.equal(row.sender, 'Reports Bot');
        assert.equal(row.chip, 'Snoozed');
        assert.equal(row.tone, 'purple');
        assert.equal(row.at, new Date(dueAt).toISOString());
        assert.equal(row.time, `Tomorrow ${clock(dueAt)}`);
        const pane = await openJob(page, row.key);
        assert.equal(pane.facts['From'].text, 'Reports Bot');
        assert.equal(pane.facts['Returns'].text, `${longDate(dueAt)} at ${clock(dueAt)} UTC`);
        assert.equal(pane.facts['Returns to'].text, 'Inbox');
        assert.equal(pane.facts['State'].text, 'Waiting in the Snoozed folder. It returns to Inbox as unread at the time shown.');
        assert.deepEqual(pane.actions, ['Unsnooze', 'Change time', 'Open message']);
        assert.equal(await page.$eval('#mailPreview .job-actions a', (link) => link.getAttribute('href')), `#/mail/Snoozed/${snoozed.uid}`);
        await checkLayout();

        await pressJobAction(page, 'unsnooze');
        await waitForToast(page, 'Back in your inbox');
        await waitRowGone(page, subject);
        const back = await mockMessage(mock, subject);
        assert.equal(back.folder, 'INBOX');
        assert.ok(!back.flags.includes('seen'), 'it returns unread');
        assert.equal((await reminderJobs(page)).some((job) => job.subject === subject), false);
        await page.locator('#mailFolders a[href="#/mail/INBOX"]').click();
        await unreadRow(page, subject);
      });

      scenario('browser path: the selection bar snoozes two messages until a time of my own; Change time moves one, and Unsnooze in the toolbar returns both', async ({ page, mock, checkLayout }) => {
        const subjects = ['Weekly report 10', 'Weekly report 9'];
        for (const subject of subjects) await page.locator(`${await mailRow(page, subject)} [data-select]`).click();
        await byText(page, '#listToolbar .md-count-text', '2 selected');
        // On a desktop the list's Snooze button sits in the More menu of the selection bar.
        await page.locator('#listToolbar [data-md="more"]').click();
        await chooseMenuItem(page, 'Snooze');
        await dialog(page, 'Snooze 2 messages');
        assert.ok((await dialogText(page)).includes('Bring these messages back to the top of your inbox, unread.'));

        const tooSoon = fieldsOf(Date.now());
        await setField(page, '#snoozeDate', tooSoon.date);
        await setField(page, '#snoozeTime', tooSoon.time);
        assert.equal(await textOf(page, '#snoozeSummary'), 'Choose a time at least a minute from now.');
        const day = new Date(Date.now() + 2 * DAY_MS);
        const dueAt = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 9, 15);
        await setField(page, '#snoozeDate', fieldsOf(dueAt).date);
        await setField(page, '#snoozeTime', fieldsOf(dueAt).time);
        assert.equal(await page.$eval('input[name="snoozeChoice"]:checked', (input) => input.value), 'custom');
        assert.equal(await textOf(page, '#snoozeSummary'), `${longDate(dueAt)} at 09:15 AM UTC`);
        await checkLayout();
        assert.match(await confirmSnooze(page), /09:15 AM UTC$/);
        for (const subject of subjects) {
          await mailRowGone(page, subject);
          await waitInFolder(mock, subject, 'Snoozed');
        }

        await openJobs(page, '~reminders');
        for (const subject of subjects) await waitRow(page, subject);
        const rows = (await jobRows(page)).filter((row) => subjects.includes(row.subject));
        assert.deepEqual(rows.map((row) => row.at), [new Date(dueAt).toISOString(), new Date(dueAt).toISOString()]);
        assert.ok(rows.every((row) => row.chip === 'Snoozed' && /^[A-Z][a-z]{2} 09:15 AM$/.test(row.time)));

        // Change time on the first: the dialog starts from the time it has.
        await openJob(page, rows[0].key);
        await pressJobAction(page, 'change-time');
        await dialog(page, 'Change time');
        assert.equal(await page.$eval('#snoozeTime', (input) => input.value), '09:15');
        assert.equal(await page.$eval('#snoozeDate', (input) => input.value), fieldsOf(dueAt).date);
        await page.locator('input[name="snoozeChoice"][value="tomorrow"]').click();
        await pressDialogButton(page);
        await waitForToast(page, /^Reminder set for /);
        await dialogGone(page);
        await page.waitForFunction((selector, iso) => document.querySelector(`${selector} .mail-time`)?.dateTime === iso, {}, rowSelector(rows[0].key), new Date(tomorrowMorning()).toISOString());
        assert.equal((await reminderJobs(page)).find((job) => job.id === rows[0].key).dueAt, new Date(tomorrowMorning()).toISOString());

        for (const row of rows) await page.locator(`${rowSelector(row.key)} [data-select]`).click();
        await byText(page, '#listToolbar .md-count-text', '2 selected');
        await page.locator('#listToolbar [data-bulk="unsnooze"]').click();
        await waitForToast(page, '2 messages are back in your inbox');
        for (const subject of subjects) {
          await waitRowGone(page, subject);
          const back = await mockMessage(mock, subject);
          assert.equal(back.folder, 'INBOX');
          assert.ok(!back.flags.includes('seen'), `${subject} returns unread`);
        }
        assert.equal((await reminderJobs(page)).filter((job) => subjects.includes(job.subject)).length, 0);
        await checkLayout();
      });

      scenario('browser path: Snooze in the right-click menu of a row, and the Unsnooze button of the row in Reminders', async ({ page, mock }) => {
        const subject = 'Weekly report 7';
        await page.locator(await mailRow(page, subject)).click({ button: 'right' });
        await chooseMenuItem(page, 'Snooze...');
        await dialog(page, 'Snooze');
        await confirmSnooze(page);
        await mailRowGone(page, subject);
        await waitInFolder(mock, subject, 'Snoozed');

        await openJobs(page, '~reminders');
        await waitRow(page, subject);
        const row = await rowWith(page, subject);
        await page.locator(rowSelector(row.key)).hover();
        await page.locator(`${rowSelector(row.key)} [data-row-act="unsnooze"]`).click();
        await waitForToast(page, 'Back in your inbox');
        await waitRowGone(page, subject);
        const back = await mockMessage(mock, subject);
        assert.equal(back.folder, 'INBOX');
        assert.ok(!back.flags.includes('seen'), 'it returns unread');
      });

      scenario('Remind me if no reply (1 day): sending registers a follow-up that Reminders lists as waiting, with its recipient, subject and sent message, and that can be cancelled', async ({ page, mock, checkLayout }) => {
        const subject = 'Proposal for the spring launch';
        await writeMessage(page, { to: ['dana@example.test'], subject, body: 'Tell me what you think.' });
        assert.equal(await page.$eval('#composeFollowUp', (select) => select.value), '0', 'off unless asked for');
        assert.equal(await textOf(page, '#followUpHint'), 'Nothing is tracked. Choose a number of days to be reminded when nobody replies.');
        await page.select('#composeFollowUp', '1');
        assert.equal(await textOf(page, '#followUpHint'), 'If nobody has replied after a day, it is listed in Reminders. A message you schedule is not tracked.');
        // Without the undo delay the message goes out at once (the delay has its own scenarios in the compose file).
        await page.select('#composeUndo', '0');
        await checkLayout();
        const before = Date.now();
        await page.locator('#sendButton').click();
        await waitForToast(page, 'Reminder set. You will be told in Reminders if nobody replies within a day.');

        const sent = await waitInFolder(mock, subject, 'Sent');
        assert.deepEqual(sent.to.map((person) => person.email), ['dana@example.test']);
        const [job] = (await reminderJobs(page)).filter((entry) => entry.subject === subject);
        assert.equal(job.kind, 'followup');
        assert.equal(job.status, 'waiting');
        assert.equal(job.days, 1);
        assert.deepEqual(job.to, ['dana@example.test']);
        assert.deepEqual(job.sent, { path: 'Sent', uid: sent.uid });
        assert.equal(Date.parse(job.dueAt) - Date.parse(job.sentAt), DAY_MS, 'due a day after it was sent');
        assert.ok(Date.parse(job.sentAt) >= before - 1000 && Date.parse(job.sentAt) <= Date.now());

        await openJobs(page, '~reminders');
        await waitRow(page, subject);
        const row = await rowWith(page, subject);
        assert.equal(row.sender, 'To: dana@example.test');
        assert.equal(row.chip, 'Waiting for a reply');
        assert.equal(row.tone, 'blue');
        assert.equal(row.label, `To: dana@example.test: ${subject}. Waiting for a reply, in 24 hours`);
        assert.equal(await sidebarCount(page, '~reminders'), '', 'a follow-up that is waiting does not ask for attention');
        const pane = await openJob(page, row.key);
        assert.deepEqual(pane.chips, ['Waiting for a reply']);
        assert.deepEqual(pane.facts['To'].people, ['dana@example.test']);
        assert.equal(pane.facts['Reminder'].text, `${longDate(Date.parse(job.dueAt))} at ${clock(Date.parse(job.dueAt))} UTC`);
        assert.equal(pane.facts['Wait'].text, 'A day for a reply');
        assert.deepEqual(pane.actions, ['Open sent message', 'Cancel reminder']);
        await checkLayout();

        // Open sent message leads to the copy in Sent.
        await clickText(page, '#mailPreview .job-detail .job-actions a', 'Open sent message');
        await page.waitForFunction((hash) => window.location.hash === hash, {}, `#/mail/Sent/${sent.uid}`);
        await byText(page, '#view .md-subject, #view .message-page-title, #view .preview-title', subject);
        await checkLayout();

        await openJobs(page, '~reminders');
        await openJobBySubject(page, subject);
        await pressJobAction(page, 'remove');
        await waitForToast(page, 'Reminder cancelled');
        await waitRowGone(page, subject);
        assert.equal((await reminderJobs(page)).some((entry) => entry.subject === subject), false);
        assert.equal((await mockMessage(mock, subject)).folder, 'Sent', 'cancelling the reminder leaves the sent message alone');
      });

      scenario('Schedule send without an app password says what is missing and leads to Settings, keeping the message as a draft', async ({ page, guard, mock, checkLayout }) => {
        const subject = 'Not yet possible';
        await writeMessage(page, { to: ['dana@example.test'], subject, body: 'This needs an app password first.' });
        await page.locator('#scheduleButton').click();
        await dialog(page, 'Schedule send');
        assert.equal(await dialogText(page), 'Scheduled send needs an app password from your mail server. You add it once in Settings, under Scheduled send.');
        assert.equal(await page.$('#scheduleDate'), null, 'no times are offered');
        await checkLayout();
        await clickText(page, '#modalRoot .form-actions a', 'Open Settings');
        // The composer does not let the message go without asking.
        await dialog(page, 'Leave this message?');
        await clickText(page, '#modalRoot .form-actions button', 'Save draft and leave');
        await page.waitForFunction((hash) => window.location.hash === hash, {}, SETTINGS);
        await waitCard(page, 'off');
        assert.equal(guard.requests().filter((request) => request === 'POST /api/scheduled').length, 0, 'nothing was scheduled');
        assert.equal((await mockMessage(mock, subject)).folder, 'Drafts');
      });
    });
  });
});
