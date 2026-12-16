/**
 * Acting on mail: opening a message, the reading pane and list toolbars, the buttons that appear on a row, the select
 * menu, the Pinned section, the right-click menu, the keyboard shortcuts, the command palette and paging.
 *
 * Not covered here, and why:
 *  - Archive or Move from the right-click menu: the menu of a row has no such entries (it offers pin, star, read or
 *    unread, snooze and labels), so there is nothing to drive. Archive and Move are covered from both toolbars, the row
 *    buttons and the keyboard.
 *  - The "o" and Enter keys (open the row under the cursor): the cursor starts on the newest messages, which belong to
 *    other files (attachments, email cards); j and k are covered from a message opened with the pointer instead.
 */
import assert from 'node:assert/strict';
import { appReady, waitForToast } from './lib/app.js';
import { suite } from './lib/harness.js';
import { until } from './lib/wait.js';

const INBOX = 'INBOX';
const weekly = (number) => `Weekly report ${number}`;
const row = (uid) => `#mailList .mail-row[data-uid="${uid}"]`;
const text = (page, selector) => page.$eval(selector, (node) => node.textContent.trim());
/** A click that waits until the element is there, visible and at rest, and tries again when a redraw replaced it meanwhile. */
const click = (page, selector, options) => page.locator(selector).click(options);
const hover = (page, selector) => page.locator(selector).hover();
const hasFlag = (message, flag) => message.flags.includes(flag);

/** The uid of the one message with this subject in a folder of the mock. */
async function uidOf(mock, subject, folder = INBOX) {
  const hits = (await mock.messages(folder)).filter((message) => message.subject === subject);
  assert.equal(hits.length, 1, `one "${subject}" in ${folder}`);
  return hits[0].uid;
}

/** Waits until the mock holds the message with this subject in `folder` and nowhere else. */
function landsIn(mock, subject, folder) {
  return mock.waitFor('mail', ({ messages }) => {
    const folders = messages.filter((message) => message.subject === subject).map((message) => message.folder);
    return folders.length === 1 && folders[0] === folder;
  }, { message: `"${subject}" did not land in ${folder}` });
}

/** Waits until the message has (or has lost) a flag in the mock: "seen", "flagged". */
function flagIs(mock, uid, flag, wanted) {
  return mock.waitFor('mail', ({ messages }) => {
    const message = messages.find((entry) => entry.uid === uid);
    return message !== undefined && hasFlag(message, flag) === wanted;
  }, { message: `message ${uid} ${wanted ? 'did not get' : 'kept'} the flag ${flag}` });
}

const unreadInMock = async (mock) => (await mock.messages(INBOX)).filter((message) => !hasFlag(message, 'seen')).length;
/** Waits until the heading and the sidebar both count this many unread messages in the inbox. */
const unreadShown = (page, count) => page.waitForFunction(
  (expected) => {
    const badge = document.querySelector('#unreadBadge');
    const link = document.querySelector('#mailFolders a[href="#/mail/INBOX"]');
    if (!badge || !link) return false;
    const heading = badge.hidden ? 0 : Number.parseInt(badge.textContent, 10);
    return heading === expected && new RegExp(`Inbox\\s*${expected === 0 ? '' : expected}$`).test(link.textContent.trim());
  },
  {},
  count,
);
const counter = (page) => text(page, '#listCounter .md-count-text');
const shownUids = (page) => page.$$eval('#mailList .mail-row[data-uid]', (rows) => rows.map((node) => Number(node.dataset.uid)));
const checkedUids = (page) => page.$$eval('#mailList .mail-row.checked[aria-selected="true"]', (rows) => rows.map((node) => Number(node.dataset.uid)).sort((a, b) => a - b));
const focusedUid = (page) => page.evaluate(() => Number(document.activeElement?.closest?.('.mail-row')?.dataset.uid ?? 0));
const openSubject = (page) => page.$eval('#mailPreview', (pane) => pane.querySelector('.md-subject')?.textContent ?? null);
const subjectOpens = (page, subject) => page.waitForFunction((expected) => document.querySelector('#mailPreview .md-subject')?.textContent === expected, {}, subject);

/** Waits until a row looks as described: {unread, starred, checked}. */
function rowIs(page, uid, wanted) {
  return page.waitForFunction(
    (selector, state) => {
      const node = document.querySelector(selector);
      if (!node) return false;
      const now = { unread: node.classList.contains('unread'), starred: node.querySelector('[data-star]')?.getAttribute('aria-pressed') === 'true', checked: node.classList.contains('checked') };
      return Object.entries(state).every(([key, value]) => now[key] === value);
    },
    {},
    row(uid),
    wanted,
  );
}

const rowGone = (page, uid) => page.waitForSelector(row(uid), { hidden: true });

/** Opens a message of the list in the reading pane, with a click on its subject. */
async function openMessage(page, uid, subject) {
  await page.waitForSelector(row(uid));
  await click(page, `${row(uid)} .mail-subject`);
  await page.waitForFunction((expected, selector) => document.querySelector('#mailPreview .md-subject')?.textContent === expected && document.querySelector(selector)?.classList.contains('selected'), {}, subject, row(uid));
}

const paneIsEmpty = (page) => page.waitForFunction(() => document.querySelector('#mailPreview .pane-empty-title')?.textContent === 'Select a message to read it');
const menuLabels = (page) => page.$$eval('#mailMenu button', (buttons) => buttons.map((button) => button.textContent.trim()));

/** Clicks the entry of the open popup menu with this text. */
async function pick(page, label) {
  await page.waitForSelector('#mailMenu[role="menu"]');
  const labels = await page.$$eval('#mailMenu > button', (buttons) => buttons.map((button) => (button.getAttribute('role') === 'menuitem' ? button.textContent.trim() : null)));
  const index = labels.indexOf(label);
  assert.notEqual(index, -1, `the menu has no "${label}" entry, only: ${labels.join(', ')}`);
  await click(page, `#mailMenu > button:nth-of-type(${index + 1})`);
}

const rightClick = (page, uid) => click(page, `${row(uid)} .mail-subject`, { button: 'right' });

async function fromRowMenu(page, uid, label) {
  await rightClick(page, uid);
  await pick(page, label);
}

async function fromMessageMenu(page, label) {
  await click(page, '#mailPreview [data-act="more"]');
  await pick(page, label);
}

/** Ticks the checkbox of each row. */
async function check(page, uids) {
  for (const uid of uids) {
    await page.waitForSelector(row(uid));
    await click(page, `${row(uid)} [data-select]`);
    await rowIs(page, uid, { checked: true });
  }
}

/** A list toolbar action: its button when the toolbar has room for it, its entry in the More menu when it has not. */
async function bulk(page, kind, moreLabel) {
  const button = `#listToolbar [data-bulk="${kind}"]`;
  if (await page.$eval(button, (node) => node.offsetParent !== null)) {
    await click(page, button);
  } else {
    await click(page, '#listToolbar [data-md="more"]');
    await pick(page, moreLabel);
  }
}

/** Picks a folder in the "Move to folder" dialog and confirms. */
async function moveTo(page, label) {
  await page.waitForSelector('#modalRoot .modal-panel #pickFolder');
  assert.equal(await text(page, '#modalRoot .modal-panel h3'), 'Move to folder');
  const options = await page.$$eval('#pickFolder option', (nodes) => nodes.map((node) => ({ value: node.value, label: node.textContent })));
  assert.ok(!options.some((option) => option.label === 'Inbox'), 'the folder the message is in is not offered');
  const wanted = options.find((option) => option.label === label);
  assert.ok(wanted, `the picker offers ${label}`);
  await page.select('#pickFolder', wanted.value);
  await click(page, '#modalRoot .form-actions button.primary');
  await page.waitForSelector('#modalRoot .modal-panel', { hidden: true });
}

/** Goes to a folder and waits for a row with this subject. */
async function folderShows(page, open, hash, subject) {
  await open(hash);
  await page.waitForFunction((expected) => [...document.querySelectorAll('#mailList .mail-subject')].some((node) => node.textContent === expected), {}, subject);
}

/** Puts new mail in the inbox and has the list fetch it. Resolves to the new uids, in the order of `subjects`. */
async function deliver(page, mock, subjects) {
  for (const subject of subjects) await mock.action('deliver', { count: 1, subject });
  await click(page, '#listToolbar [data-tool="refresh"]');
  await page.waitForSelector('#listToolbar [data-tool="refresh"].is-spinning');
  assert.equal(await page.$eval('#listToolbar [data-tool="refresh"] .icon', (icon) => getComputedStyle(icon).animationName), 'spin', 'the icon itself turns, not only the button');
  await page.waitForSelector('#listToolbar [data-tool="refresh"]:not(.is-spinning)');
  const uids = [];
  for (const subject of subjects) {
    const uid = await uidOf(mock, subject);
    await page.waitForSelector(row(uid));
    uids.push(uid);
  }
  return uids;
}

async function pinsInMock(mock) {
  const { settings } = await mock.state('preferences');
  return (settings.AstralMail?.pinned ?? []).map((pin) => pin.uid);
}
const pinsAre = (mock, uids) => mock.waitFor('preferences', ({ settings }) => {
  const stored = (settings.AstralMail?.pinned ?? []).map((pin) => pin.uid).sort((a, b) => a - b);
  return JSON.stringify(stored) === JSON.stringify([...uids].sort((a, b) => a - b));
}, { message: `the saved pins did not become ${JSON.stringify(uids)}` });
const pinnedUids = (page) => page.$$eval('#pinnedRows .mail-row[data-uid]', (rows) => rows.map((node) => Number(node.dataset.uid)));
const pinnedCount = (page) => text(page, '.pinned-section .pinned-count');

async function chord(page, modifier, key) {
  await page.keyboard.down(modifier);
  await page.keyboard.press(key);
  await page.keyboard.up(modifier);
}

const paletteOptions = (page) => page.$$eval('.palette-option .palette-label', (nodes) => nodes.map((node) => node.textContent));
const paletteClosed = (page) => page.waitForSelector('.palette-panel', { hidden: true });

suite('Acting on mail', {}, (scenario) => {
  scenario('the select menu checks exactly all, none, the read, the unread, the starred or the unstarred rows', async ({ page, mock, checkLayout }) => {
    await page.waitForSelector('#mailList .mail-row[data-uid]');
    const inbox = await mock.messages(INBOX);
    const uids = (wanted) => inbox.filter(wanted).map((message) => message.uid).sort((a, b) => a - b);
    const everyone = uids(() => true);
    assert.deepEqual((await shownUids(page)).sort((a, b) => a - b), everyone, 'the whole inbox is on screen');
    const boxState = () => page.$eval('#listToolbar [data-md="check"]', (box) => box.getAttribute('aria-checked'));
    const expectSelection = async (expected, how) => {
      assert.deepEqual(await checkedUids(page), expected, `rows checked by ${how}`);
      assert.equal(await counter(page), expected.length > 0 ? `${expected.length} selected` : `${everyone.length} messages`);
      assert.equal(await boxState(), expected.length === 0 ? 'false' : expected.length === everyone.length ? 'true' : 'mixed');
    };
    const choose = async (label) => {
      await click(page, '#listToolbar [data-md="select-menu"]');
      assert.deepEqual(await menuLabels(page), ['All', 'None', 'Read', 'Unread', 'Starred', 'Unstarred']);
      await pick(page, label);
    };
    const seen = (message) => hasFlag(message, 'seen');
    const starred = (message) => hasFlag(message, 'flagged');
    assert.ok(uids(seen).length > 0 && uids((message) => !seen(message)).length > 0 && uids(starred).length > 0, 'the inbox has read, unread and starred mail');

    await expectSelection([], 'nothing yet');
    await choose('All');
    await expectSelection(everyone, 'All');
    await checkLayout();
    await choose('Read');
    await expectSelection(uids(seen), 'Read');
    await choose('Unread');
    await expectSelection(uids((message) => !seen(message)), 'Unread');
    await choose('Starred');
    await expectSelection(uids(starred), 'Starred');
    await choose('Unstarred');
    await expectSelection(uids((message) => !starred(message)), 'Unstarred');
    await choose('None');
    await expectSelection([], 'None');

    // The checkbox beside the menu: everything on screen, then nothing.
    await click(page, '#listToolbar [data-md="check"]');
    await expectSelection(everyone, 'the checkbox');
    await click(page, '#listToolbar [data-md="check"]');
    await expectSelection([], 'the checkbox again');
    await checkLayout();
  });

  scenario('opening an unread message shows it in the reading pane and marks it read', async ({ page, mock, checkLayout }) => {
    const subject = 'Contract for signature (read receipt requested)';
    const uid = await uidOf(mock, subject);
    await rowIs(page, uid, { unread: true });
    const unread = await unreadInMock(mock);
    await unreadShown(page, unread);
    assert.equal(hasFlag((await mock.messages(INBOX)).find((message) => message.uid === uid), 'seen'), false);

    await openMessage(page, uid, subject);
    assert.equal(await text(page, '#mailPreview .md-from'), 'Oliver Wright');
    assert.equal(await text(page, '#mailPreview .md-address'), '<oliver@designlab.co>');
    const frame = await page.waitForSelector('#mailPreview iframe.mail-frame');
    const sandbox = await frame.evaluate((node) => node.getAttribute('sandbox'));
    assert.ok(sandbox !== null && !/allow-scripts/.test(sandbox), `the body frame is sandboxed without scripts (${sandbox})`);
    const body = await frame.contentFrame();
    await until(async () => (await body.evaluate(() => document.body?.innerText ?? '')).includes('Please confirm that you received the attached contract.'), { message: 'the body text did not show in the frame' });

    await until(async () => {
      const [outer, inner] = [await frame.evaluate((node) => node.getBoundingClientRect().height), await body.evaluate(() => document.body.scrollHeight)];
      return outer >= inner && outer - inner < 8;
    }, { message: 'the body frame is not as tall as the message, so the message would scroll inside a box' });

    await rowIs(page, uid, { unread: false });
    await flagIs(mock, uid, 'seen', true);
    await unreadShown(page, unread - 1);
    assert.equal(await unreadInMock(mock), unread - 1);
    await checkLayout();
  });

  scenario('the reading pane stars the open message, in step with its row, and marks it unread and read', async ({ page, mock, checkLayout }) => {
    const uid = await uidOf(mock, weekly(18));
    await openMessage(page, uid, weekly(18));
    const paneStar = '#mailPreview [data-act="star"]';
    const starIs = async (wanted) => {
      await page.waitForSelector(`${paneStar}[aria-pressed="${wanted}"]`);
      await rowIs(page, uid, { starred: wanted });
      await flagIs(mock, uid, 'flagged', wanted);
    };
    await click(page, paneStar);
    await starIs(true);
    await click(page, `${row(uid)} [data-star]`);
    await starIs(false);
    await click(page, `${row(uid)} [data-star]`);
    await starIs(true);
    assert.equal(await page.$eval(paneStar, (button) => button.getAttribute('aria-label')), 'Remove star');
    await click(page, paneStar);
    await starIs(false);

    // The list loads its rows again (new mail arrived, Refresh): the open message still shares its star with the row.
    await deliver(page, mock, ['Delivered while a message is open']);
    await click(page, paneStar);
    await starIs(true);
    await click(page, `${row(uid)} [data-star]`);
    await starIs(false);

    const unread = await unreadInMock(mock);
    await unreadShown(page, unread);
    await fromMessageMenu(page, 'Mark as unread');
    await rowIs(page, uid, { unread: true });
    await flagIs(mock, uid, 'seen', false);
    await unreadShown(page, unread + 1);
    await checkLayout();
    await fromMessageMenu(page, 'Mark as read');
    await rowIs(page, uid, { unread: false });
    await flagIs(mock, uid, 'seen', true);
    await unreadShown(page, unread);
  });

  scenario('the reading pane archives, deletes, moves and reports as spam the open message', async ({ page, mock, open, checkLayout }) => {
    const leaves = async (uid) => {
      await rowGone(page, uid);
      await paneIsEmpty(page);
    };
    const archived = await uidOf(mock, weekly(17));
    await openMessage(page, archived, weekly(17));
    await click(page, '#mailPreview [data-act="archive"]');
    await waitForToast(page, 'Message archived');
    await leaves(archived);
    await landsIn(mock, weekly(17), 'Archive');
    await checkLayout();

    const deleted = await uidOf(mock, weekly(16));
    await openMessage(page, deleted, weekly(16));
    await click(page, '#mailPreview [data-act="delete"]');
    await waitForToast(page, 'Message deleted');
    await leaves(deleted);
    await landsIn(mock, weekly(16), 'Trash');

    const moved = await uidOf(mock, weekly(15));
    await openMessage(page, moved, weekly(15));
    await fromMessageMenu(page, 'Move to...');
    await page.waitForSelector('#modalRoot .modal-panel #pickFolder');
    await checkLayout();
    await moveTo(page, 'Projects / Clients');
    await waitForToast(page, 'Message moved');
    await leaves(moved);
    await landsIn(mock, weekly(15), 'Projects/Clients');

    const spam = await uidOf(mock, weekly(14));
    await openMessage(page, spam, weekly(14));
    await fromMessageMenu(page, 'Mark as spam');
    await waitForToast(page, 'Marked as spam');
    await leaves(spam);
    await landsIn(mock, weekly(14), 'Junk');

    // Each message shows in the folder it went to.
    await folderShows(page, open, '#/mail/Archive', weekly(17));
    await folderShows(page, open, '#/mail/Trash', weekly(16));
    await folderShows(page, open, '#/mail/Projects/Clients', weekly(15));
    await folderShows(page, open, '#/mail/Junk', weekly(14));
  });

  scenario('the list toolbar marks the checked rows unread and read, and stars and unstars them', async ({ page, mock, checkLayout }) => {
    const uids = [await uidOf(mock, weekly(13)), await uidOf(mock, weekly(12)), await uidOf(mock, weekly(11))];
    const all = (run) => Promise.all(uids.map(run));
    const total = (await mock.messages(INBOX)).length;
    await check(page, uids);
    assert.equal(await counter(page), '3 selected');
    assert.deepEqual(await checkedUids(page), [...uids].sort((a, b) => a - b));
    assert.equal(await page.$eval('#listToolbar [data-md="check"]', (box) => box.getAttribute('aria-checked')), 'mixed');
    await checkLayout();

    await click(page, '#listToolbar [data-bulk="unread"]');
    await all((uid) => rowIs(page, uid, { unread: true, checked: true }));
    await all((uid) => flagIs(mock, uid, 'seen', false));
    await click(page, '#listToolbar [data-bulk="read"]');
    await all((uid) => rowIs(page, uid, { unread: false, checked: true }));
    await all((uid) => flagIs(mock, uid, 'seen', true));

    await bulk(page, 'star', 'Add star');
    await all((uid) => rowIs(page, uid, { starred: true, checked: true }));
    await all((uid) => flagIs(mock, uid, 'flagged', true));
    await bulk(page, 'star', 'Remove star');
    await all((uid) => rowIs(page, uid, { starred: false, checked: true }));
    await all((uid) => flagIs(mock, uid, 'flagged', false));

    await click(page, '#listCounter [data-bulk="clear"]');
    await all((uid) => rowIs(page, uid, { checked: false }));
    assert.equal(await counter(page), `${total} messages`);
  });

  scenario('the list toolbar archives, deletes (after asking), moves and reports as spam the checked rows', async ({ page, mock, open, checkLayout }) => {
    const pair = async (first, second) => [await uidOf(mock, weekly(first)), await uidOf(mock, weekly(second))];
    const gone = (uids) => Promise.all(uids.map((uid) => rowGone(page, uid)));
    const total = (await mock.messages(INBOX)).length;

    const archived = await pair(10, 9);
    await check(page, archived);
    await click(page, '#listToolbar [data-bulk="archive"]');
    await waitForToast(page, 'Archived');
    await gone(archived);
    await landsIn(mock, weekly(10), 'Archive');
    await landsIn(mock, weekly(9), 'Archive');
    assert.equal(await counter(page), `${total - 2} messages`, 'nothing is selected any more and the count follows');

    const deleted = await pair(8, 7);
    await check(page, deleted);
    await click(page, '#listToolbar [data-bulk="delete"]');
    await page.waitForSelector('#modalRoot .modal-panel');
    assert.equal(await text(page, '#modalRoot .modal-panel h3'), 'Delete 2 messages?');
    assert.equal(await text(page, '#modalRoot .modal-message'), 'They will be moved to the trash.');
    await checkLayout();
    await click(page, '#modalRoot .form-actions button:not(.danger)');
    await page.waitForSelector('#modalRoot .modal-panel', { hidden: true });
    assert.deepEqual(await checkedUids(page), [...deleted].sort((a, b) => a - b), 'Cancel keeps the rows and the selection');
    assert.equal(await uidOf(mock, weekly(8)), deleted[0]);
    await click(page, '#listToolbar [data-bulk="delete"]');
    await page.waitForSelector('#modalRoot .form-actions button.danger');
    await click(page, '#modalRoot .form-actions button.danger');
    await gone(deleted);
    await landsIn(mock, weekly(8), 'Trash');
    await landsIn(mock, weekly(7), 'Trash');

    const moved = await pair(6, 5);
    await check(page, moved);
    await bulk(page, 'move', 'Move to folder');
    await moveTo(page, 'Projects / Astral');
    await waitForToast(page, '2 messages moved');
    await gone(moved);
    await landsIn(mock, weekly(6), 'Projects/Astral');
    await landsIn(mock, weekly(5), 'Projects/Astral');

    const spam = await pair(4, 3);
    await check(page, spam);
    await bulk(page, 'junk', 'Mark as spam');
    await waitForToast(page, 'Marked as spam');
    await gone(spam);
    await landsIn(mock, weekly(4), 'Junk');
    await landsIn(mock, weekly(3), 'Junk');
    assert.equal(await counter(page), `${total - 8} messages`);
    await folderShows(page, open, '#/mail/Projects/Astral', weekly(6));
  });

  scenario('the list toolbar acts on the open message when no row is checked, and the reading pane closes with it', async ({ page, mock }) => {
    const subject = 'Coffee on Thursday?';
    const uid = await uidOf(mock, subject);
    await openMessage(page, uid, subject);
    assert.deepEqual(await checkedUids(page), []);
    await click(page, '#listToolbar [data-bulk="unread"]');
    await rowIs(page, uid, { unread: true });
    await flagIs(mock, uid, 'seen', false);
    await click(page, '#listToolbar [data-bulk="read"]');
    await rowIs(page, uid, { unread: false });
    await flagIs(mock, uid, 'seen', true);
    await click(page, '#listToolbar [data-bulk="archive"]');
    await waitForToast(page, 'Archived');
    await rowGone(page, uid);
    await paneIsEmpty(page);
    await landsIn(mock, subject, 'Archive');
  });

  scenario('the buttons that appear on a row mark it unread and read, archive it and delete it', async ({ page, mock, checkLayout }) => {
    const toggled = await uidOf(mock, weekly(2));
    const hoverAct = async (uid, act) => {
      await hover(page, `${row(uid)} .mail-subject`);
      await page.waitForSelector(`${row(uid)} .row-hover [data-row-act="${act}"]`, { visible: true });
      return `${row(uid)} .row-hover [data-row-act="${act}"]`;
    };
    await page.waitForSelector(row(toggled));
    assert.equal(await page.$eval(`${row(toggled)} .row-hover`, (group) => getComputedStyle(group).display), 'none', 'the buttons stay away until the pointer is on the row');
    const read = await hoverAct(toggled, 'read');
    await checkLayout();
    assert.equal(await page.$eval(read, (button) => button.getAttribute('aria-label')), 'Mark as unread');
    await click(page, read);
    await rowIs(page, toggled, { unread: true });
    await flagIs(mock, toggled, 'seen', false);
    const unread = await hoverAct(toggled, 'read');
    assert.equal(await page.$eval(unread, (button) => button.getAttribute('aria-label')), 'Mark as read');
    await click(page, unread);
    await rowIs(page, toggled, { unread: false });
    await flagIs(mock, toggled, 'seen', true);
    assert.equal(await openSubject(page), null, 'a row button does not open the message');

    const archived = 'Little things that make a big difference';
    const archivedUid = await uidOf(mock, archived);
    await click(page, await hoverAct(archivedUid, 'archive'));
    await waitForToast(page, 'Archived');
    await rowGone(page, archivedUid);
    await landsIn(mock, archived, 'Archive');

    const deleted = 'Quick update on the product launch';
    const deletedUid = await uidOf(mock, deleted);
    await click(page, await hoverAct(deletedUid, 'delete'));
    await page.waitForSelector('#modalRoot .form-actions button.danger');
    assert.equal(await text(page, '#modalRoot .modal-panel h3'), 'Delete this message?');
    await click(page, '#modalRoot .form-actions button.danger');
    await rowGone(page, deletedUid);
    await landsIn(mock, deleted, 'Trash');
  });

  scenario('a pinned message moves to the Pinned section, stays there after a reload, and leaves it when unpinned', async ({ page, mock, checkLayout }) => {
    const first = await uidOf(mock, weekly(2));
    const second = await uidOf(mock, weekly(1));
    await page.waitForSelector(row(first));
    assert.equal(await page.$('.pinned-section'), null, 'no Pinned section while nothing is pinned');
    assert.deepEqual(await pinsInMock(mock), []);

    // The pin button that appears on the row.
    await hover(page, `${row(first)} .mail-subject`);
    await click(page, `${row(first)} .row-hover [data-pin]`);
    await page.waitForSelector(`#pinnedRows .mail-row[data-uid="${first}"]`);
    assert.equal(await pinnedCount(page), '1');
    assert.equal(await text(page, '.pinned-section .pinned-title'), 'Pinned');
    assert.equal(await page.$(`.mail-rows .mail-row[data-uid="${first}"]`), null, 'the pinned message is no longer among the other rows');
    assert.match(await page.$eval(row(first), (node) => node.getAttribute('aria-label')), /^Pinned\. /);
    await pinsAre(mock, [first]);
    await checkLayout();

    // The reading pane pins too.
    await openMessage(page, second, weekly(1));
    await fromMessageMenu(page, 'Pin to top');
    await page.waitForSelector(`#pinnedRows .mail-row[data-uid="${second}"]`);
    assert.equal(await pinnedCount(page), '2');
    await pinsAre(mock, [first, second]);

    await page.reload({ waitUntil: 'load' });
    await appReady(page);
    await page.waitForSelector('.pinned-section');
    assert.deepEqual((await pinnedUids(page)).sort((a, b) => a - b), [first, second].sort((a, b) => a - b));
    assert.equal(await pinnedCount(page), '2');

    // Collapsing hides the rows and keeps the count; the choice is saved with the pins.
    const head = '.pinned-section [data-pinned-toggle]';
    assert.equal(await page.$eval(head, (button) => button.getAttribute('aria-expanded')), 'true');
    await click(page, head);
    await page.waitForSelector('.pinned-section.is-collapsed');
    assert.equal(await page.$eval(head, (button) => button.getAttribute('aria-expanded')), 'false');
    assert.equal(await page.$eval('#pinnedRows', (rows) => rows.hidden && rows.childElementCount === 0), true);
    assert.equal(await pinnedCount(page), '2');
    await mock.waitFor('preferences', ({ settings }) => settings.AstralMail?.pinnedSection?.collapsed === true);
    await checkLayout();
    await click(page, head);
    await page.waitForSelector('.pinned-section:not(.is-collapsed) #pinnedRows .mail-row');
    await mock.waitFor('preferences', ({ settings }) => settings.AstralMail?.pinnedSection?.collapsed === false);

    // Unpinning: the row button, then the right-click menu.
    await hover(page, `${row(first)} .mail-subject`);
    const unpin = `${row(first)} .row-hover [data-pin]`;
    assert.equal(await page.$eval(unpin, (button) => button.getAttribute('aria-label')), 'Unpin');
    await click(page, unpin);
    await page.waitForSelector(`.mail-rows .mail-row[data-uid="${first}"]`);
    assert.equal(await pinnedCount(page), '1');
    await pinsAre(mock, [second]);
    await fromRowMenu(page, second, 'Unpin');
    await page.waitForSelector('.pinned-section', { hidden: true });
    await page.waitForSelector(`.mail-rows .mail-row[data-uid="${second}"]`);
    await pinsAre(mock, []);
  });

  scenario('the right-click menu of a row opens, closes with Escape, and its entries act on that row', async ({ page, mock, checkLayout }) => {
    const subject = 'Homepage redesign feedback';
    const uid = await uidOf(mock, subject);
    await page.waitForSelector(row(uid));
    await rightClick(page, uid);
    await page.waitForSelector('#mailMenu[role="menu"]');
    const labels = await menuLabels(page);
    assert.deepEqual(labels.slice(0, 5), ['Pin to top', 'Remove star', 'Mark as unread', 'Snooze...', 'Label as']);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Pin to top', 'the first entry has the focus');
    await checkLayout();
    await page.keyboard.press('Escape');
    assert.equal(await page.$('#mailMenu'), null);
    assert.equal(await focusedUid(page), uid, 'the focus is back on the row');
    assert.equal(await openSubject(page), null, 'a right click does not open the message');

    // Straight after Escape the menu opens again, and a click elsewhere closes it.
    await rightClick(page, uid);
    assert.notEqual(await page.$('#mailMenu'), null);
    await click(page, '#mailPreview .pane-empty-title');
    await page.waitForSelector('#mailMenu', { hidden: true });

    await fromRowMenu(page, uid, 'Mark as unread');
    await rowIs(page, uid, { unread: true });
    await flagIs(mock, uid, 'seen', false);
    await fromRowMenu(page, uid, 'Mark as read');
    await rowIs(page, uid, { unread: false });
    await flagIs(mock, uid, 'seen', true);

    await fromRowMenu(page, uid, 'Remove star');
    await rowIs(page, uid, { starred: false });
    await flagIs(mock, uid, 'flagged', false);
    await fromRowMenu(page, uid, 'Add star');
    await rowIs(page, uid, { starred: true });
    await flagIs(mock, uid, 'flagged', true);

    await fromRowMenu(page, uid, 'Pin to top');
    await page.waitForSelector(`#pinnedRows .mail-row[data-uid="${uid}"]`);
    await pinsAre(mock, [uid]);
    await fromRowMenu(page, uid, 'Unpin');
    await page.waitForSelector('.pinned-section', { hidden: true });
    await pinsAre(mock, []);

    await fromRowMenu(page, uid, 'Label as');
    await page.waitForSelector('#labelPanel[role="dialog"]');
    await checkLayout();
    await page.keyboard.press('Escape');
    await page.waitForSelector('#labelPanel', { hidden: true });
  });

  scenario('j and k move the cursor and read through the list, x checks the row under the cursor and Escape clears', async ({ page, mock }) => {
    await page.waitForSelector('#mailList .mail-row[data-uid]');
    const rows = await shownUids(page);
    const before = JSON.stringify(await mock.messages(INBOX));
    await page.keyboard.press('j');
    assert.equal(await focusedUid(page), rows[0]);
    await page.keyboard.press('j');
    assert.equal(await focusedUid(page), rows[1]);
    await page.keyboard.press('j');
    assert.equal(await focusedUid(page), rows[2]);
    await page.keyboard.press('k');
    assert.equal(await focusedUid(page), rows[1]);
    assert.equal(await openSubject(page), null, 'moving the cursor opens nothing');

    await page.keyboard.press('x');
    await rowIs(page, rows[1], { checked: true });
    assert.equal(await counter(page), '1 selected');
    assert.equal(await focusedUid(page), rows[1], 'the cursor stays on the row');
    await page.keyboard.press('j');
    await page.keyboard.press('x');
    assert.deepEqual(await checkedUids(page), [rows[1], rows[2]].sort((a, b) => a - b));
    assert.equal(await counter(page), '2 selected');
    await page.keyboard.press('x');
    assert.deepEqual(await checkedUids(page), [rows[1]]);
    await page.keyboard.press('Escape');
    assert.deepEqual(await checkedUids(page), []);
    assert.equal(await counter(page), `${rows.length} messages`);
    assert.equal(JSON.stringify(await mock.messages(INBOX)), before, 'moving and selecting change nothing on the server');

    // A message opened with the pointer is where j and k go on from, not the row the cursor was on before.
    await openMessage(page, await uidOf(mock, weekly(13)), weekly(13));
    await page.keyboard.press('j');
    await subjectOpens(page, weekly(12));
    await page.waitForSelector(`${row(await uidOf(mock, weekly(12)))}.selected`);
    await page.keyboard.press('k');
    await subjectOpens(page, weekly(13));
  });

  scenario('s stars, e archives and # deletes the message opened with the pointer, wherever the cursor was before', async ({ page, mock, checkLayout }) => {
    await page.waitForSelector('#mailList .mail-row[data-uid]');
    const subjects = ['Archive me with the e key', 'Delete me with the # key'];
    const delivered = await deliver(page, mock, subjects);
    const mine = subjects.map((subject, index) => ({ subject, uid: delivered[index] }));
    // The cursor goes to the first row; the messages opened below with the pointer are other ones.
    await page.keyboard.press('j');
    const bystander = await focusedUid(page);
    assert.equal(bystander, (await shownUids(page))[0]);
    const untouched = async () => {
      const message = (await mock.messages(INBOX)).find((entry) => entry.uid === bystander);
      assert.ok(message, 'the row the cursor was on is still in the inbox');
      assert.equal(hasFlag(message, 'flagged'), false);
    };

    const starred = await uidOf(mock, weekly(13));
    await openMessage(page, starred, weekly(13));
    await page.keyboard.press('s');
    await rowIs(page, starred, { starred: true, checked: false });
    await page.waitForSelector('#mailPreview [data-act="star"][aria-pressed="true"]');
    await flagIs(mock, starred, 'flagged', true);
    await untouched();
    await page.keyboard.press('s');
    await rowIs(page, starred, { starred: false, checked: false });
    await page.waitForSelector('#mailPreview [data-act="star"][aria-pressed="false"]');
    await flagIs(mock, starred, 'flagged', false);

    const archived = mine.find((message) => message.uid !== bystander);
    const deleted = mine.find((message) => message !== archived);
    await openMessage(page, archived.uid, archived.subject);
    const rows = await shownUids(page);
    const next = rows[rows.indexOf(archived.uid) + 1];
    await page.keyboard.press('e');
    await waitForToast(page, 'Archived');
    await rowGone(page, archived.uid);
    await paneIsEmpty(page);
    await landsIn(mock, archived.subject, 'Archive');
    await untouched();
    await page.waitForFunction((expected) => Number(document.activeElement?.dataset?.uid) === expected, {}, next);
    assert.deepEqual(await checkedUids(page), [], 'the row checked for the command is not left checked');

    await openMessage(page, deleted.uid, deleted.subject);
    await page.keyboard.press('#');
    await page.waitForSelector('#modalRoot .modal-panel');
    assert.equal(await text(page, '#modalRoot .modal-panel h3'), 'Delete this message?');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Delete', 'the answer is one key away');
    await checkLayout();
    await page.keyboard.press('Enter');
    await rowGone(page, deleted.uid);
    await paneIsEmpty(page);
    await landsIn(mock, deleted.subject, 'Trash');
  });

  scenario('c opens a new message, r answers the open one and g then i goes back to the inbox', async ({ page, mock, open, checkLayout }) => {
    await page.waitForSelector('#mailList .mail-row[data-uid]');
    await page.keyboard.press('c');
    await page.waitForFunction(() => window.location.hash === '#/compose');
    await page.waitForSelector('#composeForm #composeSubject');
    assert.equal(await page.$eval('#composeSubject', (input) => input.value), '');
    await checkLayout();

    await open('#/mail/INBOX');
    const uid = await uidOf(mock, weekly(12));
    await openMessage(page, uid, weekly(12));
    await page.keyboard.press('r');
    await page.waitForFunction((expected) => window.location.hash === expected, {}, `#/compose?action=reply&account=0&folder=INBOX&uid=${uid}`);
    await page.waitForFunction((expected) => document.querySelector('#composeSubject')?.value === expected, {}, `Re: ${weekly(12)}`);

    await open('#/mail/Sent');
    await page.waitForSelector('.mail-workspace[aria-label="Sent messages"]');
    await page.keyboard.press('g');
    await page.keyboard.press('i');
    await page.waitForFunction(() => window.location.hash === '#/mail/INBOX');
    await page.waitForSelector('.mail-workspace[aria-label="Inbox messages"] .mail-row[data-uid]');
    assert.equal(await text(page, '.page-heading h1'), 'Inbox');
  });

  scenario('? opens the list of shortcuts, and shortcut keys do nothing behind a dialog or while typing in a field', async ({ page, mock, checkLayout }) => {
    await page.waitForSelector('#mailList .mail-row[data-uid]');
    const before = JSON.stringify(await mock.messages(INBOX));
    const hash = await page.evaluate(() => window.location.hash);
    await page.keyboard.press('?');
    await page.waitForSelector('#modalRoot .modal-panel.shortcuts-panel');
    assert.equal(await text(page, '#modalRoot .modal-panel h3'), 'Keyboard shortcuts');
    const listed = await page.$$eval('#modalRoot .shortcut-row', (rows) => Object.fromEntries(rows.map((node) => [node.firstElementChild.textContent, [...node.querySelectorAll('kbd')].map((key) => key.textContent).join(' ')])));
    assert.equal(listed['Next message'], 'j');
    assert.equal(listed['Previous message'], 'k');
    assert.equal(listed['Select message'], 'x');
    assert.equal(listed['Archive'], 'e');
    assert.equal(listed['Delete'], '# Delete');
    assert.equal(listed['Star or unstar'], 's');
    assert.equal(listed['Write a new message'], 'c');
    assert.equal(listed['Reply'], 'r');
    assert.equal(listed['Inbox'], 'g i');
    assert.equal(listed['Open quick actions'], 'Ctrl or Cmd K');
    await checkLayout();
    await page.keyboard.press('c');
    await page.keyboard.press('j');
    assert.equal(await page.evaluate(() => window.location.hash), hash, 'c did not open the composer behind the dialog');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#modalRoot .modal-panel', { hidden: true });

    await click(page, '#globalSearch');
    await page.keyboard.type('jkxes#cr?gi');
    assert.equal(await page.$eval('#globalSearch', (input) => input.value), 'jkxes#cr?gi');
    assert.equal(await page.evaluate(() => window.location.hash), hash);
    assert.equal(await page.$('#modalRoot .modal-panel'), null, 'no dialog opened');
    assert.equal(await page.$('#mailMenu'), null);
    assert.deepEqual(await checkedUids(page), []);
    assert.equal(await openSubject(page), null);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'globalSearch');
    assert.equal(JSON.stringify(await mock.messages(INBOX)), before, 'nothing changed on the server');

    // Out of the field the same key is a command again.
    await page.$eval('#globalSearch', (input) => input.blur());
    await page.keyboard.press('c');
    await page.waitForFunction(() => window.location.hash === '#/compose');
  });

  scenario('Shift U and Shift I on the message page mark it unread and read, and the More menu opens afterwards', async ({ page, mock, open }) => {
    const uid = await uidOf(mock, weekly(11));
    await open(`#/mail/INBOX/${uid}`);
    await page.waitForSelector('.message-layout [data-act="more"]');
    await flagIs(mock, uid, 'seen', true);
    await chord(page, 'Shift', 'U');
    await flagIs(mock, uid, 'seen', false);
    assert.equal(await page.$('#mailMenu'), null, 'the command leaves no menu open');
    // The command went through the More menu; one click must still open it.
    await click(page, '.message-layout [data-act="more"]');
    assert.notEqual(await page.$('#mailMenu'), null, 'the More menu is open after one click');
    assert.ok((await menuLabels(page)).includes('Mark as read'));
    await page.keyboard.press('Escape');
    assert.equal(await page.$('#mailMenu'), null);
    await chord(page, 'Shift', 'I');
    await flagIs(mock, uid, 'seen', true);
  });

  scenario('the quick actions open with Ctrl or Cmd K and with their button, typing narrows them and Enter runs one', async ({ page, checkLayout }) => {
    await page.waitForSelector('#mailList .mail-row[data-uid]');
    await chord(page, 'Control', 'k');
    await page.waitForSelector('.palette-panel[role="dialog"][aria-label="Quick actions"]');
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('palette-input')), true);
    const everything = await paletteOptions(page);
    for (const label of ['Compose a new message', 'Inbox', 'Sent', 'Starred', 'Calendar', 'Archive', 'Astral', 'Display', 'Appearance']) assert.ok(everything.includes(label), `the palette lists ${label}`);
    await checkLayout();

    await page.keyboard.type('astral');
    assert.deepEqual(await paletteOptions(page), ['Astral', 'Search mail for "astral"']);
    assert.equal(await text(page, '.palette-status'), '1 result');
    const selected = () => page.$eval('.palette-option[aria-selected="true"] .palette-label', (node) => node.textContent);
    assert.equal(await selected(), 'Astral');
    await page.keyboard.press('Enter');
    await paletteClosed(page);
    await page.waitForFunction(() => window.location.hash === '#/mail/Projects/Astral');
    await page.waitForSelector('.mail-workspace[aria-label="Astral messages"] .mail-row[data-uid]');

    // Cmd K opens it too, with what was used last on top; the same keys close it.
    await chord(page, 'Meta', 'k');
    await page.waitForSelector('.palette-panel');
    assert.equal(await text(page, '.palette-group'), 'Recent');
    assert.equal((await paletteOptions(page))[0], 'Astral');
    await chord(page, 'Meta', 'k');
    await paletteClosed(page);
    assert.equal(await page.evaluate(() => window.location.hash), '#/mail/Projects/Astral');

    // The button in the top bar, the arrow keys, and a settings section.
    await click(page, '[data-palette-open][aria-label="Quick actions"]');
    await page.waitForSelector('.palette-panel');
    await page.keyboard.type('appearance');
    const options = await paletteOptions(page);
    assert.equal(options[0], 'Appearance');
    assert.equal(options.at(-1), 'Search mail for "appearance"');
    await page.keyboard.press('ArrowDown');
    assert.equal(await selected(), options[1]);
    await page.keyboard.press('ArrowUp');
    assert.equal(await selected(), 'Appearance');
    await page.keyboard.press('Enter');
    await paletteClosed(page);
    await page.waitForFunction(() => window.location.hash === '#/settings/appearance');
    await appReady(page);
    await page.waitForSelector('.settings-nav-link[aria-current="page"][data-section-link="appearance"]');
    assert.match(await text(page, '#settingsPanel'), /^Appearance/);
    await checkLayout();
  });

  scenario('"Search mail for" in the quick actions searches the inbox from anywhere, and Escape, the close button or a click beside them close them', { route: '#/settings/appearance' }, async ({ page, mock, checkLayout }) => {
    await page.waitForSelector('#settingsPanel');
    await chord(page, 'Control', 'k');
    await page.waitForSelector('.palette-panel');
    const query = 'Weekly report 1';
    await page.keyboard.type(query);
    assert.deepEqual(await paletteOptions(page), [`Search mail for "${query}"`]);
    assert.equal(await text(page, '.palette-status'), 'No matching actions. You can search mail instead.');
    assert.equal(await text(page, '.palette-empty'), `No actions or folders match "${query}".`);
    await page.keyboard.press('Enter');
    await paletteClosed(page);
    await page.waitForFunction(() => window.location.hash === '#/mail/INBOX');
    const expected = (await mock.messages(INBOX)).filter((message) => message.subject.includes(query)).map((message) => message.subject).sort();
    assert.ok(expected.length > 0, 'the search has something to find');
    await page.waitForFunction((count) => document.querySelector('#globalSearch')?.value !== '' && document.querySelectorAll('#mailList .mail-row[data-uid]').length === count, {}, expected.length);
    assert.deepEqual((await page.$$eval('#mailList .mail-subject', (nodes) => nodes.map((node) => node.textContent))).sort(), expected);
    assert.equal(await page.$eval('#globalSearch', (input) => input.value), query);
    assert.equal(await counter(page), `${expected.length} ${expected.length === 1 ? 'message' : 'messages'}`);
    await checkLayout();

    const hash = await page.evaluate(() => window.location.hash);
    const button = '[data-palette-open]';
    await click(page, button);
    await page.waitForSelector('.palette-panel');
    await page.keyboard.type('sent');
    assert.equal((await paletteOptions(page))[0], 'Sent');
    await page.keyboard.press('Escape');
    await paletteClosed(page);
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-palette-open')), true, 'the focus is back on the button');

    await click(page, button);
    await page.waitForSelector('.palette-panel');
    assert.equal(await page.$eval('.palette-input', (input) => input.value), '', 'it opens empty again');
    await click(page, '.palette-close');
    await paletteClosed(page);

    await click(page, button);
    await page.waitForSelector('.palette-panel');
    await page.mouse.click(5, 450);
    await paletteClosed(page);
    assert.equal(await page.evaluate(() => window.location.hash), hash);
    assert.equal(await openSubject(page), null);
  });

  scenario('going back to the inbox while Settings is still loading shows the inbox', { route: '#/mail/Sent' }, async ({ page, checkLayout }) => {
    await page.waitForSelector('.mail-workspace[aria-label="Sent messages"]');
    // Two route changes one right after the other, as two quick clicks in the sidebar make them.
    await page.evaluate(() => new Promise((resolve) => {
      window.location.hash = '#/settings/display';
      window.setTimeout(() => {
        window.location.hash = '#/mail/INBOX';
        resolve();
      }, 0);
    }));
    await page.waitForSelector('.mail-workspace[aria-label="Inbox messages"] .mail-row[data-uid]');
    await appReady(page);
    assert.equal(await page.$('.settings-shell'), null, 'Settings did not draw over the inbox');
    assert.equal(await text(page, '.page-heading h1'), 'Inbox');
    await checkLayout();
  });
});

suite('A long inbox', { env: { MOCK_BIGMAILBOX: '1' } }, (scenario) => {
  scenario('the list shows fifty rows at a time, with the count and the older and newer buttons', async ({ page, mock, checkLayout }) => {
    const total = (await mock.messages(INBOX)).length;
    assert.ok(total > 100, `the big mailbox has more than two pages (${total})`);
    const rowsShown = (count) => page.waitForFunction((expected) => document.querySelectorAll('#mailList .mail-rows .mail-row[data-uid]').length === expected && document.querySelector('#mailList .mail-row.skeleton') === null, {}, count);
    const disabled = (which) => page.$eval(`#listCounter [data-md="${which}"]`, (button) => button.disabled);
    await rowsShown(50);
    assert.equal(await counter(page), `1-50 of ${total}`);
    assert.equal(await text(page, '#listFooter'), `Showing 50 of ${total}`);
    assert.equal(await disabled('newer'), true);
    assert.equal(await disabled('older'), false);
    await checkLayout();

    await click(page, '#listCounter [data-md="older"]');
    await rowsShown(100);
    assert.equal(await counter(page), `1-100 of ${total}`);
    assert.equal(await disabled('newer'), false);
    assert.ok((await page.$eval('#mailList', (list) => list.scrollTop)) > 0, 'the list moved on to the rows that were added');
    await checkLayout();

    // Select all takes the rows on screen, not the whole folder.
    await click(page, '#listToolbar [data-md="check"]');
    assert.equal(await counter(page), '100 selected');
    assert.equal((await checkedUids(page)).length, 100);
    await click(page, '#listCounter [data-bulk="clear"]');
    assert.equal(await counter(page), `1-100 of ${total}`);

    await click(page, '#listCounter [data-md="newer"]');
    await rowsShown(50);
    assert.equal(await counter(page), `1-50 of ${total}`);
    assert.equal(await page.$eval('#mailList', (list) => list.scrollTop), 0);
    assert.equal(await disabled('newer'), true);
  });
});
