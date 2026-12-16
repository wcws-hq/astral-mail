/**
 * The folder tree in the sidebar: creating, renaming, moving and deleting folders, branches that stay open, folder colors,
 * the "Show or hide folders" dialog, the folder menu (mark all as read, empty Trash and Spam, sharing), and a mailbox
 * with very many nested folders (MOCK_DEEPFOLDERS=1): expand and collapse all, the filter box, awkward names, hidden
 * (unsubscribed) folders, the Archive target, unread counts, deep links and the layout of a deep tree.
 *
 * Not covered: dragging messages onto folders. The app has no drag and drop for messages (only the calendar, the filter
 * list and the composer's file drop handle drag events), so there is nothing to drive.
 */
import assert from 'node:assert/strict';
import { appReady, waitForToast } from './lib/app.js';
import { PHONE, suite } from './lib/harness.js';
import { until } from './lib/wait.js';

const NAV = '#mailFolders';
const PANEL = '#modalRoot .modal-panel[role="dialog"]';
const SUBMIT = `${PANEL} .form-actions button.primary`;
const CONFIRM = `${PANEL} .form-actions button.danger`;
const CANCEL = `${PANEL} .form-actions button:not(.primary):not(.danger)`;
const MANAGE = `${NAV} .nav-sub-label [data-manage-folders="0"]`;
const FILTER = `${NAV} [data-folder-filter="0"]`;
/** The names the app shows for the system folders (web/js/views/mail/folders.js). */
const SYSTEM_NAMES = { inbox: 'Inbox', draft: 'Drafts', sent: 'Sent', junk: 'Spam', trash: 'Trash', templates: 'Templates' };
const DEEPEST = 'Inbox / Clients / Acme Corp / Projects / Website redesign / Assets / Raw files';
const DEEPEST_HASH = '#/mail/INBOX/Clients/Acme%20Corp/Projects/Website%20redesign/Assets/Raw%20files';

/** A folder's row in the sidebar, found by its tooltip: the names of the folder and everything above it ("Inbox / Receipts"). */
const row = (trail) => `${NAV} .nav-folder:has(> .nav-link[title=${JSON.stringify(trail)}])`;
const link = (trail) => `${row(trail)} > a.nav-link`;
const toggle = (trail) => `${row(trail)} > .tree-toggle`;
const hash = (page) => page.evaluate(() => window.location.hash);
const exists = async (page, selector) => (await page.$(selector)) !== null;
const gone = (page, selector) => page.waitForSelector(selector, { hidden: true });
const text = (page, selector) => page.$eval(selector, (node) => node.textContent.trim());

/** The trail of every folder row the sidebar shows, top to bottom. */
const shownTrails = (page) => page.$$eval(`${NAV} .nav-account .nav-link[title]`, (nodes) => nodes.map((node) => node.title));

/**
 * The mock's calendar has an event whose reminder pops up in the lower left corner about a minute after the stack
 * starts, where it can cover the end of a folder menu. It is dismissed with its own button, as a person would.
 */
async function dismissReminders(page) {
  while ((await page.$('#alarmStack [data-alarm-dismiss]')) !== null) await page.locator('#alarmStack [data-alarm-dismiss]').click();
}

/** Clicks something in the sidebar after bringing it to the middle of the list, clear of the headers that stick to its top. */
async function press(page, selector) {
  await dismissReminders(page);
  await page.waitForSelector(selector);
  await page.$eval(selector, (node) => node.scrollIntoView({ block: 'center' }));
  await page.locator(selector).click();
}

/**
 * Opens a menu with `openMenu` and clicks its entry `label`. When a reminder popped up over the entry in the meantime,
 * the menu is closed, the reminder dismissed and the menu opened again.
 */
async function chooseFromMenu(page, openMenu, label) {
  for (;;) {
    await dismissReminders(page);
    await openMenu();
    await page.waitForSelector('#mailMenu > button[role="menuitem"]');
    const labels = await page.$$eval('#mailMenu > button', (items) => items.map((item) => item.textContent.trim()));
    assert.ok(labels.includes(label), `the menu has an entry "${label}" (it has ${labels.join(', ')})`);
    const item = `#mailMenu > button:nth-of-type(${labels.indexOf(label) + 1})`;
    const covered = await page.$eval(item, (button) => {
      const box = button.getBoundingClientRect();
      return Boolean(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest('#alarmStack'));
    });
    if (!covered) {
      await page.locator(item).click();
      return;
    }
    await page.keyboard.press('Escape');
    await gone(page, '#mailMenu');
  }
}

/** Opens the actions menu of a folder (the button that shows when the pointer is on its row) and chooses an entry. */
function folderMenu(page, trail, label) {
  return chooseFromMenu(page, async () => {
    await page.waitForSelector(row(trail));
    await page.$eval(row(trail), (node) => node.scrollIntoView({ block: 'center' }));
    await page.locator(`${row(trail)} > .nav-link`).hover();
    await page.locator(`${row(trail)} > .folder-more`).click();
  }, label);
}

/** Chooses an entry of the folder section's more menu. */
function sectionMenu(page, label) {
  return chooseFromMenu(page, () => press(page, `${NAV} [data-section-menu="0"]`), label);
}

const dialogTitle = (page) => text(page, `${PANEL} h3`);
const dialogClosed = (page) => page.waitForFunction(() => document.querySelector('#modalRoot .modal-panel') === null);

/** Replaces the text of the folder name dialog. */
async function typeName(page, name) {
  await page.waitForSelector('#folderNameInput');
  await page.focus('#folderNameInput');
  await page.$eval('#folderNameInput', (input) => input.select());
  await page.keyboard.type(name);
}

async function submitName(page, name, toast) {
  await typeName(page, name);
  await page.locator(SUBMIT).click();
  await waitForToast(page, toast);
  await dialogClosed(page);
}

/** Opens or closes a branch with its arrow, unless it already is that way. */
async function setBranch(page, trail, open) {
  await page.waitForSelector(toggle(trail));
  if ((await page.$eval(toggle(trail), (button) => button.getAttribute('aria-expanded'))) !== String(open)) await press(page, toggle(trail));
  await page.waitForSelector(`${toggle(trail)}[aria-expanded="${open}"]`);
}

/** Opens a folder from the sidebar and waits until its list (or its empty state) is drawn. */
async function openFolder(page, trail) {
  await press(page, link(trail));
  await page.waitForSelector(`${row(trail)}.is-active`);
  const name = trail.split(' / ').at(-1);
  await page.waitForFunction(
    (label) => document.querySelector('#view .mail-workspace')?.getAttribute('aria-label') === label && document.querySelector('#mailList .mail-row, #mailList .empty-state') !== null,
    {},
    `${name} messages`,
  );
}

const subjects = (page) => page.$$eval('#mailList .mail-row .mail-subject', (nodes) => nodes.map((node) => node.textContent.trim()));

/** Waits until the open list shows exactly these subjects (in any order). */
async function listShows(page, expected) {
  const wanted = [...expected].sort();
  await until(async () => JSON.stringify((await subjects(page)).sort()) === JSON.stringify(wanted), { message: `the list did not show ${JSON.stringify(wanted)}` });
}

async function openManage(page, opener = MANAGE) {
  await press(page, opener);
  await page.waitForSelector(`${PANEL} .manage-list li`);
}

async function closeManage(page) {
  await page.locator(SUBMIT).click();
  await dialogClosed(page);
}

const folderPaths = async (mock) => (await mock.state('mail')).folders.map((folder) => folder.path);
const colorsInMock = async (mock) => (await mock.state('preferences')).settings.AstralMail?.folderColors ?? {};
const unread = (messages) => messages.filter((message) => !message.flags.includes('seen')).length;

/** "Inbox / Clients / Acme Corp" for a path of the mock, the way the app names a folder and the folders above it. */
function trailOf(folders, path) {
  const known = new Map(folders.map((folder) => [folder.path, folder]));
  const parts = path.split('/');
  return parts
    .map((part, index) => {
      const folder = known.get(parts.slice(0, index + 1).join('/'));
      return SYSTEM_NAMES[folder?.type] ?? folder?.name ?? part;
    })
    .join(' / ');
}

/** What SOGo lists when "show subscribed mailboxes only" is on: the subscribed folders and the system folders. */
const listed = (folders) => folders.filter((folder) => folder.subscribed || folder.type !== 'folder');

/** Nothing in the sidebar is wider than it: no sideways scroll in the list, and no row sticking out of it. */
async function assertSidebarFits(page) {
  const problem = await page.evaluate((nav) => {
    const scroller = document.querySelector(nav).closest('.nav-scroller');
    if (scroller.scrollWidth - scroller.clientWidth > 1) return `the folder list scrolls sideways: ${scroller.scrollWidth}px of content in ${scroller.clientWidth}px`;
    const edge = scroller.getBoundingClientRect().right + 1;
    const wide = [...document.querySelectorAll(`${nav} .nav-folder`)].find((entry) => entry.getBoundingClientRect().right > edge);
    return wide ? `the row "${wide.textContent.trim()}" is wider than the sidebar` : null;
  }, NAV);
  assert.equal(problem, null);
}

/** Whether a row is inside the visible part of the sidebar list. */
const rowInView = (page, trail) =>
  page.evaluate((selector) => {
    const entry = document.querySelector(selector);
    if (!entry) return false;
    const box = entry.closest('.nav-scroller').getBoundingClientRect();
    const at = entry.getBoundingClientRect();
    return at.top >= box.top && at.bottom <= box.bottom;
  }, row(trail));

suite('Folders', {}, (scenario) => {
  scenario('a new top-level folder appears in the tree, can be opened and exists on the server', async ({ page, mock, checkLayout }) => {
    await press(page, `${NAV} [data-new-folder="0"]`);
    await page.waitForSelector('#folderNameInput');
    assert.equal(await dialogTitle(page), 'New folder');

    // A name the mail server cannot take is refused in the dialog, and nothing is created.
    await typeName(page, 'Suppliers/2026');
    await page.locator(SUBMIT).click();
    await page.waitForFunction(() => document.querySelector('#modalRoot .modal-error')?.textContent.includes('Folder names cannot be empty or contain slashes.'));
    assert.equal((await folderPaths(mock)).some((path) => path.startsWith('Suppliers')), false);

    await submitName(page, 'Suppliers', 'Folder created');
    await page.waitForSelector(link('Suppliers'));
    assert.deepEqual((await mock.state('mail')).folders.find((folder) => folder.path === 'Suppliers'), { path: 'Suppliers', type: 'folder', name: 'Suppliers', subscribed: true });
    // It is listed with the person's own folders, below the FOLDERS heading.
    assert.equal(await page.$eval(row('Suppliers'), (entry, nav) => Boolean(document.querySelector(`${nav} .nav-sub-label`).compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING), NAV), true);

    await openFolder(page, 'Suppliers');
    assert.equal(await hash(page), '#/mail/Suppliers');
    assert.equal(await text(page, '#mailList .empty-state b'), 'This folder is empty');
    await checkLayout();
  });

  scenario('a subfolder can be created under a folder and under the Inbox, and the branch opens to show it', async ({ page, mock, checkLayout }) => {
    await sectionMenu(page, 'New folder');
    await submitName(page, 'Clients', 'Folder created');
    await page.waitForSelector(link('Clients'));
    assert.equal(await exists(page, toggle('Clients')), false, 'a folder without subfolders has no arrow');

    await folderMenu(page, 'Clients', 'New subfolder');
    await page.waitForSelector('#folderNameInput');
    assert.equal(await dialogTitle(page), 'New subfolder');
    await submitName(page, 'Acme', 'Folder created');
    await page.waitForSelector(link('Clients / Acme'));
    assert.equal(await page.$eval(toggle('Clients'), (button) => button.getAttribute('aria-expanded')), 'true');

    await folderMenu(page, 'Inbox', 'New subfolder');
    await submitName(page, 'Travel', 'Folder created');
    await page.waitForSelector(link('Inbox / Travel'));
    assert.equal(await page.$eval(toggle('Inbox'), (button) => button.getAttribute('aria-expanded')), 'true');

    const paths = await folderPaths(mock);
    for (const path of ['Clients', 'Clients/Acme', 'INBOX/Travel']) assert.ok(paths.includes(path), `${path} exists on the server`);
    // The branches that were opened to show the new folders are remembered.
    await mock.waitFor('preferences', (state) => ['/0/folderClients', '/0/folderINBOX'].every((id) => (state.settings.Mail?.ExpandedFolders ?? []).includes(id)));

    await openFolder(page, 'Inbox / Travel');
    assert.equal(await hash(page), '#/mail/INBOX/Travel');
    await openFolder(page, 'Clients / Acme');
    assert.equal(await hash(page), '#/mail/Clients/Acme');
    assert.equal(await exists(page, '#mailList .empty-state'), true);
    await checkLayout();
  });

  scenario('renaming a folder changes it in the tree and on the server, keeps its mail and stays in the folder', async ({ page, mock }) => {
    await setBranch(page, 'Projects', true);
    await openFolder(page, 'Projects / Clients');
    await listShows(page, ['Invoice 1042']);

    await folderMenu(page, 'Projects / Clients', 'Rename');
    await page.waitForSelector('#folderNameInput');
    assert.equal(await dialogTitle(page), 'Rename folder');
    assert.equal(await page.$eval('#folderNameInput', (input) => input.value), 'Clients');
    await submitName(page, 'Customers', 'Folder renamed');

    await page.waitForSelector(`${row('Projects / Customers')}.is-active`);
    assert.equal(await exists(page, row('Projects / Clients')), false);
    await page.waitForFunction(() => window.location.hash === '#/mail/Projects/Customers');
    await listShows(page, ['Invoice 1042']);
    const paths = await folderPaths(mock);
    assert.ok(paths.includes('Projects/Customers'));
    assert.equal(paths.includes('Projects/Clients'), false);
    assert.deepEqual((await mock.messages('Projects/Customers')).map((message) => message.subject), ['Invoice 1042']);
  });

  scenario('Move to puts a folder under another parent, chosen from a list of whole paths', async ({ page, mock, checkLayout }) => {
    await setBranch(page, 'Archive', true);
    await folderMenu(page, 'Archive / 2025', 'Move to...');
    await page.waitForSelector('#moveParent');
    assert.equal(await dialogTitle(page), 'Move 2025');
    // A mailbox with few folders has no filter box, and the choices are there all the same.
    assert.equal(await exists(page, `${PANEL} [data-option-filter]`), false);
    const choices = await page.$$eval('#moveParent option', (options) => options.map((option) => option.textContent));
    for (const choice of ['Inbox', 'Inbox / Receipts', 'Archive', 'Projects', 'Projects / Astral', 'Trash']) assert.ok(choices.includes(choice), `${choice} is offered`);
    for (const choice of ['Archive / 2025', 'Sent', 'Drafts', 'Spam']) assert.equal(choices.includes(choice), false, `${choice} is not offered`);
    await checkLayout();

    await page.select('#moveParent', 'Projects');
    await page.locator(SUBMIT).click();
    await waitForToast(page, 'Folder moved');
    await dialogClosed(page);
    await gone(page, row('Archive / 2025'));
    assert.equal(await exists(page, toggle('Archive')), false, 'Archive has no subfolders left');
    await setBranch(page, 'Projects', true);
    await page.waitForSelector(link('Projects / 2025'));

    const paths = await folderPaths(mock);
    assert.ok(paths.includes('Projects/2025'));
    assert.equal(paths.includes('Archive/2025'), false);
    await openFolder(page, 'Projects / 2025');
    assert.equal(await hash(page), '#/mail/Projects/2025');
  });

  scenario('deleting a folder asks first, then moves it with its subfolders to the trash and leaves the deleted folder', async ({ page, mock }) => {
    await press(page, `${NAV} [data-new-folder="0"]`);
    await submitName(page, 'Temp', 'Folder created');
    await folderMenu(page, 'Temp', 'New subfolder');
    await submitName(page, 'Inner', 'Folder created');
    await page.waitForSelector(link('Temp / Inner'));
    await openFolder(page, 'Temp');

    await folderMenu(page, 'Temp', 'Delete folder');
    await page.waitForSelector(CONFIRM);
    assert.equal(await dialogTitle(page), 'Delete Temp?');
    assert.match(await text(page, `${PANEL} .modal-message`), /The folder and its subfolders move to the trash folder/);
    await page.locator(CANCEL).click();
    await dialogClosed(page);
    assert.equal(await exists(page, row('Temp')), true, 'Cancel keeps the folder');
    assert.ok((await folderPaths(mock)).includes('Temp'));

    await folderMenu(page, 'Temp', 'Delete folder');
    await page.waitForSelector(CONFIRM);
    await page.locator(CONFIRM).click();
    await waitForToast(page, 'Folder deleted');
    await gone(page, row('Temp'));
    await gone(page, row('Temp / Inner'));
    await page.waitForFunction(() => window.location.hash === '#/mail/INBOX');
    const paths = await folderPaths(mock);
    assert.equal(paths.some((path) => path === 'Temp' || path.startsWith('Temp/')), false);
    assert.ok(paths.includes('Trash/Temp') && paths.includes('Trash/Temp/Inner'), 'the folder and its subfolder are in the trash');

    await setBranch(page, 'Trash', true);
    await page.waitForSelector(link('Trash / Temp'));
  });

  scenario('an opened branch is still open after a reload and a closed one still closed (SOGo ExpandedFolders)', async ({ page, mock }) => {
    const remembered = (wanted) => mock.waitFor('preferences', (state) => (state.settings.Mail?.ExpandedFolders ?? []).includes('/0/folderProjects') === wanted);
    await setBranch(page, 'Projects', false);
    await remembered(false);
    assert.equal(await exists(page, row('Projects / Astral')), false);

    await press(page, toggle('Projects'));
    await page.waitForSelector(link('Projects / Astral'));
    assert.equal(await page.$eval(toggle('Projects'), (button) => `${button.getAttribute('aria-expanded')} ${button.getAttribute('aria-label')}`), 'true Collapse Projects');
    await remembered(true);
    await page.reload();
    await appReady(page);
    await page.waitForSelector(link('Projects / Astral'));
    assert.equal(await page.$eval(toggle('Projects'), (button) => button.getAttribute('aria-expanded')), 'true');

    await press(page, toggle('Projects'));
    await gone(page, row('Projects / Astral'));
    assert.equal(await page.$eval(toggle('Projects'), (button) => `${button.getAttribute('aria-expanded')} ${button.getAttribute('aria-label')}`), 'false Expand Projects');
    await remembered(false);
    await page.reload();
    await appReady(page);
    await page.waitForSelector(`${toggle('Projects')}[aria-expanded="false"]`);
    assert.equal(await exists(page, row('Projects / Astral')), false);
  });

  scenario('a folder color shows in the sidebar, is kept in the mail settings across a reload and can be cleared', async ({ page, mock, checkLayout }) => {
    const dot = `${row('Inbox / Receipts')} .folder-dot`;
    await setBranch(page, 'Inbox', true);
    assert.equal(await exists(page, dot), false);

    await folderMenu(page, 'Inbox / Receipts', 'Folder color...');
    await page.waitForSelector(`${PANEL} .swatches`);
    assert.equal(await dialogTitle(page), 'Color for Receipts');
    assert.deepEqual(
      await page.$$eval(`${PANEL} .swatch`, (swatches) => swatches.map((swatch) => swatch.getAttribute('aria-label'))),
      ['No color', 'Red', 'Orange', 'Amber', 'Green', 'Teal', 'Blue', 'Indigo', 'Violet', 'Pink', 'Slate'],
    );
    assert.equal(await page.$eval(`${PANEL} .swatch[data-color="none"]`, (swatch) => swatch.getAttribute('aria-checked')), 'true');
    await checkLayout();
    await page.locator(`${PANEL} .swatch[data-color="teal"]`).click();
    await dialogClosed(page);

    await page.waitForSelector(`${dot}[data-fc="teal"]`);
    const painted = await page.$eval(dot, (node) => ({ color: getComputedStyle(node).backgroundColor, width: node.getBoundingClientRect().width }));
    assert.notEqual(painted.color, 'rgba(0, 0, 0, 0)');
    assert.ok(painted.width > 0, 'the dot is visible');
    // SOGo has no folder colors: the app keeps them in its own part of the SOGo settings.
    await mock.waitFor('preferences', (state) => state.settings.AstralMail?.folderColors?.['INBOX/Receipts'] === 'teal');

    await page.reload();
    await appReady(page);
    await page.waitForSelector(`${dot}[data-fc="teal"]`);

    await folderMenu(page, 'Inbox / Receipts', 'Folder color...');
    await page.waitForSelector(`${PANEL} .swatch[data-color="teal"][aria-checked="true"]`);
    await page.locator(`${PANEL} .swatch[data-color="none"]`).click();
    await dialogClosed(page);
    await gone(page, dot);
    await mock.waitFor('preferences', (state) => !Object.hasOwn(state.settings.AstralMail?.folderColors ?? {}, 'INBOX/Receipts'));
  });

  scenario('a color chosen in Show or hide folders follows the folder when it is renamed', async ({ page, mock }) => {
    await openManage(page);
    const item = `${PANEL} .manage-list li[title="Newsletters"]`;
    await page.locator(`${item} [data-color-toggle]`).click();
    await page.waitForSelector(`${item} .manage-swatches .swatch[data-color="violet"]`);
    await page.locator(`${item} .manage-swatches .swatch[data-color="violet"]`).click();
    await page.waitForSelector(`${item} .folder-dot[data-fc="violet"]`);
    await closeManage(page);
    await page.waitForSelector(`${row('Newsletters')} .folder-dot[data-fc="violet"]`);
    await mock.waitFor('preferences', (state) => state.settings.AstralMail?.folderColors?.Newsletters === 'violet');

    await folderMenu(page, 'Newsletters', 'Rename');
    await submitName(page, 'Bulletins', 'Folder renamed');
    await page.waitForSelector(`${row('Bulletins')} .folder-dot[data-fc="violet"]`);
    assert.equal(await exists(page, row('Newsletters')), false);
    await mock.waitFor('preferences', (state) => state.settings.AstralMail?.folderColors?.Bulletins === 'violet');
    assert.equal(Object.hasOwn(await colorsInMock(mock), 'Newsletters'), false, 'no color is left behind under the old name');
    assert.ok((await folderPaths(mock)).includes('Bulletins'));
  });

  scenario('Show or hide folders lists every folder with its parents and a switch that subscribes and unsubscribes it', async ({ page, mock, checkLayout }) => {
    await setBranch(page, 'Projects', true);
    const { folders } = await mock.state('mail');
    const off = folders.filter((folder) => !folder.subscribed).length;
    const count = (switchedOff) => `${folders.length} folders, ${switchedOff} switched off`;
    const astral = `${PANEL} [data-subscribe="Projects/Astral"]`;

    await openManage(page);
    assert.equal(await dialogTitle(page), 'Folders in demo@example.test');
    assert.match(await text(page, `${PANEL} .modal-message`), /^Every folder is shown in the folder list now\./);
    assert.deepEqual((await page.$$eval(`${PANEL} .manage-list li`, (items) => items.map((item) => item.title))).sort(), folders.map((folder) => trailOf(folders, folder.path)).sort());
    assert.equal(await text(page, `${PANEL} .manage-list li[title="Projects / Astral"] .manage-parent`), 'Projects');
    assert.equal(await exists(page, `${PANEL} .manage-list li[title="Projects"] .manage-parent`), false);
    assert.equal(await page.$eval(astral, (input) => input.getAttribute('aria-label')), 'Show Astral in Projects');
    assert.equal(await text(page, `${PANEL} [data-manage-count]`), count(off));
    assert.ok(folders.length <= 20);
    assert.equal(await exists(page, `${PANEL} [data-manage-filter]`), false, 'a short list has no filter box');
    await checkLayout();

    await page.locator(astral).click();
    await mock.waitFor('mail', (state) => state.folders.find((folder) => folder.path === 'Projects/Astral').subscribed === false);
    await page.waitForFunction((selector, wanted) => document.querySelector(selector).textContent === wanted, {}, `${PANEL} [data-manage-count]`, count(off + 1));
    await closeManage(page);
    // The folder list is not limited to subscribed folders here, so the folder stays in the sidebar.
    await page.waitForSelector(link('Projects / Astral'));

    await openManage(page);
    assert.equal(await page.$eval(astral, (input) => input.checked), false);
    await page.locator(astral).click();
    await mock.waitFor('mail', (state) => state.folders.find((folder) => folder.path === 'Projects/Astral').subscribed === true);
    await page.waitForFunction((selector, wanted) => document.querySelector(selector).textContent === wanted, {}, `${PANEL} [data-manage-count]`, count(off));
    await closeManage(page);
  });

  scenario('Mark all as read clears the unread count of a folder, its rows and the flags on the server', async ({ page, mock }) => {
    const before = unread(await mock.messages('INBOX'));
    assert.ok(before > 0);
    const badge = `${link('Inbox')} .nav-count`;
    await page.waitForFunction((selector, wanted) => document.querySelector(selector)?.textContent === wanted, {}, badge, String(before));
    await page.waitForSelector('#mailList .mail-row.unread');

    await folderMenu(page, 'Inbox', 'Mark all as read');
    await waitForToast(page, 'All messages marked as read');
    await gone(page, badge);
    await gone(page, '#mailList .mail-row.unread');
    assert.equal(unread(await mock.messages('INBOX')), 0);

    await page.reload();
    await appReady(page);
    await page.waitForSelector('#mailList .mail-row');
    assert.equal(await exists(page, '#mailList .mail-row.unread'), false);
    assert.equal(await exists(page, badge), false);
  });

  scenario('Empty trash and Empty spam delete every message of the folder after a confirmation', async ({ page, mock }) => {
    await openFolder(page, 'Trash');
    await listShows(page, ['Old product release notes']);
    await folderMenu(page, 'Trash', 'Empty trash');
    await page.waitForSelector(CONFIRM);
    assert.equal(await dialogTitle(page), 'Empty Trash?');
    assert.equal(await text(page, `${PANEL} .modal-message`), 'Every message in this folder will be deleted permanently.');
    await page.locator(CANCEL).click();
    await dialogClosed(page);
    assert.equal((await mock.messages('Trash')).length, 1, 'Cancel deletes nothing');

    await folderMenu(page, 'Trash', 'Empty trash');
    await page.waitForSelector(CONFIRM);
    await page.locator(CONFIRM).click();
    await waitForToast(page, 'Trash emptied');
    await page.waitForSelector('#mailList .empty-state');
    assert.equal((await mock.messages('Trash')).length, 0);

    const spamBadge = `${link('Spam')} .nav-count`;
    assert.equal(await text(page, spamBadge), '1');
    await folderMenu(page, 'Spam', 'Empty spam');
    await page.waitForSelector(CONFIRM);
    assert.equal(await dialogTitle(page), 'Empty Spam?');
    await page.locator(CONFIRM).click();
    await waitForToast(page, 'Spam emptied');
    await gone(page, spamBadge);
    assert.equal((await mock.messages('Junk')).length, 0);

    // Only the trash and spam folders can be emptied this way.
    await page.locator(`${row('Sent')} > .nav-link`).hover();
    await page.locator(`${row('Sent')} > .folder-more`).click();
    await page.waitForSelector('#mailMenu [role="menuitem"]');
    const entries = await page.$$eval('#mailMenu [role="menuitem"]', (items) => items.map((item) => item.textContent.trim()));
    assert.ok(entries.includes('Mark all as read'));
    assert.equal(entries.some((entry) => entry.startsWith('Empty')), false);
    await page.keyboard.press('Escape');
    await gone(page, '#mailMenu');
  });

  scenario('the sharing dialog of a folder adds a person, saves what they may do and removes them again', async ({ page, mock, checkLayout }) => {
    const shared = async () => ((await mock.state('mail')).acls.Archive ?? []).find((user) => user.uid === 'alice@example.test');
    await folderMenu(page, 'Archive', 'Sharing...');
    await page.waitForSelector(`${PANEL} .share-layout`);
    assert.equal(await dialogTitle(page), 'Sharing: Archive');
    await checkLayout();

    await page.type('#shareSearch', 'ali');
    await page.waitForSelector('#shareResults [data-add-user="alice@example.test"]');
    await page.locator('#shareResults [data-add-user="alice@example.test"]').click();
    await page.waitForSelector(`${PANEL} .share-rights-grid`);
    assert.equal(await text(page, `${PANEL} .share-rights-head b`), 'Alice Martin');
    assert.deepEqual((await shared()).rights, { userCanViewFolder: 1, userCanReadMails: 1 });

    await page.locator(`${PANEL} [data-right="userCanMarkMailsRead"]`).click();
    await page.locator(SUBMIT).click();
    await waitForToast(page, 'Sharing saved');
    await dialogClosed(page);
    const rights = (await shared()).rights;
    assert.equal(rights.userCanMarkMailsRead, 1);
    assert.equal(rights.userCanReadMails, 1);
    assert.equal(rights.userCanEraseMails, 0);

    await folderMenu(page, 'Archive', 'Sharing...');
    await page.waitForSelector(`${PANEL} [data-share-user="alice@example.test"]`);
    await page.locator(`${PANEL} [data-share-user="alice@example.test"]`).click();
    await page.waitForSelector(`${PANEL} [data-right="userCanMarkMailsRead"]:checked`);
    await page.locator(`${PANEL} [data-remove-user="alice@example.test"]`).click();
    await gone(page, `${PANEL} [data-share-user="alice@example.test"]`);
    assert.equal(await shared(), undefined);
    await page.locator(CANCEL).click();
    await dialogClosed(page);
  });
});

suite('Folders in a large mailbox', { env: { MOCK_DEEPFOLDERS: '1' } }, (scenario) => {
  /** Closes every branch, so a scenario starts from the same tree whatever ran before it. */
  const collapseAll = async (page, mock) => {
    await sectionMenu(page, 'Collapse all folders');
    await gone(page, `${NAV} .tree-toggle[aria-expanded="true"]`);
    await mock.waitFor('preferences', (state) => JSON.stringify(state.settings.Mail?.ExpandedFolders) === '["/0"]');
  };

  scenario('opening the Inbox branch lists all of its many subfolders, with unread counts for the folders on screen', async ({ page, mock, checkLayout }) => {
    await collapseAll(page, mock);
    const { folders, messages } = await mock.state('mail');
    const children = folders.filter((folder) => /^INBOX\/[^/]+$/.test(folder.path));
    // An unsubscribed folder is left out, unless a subscribed folder below it needs it as a label.
    const shown = children.filter((folder) => folder.subscribed || folders.some((below) => below.subscribed && below.path.startsWith(`${folder.path}/`)));
    assert.ok(shown.length >= 64, `the inbox has ${shown.length} subfolders`);

    assert.equal((await shownTrails(page)).some((trail) => trail.startsWith('Inbox / ')), false, 'every branch starts closed');
    await press(page, toggle('Inbox'));
    await page.waitForSelector(row('Inbox / Café'));
    const direct = (await shownTrails(page)).filter((trail) => trail.startsWith('Inbox / '));
    assert.deepEqual([...direct].sort(), shown.map((folder) => `Inbox / ${folder.name}`).sort());
    assert.equal(new Set(direct).size, direct.length, 'no folder is listed twice');
    await mock.waitFor('preferences', (state) => state.settings.Mail.ExpandedFolders.includes('/0/folderINBOX'));

    // Counts are asked for the folders that came into view: the ones with unread mail show it, the others show nothing.
    const expected = Object.fromEntries(shown.map((folder) => [`Inbox / ${folder.name}`, unread(messages.filter((message) => message.folder === folder.path))]).filter(([, total]) => total > 0));
    assert.ok(Object.keys(expected).length >= 3);
    await until(
      async () => {
        const counts = await page.$$eval(`${NAV} .nav-link[title^="Inbox / "]:has(.nav-count)`, (links) => Object.fromEntries(links.map((entry) => [entry.title, Number(entry.querySelector('.nav-count').textContent)])));
        return JSON.stringify(Object.entries(counts).sort()) === JSON.stringify(Object.entries(expected).sort());
      },
      { message: `the unread counts did not become ${JSON.stringify(expected)}` },
    );
    assert.equal(await page.$eval(`${link('Inbox / Café')} .nav-count`, (badge) => badge.title), `${expected['Inbox / Café']} unread`);
    await assertSidebarFits(page);
    await checkLayout();
  });

  scenario('Expand all folders lists every folder once without sideways scroll, and Collapse all folders closes them again', async ({ page, mock, checkLayout }) => {
    await collapseAll(page, mock);
    const { folders } = await mock.state('mail');
    const wanted = listed(folders).map((folder) => trailOf(folders, folder.path));

    await sectionMenu(page, 'Expand all folders');
    await page.waitForSelector(link(DEEPEST));
    assert.equal(await exists(page, `${NAV} .tree-toggle[aria-expanded="false"]`), false);
    const links = await page.$$eval(`${NAV} .nav-account a.nav-link[title]`, (nodes) => nodes.map((node) => node.title));
    assert.deepEqual([...links].sort(), [...wanted].sort(), 'every folder the server lists has a row');
    assert.equal(new Set(links).size, links.length, 'no folder is listed twice');
    const toggles = (await page.$$(`${NAV} .tree-toggle`)).length;
    await mock.waitFor('preferences', (state) => state.settings.Mail.ExpandedFolders.length === toggles + 1);

    // Indentation stops at five levels: the deepest rows line up there and their names stay readable.
    const depths = await page.evaluate((selectors) => selectors.map((selector) => {
      const entry = document.querySelector(selector);
      return { depth: entry.style.getPropertyValue('--depth'), name: entry.querySelector('.nav-name').getBoundingClientRect().width };
    }), [row('Inbox / Clients'), row('Inbox / Clients / Acme Corp / Projects / Website redesign / Assets'), row(DEEPEST)]);
    assert.deepEqual(depths.map((entry) => entry.depth), ['1', '5', '5']);
    for (const entry of depths) assert.ok(entry.name >= 48, `a folder name has ${entry.name}px`);
    await assertSidebarFits(page);
    await checkLayout();

    // The filter box and the section heading stay at the top while the long list scrolls.
    const pinned = await page.evaluate((nav) => {
      const scroller = document.querySelector(nav).closest('.nav-scroller');
      scroller.scrollTop = scroller.scrollHeight;
      const box = scroller.getBoundingClientRect();
      const inside = (selector) => {
        const at = document.querySelector(selector).getBoundingClientRect();
        return at.top >= box.top - 1 && at.bottom <= box.bottom;
      };
      return { scrolled: scroller.scrollTop > 1000, filter: inside(`${nav} .nav-filter`), heading: inside(`${nav} .nav-sub-label`) };
    }, NAV);
    assert.deepEqual(pinned, { scrolled: true, filter: true, heading: true });
    await checkLayout();

    await sectionMenu(page, 'Collapse all folders');
    await gone(page, link(DEEPEST));
    assert.equal(await exists(page, `${NAV} .tree-toggle[aria-expanded="true"]`), false);
    assert.deepEqual((await shownTrails(page)).sort(), listed(folders).filter((folder) => !folder.path.includes('/')).map((folder) => trailOf(folders, folder.path)).sort());
    await mock.waitFor('preferences', (state) => JSON.stringify(state.settings.Mail.ExpandedFolders) === '["/0"]');
  });

  scenario('the Filter folders box narrows the tree to matches inside closed branches, marks the match, and Escape clears it', async ({ page, mock, checkLayout }) => {
    await collapseAll(page, mock);
    const { folders } = await mock.state('mail');
    const total = (await page.$eval(FILTER, (input) => input.placeholder)).match(/^Filter (\d+) folders$/);
    assert.ok(total && Number(total[1]) > 20, 'the box is there because the mailbox has more than 20 folders');
    const before = await shownTrails(page);
    const matching = listed(folders).filter((folder) => folder.name.toLowerCase().includes('invoic')).map((folder) => trailOf(folders, folder.path));
    assert.ok(matching.length >= 10);

    await page.type(FILTER, 'invoic');
    await page.waitForSelector(`${NAV} .nav-filter-meta`);
    assert.equal(await text(page, `${NAV} .nav-filter-meta`), `${matching.length} folders match`);
    const narrowed = await shownTrails(page);
    for (const trail of matching) assert.ok(narrowed.includes(trail), `${trail} is shown`);
    // Everything else on screen is the way to a match. The pinned Inbox, Sent and Trash rows stay whatever the filter says.
    const pinnedTrails = await page.$$eval(`${NAV} [data-nav-top] .nav-link[title]`, (nodes) => nodes.map((node) => node.title));
    assert.deepEqual(pinnedTrails, ['Inbox', 'Sent', 'Trash']);
    for (const trail of narrowed.filter((entry) => !pinnedTrails.includes(entry))) assert.ok(matching.some((match) => match === trail || match.startsWith(`${trail} / `)), `${trail} leads to a match`);
    const marks = await page.$$eval(`${NAV} .nav-name mark`, (nodes) => nodes.map((node) => `${node.textContent}|${node.closest('.nav-link').title}`));
    assert.deepEqual(marks.sort(), matching.map((trail) => `Invoic|${trail}`).sort());
    assert.equal(await exists(page, `${NAV} .tree-toggle`), false, 'the filter decides what is open');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.folderFilter), '0', 'typing keeps the focus in the box');
    await assertSidebarFits(page);
    await checkLayout();

    await page.keyboard.press('Escape');
    await gone(page, `${NAV} .nav-filter-meta`);
    assert.equal(await page.$eval(FILTER, (input) => input.value), '');
    assert.deepEqual(await shownTrails(page), before);
    assert.equal(await exists(page, `${NAV} mark`), false);

    await page.type(FILTER, 'no such folder');
    await page.waitForSelector(`${NAV} .nav-note`);
    assert.equal(await text(page, `${NAV} .nav-note`), 'No folder matches "no such folder".');
    await page.keyboard.press('Escape');
    await gone(page, `${NAV} .nav-note`);

    // A match can be opened straight from the filtered tree.
    await page.type(FILTER, 'raw fi');
    await page.waitForSelector(link(DEEPEST));
    assert.equal(await text(page, `${NAV} .nav-filter-meta`), '1 folder matches');
    await press(page, link(DEEPEST));
    await page.waitForFunction((wanted) => window.location.hash === wanted, {}, DEEPEST_HASH);
    await listShows(page, (await mock.messages('INBOX/Clients/Acme Corp/Projects/Website redesign/Assets/Raw files')).map((message) => message.subject));
  });

  scenario('folders with awkward names open from the tree, show their mail and survive a reload of their address', { timeout: 180_000 }, async ({ page, mock, checkLayout }) => {
    await collapseAll(page, mock);
    await setBranch(page, 'Inbox', true);
    const { folders, messages } = await mock.state('mail');
    const names = ['Café', 'Привет мир', 'v1.2 Release notes', 'Plus+Minus', "O'Brien & Sons", 'Percent 100%', 'Hash #1', 'Question?', 'Sales ∕ EMEA', 'Back\\slash', 'Two  spaces', '2024'];
    const reloaded = new Set(['Hash #1', 'Back\\slash']);
    let withMail = 0;
    for (const name of names) {
      const folder = folders.find((entry) => entry.name === name && /^INBOX\/[^/]+$/.test(entry.path));
      assert.ok(folder, `the mailbox has ${name}`);
      const expected = messages.filter((message) => message.folder === folder.path).map((message) => message.subject);
      withMail += expected.length > 0 ? 1 : 0;
      const trail = `Inbox / ${name}`;
      await openFolder(page, trail);
      await listShows(page, expected);
      assert.equal(await page.$eval(`${row(trail)} .nav-name`, (node) => node.textContent), name);
      assert.equal(await page.$eval(link(trail), (anchor) => anchor.getAttribute('href')), await hash(page));
      if (reloaded.has(name)) {
        await page.reload();
        await appReady(page);
        await page.waitForSelector(`${row(trail)}.is-active`);
        await listShows(page, expected);
      }
    }
    assert.ok(withMail >= 2, 'some of these folders have mail to show');
    await checkLayout();

    // A name that is not Latin at every level, four folders deep.
    await setBranch(page, 'Inbox / 日本語', true);
    await setBranch(page, 'Inbox / 日本語 / 東京', true);
    await setBranch(page, 'Inbox / 日本語 / 東京 / 大阪', true);
    const kyoto = folders.find((entry) => entry.name === '京都');
    const filed = messages.filter((message) => message.folder === kyoto.path).map((message) => message.subject);
    assert.ok(filed.length > 0);
    await openFolder(page, 'Inbox / 日本語 / 東京 / 大阪 / 京都');
    await listShows(page, filed);
    await page.reload();
    await appReady(page);
    await page.waitForSelector(`${row('Inbox / 日本語 / 東京 / 大阪 / 京都')}.is-active`);
    await listShows(page, filed);
    await assertSidebarFits(page);
  });

  scenario('opening a deep folder by its address opens the branches above it and scrolls its row into view', async ({ page, mock, open, checkLayout }) => {
    const ancestors = DEEPEST.split(' / ').slice(0, -1).map((unused, index, parts) => parts.slice(0, index + 1).join(' / '));
    const revealed = async () => {
      await page.waitForSelector(`${row(DEEPEST)}.is-active`);
      await page.waitForFunction((selector) => document.querySelector(selector)?.getAttribute('aria-current') === 'page', {}, link(DEEPEST));
      await until(() => rowInView(page, DEEPEST), { message: 'the row of the open folder is not in view' });
      for (const trail of ancestors) assert.equal(await page.$eval(toggle(trail), (button) => button.getAttribute('aria-expanded')), 'true', `${trail} is open`);
      assert.ok((await page.$eval(NAV, (nav) => nav.closest('.nav-scroller').scrollTop)) > 0, 'the list was scrolled to the row');
      await listShows(page, (await mock.messages('INBOX/Clients/Acme Corp/Projects/Website redesign/Assets/Raw files')).map((message) => message.subject));
    };
    await collapseAll(page, mock);
    assert.equal(await exists(page, row(DEEPEST)), false);

    // From inside the running app (a link from another screen, the search box, the palette).
    await open(DEEPEST_HASH);
    await revealed();
    assert.equal(await page.$eval(link(DEEPEST), (anchor) => anchor.title), DEEPEST, 'the tooltip has the whole path');
    await mock.waitFor('preferences', (state) => state.settings.Mail.ExpandedFolders.includes('/0/folderINBOX/folderClients/folderAcme_SP_Corp/folderProjects/folderWebsite_SP_redesign/folderAssets'));
    await assertSidebarFits(page);
    await checkLayout();

    // And when the address is the first thing loaded, with every branch closed.
    await collapseAll(page, mock);
    await page.reload();
    await appReady(page);
    await revealed();
    await checkLayout();
  });

  scenario('on a phone the deep tree fits the menu drawer and shows the open folder', { viewport: PHONE, route: DEEPEST_HASH }, async ({ page, checkLayout }) => {
    await page.waitForSelector(`${row(DEEPEST)}.is-active`);
    await page.tap('#openSidebar');
    await page.waitForFunction((selector) => {
      const at = document.querySelector(selector).getBoundingClientRect();
      return document.body.classList.contains('sidebar-open') && at.left >= 0 && at.right <= window.innerWidth;
    }, {}, row(DEEPEST));
    await until(() => rowInView(page, DEEPEST), { message: 'the row of the open folder is not in view' });
    assert.ok((await page.$eval(`${row(DEEPEST)} .nav-name`, (node) => node.getBoundingClientRect().width)) >= 48, 'the name is readable');
    await assertSidebarFits(page);
    await checkLayout();
  });

  scenario('the Move to picker of a big mailbox shows whole paths and has a filter box', async ({ page, mock, checkLayout }) => {
    await collapseAll(page, mock);
    await setBranch(page, 'Inbox', true);
    await folderMenu(page, 'Inbox / Misc 01', 'Move to...');
    await page.waitForSelector('#moveParent option');
    const filter = `${PANEL} [data-option-filter]`;
    assert.match(await page.$eval(filter, (input) => input.placeholder), /^Filter \d+ folders$/);
    const all = await page.$$eval('#moveParent option', (options) => options.map((option) => option.textContent));
    assert.equal(new Set(all).size, all.length, 'folders that share a name can be told apart');
    assert.ok(all.filter((label) => label.endsWith(' / Invoices')).length >= 10);
    assert.equal(all.includes('Inbox / Misc 01'), false, 'a folder cannot be moved into itself');
    await checkLayout();

    await page.type(filter, 'wonka');
    await page.waitForFunction(() => document.querySelectorAll('#moveParent option').length < 10);
    const narrowed = await page.$$eval('#moveParent option', (options) => options.map((option) => option.textContent));
    assert.deepEqual(narrowed, ['Inbox / Clients / Wonka', 'Inbox / Clients / Wonka / Archive', 'Inbox / Clients / Wonka / Contracts', 'Inbox / Clients / Wonka / Invoices', 'Inbox / Clients / Wonka / Notes']);
    assert.equal(await page.$eval('#moveParent', (select) => select.value), 'INBOX/Clients/Wonka', 'the first match is selected');
    await page.locator(SUBMIT).click();
    await waitForToast(page, 'Folder moved');
    await dialogClosed(page);

    await gone(page, row('Inbox / Misc 01'));
    const paths = await folderPaths(mock);
    assert.ok(paths.includes('INBOX/Clients/Wonka/Misc 01'));
    assert.equal(paths.includes('INBOX/Misc 01'), false);
    await setBranch(page, 'Inbox / Clients', true);
    await setBranch(page, 'Inbox / Clients / Wonka', true);
    await page.waitForSelector(link('Inbox / Clients / Wonka / Misc 01'));
  });

  scenario('Show or hide folders in a big mailbox filters the list, and a folder switched off is unsubscribed and leaves the sidebar', async ({ page, mock, checkLayout }) => {
    await collapseAll(page, mock);
    for (const trail of ['Inbox', 'Inbox / Clients', 'Inbox / Clients / Globex']) await setBranch(page, trail, true);
    const notes = 'Inbox / Clients / Globex / Notes';
    await page.waitForSelector(link(notes));
    const { folders } = await mock.state('mail');
    const off = folders.filter((folder) => !folder.subscribed).length;
    const count = (switchedOff) => `${folders.length} folders, ${switchedOff} switched off`;
    const counted = (switchedOff) => page.waitForFunction((selector, wanted) => document.querySelector(selector).textContent === wanted, {}, `${PANEL} [data-manage-count]`, count(switchedOff));
    const subscribed = (wanted) => mock.waitFor('mail', (state) => state.folders.find((folder) => folder.path === 'INBOX/Clients/Globex/Notes').subscribed === wanted);
    const visible = () => page.$$eval(`${PANEL} .manage-list li:not([hidden])`, (items) => items.map((item) => item.title));
    const theSwitch = `${PANEL} [data-subscribe="INBOX/Clients/Globex/Notes"]`;

    await openManage(page);
    assert.match(await text(page, `${PANEL} .modal-message`), /^The folder list is set to show only subscribed folders/);
    assert.deepEqual((await visible()).sort(), folders.map((folder) => trailOf(folders, folder.path)).sort(), 'every folder is listed, also the ones the sidebar leaves out');
    await counted(off);
    assert.equal(await page.$eval(`${PANEL} [data-manage-filter]`, (input) => input.placeholder), `Filter ${folders.length} folders`);
    assert.equal(await text(page, `${PANEL} .manage-list li[title="${notes}"] .manage-parent`), 'Inbox / Clients / Globex');
    assert.equal(await page.$eval(theSwitch, (input) => `${input.getAttribute('aria-label')} ${input.checked}`), 'Show Notes in Inbox / Clients / Globex true');

    await page.type(`${PANEL} [data-manage-filter]`, 'globex');
    const globex = folders.filter((folder) => folder.path.split('/').includes('Globex')).map((folder) => trailOf(folders, folder.path));
    await page.waitForFunction((selector, wanted) => document.querySelectorAll(selector).length === wanted, {}, `${PANEL} .manage-list li:not([hidden])`, globex.length);
    assert.deepEqual((await visible()).sort(), [...globex].sort());
    await checkLayout();

    await page.locator(theSwitch).click();
    await subscribed(false);
    await counted(off + 1);
    await closeManage(page);
    // The sidebar lists subscribed folders only here: the folder is gone, and the quiet line under the list points at Settings.
    await gone(page, row(notes));
    assert.equal(await exists(page, row('Inbox / Clients / Globex / Invoices')), true);
    await page.waitForSelector(`${NAV} .nav-hidden-link a[href="#/settings/mail"]`);
    assert.equal(await exists(page, `${NAV} .nav-hidden`), false, 'the sidebar has no notice block');

    // The FOLDERS header opens the same dialog; switching the folder on brings it back.
    await openManage(page);
    await counted(off + 1);
    await page.type(`${PANEL} [data-manage-filter]`, 'globex');
    assert.equal(await page.$eval(theSwitch, (input) => input.checked), false);
    await page.locator(theSwitch).click();
    await subscribed(true);
    await counted(off);
    await closeManage(page);
    await page.waitForSelector(link(notes));
  });

  scenario('Settings, Mail lists the hidden folders, the sidebar says nothing until then, and Show all subscribes them and reveals the branch', async ({ page, mock, checkLayout }) => {
    await collapseAll(page, mock);
    const { folders } = await mock.state('mail');
    const hidden = folders.filter((folder) => !folder.subscribed);
    assert.ok(hidden.length >= 10 && hidden.some((folder) => folder.path === 'INBOX/Legacy/2018/Q1'));
    assert.equal((await mock.state('preferences')).defaults.SOGoMailShowSubscribedFoldersOnly, 1);

    // Nothing in the sidebar at sign-in: no notice and no extra full-list request.
    assert.equal(await exists(page, `${NAV} .nav-hidden`), false);
    assert.equal(await exists(page, `${NAV} .nav-hidden-link`), false);
    // The unsubscribed branch is only there as labels on the way to the one subscribed folder inside it.
    for (const trail of ['Inbox', 'Inbox / Legacy', 'Inbox / Legacy / 2019']) await setBranch(page, trail, true);
    await page.waitForSelector(link('Inbox / Legacy / 2019 / Keep me'));
    assert.equal(await exists(page, `${row('Inbox / Legacy')} > span.nav-static`), true);
    assert.equal(await exists(page, link('Inbox / Legacy')), false);
    assert.equal(await exists(page, row('Inbox / Legacy / 2018')), false);
    assert.equal(await exists(page, row('Inbox / Legacy / 2019 / Q1')), false);
    await checkLayout();

    await page.evaluate(() => { window.location.hash = '#/settings/mail'; });
    await page.waitForSelector('[data-part="hiddenFolders"] [data-show-all-hidden]');
    assert.match(await text(page, '[data-part="hiddenFolders"]'), new RegExp(`^${hidden.length} folders are hidden`));
    assert.equal((await page.$$('[data-part="hiddenFolders"] [data-hidden-folder]')).length, hidden.length);
    assert.match(await page.$eval('.settings-subgroup:has([data-part="hiddenFolders"])', (node) => node.textContent), /SOGo hides folders that are not subscribed\. Outlook and some mail migrations create folders that way\./);
    await page.locator('[data-part="hiddenFolders"] [data-show-all-hidden]').click();
    await waitForToast(page, `${hidden.length} folders are now shown`);
    await page.evaluate(() => { window.location.hash = '#/mail/INBOX'; });
    await page.waitForSelector(link('Inbox / Legacy'));
    assert.equal((await mock.state('mail')).folders.some((folder) => !folder.subscribed), false, 'every folder is subscribed now');
    assert.equal(await exists(page, `${NAV} .nav-hidden-link`), false);
    assert.match(await text(page, `${NAV} .nav-hint`), /^Only subscribed folders are listed\./);
    for (const trail of ['Inbox / Legacy / 2018', 'Inbox / Legacy / 2019 / Q1', 'Inbox / Legacy / 2019 / Q2', 'Inbox / Legacy / 2020']) await page.waitForSelector(link(trail));
    await setBranch(page, 'Inbox / Legacy / 2018', true);
    await openFolder(page, 'Inbox / Legacy / 2018 / Q1');
    assert.equal(await hash(page), '#/mail/INBOX/Legacy/2018/Q1');
    await openFolder(page, 'Inbox / Legacy / 2019 / Keep me');
    await listShows(page, (await mock.messages('INBOX/Legacy/2019/Keep me')).map((message) => message.subject));
    await assertSidebarFits(page);
    await checkLayout();
  });

  scenario('the Archive button files into the top-level Archive folder, and into the one under the Inbox when there is no other', async ({ page, mock }) => {
    const archive = async (subject) => {
      const message = (await mock.messages('INBOX')).find((entry) => entry.subject === subject);
      assert.ok(message, `the inbox has "${subject}"`);
      const listRow = `#mailList .mail-row[data-uid="${message.uid}"]`;
      await page.locator(listRow).click();
      await page.waitForFunction((wanted) => document.querySelector('#mailPreview .md-subject')?.textContent.trim() === wanted, {}, subject);
      await page.locator('#mailPreview [data-act="archive"]').click();
      await waitForToast(page, 'Message archived');
      await gone(page, listRow);
      return (await mock.waitFor('mail', (state) => state.messages.find((entry) => entry.subject === subject && entry.folder !== 'INBOX'))).folder;
    };
    await collapseAll(page, mock);
    const pinned = (trail) => page.$eval(row(trail), (entry, nav) => Boolean(document.querySelector(`${nav} .nav-sub-label`).compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_PRECEDING), NAV);
    assert.equal(await pinned('Archive'), true, 'a top-level Archive folder has its place under the system folders');
    assert.equal(await archive('Coffee on Thursday?'), 'Archive');

    // Without a top-level Archive the one directly under the inbox is used, and it stays where it is in the tree.
    await folderMenu(page, 'Archive', 'Rename');
    await submitName(page, 'Old mail', 'Folder renamed');
    await page.waitForSelector(link('Old mail'));
    assert.equal(await pinned('Old mail'), false);
    assert.equal(await exists(page, row('Archive')), false);
    assert.equal(await archive('Quick update on the product launch'), 'INBOX/Archive');

    await setBranch(page, 'Inbox', true);
    const order = await shownTrails(page);
    assert.deepEqual(order.slice(order.indexOf('Inbox / Alerts'), order.indexOf('Inbox / Alerts') + 3), ['Inbox / Alerts', 'Inbox / Archive', 'Inbox / Back\\slash'], 'it is listed among the other folders under the inbox');
    await openFolder(page, 'Inbox / Archive');
    await listShows(page, ['Quick update on the product launch']);
    assert.equal(await hash(page), '#/mail/INBOX/Archive');
  });
});
