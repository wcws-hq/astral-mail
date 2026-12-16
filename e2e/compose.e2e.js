/**
 * Writing mail: the composer from a new message to Sent. Recipients and their autocomplete, Cc and Bcc, reply, reply all
 * and forward, attachments, HTML and plain text bodies, drafts, snippets, undo send and the "send later" suggestion.
 *
 * The clock: the send later suggestion looks at the time of day and the weekday of the browser. Those scenarios pin the
 * browser's time zone to UTC (page.emulateTimezone) and move its clock (a Date that runs on, shifted to a chosen moment,
 * installed with page.evaluateOnNewDocument before the app loads), so they give the same result at any hour, on any day.
 *
 * Not here: schedule send itself, the Scheduled list and "Remind me if no reply" (their own file), and the composer
 * without a connection (the offline file).
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { appReady, waitForToast } from './lib/app.js';
import { suite } from './lib/harness.js';

const SIGNATURE_HTML = '--&nbsp;<br>Best,<br>Demo User<br><b>Astral Studio</b>';
const SIGNATURE_TEXT = '-- \nBest,\nDemo User';
const UNDO_SECONDS = 5;
const UNDO_MS = UNDO_SECONDS * 1000;
const SEND_REQUEST = /^POST \/api\/sogo\/.*\/send$/;
/** The fake mail server of the dev stack accepts this as the demo user's app password (dev/stack.ts). */
const APP_PASSWORD = 'demo-app-password';

// ---------- the composer ----------

/** A click that waits for the element to be there and still, and tries again when the app redraws it in between. */
const press = (page, selector) => page.locator(selector).click();
const atMail = (page) => page.waitForFunction(() => window.location.hash.startsWith('#/mail'));
const composerTitle = (page) => page.$eval('.compose-top b', (node) => node.textContent);
const subjectValue = (page) => page.$eval('#composeSubject', (input) => input.value);
const bodyHtml = (page) => page.$eval('#composeEditor', (editor) => editor.innerHTML);
const attachmentNames = (page) => page.$$eval('#attachedPills .pill-name', (nodes) => nodes.map((node) => node.textContent));
const sendRequests = (guard) => guard.requests().filter((request) => SEND_REQUEST.test(request));

/**
 * Resolves when a composer is on screen that is not `previous`: the form of a message that was just sent or left stays in
 * the page for a moment, until the next view is drawn.
 */
const freshComposer = (page, previous = null) => page.waitForFunction((old) => document.querySelector('#composeForm') !== null && document.querySelector('#composeForm') !== old, {}, previous);

async function openComposer(page) {
  const previous = await page.$('#composeForm');
  await press(page, 'a.sidebar-compose');
  await freshComposer(page, previous);
}

/** The addresses of the chips of one recipient field ("to", "cc", "bcc"), in order. */
const chips = (page, field) => page.$$eval(`#${field}Host .recipient-chip`, (nodes) => nodes.map((node) => node.title));

/** Types an address into a recipient field and ends it with a comma, which turns it into a chip. */
async function addRecipient(page, field, address) {
  const before = (await chips(page, field)).length;
  await page.type(`#compose${field[0].toUpperCase()}${field.slice(1)}`, `${address},`);
  await page.waitForFunction((host, count) => document.querySelectorAll(`#${host}Host .recipient-chip`).length === count, {}, field, before + 1);
}

/** Types part of a name and waits for the suggestions of that field. */
async function suggest(page, field, text) {
  const id = `compose${field[0].toUpperCase()}${field.slice(1)}`;
  await page.type(`#${id}`, text);
  await page.waitForSelector(`#${id}Options:not([hidden]) [role="option"]`);
  return page.$$eval(`#${id}Options [role="option"]`, (nodes) => nodes.map((node) => ({ name: node.querySelector('b').textContent, email: node.querySelector('small')?.textContent ?? '', selected: node.getAttribute('aria-selected') === 'true' })));
}

/** Clicks into the first line of the body, where a new message starts, and types there. */
async function writeBody(page, text) {
  await page.locator('#composeEditor').click({ offset: { x: 14, y: 10 } });
  await page.keyboard.type(text);
}

async function chooseUndo(page, seconds) {
  await page.select('#composeUndo', String(seconds));
  assert.equal(await page.$eval('#undoHint', (node) => node.textContent), seconds === 0 ? 'Messages are sent right away.' : `After you press Send you have ${seconds} seconds to undo.`);
}

/** Presses Send with undo send off and waits until the app says the message went out and is back in the mailbox. */
async function sendNow(page) {
  await chooseUndo(page, 0);
  await press(page, '#sendButton');
  await waitForToast(page, 'Message sent');
  await atMail(page);
}

// ---------- the mock's mail ----------

const stored = async (mock, folder, subject) => (await mock.messages(folder)).filter((message) => message.subject === subject);
const waitForStored = (mock, folder, subject, options) => mock.waitFor('mail', (state) => state.messages.find((message) => message.folder === folder && message.subject === subject), options);
const inboxMessage = async (mock, subject) => {
  const found = (await mock.messages('INBOX')).find((message) => message.subject === subject);
  assert.ok(found, `the seed inbox has "${subject}"`);
  return found;
};
const emails = (list) => list.map((entry) => entry.email);
/** The editable draft object the mock keeps for an open composer, found by its saved subject. */
const draftObject = (mock, subject) => mock.waitFor('mail', (state) => Object.values(state.drafts).find((draft) => draft.data.subject === subject));

/** Opens a folder from the sidebar, waits for the row of a stored message and resolves to the selector of that row. */
async function rowInFolder(page, folder, message) {
  const selector = `.mail-row[data-uid="${message.uid}"]`;
  await press(page, `#mailFolders a[href="#/mail/${folder}"]`);
  await page.waitForFunction(
    (wanted, row, text) => window.location.hash.startsWith(`#/mail/${wanted}`) && document.querySelector(`${row} .mail-subject`)?.textContent === text,
    {},
    folder,
    selector,
    message.subject,
  );
  return selector;
}

/** Opens a message of the inbox in the reading view and starts a reply, a reply to all or a forward from it. */
async function answer(page, open, message, action) {
  await open(`#/mail/INBOX/${message.uid}`);
  await page.waitForFunction((subject) => document.querySelector('.md-msg .md-title')?.textContent.includes(subject) && document.querySelector('.md-msg iframe.mail-frame') !== null, {}, message.subject);
  await press(page, `.md-reply [data-act="${action}"]`);
  await page.waitForSelector('#composeForm');
}

suite('Composer', {}, (scenario) => {
  scenario('a new message from the sidebar is sent to its recipient with its subject and body, at once when undo send is off', async ({ page, guard, mock, checkLayout }) => {
    const subject = 'Lunch on Friday?';
    await openComposer(page);
    assert.equal(new URL(page.url()).hash, '#/compose');
    assert.equal(await composerTitle(page), 'New message');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'composeTo', 'a new message starts in the To field');
    await checkLayout();

    await addRecipient(page, 'to', 'olivia@layers.test');
    await page.type('#composeSubject', subject);
    await writeBody(page, 'Are you free for lunch on Friday?');
    await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'Unsaved changes');
    await sendNow(page);

    assert.equal(new URL(page.url()).hash, '#/mail/INBOX');
    const sent = await waitForStored(mock, 'Sent', subject);
    assert.deepEqual(emails(sent.to), ['olivia@layers.test']);
    assert.deepEqual(sent.cc, []);
    assert.equal(sent.html, `Are you free for lunch on Friday?<br><br>${SIGNATURE_HTML}`);
    assert.equal(sendRequests(guard).length, 1);
    assert.deepEqual(await stored(mock, 'Drafts', subject), [], 'nothing is left in Drafts');
    const row = await rowInFolder(page, 'Sent', sent);
    assert.match(await page.$eval(row, (node) => node.getAttribute('aria-label')), /olivia@layers\.test/);
    await checkLayout();
  });

  scenario('the c key opens a new message; Send asks for a recipient, and asks before sending without a subject', async ({ page, guard, mock, checkLayout }) => {
    await page.waitForSelector('.mail-row');
    await page.keyboard.press('c');
    await page.waitForSelector('#composeForm');
    assert.equal(await composerTitle(page), 'New message');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'composeTo');

    await writeBody(page, 'Sent from the keyboard shortcut.');
    await chooseUndo(page, 0);
    await press(page, '#sendButton');
    assert.equal(await waitForToast(page, 'Add at least one recipient.'), 'Add at least one recipient.');
    assert.equal(sendRequests(guard).length, 0);

    await addRecipient(page, 'to', 'noah@northwind.test');
    await press(page, '#sendButton');
    await page.waitForSelector('#modalRoot .modal-panel');
    assert.equal(await page.$eval('#modalRoot .modal-panel h3', (node) => node.textContent), 'Send without a subject?');
    await checkLayout();
    assert.equal(sendRequests(guard).length, 0, 'nothing goes out while the question is open');
    await press(page, '#modalRoot .form-actions .btn.primary');
    await waitForToast(page, 'Message sent');
    await atMail(page);
    const sent = await mock.waitFor('mail', (state) => state.messages.find((message) => message.folder === 'Sent' && message.html?.startsWith('Sent from the keyboard shortcut.')));
    assert.equal(sent.subject, '');
    assert.deepEqual(emails(sent.to), ['noah@northwind.test']);
  });

  scenario('typing part of a name suggests contacts, chosen with the keyboard or the mouse; chips can be removed and a bad address is flagged', async ({ page, guard, mock, checkLayout }) => {
    const subject = 'Recipients from the address book';
    await openComposer(page);

    // Keyboard: Olivia has two addresses, the second is reached with the arrow key.
    const olivia = await suggest(page, 'to', 'oliv');
    assert.deepEqual(olivia, [{ name: 'Olivia Rhye', email: 'olivia@layers.test', selected: true }, { name: 'Olivia Rhye', email: 'olivia.rhye@example.org', selected: false }]);
    assert.equal(await page.$eval('#composeTo', (input) => input.getAttribute('aria-expanded')), 'true');
    await checkLayout();
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.$eval('#composeTo', (input) => input.getAttribute('aria-activedescendant')), 'composeToOptions1');
    await page.keyboard.press('Enter');
    assert.deepEqual(await chips(page, 'to'), ['olivia.rhye@example.org']);
    assert.equal(await page.$eval('#toHost .recipient-chip span', (node) => node.textContent), 'Olivia Rhye', 'the chip shows the name');
    assert.equal(await page.$eval('#composeTo', (input) => `${input.value}|${input.getAttribute('aria-expanded')}`), '|false', 'the field is empty again and the list is closed');

    // Mouse.
    assert.deepEqual(await suggest(page, 'to', 'maya'), [{ name: 'Maya Chen', email: 'maya@brightside.test', selected: true }]);
    await press(page, '#composeToOptions [data-option="0"]');
    assert.deepEqual(await chips(page, 'to'), ['olivia.rhye@example.org', 'maya@brightside.test']);

    // A third one, taken with Enter and then removed again.
    await suggest(page, 'to', 'noah');
    await page.keyboard.press('Enter');
    assert.deepEqual(await chips(page, 'to'), ['olivia.rhye@example.org', 'maya@brightside.test', 'noah@northwind.test']);
    await press(page, '#toHost [aria-label="Remove Noah Williams"]');
    assert.deepEqual(await chips(page, 'to'), ['olivia.rhye@example.org', 'maya@brightside.test']);

    // Not an address: flagged, kept in the field, and Send does not go out.
    await page.type('#composeTo', 'not-an-address');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#toHost .recipient-error:not([hidden])');
    assert.equal(await page.$eval('#toHost .recipient-error', (node) => node.textContent), '"not-an-address" is not a valid e-mail address.');
    assert.equal((await chips(page, 'to')).length, 2);
    await checkLayout();
    await page.type('#composeSubject', subject);
    await chooseUndo(page, 0);
    await press(page, '#sendButton');
    assert.equal(await page.$eval('#toHost .recipient-error', (node) => node.hidden), false);
    assert.equal(new URL(page.url()).hash, '#/compose');
    assert.equal(sendRequests(guard).length, 0);

    // Completed into a real address it is accepted, and the message goes to all three.
    await page.type('#composeTo', '@example.org');
    await page.keyboard.press('Enter');
    assert.deepEqual(await chips(page, 'to'), ['olivia.rhye@example.org', 'maya@brightside.test', 'not-an-address@example.org']);
    assert.equal(await page.$eval('#toHost .recipient-error', (node) => node.hidden), true);
    await sendNow(page);
    const sent = await waitForStored(mock, 'Sent', subject);
    assert.deepEqual(sent.to, [{ name: 'Olivia Rhye', email: 'olivia.rhye@example.org' }, { name: 'Maya Chen', email: 'maya@brightside.test' }, { name: '', email: 'not-an-address@example.org' }]);
  });

  scenario('Cc and Bcc are revealed, filled in, saved with the draft and sent', async ({ page, mock, checkLayout }) => {
    const subject = 'Copies for the team';
    await openComposer(page);
    assert.deepEqual(await page.$$eval('#ccField, #bccField', (rows) => rows.map((row) => row.hidden)), [true, true]);
    assert.equal(await page.$eval('#toggleCc', (button) => button.getAttribute('aria-expanded')), 'false');

    await press(page, '#toggleCc');
    assert.equal(await page.$eval('#ccField', (row) => row.hidden), false);
    assert.equal(await page.$eval('#toggleCc', (button) => button.getAttribute('aria-expanded')), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'composeCc');
    await addRecipient(page, 'cc', 'maya@brightside.test');

    await press(page, '#toggleBcc');
    assert.equal(await page.$eval('#toggleBcc', (button) => button.getAttribute('aria-expanded')), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'composeBcc');
    await page.keyboard.type('Hidden Person <hidden@example.org>;');
    assert.deepEqual(await chips(page, 'bcc'), ['hidden@example.org']);
    await checkLayout();

    await addRecipient(page, 'to', 'olivia@layers.test');
    await page.type('#composeSubject', subject);
    await writeBody(page, 'Everyone gets a copy.');

    await press(page, '#saveDraft');
    await waitForToast(page, 'Draft saved');
    const draft = await draftObject(mock, subject);
    assert.deepEqual(draft.data.to, ['olivia@layers.test']);
    assert.deepEqual(draft.data.cc, ['maya@brightside.test']);
    assert.deepEqual(draft.data.bcc, ['Hidden Person <hidden@example.org>']);

    await sendNow(page);
    const sent = await waitForStored(mock, 'Sent', subject);
    assert.deepEqual(emails(sent.to), ['olivia@layers.test']);
    assert.deepEqual(emails(sent.cc), ['maya@brightside.test']);
    assert.deepEqual(sent.bcc, [{ name: 'Hidden Person', email: 'hidden@example.org' }]);
  });

  scenario('Reply is addressed to the sender with a Re: subject and the quoted message; the answer goes below the quote and the original is marked answered', async ({ page, mock, open, checkLayout }) => {
    const original = await inboxMessage(mock, 'Quick update on the product launch');
    assert.ok(!original.flags.includes('answered'));
    await answer(page, open, original, 'reply');
    assert.equal(await composerTitle(page), 'Reply');
    assert.deepEqual(await chips(page, 'to'), ['ethan@northstar.dev']);
    assert.equal(await page.$eval('#ccField', (row) => row.hidden), true, 'a plain reply copies nobody');
    assert.equal(await subjectValue(page), 'Re: Quick update on the product launch');
    assert.match(await bodyHtml(page), /Ethan Carter wrote:<br><blockquote type="cite">Everything is moving smoothly/);
    await checkLayout();

    // The caret is already where the answer belongs: under the quoted text, above the signature.
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'composeEditor');
    await page.keyboard.type('Great news, thank you.');
    await sendNow(page);

    const sent = await waitForStored(mock, 'Sent', 'Re: Quick update on the product launch');
    assert.deepEqual(emails(sent.to), ['ethan@northstar.dev']);
    assert.ok(sent.html.endsWith(`</blockquote>Great news, thank you.<br>${SIGNATURE_HTML}`), sent.html);
    await mock.waitFor('mail', (state) => state.messages.find((message) => message.uid === original.uid).flags.includes('answered'));
    await page.waitForSelector(`.mail-row[data-uid="${original.uid}"] [title="Answered"]`);
  });

  scenario('Reply all keeps the people in Cc', async ({ page, mock, open }) => {
    const original = await inboxMessage(mock, 'Coffee on Thursday?');
    await answer(page, open, original, 'replyall');
    assert.equal(await composerTitle(page), 'Reply');
    assert.deepEqual(await chips(page, 'to'), ['noah@atlascreative.co']);
    assert.equal(await page.$eval('#ccField', (row) => row.hidden), false, 'the Cc field is open because it is filled');
    assert.equal(await page.$eval('#toggleCc', (button) => button.getAttribute('aria-expanded')), 'true');
    assert.deepEqual(await chips(page, 'cc'), ['maya@pixelworks.io']);
    assert.equal(await subjectValue(page), 'Re: Coffee on Thursday?');
    assert.match(await bodyHtml(page), /Noah Williams wrote:<br><blockquote type="cite">Hey Demo,/);

    await page.keyboard.type('Thursday works for me.');
    await sendNow(page);
    const sent = await waitForStored(mock, 'Sent', 'Re: Coffee on Thursday?');
    assert.deepEqual(sent.to, [{ name: 'Noah Williams', email: 'noah@atlascreative.co' }]);
    assert.deepEqual(sent.cc, [{ name: 'Maya Chen', email: 'maya@pixelworks.io' }]);
    assert.match(sent.html, /<\/blockquote>Thursday works for me\.<br>--&nbsp;<br>/);
    await mock.waitFor('mail', (state) => state.messages.find((message) => message.uid === original.uid).flags.includes('answered'));
  });

  scenario('Forward starts with a Fwd: subject, the quoted message and no recipient, and is written above the quote', async ({ page, mock, open, checkLayout }) => {
    const original = (await mock.messages('INBOX')).find((message) => message.subject === 'Homepage redesign feedback' && message.from.email === 'maya@pixelworks.io');
    assert.ok(original);
    await answer(page, open, original, 'forward');
    assert.equal(await composerTitle(page), 'Forward message');
    assert.deepEqual(await chips(page, 'to'), []);
    assert.equal(await subjectValue(page), 'Fwd: Homepage redesign feedback');
    assert.match(await bodyHtml(page), /Maya Chen wrote:<br><blockquote type="cite">Thanks for sending everything over\./);
    await checkLayout();

    await page.keyboard.type('For your information.');
    await addRecipient(page, 'to', 'sofia@studiorossi.test');
    await sendNow(page);
    const sent = await waitForStored(mock, 'Sent', 'Fwd: Homepage redesign feedback');
    assert.deepEqual(emails(sent.to), ['sofia@studiorossi.test']);
    assert.ok(sent.html.startsWith('For your information.<br><br>On '), sent.html);
    assert.match(sent.html, /<blockquote type="cite">Thanks for sending everything over\./);
    const after = (await mock.messages('INBOX')).find((message) => message.uid === original.uid);
    assert.ok(!after.flags.includes('answered'), 'forwarding is not answering');
  });

  scenario('files are attached through the file picker, a second file of the same name is refused by the server, one can be removed, and the draft and the sent message carry the rest', async ({ page, guard, mock, checkLayout }) => {
    const subject = 'Two files, one removed';
    const directory = await mkdtemp(path.join(os.tmpdir(), 'astral-compose-'));
    try {
      const report = path.join(directory, 'report.txt');
      const budget = path.join(directory, 'budget.csv');
      await writeFile(report, 'Quarterly report\n');
      await writeFile(budget, 'item,cost\nprinting,120\n');
      const uploaded = (count) => page.waitForFunction((wanted) => document.querySelectorAll('#attachedPills .attachment-pill').length === wanted && !document.querySelector('#sendButton').disabled && document.querySelector('#attachedPills .pill-progress') === null, {}, count);

      await openComposer(page);
      const picker = await page.$('#composeAttachments');
      await picker.uploadFile(report);
      await uploaded(1);
      assert.deepEqual(await attachmentNames(page), ['report.txt']);
      await checkLayout();
      const draft = await mock.waitFor('mail', (state) => Object.values(state.drafts).find((entry) => entry.data.attachmentAttrs.some((file) => file.filename === 'report.txt')));
      assert.equal(draft.data.attachmentAttrs.length, 1);

      // The same name again: SOGo refuses it, and the composer shows what the server said.
      guard.allow(/POST \/api\/sogo\/.*\/newDraft-\d+\/save -> 500/);
      await picker.uploadFile(report);
      assert.equal(await waitForToast(page, 'already attached'), 'report.txt: A file with that name is already attached.');
      await uploaded(1);
      assert.deepEqual(await attachmentNames(page), ['report.txt']);

      await picker.uploadFile(budget);
      await uploaded(2);
      assert.deepEqual(await attachmentNames(page), ['report.txt', 'budget.csv']);
      await press(page, '#attachedPills [aria-label="Remove report.txt"]');
      await uploaded(1);
      assert.deepEqual(await attachmentNames(page), ['budget.csv']);

      await addRecipient(page, 'to', 'ava.nguyen@lumen.test');
      await page.type('#composeSubject', subject);
      await writeBody(page, 'The budget is attached.');
      await press(page, '#saveDraft');
      await waitForToast(page, 'Draft saved');
      const saved = await draftObject(mock, subject);
      assert.deepEqual(saved.data.attachmentAttrs.map((file) => file.filename), ['budget.csv']);
      const inDrafts = await waitForStored(mock, 'Drafts', subject);
      assert.deepEqual(inDrafts.attachments.map((file) => file.filename), ['budget.csv']);

      await sendNow(page);
      const sent = await waitForStored(mock, 'Sent', subject);
      assert.deepEqual(sent.attachments.map((file) => file.filename), ['budget.csv']);
      assert.deepEqual(await stored(mock, 'Drafts', subject), []);
      const row = await rowInFolder(page, 'Sent', sent);
      assert.ok(await page.$(`${row} [title="Has attachments"]`), 'the sent message is listed with a paperclip');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  scenario('text made bold with the toolbar is sent as HTML with that markup', async ({ page, mock, open, checkLayout }) => {
    const subject = 'A bold statement';
    await openComposer(page);
    assert.ok(await page.$('#editorHost .editor-tools[role="toolbar"]'), 'the HTML composer has a formatting toolbar');
    assert.equal(await page.$eval('#composeEditor', (editor) => editor.isContentEditable), true);
    await addRecipient(page, 'to', 'jonas@weber-bau.test');
    await page.type('#composeSubject', subject);
    await writeBody(page, 'This is ');
    await press(page, '#editorHost [data-format="bold"]');
    await page.keyboard.type('very important');
    await press(page, '#editorHost [data-format="bold"]');
    await page.keyboard.type(' to me.');
    assert.equal(await page.$eval('#composeEditor b', (node) => node.textContent), 'very important', 'the second press of Bold ends the bold run');
    assert.ok(Number(await page.$eval('#composeEditor b', (node) => window.getComputedStyle(node).fontWeight)) >= 600, 'bold text is drawn bold');
    await checkLayout();
    await sendNow(page);

    const sent = await waitForStored(mock, 'Sent', subject);
    assert.match(sent.html, /^This is(?:&nbsp;| )<b>very important<\/b>(?:&nbsp;| )to me\.<br><br>--&nbsp;<br>/);
    assert.equal(sent.text, undefined, 'the body is HTML, not text');
    // And that is what the Sent folder shows.
    await open(`#/mail/Sent/${sent.uid}`);
    await page.waitForFunction(() => document.querySelector('#view iframe.mail-frame')?.srcdoc.includes('<b>very important</b>'));
  });

  scenario('a message closed with "Save draft and leave" is in Drafts, opens again with its content, and leaves Drafts when it is sent', async ({ page, mock, checkLayout }) => {
    const subject = 'Notes for the offsite';
    await openComposer(page);
    await addRecipient(page, 'to', 'liam.carter@example.org');
    await press(page, '#toggleCc');
    await addRecipient(page, 'cc', 'ava.nguyen@lumen.test');
    await page.type('#composeSubject', subject);
    await writeBody(page, 'First thoughts about the agenda.');
    await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'Unsaved changes');

    await press(page, '#closeCompose');
    await page.waitForSelector('#modalRoot .modal-panel');
    assert.equal(await page.$eval('#modalRoot .modal-panel h3', (node) => node.textContent), 'Leave this message?');
    assert.deepEqual(await page.$$eval('#modalRoot .form-actions button', (buttons) => buttons.map((button) => button.textContent.trim())), ['Keep editing', 'Discard changes', 'Save draft and leave']);
    await checkLayout();
    await press(page, '#modalRoot .form-actions .btn.primary');
    await atMail(page);
    const draft = await waitForStored(mock, 'Drafts', subject);
    assert.deepEqual(emails(draft.to), ['liam.carter@example.org']);
    assert.deepEqual(emails(draft.cc), ['ava.nguyen@lumen.test']);
    assert.ok(draft.flags.includes('draft'));
    assert.equal(draft.html, `First thoughts about the agenda.<br><br>${SIGNATURE_HTML}`);

    // Found in Drafts and opened again: everything is as it was left.
    await press(page, `${await rowInFolder(page, 'Drafts', draft)} .mail-subject`);
    await page.waitForSelector('#composeForm');
    assert.equal(new URL(page.url()).hash, `#/compose?draft=1&account=0&folder=Drafts&uid=${draft.uid}`);
    assert.equal(await composerTitle(page), 'Edit draft');
    assert.deepEqual(await chips(page, 'to'), ['liam.carter@example.org']);
    assert.deepEqual(await chips(page, 'cc'), ['ava.nguyen@lumen.test']);
    assert.equal(await subjectValue(page), subject);
    assert.equal(await bodyHtml(page), `First thoughts about the agenda.<br><br>${SIGNATURE_HTML}`);
    assert.equal(await page.$eval('#saveState', (node) => node.textContent), '', 'an untouched draft has nothing to save');
    await checkLayout();

    // Edited with the Save draft button, then sent.
    await writeBody(page, 'Second version: ');
    await press(page, '#saveDraft');
    await waitForToast(page, 'Draft saved');
    await page.waitForFunction(() => document.querySelector('#saveState').textContent.startsWith('Saved '));
    const edited = await mock.waitFor('mail', (state) => state.messages.find((message) => message.folder === 'Drafts' && message.subject === subject && message.html.startsWith('Second version: ')));
    assert.equal((await stored(mock, 'Drafts', subject)).length, 1, 'saving again replaces the draft, it does not add one');
    assert.equal(edited.html, `Second version: First thoughts about the agenda.<br><br>${SIGNATURE_HTML}`);

    await sendNow(page);
    const sent = await waitForStored(mock, 'Sent', subject);
    assert.equal(sent.html, edited.html);
    assert.deepEqual(emails(sent.to), ['liam.carter@example.org']);
    assert.deepEqual(emails(sent.cc), ['ava.nguyen@lumen.test']);
    assert.deepEqual(await stored(mock, 'Drafts', subject), [], 'the draft left Drafts');
    await press(page, '#mailFolders a[href="#/mail/Drafts"]');
    // The draft that was there from the start is listed, this one is not.
    await page.waitForFunction(() => window.location.hash === '#/mail/Drafts' && [...document.querySelectorAll('.mail-row .mail-subject')].some((node) => node.textContent === 'Ideas for our upcoming collaboration'));
    assert.equal(await page.$$eval('.mail-row .mail-subject', (nodes, text) => nodes.filter((node) => node.textContent === text).length, subject), 0);
  });

  scenario('a snippet made in the composer is inserted into the body, kept in the SOGo settings across a reload, and can be deleted', async ({ page, mock, checkLayout }) => {
    const text = 'Thank you for reaching out. We will reply within one working day.';
    const snippets = async () => (await mock.state('preferences')).settings.AstralMail?.snippets ?? [];
    const openSnippets = async () => {
      await press(page, '#snippetsButton');
      await page.waitForSelector('#snippetPopover[role="menu"]');
    };
    assert.deepEqual(await snippets(), []);

    await openComposer(page);
    await openSnippets();
    assert.equal(await page.$eval('#snippetsButton', (button) => button.getAttribute('aria-expanded')), 'true');
    assert.match(await page.$eval('#snippetPopover .snippet-popover-empty', (node) => node.textContent), /^No snippets yet\./);
    await checkLayout();
    await press(page, '#snippetPopover [data-manage-snippets]');
    await page.waitForSelector('#modalRoot [data-snippet-new]');
    assert.equal(await page.$eval('#modalRoot .modal-panel h3', (node) => node.textContent), 'Manage snippets');
    await press(page, '#modalRoot [data-snippet-new]');
    await page.waitForSelector('#snippetName');
    await page.type('#snippetName', 'Thanks note');
    await page.type('#snippetSubject', 'Thank you');
    await page.type('#snippetBody', text);
    await checkLayout();
    await press(page, '#modalRoot [data-snippet-save]');
    await page.waitForSelector('#modalRoot .snippet-item');
    assert.equal(await page.$eval('#modalRoot .snippet-item b', (node) => node.textContent), 'Thanks note');
    const saved = await mock.waitFor('preferences', (state) => (state.settings.AstralMail?.snippets?.length === 1 ? state.settings.AstralMail.snippets[0] : null));
    assert.deepEqual({ ...saved, id: '' }, { id: '', name: 'Thanks note', subject: 'Thank you', body: text, html: false });
    await press(page, '#modalRoot .form-actions button');
    await page.waitForFunction(() => document.querySelector('#modalRoot .modal-panel') === null);

    // Inserted where the caret is; an empty subject takes the snippet's.
    await page.locator('#composeEditor').click({ offset: { x: 14, y: 10 } });
    await openSnippets();
    assert.equal(await page.$eval('#snippetPopover [data-insert] b', (node) => node.textContent), 'Thanks note');
    await press(page, '#snippetPopover [data-insert]');
    assert.equal(await page.$('#snippetPopover'), null);
    assert.equal(await bodyHtml(page), `${text}<br><br>${SIGNATURE_HTML}`);
    assert.equal(await subjectValue(page), 'Thank you');

    // This message is not needed any more.
    await press(page, '#discardCompose');
    await page.waitForSelector('#modalRoot .modal-panel');
    assert.equal(await page.$eval('#modalRoot .modal-panel h3', (node) => node.textContent), 'Discard this message?');
    await press(page, '#modalRoot .form-actions .btn.danger');
    await atMail(page);

    // After a reload the snippet comes back from the server, and is then deleted.
    await page.reload({ waitUntil: 'load' });
    await appReady(page);
    await openComposer(page);
    await openSnippets();
    assert.deepEqual(await page.$$eval('#snippetPopover [data-insert] b', (nodes) => nodes.map((node) => node.textContent)), ['Thanks note']);
    await press(page, '#snippetPopover [data-manage-snippets]');
    await page.waitForSelector('#modalRoot .snippet-item');
    await press(page, '#modalRoot [aria-label="Delete Thanks note"]');
    await page.waitForSelector('#modalRoot [aria-label="Confirm deleting Thanks note"]');
    await press(page, '#modalRoot [aria-label="Confirm deleting Thanks note"]');
    await page.waitForSelector('#modalRoot .snippet-empty');
    // An empty list is not stored at all: the key is gone from the settings.
    await mock.waitFor('preferences', (state) => state.settings.AstralMail?.snippets === undefined);
    await press(page, '#modalRoot .form-actions button');
    await page.waitForFunction(() => document.querySelector('#modalRoot .modal-panel') === null);
    await openSnippets();
    assert.equal(await page.$('#snippetPopover [data-insert]'), null);
  });

  scenario('undo send holds the message for 5 seconds: Undo reopens the draft and nothing is sent; sent again and left alone, it is posted once, when the delay has passed', async ({ page, guard, mock, checkLayout }) => {
    const subject = 'Held back for a moment';
    const body = `Please ignore my last message.<br><br>${SIGNATURE_HTML}`;
    await openComposer(page);
    await addRecipient(page, 'to', 'sofia@studiorossi.test');
    await page.type('#composeSubject', subject);
    await writeBody(page, 'Please ignore my last message.');
    await chooseUndo(page, UNDO_SECONDS);

    // 1. Send, then Undo (pressed at once: the delay is short).
    const first = await page.$('#composeForm');
    await press(page, '#sendButton');
    await page.waitForSelector('#toastStack .undo-toast .undo-button');
    assert.equal(await page.$eval('#toastStack .undo-toast .undo-text', (node) => node.textContent), 'Message will be sent');
    await press(page, '#toastStack .undo-toast .undo-button');
    assert.equal(await waitForToast(page, 'Sending cancelled'), 'Sending cancelled');
    await freshComposer(page, first);
    assert.equal(await page.$('#toastStack .undo-toast'), null);
    const held = await waitForStored(mock, 'Drafts', subject);
    assert.equal(held.html, body, 'the held message was saved in Drafts');
    assert.equal(new URL(page.url()).hash, `#/compose?draft=1&account=0&folder=Drafts&uid=${held.uid}`);
    assert.equal(await composerTitle(page), 'Edit draft');
    assert.deepEqual(await chips(page, 'to'), ['sofia@studiorossi.test']);
    assert.equal(await subjectValue(page), subject);
    assert.equal(await bodyHtml(page), body);
    assert.deepEqual(await stored(mock, 'Sent', subject), []);
    assert.equal(sendRequests(guard).length, 0, 'nothing was posted to SOGo');

    // 2. Send again and let the delay run out. The choice of 5 seconds was remembered.
    assert.equal(await page.$eval('#composeUndo', (select) => select.value), String(UNDO_SECONDS));
    let postedAt = null;
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/send')) postedAt ??= Date.now();
    });
    const pressedAt = Date.now();
    await press(page, '#sendButton');
    await page.waitForSelector('#toastStack .undo-toast .undo-button');
    assert.equal(await page.$eval('#toastStack .undo-toast', (node) => node.style.getPropertyValue('--undo-ms')), `${UNDO_MS}ms`);
    await atMail(page);
    await checkLayout();

    const sent = await waitForStored(mock, 'Sent', subject, { timeout: UNDO_MS + 20_000 });
    assert.ok(postedAt !== null && postedAt - pressedAt >= UNDO_MS, `the message was posted ${postedAt - pressedAt} ms after Send, before the ${UNDO_MS} ms were over`);
    assert.equal(sent.html, body);
    assert.deepEqual(emails(sent.to), ['sofia@studiorossi.test']);
    await waitForToast(page, 'Message sent');
    await page.waitForFunction(() => document.querySelector('#toastStack .undo-toast') === null);
    // More than the delay has passed since the first Send as well: the undone one never went out.
    assert.equal(sendRequests(guard).length, 1);
    assert.equal((await stored(mock, 'Sent', subject)).length, 1);
    assert.deepEqual(await stored(mock, 'Drafts', subject), []);
  });
});

suite('Composer in plain text', {}, (scenario) => {
  /** Settings, Mail, "Compose messages in": Plain text. A choice of the account, so it is made once and found again by the next scenario. */
  async function composeInPlainText({ page, mock, open }) {
    if ((await mock.state('preferences')).defaults.SOGoMailComposeMessageType === 'text') return;
    await open('#/settings/mail');
    await page.waitForSelector('#f-composeMessageType');
    await page.select('#f-composeMessageType', 'text');
    await page.waitForSelector('#settingsPanel [data-save]:not([disabled])');
    await press(page, '#settingsPanel [data-save]');
    await waitForToast(page, 'Settings saved.');
    await mock.waitFor('preferences', (state) => state.defaults.SOGoMailComposeMessageType === 'text');
  }

  scenario('with "Compose messages in: Plain text" the composer is a plain text box and the message is sent as text', async (context) => {
    const { page, mock, checkLayout } = context;
    const subject = 'Plain words only';
    await composeInPlainText(context);
    await openComposer(page);
    assert.equal(await page.$eval('#composeEditor', (editor) => `${editor.tagName}.${editor.className}`), 'TEXTAREA.editor plain-editor');
    assert.equal(await page.$('#editorHost .editor-tools'), null, 'no formatting toolbar');
    assert.equal(await page.$eval('#composeEditor', (editor) => editor.value), `\n\n${SIGNATURE_TEXT}`);
    await checkLayout();

    await addRecipient(page, 'to', 'priya.nair@quill.test');
    await page.type('#composeSubject', subject);
    await writeBody(page, 'No <b>markup</b> here, just text.');
    await sendNow(page);
    const sent = await waitForStored(mock, 'Sent', subject);
    assert.equal(sent.text, `No <b>markup</b> here, just text.\n\n${SIGNATURE_TEXT}`);
    assert.equal(sent.html, undefined, 'the body is text, not HTML');
    assert.deepEqual(emails(sent.to), ['priya.nair@quill.test']);
  });

  scenario('a plain text reply quotes the message with "> " and is written below the quote, above the signature', async (context) => {
    const { page, mock, open } = context;
    await composeInPlainText(context);
    const original = await inboxMessage(mock, 'Quick update on the product launch');
    await answer(page, open, original, 'reply');
    const quoted = await page.$eval('#composeEditor', (editor) => editor.value);
    assert.match(quoted, /Ethan Carter wrote:\n> Everything is moving smoothly and we are on track for launch\. The updated checklist is attached\.\n\n-- \nBest,\nDemo User$/);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'composeEditor');

    await page.keyboard.type('Thanks, got it.');
    await sendNow(page);
    const sent = await waitForStored(mock, 'Sent', 'Re: Quick update on the product launch');
    assert.ok(sent.text.endsWith(`> Everything is moving smoothly and we are on track for launch. The updated checklist is attached.\nThanks, got it.\n${SIGNATURE_TEXT}`), sent.text);
    assert.equal(sent.html, undefined);
    await mock.waitFor('mail', (state) => state.messages.find((message) => message.uid === original.uid).flags.includes('answered'));
  });
});

// ---------- the send later suggestion ----------

const MONDAY_TO_THURSDAY = [1, 2, 3, 4];
const WORKDAYS = [1, 2, 3, 4, 5];
const SATURDAY = [6];
const DAY_MS = 86_400_000;

/**
 * The next moment that is `hour`:`minute` UTC on one of `weekdays` (0 is Sunday). It is never more than a week away, so a
 * time suggested from it is still inside what the server (on the real clock) accepts for a scheduled send.
 */
function nextUtc(weekdays, hour, minute = 0) {
  const now = new Date();
  for (let days = 0; days <= 7; days += 1) {
    const candidate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days, hour, minute));
    if (candidate.getTime() > now.getTime() && weekdays.includes(candidate.getUTCDay())) return candidate.getTime();
  }
  throw new Error('no such moment in the coming week');
}

/** 08:00 UTC on the day `days` after the day of `instant`. */
const morningAfter = (instant, days) => Math.floor(instant / DAY_MS) * DAY_MS + days * DAY_MS + 8 * 3_600_000;

const scheduledStatus = (page) => page.evaluate(async () => (await fetch('/api/scheduled')).json());

/**
 * The suggestion is only made when scheduled send really works for the account, which needs the app password. It is
 * entered on Settings, Scheduled send, once for the stack.
 */
async function setUpScheduledSend(page, open) {
  if ((await scheduledStatus(page)).credential?.configured === true) return;
  await open('#/settings/scheduled-send');
  await page.waitForSelector('#schedulePassword');
  await page.type('#schedulePassword', APP_PASSWORD);
  await press(page, '[data-credential-form] button[type="submit"]');
  await page.waitForSelector('#settingsPanel .schedule-state.is-ok');
}

/**
 * Makes it `instant` in the browser, in UTC: the page is loaded again with a Date whose clock runs on from that moment.
 * Resolves when the app is back and knows whether scheduled send is ready, which the suggestion depends on.
 */
async function loadAt(page, instant) {
  await page.emulateTimezone('UTC');
  await page.evaluateOnNewDocument((fakeNow) => {
    const RealDate = Date;
    const offset = fakeNow - RealDate.now();
    window.Date = class extends RealDate {
      constructor(...parts) {
        if (parts.length === 0) super(RealDate.now() + offset);
        else super(...parts);
      }

      static now() {
        return RealDate.now() + offset;
      }
    };
  }, instant);
  const status = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/scheduled' && response.request().method() === 'GET');
  await page.reload({ waitUntil: 'load' });
  await appReady(page);
  await status;
  assert.ok(Math.abs((await page.evaluate(() => Date.now())) - instant) < 60_000, 'the browser is at the chosen time');
}

/** A new message, ready to go, with undo send off so that Send means now. */
async function readyMessage(page, subject) {
  await openComposer(page);
  await addRecipient(page, 'to', 'maya@brightside.test');
  await page.type('#composeSubject', subject);
  await writeBody(page, 'Written outside office hours.');
  await chooseUndo(page, 0);
}

const nudgeText = (page) => page.$eval('#sendNudgeHost .send-nudge-text', (node) => node.textContent);
const nudgeButtons = (page) => page.$$eval('#sendNudgeHost .send-nudge-actions button', (buttons) => buttons.map((button) => button.textContent));

suite('Send later suggestion', {}, (scenario) => {
  scenario('in working hours Send sends, without a suggestion', async ({ page, mock, open }) => {
    const subject = 'Sent at ten in the morning';
    await setUpScheduledSend(page, open);
    await loadAt(page, nextUtc(WORKDAYS, 10));
    await readyMessage(page, subject);
    await press(page, '#sendButton');
    await waitForToast(page, 'Message sent');
    await atMail(page);
    assert.ok(await waitForStored(mock, 'Sent', subject));
  });

  scenario('late in the evening Send first offers tomorrow morning; "Send now" sends the message', async ({ page, guard, mock, open, checkLayout }) => {
    const subject = 'Late, but sent now';
    await setUpScheduledSend(page, open);
    await loadAt(page, nextUtc(MONDAY_TO_THURSDAY, 22, 30));
    await readyMessage(page, subject);
    await press(page, '#sendButton');
    await page.waitForSelector('#sendNudgeHost .send-nudge[role="group"]');
    assert.equal(await nudgeText(page), 'It is late. Send tomorrow at 08:00 AM instead?');
    assert.deepEqual(await nudgeButtons(page), ['Schedule for 08:00 AM', 'Send now', 'Turn off suggestions']);
    await checkLayout();
    assert.equal(new URL(page.url()).hash, '#/compose', 'the message is still open');
    assert.equal(sendRequests(guard).length, 0, 'nothing is sent while the question is on screen');
    assert.deepEqual(await stored(mock, 'Sent', subject), []);

    await press(page, '#sendNudgeHost [data-nudge="send"]');
    await waitForToast(page, 'Message sent');
    await atMail(page);
    const sent = await waitForStored(mock, 'Sent', subject);
    assert.deepEqual(emails(sent.to), ['maya@brightside.test']);
    assert.deepEqual((await scheduledStatus(page)).jobs.filter((job) => job.summary.subject === subject), [], 'and nothing was scheduled');
  });

  scenario('"Schedule for 08:00 AM" opens the schedule dialog on that morning and the message is queued for it, not sent', async ({ page, guard, mock, open, checkLayout }) => {
    const subject = 'Late, so tomorrow morning';
    const now = nextUtc(MONDAY_TO_THURSDAY, 22, 30);
    const morning = morningAfter(now, 1);
    await setUpScheduledSend(page, open);
    await loadAt(page, now);
    await readyMessage(page, subject);
    await press(page, '#sendButton');
    await page.waitForSelector('#sendNudgeHost [data-nudge="schedule"]');
    await press(page, '#sendNudgeHost [data-nudge="schedule"]');

    await page.waitForSelector('#modalRoot .schedule-dialog');
    assert.equal(await page.$eval('#modalRoot .modal-panel h3', (node) => node.textContent), 'Schedule send');
    assert.equal(await page.$('#sendNudgeHost .send-nudge'), null, 'the suggestion is gone once it is answered');
    const day = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(morning);
    assert.equal(await page.$eval('#scheduleSummary', (node) => node.textContent), `Will be sent ${day} at 08:00 AM UTC.`);
    assert.equal(await page.$eval('#scheduleDate', (input) => input.value), new Date(morning).toISOString().slice(0, 10));
    assert.equal(await page.$eval('#scheduleTime', (input) => input.value), '08:00');
    await checkLayout();

    await press(page, '#modalRoot .form-actions .btn.primary');
    assert.match(await waitForToast(page, 'Scheduled for'), /^Scheduled for .* 08:00 AM UTC$/);
    await atMail(page);
    const jobs = (await scheduledStatus(page)).jobs.filter((job) => job.summary.subject === subject);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].sendAt, new Date(morning).toISOString());
    assert.equal(jobs[0].status, 'pending');
    assert.deepEqual(jobs[0].summary.to, ['maya@brightside.test']);
    const draft = await waitForStored(mock, 'Drafts', subject);
    assert.equal(jobs[0].draft.uid, draft.uid, 'the queued message is the draft in Drafts');
    assert.deepEqual(await stored(mock, 'Sent', subject), []);
    assert.equal(sendRequests(guard).length, 0);
  });

  scenario('at the weekend the suggestion is for Monday, and pressing Send a second time sends anyway', async ({ page, guard, mock, open }) => {
    const subject = 'Saturday thoughts';
    await setUpScheduledSend(page, open);
    await loadAt(page, nextUtc(SATURDAY, 12));
    await readyMessage(page, subject);
    await press(page, '#sendButton');
    await page.waitForSelector('#sendNudgeHost .send-nudge');
    assert.equal(await nudgeText(page), 'It is the weekend. Send on Monday at 08:00 AM instead?');
    assert.equal(sendRequests(guard).length, 0);

    await press(page, '#sendButton');
    await waitForToast(page, 'Message sent');
    await atMail(page);
    assert.ok(await waitForStored(mock, 'Sent', subject));
  });

  scenario('"Turn off suggestions" is saved with the account: Send no longer asks, until it is turned on again in Settings', async ({ page, guard, mock, open, checkLayout }) => {
    const subject = 'Early bird';
    await setUpScheduledSend(page, open);
    await loadAt(page, nextUtc(WORKDAYS, 5, 30));
    await readyMessage(page, subject);
    await press(page, '#sendButton');
    await page.waitForSelector('#sendNudgeHost .send-nudge');
    assert.equal(await nudgeText(page), 'It is early. Send today at 08:00 AM instead?');

    await press(page, '#sendNudgeHost [data-nudge="off"]');
    assert.equal(await waitForToast(page, 'Send later suggestions are off'), 'Send later suggestions are off. You can turn them on again in Settings.');
    assert.equal(await page.$('#sendNudgeHost .send-nudge'), null);
    await mock.waitFor('preferences', (state) => state.settings.AstralMail?.sendNudge?.enabled === false);
    assert.equal(new URL(page.url()).hash, '#/compose', 'turning it off does not send the message');
    assert.equal(sendRequests(guard).length, 0);
    await press(page, '#sendButton');
    await waitForToast(page, 'Message sent');
    await atMail(page);
    assert.ok(await waitForStored(mock, 'Sent', subject));

    // The next message, at the same early hour, goes out without a question.
    await readyMessage(page, `${subject} again`);
    await press(page, '#sendButton');
    await waitForToast(page, 'Message sent');
    await atMail(page);
    assert.ok(await waitForStored(mock, 'Sent', `${subject} again`));

    // Settings, Send later shows it off, and turns it on again (which also leaves the account as it was found).
    await open('#/settings/send-later');
    await page.waitForSelector('#nudgeEnabled');
    assert.equal(await page.$eval('#nudgeEnabled', (input) => input.checked), false);
    await checkLayout();
    await press(page, '#nudgeEnabled');
    await mock.waitFor('preferences', (state) => state.settings.AstralMail?.sendNudge?.enabled === true);
  });
});
