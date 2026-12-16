/**
 * Settings: every section opens, one meaningful change is made and saved, the mock's SOGo preferences record it
 * (`defaults` for SOGo's own preferences, `settings.AstralMail` for this app's) and the section shows it again after a
 * reload. Filters are made with the filter dialog and in plain words; labels, identities, vacation and forward are
 * edited the way a person does it, including the server's refusals.
 *
 * Not covered here, and why:
 *  - Security centre, Offline, Passkeys, Sharing and delegation and Overview have their own files. Here only their
 *    links in the settings index are opened.
 *  - "Set this up for me" in Scheduled send belongs to another file; the card only checks that it is offered.
 *  - A desktop notification appearing and a tone being heard: headless Chrome shows and plays nothing. The choices,
 *    the permission states and the request for the tone file are checked instead.
 *  - The native color well (categories, signature text color) and the native select popup cannot be driven; selects are
 *    set with page.select and colors are chosen in the app's own label color popover.
 *  - S/MIME certificate import, external IMAP accounts, SOGo's own TOTP and password recovery: not in this file's list.
 */
import assert from 'node:assert/strict';
import { appReady, waitForToast } from './lib/app.js';
import { PHONE, suite } from './lib/harness.js';
import { removeAppPassword, storeAppPassword, verifyAddress } from './lib/identity.js';
import { until } from './lib/wait.js';

/** The settings index, in the order it is shown: section id and title. */
const SECTIONS = [
  ['general', 'General'],
  ['calendar', 'Calendar'],
  ['contacts', 'Contacts'],
  ['mail', 'Mail'],
  ['labels', 'Labels'],
  ['send-later', 'Send later'],
  ['accounts', 'Accounts and identities'],
  ['sharing', 'Sharing and delegation'],
  ['filters', 'Filters'],
  ['vacation', 'Vacation'],
  ['forward', 'Forward'],
  ['notification', 'Notification'],
  ['appearance', 'Appearance'],
  ['display', 'Display'],
  ['alerts', 'Alerts'],
  ['privacy', 'Privacy report'],
  ['offline', 'Offline'],
  ['security', 'Account and security'],
  ['security-centre', 'Security centre'],
  ['passkeys', 'Passkeys'],
  ['scheduled-send', 'Scheduled send'],
  ['import', 'Import'],
];
const TITLES = Object.fromEntries(SECTIONS);

const PANEL = '#settingsPanel';
const SAVE = `${PANEL} [data-save]`;
const DISCARD = `${PANEL} [data-discard]`;
const DIALOG = '#modalRoot .modal-panel';
const DIALOG_OK = `${DIALOG} .form-actions .primary`;
const DIALOG_DANGER = `${DIALOG} .form-actions .danger`;
const SAVE_REFUSED = (status) => new RegExp(`POST /api/sogo/me/Preferences/save -> ${status}`);
/** SOGo answers 404 when no Sieve script of another program is active (204 when one is): the app asks on every visit. */
const NO_EXTERNAL_SIEVE = /GET \/api\/sogo\/me\/activeExternalSieveScripts -> 404/;
const NEEDS_ATTENTION = 'Some fields need attention before saving.';

/**
 * A real mouse click in the middle of the element. The element is first brought to the middle of the window and has
 * to stand still there (the page scrolls smoothly), and the click is refused when something else covers that spot,
 * such as the bar at the foot of a dialog, so a click never lands on the wrong thing unnoticed. A list or the sidebar
 * may be drawn again meanwhile: an element that left the page is looked up again.
 */
async function tap(page, selector) {
  const point = await until(async () => {
    const handle = await page.waitForSelector(selector);
    try {
      return await handle.evaluate(async (node) => {
        node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        const middle = () => {
          const box = node.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        };
        let last = middle();
        for (let still = 0, frames = 0; still < 2 && frames < 120; frames += 1) {
          await new Promise((resolve) => {
            requestAnimationFrame(resolve);
          });
          const now = middle();
          still = now.x === last.x && now.y === last.y ? still + 1 : 0;
          last = now;
        }
        if (!node.isConnected) return false;
        const hit = document.elementFromPoint(last.x, last.y);
        const reached = hit !== null && (hit === node || node.contains(hit) || hit.closest('label')?.control === node);
        return { ...last, covered: reached ? null : (hit?.outerHTML.slice(0, 160) ?? 'nothing: it is outside the window or not shown') };
      });
    } finally {
      await handle.dispose();
    }
  }, { message: `"${selector}" did not stay on the page` });
  assert.equal(point.covered, null, `"${selector}" cannot be clicked, this is at its place instead`);
  await page.mouse.click(point.x, point.y);
}

/** Replaces the text of a field by typing. */
async function fill(page, selector, value) {
  await page.$eval(selector, (input) => {
    input.focus();
    input.select();
  });
  await page.keyboard.press('Backspace');
  if (value !== '') await page.keyboard.type(value);
}

/** Types a date (yyyy-mm-dd) into a date field, in the order the browser's language shows its parts. */
async function typeDate(page, selector, iso) {
  const [year, month, day] = iso.split('-');
  const order = await page.evaluate(() => new Intl.DateTimeFormat(navigator.language).formatToParts(new Date(2001, 10, 22)).map((part) => part.type).filter((type) => ['day', 'month', 'year'].includes(type)));
  await page.focus(selector);
  await page.keyboard.type(order.map((type) => ({ day, month, year })[type]).join(''));
}

const valueOf = (page, selector) => page.$eval(selector, (control) => control.value);
const isChecked = (page, selector) => page.$eval(selector, (control) => control.checked);
const textOf = (page, selector) => page.$eval(selector, (node) => node.textContent.trim().replace(/\s+/g, ' '));
const textsOf = (page, selector) => page.$$eval(selector, (nodes) => nodes.map((node) => node.textContent.trim().replace(/\s+/g, ' ')));
const valuesOf = (page, selector) => page.$$eval(selector, (controls) => controls.map((control) => control.value));
const exists = async (page, selector) => (await page.$(selector)) !== null;
/** The label around a visually hidden radio button, which is what a person clicks. */
const choice = (name, value) => `label:has(> input[name="${name}"][value="${value}"])`;
const preferences = (mock) => mock.state('preferences');
/** Waits until this app's own settings in SOGo (settings.AstralMail) satisfy `check`, and resolves to them. */
const astral = (mock, check) => mock.waitFor('preferences', (state) => (check(state.settings.AstralMail ?? {}) ? (state.settings.AstralMail ?? {}) : false));

/** Resolves when the section is the one on screen and marked in the index. */
function shown(page, id) {
  return page.waitForFunction(
    (section, title) => document.querySelector('#settingsPanel h2')?.textContent === title && document.querySelector(`.settings-nav [data-section-link="${section}"]`)?.getAttribute('aria-current') === 'page',
    {},
    id,
    TITLES[id],
  );
}

/** Opens a section through its link in the settings index. */
async function visit(page, id) {
  await tap(page, `.settings-nav [data-section-link="${id}"]`);
  await shown(page, id);
}

/** Presses Save changes and waits until the section is saved: nothing unsaved is left and the app says so. */
async function save(page) {
  await tap(page, SAVE);
  await page.waitForFunction((panel) => {
    const button = document.querySelector(`${panel} [data-save]`);
    return button !== null && button.disabled && button.getAttribute('aria-busy') !== 'true' && document.querySelector(`${panel} [data-dirty-note]`)?.hidden === true;
  }, {}, PANEL);
  await waitForToast(page, 'Settings saved.');
}

/** Presses Save changes when the save is expected to fail, and resolves to the error the app shows. */
async function saveRefused(page, text) {
  await tap(page, SAVE);
  const message = await waitForToast(page, text);
  assert.equal(await page.$$eval('#toastStack .toast.error', (nodes, expected) => nodes.some((node) => node.textContent.trim() === expected), message), true, 'it is shown as an error');
  return message;
}

async function reload(page, selector) {
  await page.reload({ waitUntil: 'load' });
  await appReady(page);
  await page.waitForSelector(selector);
}

const dialogOpen = (page, selector = DIALOG) => page.waitForSelector(selector);
const dialogClosed = (page) => page.waitForFunction((selector) => document.querySelector(selector) === null, {}, DIALOG);
const dialogError = (page, text) => page.waitForFunction((expected) => document.querySelector('#modalRoot .modal-error')?.textContent.includes(expected), {}, text);
const isDirty = (page) => page.$eval(`${PANEL} [data-dirty-note]`, (note) => !note.hidden);
const dirtyDot = (page, id) => page.$eval(`[data-section-link="${id}"] [data-dirty-dot]`, (dot) => !dot.hidden);

// ---- Filters ----

const FILTER_ROWS = `${PANEL} .filter-row`;
const filterNames = (page) => valuesOf(page, `${FILTER_ROWS} [aria-label="Filter name"]`);
const savedFilters = async (mock) => (await preferences(mock)).defaults.SOGoSieveFilters;
const savedFilter = async (mock, name) => (await savedFilters(mock)).find((filter) => filter.name === name);

/** Types a sentence into "Write a rule in plain words" and opens its preview; resolves once the match count is in. */
async function previewRule(page, sentence) {
  await fill(page, '#nlText', sentence);
  await tap(page, '[data-action="nlPreview"]');
  await dialogOpen(page, `${DIALOG} .nl-preview`);
  await page.waitForFunction(() => !document.querySelector('[data-nl-count]').textContent.startsWith('Checking'));
  assert.equal(await textOf(page, `${DIALOG} h3`), 'Check your rule');
  assert.equal(await textOf(page, `${DIALOG} .nl-source q`), sentence);
}

/** What the preview shows: the sentence, the match count, the notes, the box to tick and the editable details. */
function readPreview(page) {
  return page.evaluate(() => {
    const text = (selector) => document.querySelector(selector)?.textContent.trim().replace(/\s+/g, ' ') ?? null;
    const row = (node) => [...node.querySelectorAll('select, input, textarea')].map((control) => control.value);
    const risk = document.querySelector('[data-nl-risk]');
    return {
      sentence: text('[data-nl-summary]'),
      count: text('[data-nl-count]'),
      notes: [...document.querySelectorAll('[data-nl-messages] .nl-notes li')].map((item) => item.textContent.trim()),
      warnings: [...document.querySelectorAll('[data-nl-messages] .nl-warnings li')].map((item) => item.textContent.trim()),
      folderToCreate: [...document.querySelectorAll('[data-nl-pending-row]')].filter((label) => !label.hidden).map((label) => label.textContent.trim()),
      risk: risk.hidden ? null : text('[data-nl-risk-text]'),
      name: document.querySelector('#modalRoot #filter-name').value,
      match: document.querySelector('#modalRoot #filter-match').value,
      conditions: [...document.querySelectorAll('#modalRoot .rule-row:not(.action-row)')].map(row),
      actions: [...document.querySelectorAll('#modalRoot .action-row')].map(row),
    };
  });
}

/**
 * Presses Add filter in the preview and waits for the filter to join the list. The mock starts every scenario with an
 * active Sieve script of another program, so the preview also asks for consent to replace it, which is given here.
 */
async function addPreviewedRule(page) {
  const before = (await filterNames(page)).length;
  if (!(await isChecked(page, `${DIALOG} [data-nl-consent]`))) await tap(page, `${DIALOG} [data-nl-consent]`);
  await tap(page, DIALOG_OK);
  await dialogClosed(page);
  await page.waitForFunction((selector, count) => document.querySelectorAll(selector).length === count + 1, {}, FILTER_ROWS, before);
  await waitForToast(page, 'Filter added. Press Save changes to turn it on.');
}

/** How many of the newest inbox messages (the preview tests the last 200) a rule should match, counted from the mock's mail. */
async function inboxMatches(mock, matches) {
  const inbox = (await mock.messages('INBOX')).slice(-200);
  return { matched: inbox.filter(matches).length, total: inbox.length };
}

const countLine = ({ matched, total }) => (matched === 0
  ? `It would not have matched any of your last ${total} inbox messages. Check the words if you expected it to.`
  : `Would match about ${matched} of your last ${total} inbox messages.`);

suite('Settings', {}, (scenario) => {
  scenario('every link of the settings index opens its section', async ({ page, open, checkLayout }) => {
    await open('#/settings');
    await shown(page, 'general');
    assert.deepEqual(await textsOf(page, '.settings-nav .nav-label'), ['Preferences', 'Interface', 'Mail server', 'Your data']);
    assert.deepEqual(await page.$$eval('.settings-nav [data-section-link]', (links) => links.map((link) => [link.dataset.sectionLink, link.querySelector('.settings-nav-text').textContent])), SECTIONS);

    for (const [id, title] of SECTIONS) {
      await visit(page, id);
      assert.equal(await page.evaluate(() => window.location.hash), `#/settings/${id}`);
      assert.deepEqual(await textsOf(page, '.settings-nav [aria-current="page"] .settings-nav-text'), [title], 'only this section is marked as the current one');
      assert.notEqual(await textOf(page, `${PANEL} .settings-card-header p`), '', 'the section says what it is for');
      await checkLayout();
    }

    // The mail server of this stack does not offer notification emails: the section says so instead of showing a form.
    await visit(page, 'notification');
    assert.match(await textOf(page, PANEL), /Not available.*Notification emails are not enabled on this mail server\./);
    assert.equal(await exists(page, SAVE), false);

    // An address of a section that does not exist shows the first section.
    await open('#/settings/no-such-section');
    await shown(page, 'general');
    await checkLayout();
  });

  scenario('General: the time zone and date format are saved, and a time zone the server does not know is refused', async ({ page, open, mock, checkLayout }) => {
    await open('#/settings/general');
    await shown(page, 'general');
    assert.equal(await textOf(page, `${PANEL} .section-note`), 'Connected to SOGo 5.12.13 on the mail server.');
    assert.equal(await page.$eval(SAVE, (button) => button.disabled), true, 'nothing to save yet');

    await fill(page, '#f-timeZone', 'Mars/Phobos');
    await tap(page, SAVE);
    await waitForToast(page, NEEDS_ATTENTION);
    assert.equal(await textOf(page, '[data-error-for="timeZone"]'), 'Choose a time zone from the list.');
    assert.equal((await preferences(mock)).defaults.SOGoTimeZone, 'UTC', 'nothing was saved');
    await checkLayout();

    await fill(page, '#f-timeZone', 'Europe/Berlin');
    await page.select('#f-shortDateFormat', '%Y-%m-%d');
    await tap(page, 'label:has(> #f-animationMode-2)');
    await save(page);
    const { defaults } = await preferences(mock);
    assert.equal(defaults.SOGoTimeZone, 'Europe/Berlin');
    assert.equal(defaults.SOGoShortDateFormat, '%Y-%m-%d');
    assert.equal(defaults.SOGoAnimationMode, 'none');
    assert.equal(defaults.SOGoLanguage, 'English', 'the rest of the preferences is sent back unchanged');

    await reload(page, '#f-timeZone');
    assert.equal(await valueOf(page, '#f-timeZone'), 'Europe/Berlin');
    assert.equal(await valueOf(page, '#f-shortDateFormat'), '%Y-%m-%d');
    assert.equal(await isChecked(page, '#f-animationMode-2'), true);
    assert.equal(await isDirty(page), false);
  });

  scenario('Calendar: week layout, default reminder, a new category and an invitation rule are saved', async ({ page, open, mock, checkLayout }) => {
    await open('#/settings/calendar');
    await shown(page, 'calendar');
    await page.select('#f-firstDayOfWeek', '0');
    await tap(page, '[data-action="toggleDay"][data-day="SA"]');
    assert.equal(await page.$eval('[data-day="SA"]', (chip) => chip.getAttribute('aria-pressed')), 'true');
    await page.select('#f-defaultReminder', '-PT15M');
    await tap(page, `${PANEL} [data-action="addCategory"]`);
    const added = (await valuesOf(page, '[data-part="categories"] [aria-label="Category name"]')).length - 1;
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.bind), `categories.${added}.name`, 'the new category is ready to be named');
    await fill(page, `[data-bind="categories.${added}.name"]`, 'Travel');
    await tap(page, '#f-invitationNotificationsOnCalDavDisabled');
    await checkLayout();
    await save(page);

    const { defaults, settings } = await preferences(mock);
    assert.equal(Number(defaults.SOGoFirstDayOfWeek), 0);
    assert.deepEqual([...defaults.SOGoCalendarWeekdays].sort(), ['FR', 'MO', 'SA', 'TH', 'TU', 'WE']);
    assert.equal(defaults.SOGoCalendarDefaultReminder, '-PT15M');
    assert.ok(defaults.SOGoCalendarCategories.includes('Travel'));
    assert.match(defaults.SOGoCalendarCategoriesColors.Travel, /^#[0-9a-f]{3,6}$/i);
    assert.equal(Number(settings.Calendar.InvitationNotificationsOnCalDavDisabled), 1);
    assert.deepEqual(Object.keys(settings.Calendar.PreventInvitationsWhitelist), ['alice@example.test'], 'the white list is sent back as it was');

    await reload(page, '#f-firstDayOfWeek');
    assert.equal(await valueOf(page, '#f-firstDayOfWeek'), '0');
    assert.equal(await valueOf(page, '#f-defaultReminder'), '-PT15M');
    assert.equal(await page.$eval('[data-day="SA"]', (chip) => chip.getAttribute('aria-pressed')), 'true');
    assert.ok((await valuesOf(page, '[data-part="categories"] [aria-label="Category name"]')).includes('Travel'));
    assert.equal(await isChecked(page, '#f-invitationNotificationsOnCalDavDisabled'), true);
  });

  scenario('Contacts: categories are added and removed, and two with the same name are refused', async ({ page, open, mock, checkLayout }) => {
    const names = () => valuesOf(page, '[data-part="categories"] [aria-label="Category name"]');
    await open('#/settings/contacts');
    await shown(page, 'contacts');
    assert.deepEqual(await names(), ['Colleague', 'Family', 'Friend']);

    await tap(page, `${PANEL} [data-action="addCategory"]`);
    await page.keyboard.type('Friend');
    // Leaving the field shows what is wrong with it; Save changes then refuses and says so.
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.querySelector('[data-error-for="categories.3"]')?.textContent === 'Duplicate name.');
    await tap(page, SAVE);
    await waitForToast(page, NEEDS_ATTENTION);
    assert.deepEqual((await preferences(mock)).defaults.SOGoContactsCategories, ['Colleague', 'Family', 'Friend'], 'nothing was saved');

    await fill(page, '[data-bind="categories.3"]', 'Supplier');
    await tap(page, '[aria-label="Remove category Family"]');
    assert.deepEqual(await names(), ['Colleague', 'Friend', 'Supplier']);
    await checkLayout();
    await save(page);
    assert.deepEqual((await preferences(mock)).defaults.SOGoContactsCategories, ['Colleague', 'Friend', 'Supplier']);

    await reload(page, '[data-part="categories"] input');
    assert.deepEqual(await names(), ['Colleague', 'Friend', 'Supplier']);
    // Reset to defaults brings the server's list back into the form; Discard undoes that again.
    await tap(page, '[data-action="resetCategories"]');
    assert.deepEqual(await names(), ['Colleague', 'Family', 'Friend']);
    assert.equal(await isDirty(page), true);
    await tap(page, DISCARD);
    assert.deepEqual(await names(), ['Colleague', 'Friend', 'Supplier']);
    assert.equal(await isDirty(page), false);
  });

  scenario('Mail: subscribed mailboxes only, reply placement, mark as read after a delay and auto save are saved', async ({ page, open, mock, checkLayout }) => {
    const newsletters = '#mailFolders a[href="#/mail/Newsletters"]';
    await open('#/settings/mail');
    await shown(page, 'mail');
    assert.equal(await isChecked(page, '#f-subscribedOnly'), false);
    assert.equal(await exists(page, newsletters), true, 'a folder that is not subscribed is listed');
    await tap(page, '#f-subscribedOnly');
    await page.select('#f-replyPlacement', 'above');
    await tap(page, 'label:has(> #f-autoMarkRead-mode-1)');
    await page.waitForSelector('#f-autoMarkRead-delay', { visible: true });
    await fill(page, '#f-autoMarkRead-delay', '5');
    await fill(page, '#f-autoSaveMinutes', '10');
    await checkLayout();
    await save(page);

    const { defaults } = await preferences(mock);
    assert.equal(Number(defaults.SOGoMailShowSubscribedFoldersOnly), 1);
    assert.equal(defaults.SOGoMailReplyPlacement, 'above');
    assert.equal(Number(defaults.SOGoMailAutoMarkAsReadDelay), 5);
    assert.equal(Number(defaults.SOGoMailAutoSave), 10);
    assert.equal(defaults.SOGoMailSignaturePlacement, 'below', 'what was not touched stays');

    await reload(page, '#f-subscribedOnly');
    assert.equal(await isChecked(page, '#f-subscribedOnly'), true);
    assert.equal(await valueOf(page, '#f-replyPlacement'), 'above');
    assert.equal(await isChecked(page, '#f-autoMarkRead-mode-1'), true);
    assert.equal(await valueOf(page, '#f-autoMarkRead-delay'), '5');
    assert.equal(await valueOf(page, '#f-autoSaveMinutes'), '10');
    assert.equal(await exists(page, newsletters), false, 'the folder list now leaves out the folder that is not subscribed');
    // The Folders card on this page checked the full list: it lists the folder, and the sidebar points at it.
    await page.waitForSelector('[data-part="hiddenFolders"] [data-hidden-folder]');
    assert.match(await textOf(page, '[data-part="hiddenFolders"]'), /1 folder is hidden/);
    assert.match(await textOf(page, '#mailFolders'), /Some folders may be hidden\. Check in Settings/);

    // Back to all folders, which the rest of the suite expects in the sidebar.
    await tap(page, '#f-subscribedOnly');
    await save(page);
    assert.equal(Number((await preferences(mock)).defaults.SOGoMailShowSubscribedFoldersOnly), 0);
    await reload(page, '#f-subscribedOnly');
    await page.waitForSelector(newsletters);
  });

  scenario('Accounts and identities: an identity is added with a signature and another one renamed', async ({ page, open, mock, checkLayout }) => {
    const rows = () => textsOf(page, '[data-part="identities-main"] .row-item .row-main');
    await storeAppPassword(page);
    await open('#/settings/accounts');
    await shown(page, 'accounts');
    assert.equal((await rows()).length, 2);

    await tap(page, '[data-action="newIdentity"][data-scope="main"]');
    await dialogOpen(page, `${DIALOG} #identity-name`);
    assert.equal(await textOf(page, `${DIALOG} h3`), 'New identity');
    await checkLayout();
    await tap(page, DIALOG_OK);
    await dialogError(page, 'Enter a valid email address.');
    await fill(page, '#identity-name', 'Demo Sales');
    await page.type('#identity-email', 'sales@example.test');
    assert.equal(await page.$eval(DIALOG_OK, (button) => button.disabled), true, 'a new address has to be verified before it can be saved');
    await verifyAddress(page, mock, 'sales@example.test');
    assert.equal(await page.$eval(DIALOG_OK, (button) => button.disabled), false);
    await tap(page, `${DIALOG} [data-body]`);
    await page.keyboard.type('Kind regards, ');
    await tap(page, `${DIALOG} [data-cmd="bold"]`);
    await page.keyboard.type('Sales');
    await tap(page, DIALOG_OK);
    await dialogClosed(page);
    assert.match((await rows())[2], /^Demo Sales sales@example\.test ?Kind regards, Sales$/);

    await tap(page, '[aria-label="Edit alias@example.test"]');
    await dialogOpen(page, `${DIALOG} #identity-name`);
    assert.equal(await textOf(page, `${DIALOG} h3`), 'Edit identity');
    assert.equal(await textOf(page, `${DIALOG} [data-body]`), 'Support desk');
    await fill(page, '#identity-name', 'Demo Support');
    await tap(page, DIALOG_OK);
    await dialogClosed(page);
    await save(page);

    const identities = (await preferences(mock)).defaults.AuxiliaryMailAccounts[0].identities;
    const sales = identities.find((identity) => identity.email === 'sales@example.test');
    assert.equal(sales.fullName, 'Demo Sales');
    assert.equal(sales.signature, 'Kind regards, <b>Sales</b>');
    const alias = identities.find((identity) => identity.email === 'alias@example.test');
    assert.equal(alias.fullName, 'Demo Support');
    assert.equal(alias.replyTo, 'support@example.test', 'the rest of the identity is kept');
    assert.equal(identities.find((identity) => identity.email === 'demo@example.test').isDefault, true);

    await reload(page, '[data-part="identities-main"] .row-item');
    const shownRows = await rows();
    assert.equal(shownRows.length, 3);
    assert.match(shownRows[1], /^Demo Support alias@example\.test/);
    assert.match(shownRows[2], /^Demo Sales sales@example\.test/);
    assert.match(await textOf(page, `${PANEL} .settings-subgroup.first .section-note`), /1 more addresses of your account are managed by the mail server\./, 'the address the server manages is still there');
    await removeAppPassword(page);
  });

  scenario('Accounts and identities: an identity the mail server refuses is reported and nothing is saved', { timeout: 180_000 }, async ({ page, open, mock, guard }) => {
    guard.allow(SAVE_REFUSED(403));
    // The first scenario just had a code mailed: the server allows one a minute, and the helper waits that out.
    guard.allow(/POST \/api\/identity-verification\/start -> 429/);
    const emails = async () => (await preferences(mock)).defaults.AuxiliaryMailAccounts[0].identities.map((identity) => identity.email);
    await storeAppPassword(page);
    await open('#/settings/accounts');
    await shown(page, 'accounts');
    const before = await emails();
    const rows = (await textsOf(page, '[data-part="identities-main"] .row-item')).length;

    await tap(page, '[data-action="newIdentity"][data-scope="main"]');
    await dialogOpen(page, `${DIALOG} #identity-email`);
    await page.type('#identity-email', 'denied@example.test');
    await verifyAddress(page, mock, 'denied@example.test');
    await tap(page, DIALOG_OK);
    await dialogClosed(page);
    await saveRefused(page, 'The mail server refused this change. Identities and addresses may be locked by the administrator.');
    assert.deepEqual(await emails(), before);
    assert.equal(await isDirty(page), true, 'the edit is still there to be changed or discarded');

    await tap(page, DISCARD);
    assert.equal((await textsOf(page, '[data-part="identities-main"] .row-item')).length, rows);
    assert.equal(await isDirty(page), false);
    await removeAppPassword(page);
  });

  scenario('Accounts and identities: the checkbox and the buttons under a list have room above them', async ({ page, open, checkLayout }) => {
    await open('#/settings/accounts');
    await shown(page, 'accounts');
    const gaps = await page.evaluate(() => {
      const gap = (above, below) => document.querySelector(below).getBoundingClientRect().top - document.querySelector(above).getBoundingClientRect().bottom;
      return {
        'the list of identities to the checkbox': gap('[data-part="identities-main"] .row-list', '[data-part="identities-main"] .field'),
        'the checkbox to New identity': gap('[data-part="identities-main"] .field', '[data-part="identities-main"] .list-actions'),
        'the empty list of designs to New design': gap('[data-part="designs"] .empty-note', '[data-part="designs"] .list-actions'),
      };
    });
    for (const [name, pixels] of Object.entries(gaps)) assert.ok(pixels >= 12, `${name}: ${pixels}px`);
    await checkLayout();
  });

  scenario('Settings: nowhere does a button row or a checkbox touch the list or card above it', async ({ page, open }) => {
    for (const [id] of SECTIONS) {
      await open(`#/settings/${id}`);
      await shown(page, id);
      const touching = await page.evaluate(() => {
        const visible = (element) => element.getClientRects().length > 0;
        const found = [];
        for (const element of document.querySelectorAll('#settingsPanel .list-actions, #settingsPanel .field:has(> .inline-check)')) {
          let above = element.previousElementSibling;
          while (above && !visible(above)) above = above.previousElementSibling;
          if (!above || !above.matches('.row-list, .empty-note, .item-grid') || !visible(element)) continue;
          const gap = element.getBoundingClientRect().top - above.getBoundingClientRect().bottom;
          if (gap < 8) found.push(`${element.className} is ${Math.round(gap)}px under ${above.className}`);
        }
        return found;
      });
      assert.deepEqual(touching, [], id);
    }
  });

  scenario('Vacation: the auto reply is switched on with a text and dates', async ({ page, open, mock, checkLayout }) => {
    await open('#/settings/vacation');
    await shown(page, 'vacation');
    assert.equal(await isChecked(page, '#f-enabled'), false);
    await tap(page, '#f-enabled');
    await page.waitForSelector('#f-autoReplyText', { visible: true });
    assert.deepEqual(await textsOf(page, `${PANEL} .text-preview`), ['Sent on behalf of Example Ltd.', 'This message was generated automatically.'], 'the texts the server puts around the reply are shown');

    // An auto reply without a text is not saved.
    await tap(page, SAVE);
    await waitForToast(page, NEEDS_ATTENTION);
    assert.notEqual(await textOf(page, '[data-error-for="autoReplyText"]'), '');
    assert.equal(Number((await preferences(mock)).defaults.Vacation.enabled), 0);

    await page.type('#f-autoReplyText', 'I am away until the tenth.');
    await tap(page, '#f-startDateEnabled');
    await typeDate(page, '#f-startDate', '2027-03-01');
    await tap(page, '#f-endDateEnabled');
    await typeDate(page, '#f-endDate', '2027-03-10');
    await page.select('#f-daysBetweenResponse', '3');
    await checkLayout();
    await save(page);

    const vacation = (await preferences(mock)).defaults.Vacation;
    assert.equal(Number(vacation.enabled), 1);
    assert.equal(vacation.autoReplyText, 'I am away until the tenth.');
    assert.equal(Number(vacation.daysBetweenResponse), 3);
    assert.equal(Number(vacation.startDateEnabled), 1);
    assert.equal(Number(vacation.endDateEnabled), 1);
    // SOGo keeps the days as seconds since 1970, taken from the browser's own midnight.
    assert.equal(vacation.startDate, new Date(2027, 2, 1).getTime() / 1000);
    assert.equal(vacation.endDate, new Date(2027, 2, 10).getTime() / 1000);
    assert.deepEqual(vacation.autoReplyEmailAddresses, ['demo@example.test', 'alias@example.test', 'old-alias@example.test']);

    await reload(page, '#f-enabled');
    assert.equal(await isChecked(page, '#f-enabled'), true);
    assert.equal(await valueOf(page, '#f-autoReplyText'), 'I am away until the tenth.');
    assert.equal(await valueOf(page, '#f-startDate'), '2027-03-01');
    assert.equal(await valueOf(page, '#f-endDate'), '2027-03-10');
    assert.equal(await valueOf(page, '#f-daysBetweenResponse'), '3');
  });

  scenario('Vacation: when the mail server cannot reach its filter service the save fails with an explanation', async ({ page, open, mock, guard }) => {
    guard.allow(SAVE_REFUSED(503));
    await open('#/settings/vacation');
    await shown(page, 'vacation');
    const before = (await preferences(mock)).defaults.Vacation;
    if (!(await isChecked(page, '#f-enabled'))) await tap(page, '#f-enabled');
    await page.waitForSelector('#f-autoReplyText', { visible: true });
    await fill(page, '#f-autoReplyText', 'MOCK-503');
    await saveRefused(page, 'The mail server could not reach its filter service (Sieve), so nothing was saved. Try again in a moment.');
    assert.deepEqual((await preferences(mock)).defaults.Vacation, before);
    assert.equal(await valueOf(page, '#f-autoReplyText'), 'MOCK-503', 'what was typed is kept for another try');
    assert.equal(await isDirty(page), true);
    assert.equal(await page.$eval(SAVE, (button) => button.disabled), false, 'Save changes can be pressed again');
    await tap(page, DISCARD);
    assert.equal(await isDirty(page), false);
  });

  scenario('Forward: forwarding is switched on for an allowed address, and a domain the server does not allow is refused', async ({ page, open, mock, checkLayout }) => {
    const chips = () => page.$$eval('[data-part="chips:addresses"] .chip', (nodes) => nodes.map((node) => node.firstChild.textContent));
    await open('#/settings/forward');
    await shown(page, 'forward');
    await tap(page, '#f-enabled');
    await page.waitForSelector('#f-addresses', { visible: true });
    assert.match(await textOf(page, `${PANEL} .notice.info`), /partner\.example\.org/);

    await page.type('#f-addresses', 'someone@elsewhere.example');
    await page.keyboard.press('Enter');
    assert.deepEqual(await chips(), ['someone@elsewhere.example']);
    await tap(page, SAVE);
    await waitForToast(page, NEEDS_ATTENTION);
    assert.equal(await textOf(page, '[data-error-for="addresses"]'), 'You are not allowed to forward your messages to this domain: elsewhere.example');
    assert.equal(Number((await preferences(mock)).defaults.Forward.enabled), 0);

    await tap(page, '[aria-label="Remove someone@elsewhere.example"]');
    await page.type('#f-addresses', 'backup@partner.example.org');
    await page.keyboard.press('Enter');
    await tap(page, '#f-keepCopy');
    await checkLayout();
    await save(page);
    const forward = (await preferences(mock)).defaults.Forward;
    assert.equal(Number(forward.enabled), 1);
    assert.deepEqual(forward.forwardAddress, ['backup@partner.example.org']);
    assert.equal(Number(forward.keepCopy), 1);

    await reload(page, '#f-enabled');
    assert.equal(await isChecked(page, '#f-enabled'), true);
    assert.deepEqual(await chips(), ['backup@partner.example.org']);
    assert.equal(await isChecked(page, '#f-keepCopy'), true);
  });

  scenario('Labels: rename, recolor, add and delete a label; one that a filter uses cannot be deleted', async ({ page, open, mock, checkLayout }) => {
    const names = () => valuesOf(page, `${PANEL} .lbl-row input[data-bind$=".name"]`);
    const sidebarLabels = () => textsOf(page, '.nav-labels a.nav-label-link');
    // A filter that puts the label "To Do" on mail, made with the filter dialog.
    await open('#/settings/filters');
    await shown(page, 'filters');
    await tap(page, '[data-action="newFilter"]');
    await dialogOpen(page, `${DIALOG} #filter-name`);
    await page.type('#filter-name', 'Label to-dos');
    await page.type(`${DIALOG} [data-path="rules.0.value"]`, 'todo');
    await page.select(`${DIALOG} [data-path="actions.0.method"]`, 'addflag');
    await page.select(`${DIALOG} select[data-path="actions.0.argument"]`, '$label4');
    await tap(page, DIALOG_OK);
    await dialogClosed(page);
    await save(page);
    const index = (await savedFilters(mock)).findIndex((filter) => filter.name === 'Label to-dos');
    assert.deepEqual((await savedFilters(mock))[index].actions, [{ method: 'addflag', argument: '$label4' }]);

    await visit(page, 'labels');
    assert.deepEqual(await names(), ['Important', 'Work', 'Personal', 'To Do', 'Later']);
    assert.equal(await page.$eval(`${PANEL} .lbl-rule-link`, (link) => `${link.textContent} ${link.getAttribute('href')}`), `Label to-dos #/settings/filters/edit/${index}`, 'the label names the filter that applies it');
    await checkLayout();

    await tap(page, '[aria-label="Delete label To Do"]');
    await waitForToast(page, 'The filter "Label to-dos" still puts the label "To Do" on mail. Edit or delete that filter first.');
    assert.deepEqual(await names(), ['Important', 'Work', 'Personal', 'To Do', 'Later'], 'the label is still there');
    assert.equal(await isDirty(page), false);

    await fill(page, '#label-name-1', 'Office');
    assert.equal(await textOf(page, '[data-preview="1"] .lbl-name'), 'Office', 'the chip preview follows the name');
    await tap(page, '[data-action="pickColor"][data-index="2"]');
    await page.waitForSelector('#labelColorPopover [data-hex="#3f9d9a"]');
    await checkLayout();
    await tap(page, '#labelColorPopover [data-hex="#3f9d9a"]');
    assert.equal(await page.$eval('[data-action="pickColor"][data-index="2"]', (button) => button.getAttribute('aria-label')), 'Color of Personal: #3f9d9a');
    await tap(page, '#labelColorPopover [data-done]');
    await page.waitForFunction(() => document.querySelector('#labelColorPopover') === null);
    await tap(page, '[data-action="addLabel"]');
    assert.equal(await page.evaluate(() => document.activeElement?.value), 'New label');
    await page.keyboard.type('Urgent');
    await tap(page, '[aria-label="Delete label Later"]');
    assert.deepEqual(await names(), ['Important', 'Office', 'Personal', 'To Do', 'Urgent']);
    await tap(page, '#labelShowKeys');
    assert.deepEqual(await valuesOf(page, `${PANEL} .lbl-row input[data-bind$=".key"]`).then((keys) => keys.slice(0, 4)), ['$label1', '$label2', '$label3', '$label4'], 'the IMAP keys can be shown');
    // "Color rows by label" applies at once; pressing Save changes right after must not undo it.
    await tap(page, '#labelColorRows');
    await save(page);

    const { defaults } = await preferences(mock);
    const labels = defaults.SOGoMailLabelsColors;
    assert.deepEqual(labels.$label1, ['Important', '#F00']);
    assert.deepEqual(labels.$label2, ['Office', '#F90']);
    assert.deepEqual(labels.$label3, ['Personal', '#3f9d9a']);
    assert.deepEqual(labels.$label4, ['To Do', '#00F']);
    assert.equal('$label5' in labels, false, 'Later is gone');
    const created = Object.entries(labels).filter(([key]) => !key.startsWith('$label'));
    assert.equal(created.length, 1);
    assert.equal(created[0][1][0], 'Urgent');
    assert.match(created[0][1][1], /^#[0-9a-f]{6}$/);
    assert.equal((await astral(mock, (own) => own.labels?.colorRows === true)).labels.colorRows, true);
    assert.deepEqual(await sidebarLabels(), ['Important', 'Office', 'Personal', 'To Do', 'Urgent'], 'the sidebar shows the saved labels at once');

    await reload(page, '#labelColorRows');
    assert.deepEqual(await names(), ['Important', 'Office', 'Personal', 'To Do', 'Urgent']);
    assert.equal(await page.$eval('[data-action="pickColor"][data-index="2"]', (button) => button.getAttribute('aria-label')), 'Color of Personal: #3f9d9a');
    assert.equal(await isChecked(page, '#labelColorRows'), true);
    assert.equal((await astral(mock, () => true)).labels.colorRows, true, 'saving the labels kept the choice that applied at once');
    // The inbox has mail with labels: with the option on, those rows carry the colored edge.
    await open('#/mail/INBOX');
    await page.waitForSelector('.mail-row.lbl-edge');
    await checkLayout();

    // Put the list option back, so the rest of the suite sees the mail list as it is by default.
    await open('#/settings/labels');
    await page.waitForSelector('#labelColorRows');
    await tap(page, '#labelColorRows');
    await astral(mock, (own) => own.labels?.colorRows === false);
  });

  scenario('Display: density, avatars, reduce motion and higher contrast apply at once, are saved to the account, and can be restored', async ({ page, open, mock, checkLayout }) => {
    const look = () => page.evaluate(() => ({ motion: document.documentElement.dataset.motion, contrast: document.documentElement.dataset.contrast ?? null }));
    await open('#/settings/display');
    await shown(page, 'display');
    assert.equal(await isChecked(page, 'input[name="display-density"][value="comfortable"]'), true);
    assert.deepEqual(await look(), { motion: 'system', contrast: null });

    await tap(page, choice('display-density', 'cozy'));
    await tap(page, '#displayAvatars');
    await tap(page, choice('text-reduceMotion', 'on'));
    await tap(page, '#textContrast');
    assert.deepEqual(await look(), { motion: 'on', contrast: 'high' }, 'the page changes at once');
    await checkLayout();
    const layout = (await astral(mock, (own) => own.layout?.highContrast === true && own.layout.density === 'cozy')).layout;
    assert.equal(layout.avatars, true);
    assert.equal(layout.reduceMotion, 'on');

    await reload(page, '#displayAvatars');
    assert.equal(await isChecked(page, 'input[name="display-density"][value="cozy"]'), true);
    assert.equal(await isChecked(page, '#displayAvatars'), true);
    assert.equal(await isChecked(page, 'input[name="text-reduceMotion"][value="on"]'), true);
    assert.equal(await isChecked(page, '#textContrast'), true);
    assert.deepEqual(await look(), { motion: 'on', contrast: 'high' });
    await open('#/mail/INBOX');
    await page.waitForSelector('.mail-workspace');
    const workspace = await page.$eval('.mail-workspace', (node) => ({ density: node.dataset.density, avatars: node.dataset.avatars }));
    assert.deepEqual(workspace, { density: 'cozy', avatars: 'on' });
    await checkLayout();

    // "Reset to defaults" of the text group leaves the layout choices alone; "Restore all defaults" puts everything back.
    await open('#/settings/display');
    await page.waitForSelector('#textContrast');
    await tap(page, '[data-text-reset]');
    await waitForToast(page, 'Text options restored.');
    assert.equal(await isChecked(page, '#textContrast'), false);
    assert.deepEqual(await look(), { motion: 'system', contrast: null });
    assert.equal(await isChecked(page, 'input[name="display-density"][value="cozy"]'), true);
    await tap(page, '[data-display-reset]');
    await waitForToast(page, 'Display options restored.');
    assert.equal(await isChecked(page, 'input[name="display-density"][value="comfortable"]'), true);
    assert.equal(await isChecked(page, '#displayAvatars'), false);
    const restored = (await astral(mock, (own) => own.layout?.density === 'comfortable' && own.layout.highContrast === false)).layout;
    assert.equal(restored.avatars, false);
    assert.equal(restored.reduceMotion, 'system');
  });

  scenario('Alerts: desktop notifications follow the browser permission; sound, tone, volume and the unread count in the title are kept in this browser', async ({ page, context, stack, open, guard, checkLayout }) => {
    const origin = new URL(stack.baseUrl).origin;
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('astral-alerts')));
    // Blocked in the browser: the switch cannot be used and the page says why.
    await context.setPermission(origin, { permission: { name: 'notifications' }, state: 'denied' });
    await open('#/settings/alerts');
    await shown(page, 'alerts');
    assert.equal(await page.$eval('#alertNotify', (input) => input.disabled), true);
    assert.match(await textOf(page, '[data-notify-note]'), /^Notifications are blocked for this site\./);
    await checkLayout();

    await context.setPermission(origin, { permission: { name: 'notifications' }, state: 'granted' });
    await reload(page, '#alertNotify');
    assert.equal(await page.$eval('#alertNotify', (input) => input.disabled), false);
    assert.equal(await textOf(page, '[data-notify-note]'), 'Shows the sender and subject when mail arrives while you are away from this tab.');
    assert.equal(await page.$eval('#alertSoundId', (select) => select.disabled), true, 'the tone can be chosen once sounds are on');

    await tap(page, '#alertNotify');
    await page.waitForFunction(() => document.querySelector('#alertNotify').checked);
    await tap(page, '#alertSound');
    await page.waitForFunction(() => !document.querySelector('#alertSoundId').disabled);
    await page.select('#alertSoundId', 'tone-1');
    // Choosing a tone plays it: the tone file is fetched (from wherever this build serves its assets).
    await until(() => guard.requests().some((request) => /^GET \S*\/audio\/tone-1\./.test(request)), { message: 'the chosen tone was not fetched' });
    await page.focus('#alertVolume');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    assert.equal(await textOf(page, '[data-volume-out]'), '60%');
    await tap(page, '#alertWhileOpen');
    // The inbox has unread mail, so the title starts with its count until the option is switched off.
    await page.waitForFunction(() => /^\(\d+\+?\) /.test(document.title));
    await tap(page, '#alertTitle');
    await page.waitForFunction(() => !/^\(/.test(document.title));
    assert.deepEqual(await stored(), { notify: true, sound: true, soundId: 'tone-1', volume: 0.6, whileOpen: true, titleCount: false });
    assert.match(await textOf(page, '[data-interval-note]'), /^Your mailbox is checked /);

    await reload(page, '#alertNotify');
    assert.equal(await isChecked(page, '#alertNotify'), true);
    assert.equal(await isChecked(page, '#alertSound'), true);
    assert.equal(await valueOf(page, '#alertSoundId'), 'tone-1');
    assert.equal(await valueOf(page, '#alertVolume'), '60');
    assert.equal(await isChecked(page, '#alertWhileOpen'), true);
    assert.equal(await isChecked(page, '#alertTitle'), false);
    assert.equal(await page.evaluate(() => /^\(/.test(document.title)), false);
  });

  scenario('Privacy report: trackers of opened mail are listed, link cleaning is saved and Reset empties the report', async ({ page, open, mock, checkLayout }) => {
    await open('#/settings/privacy');
    await shown(page, 'privacy');
    assert.equal(await textOf(page, '.report-empty b'), 'Nothing to report yet');
    assert.equal(await page.$eval(`${PANEL} [data-reset]`, (button) => button.disabled), true);
    assert.equal(await isChecked(page, '#cleanLinks'), true, 'link cleaning is on by default');
    await checkLayout();

    // Opening the newsletter of the seed mail, which carries trackers, puts it in the report.
    const newsletter = (await mock.messages('INBOX')).find((message) => message.subject === 'Little things that make a big difference');
    await open(`#/mail/INBOX/${newsletter.uid}`);
    await page.waitForSelector('.tracker-banner');
    const stats = (await astral(mock, (own) => Object.keys(own.trackerStats?.weeks ?? {}).length > 0)).trackerStats;
    const week = Object.values(stats.weeks)[0];
    const hits = Object.values(week.t).reduce((sum, count) => sum + count, 0);

    await open('#/settings/privacy');
    await page.waitForSelector('.report-totals');
    assert.deepEqual(await textsOf(page, '.report-totals b'), [String(hits), '1', String(Object.keys(week.t).length)]);
    const reportRows = await page.$$eval('.report-rows', (lists) => lists.map((list) => [...list.querySelectorAll('.report-name')].map((name) => name.textContent)));
    assert.deepEqual([...reportRows[0]].sort(), Object.keys(week.t).sort(), 'who tried to track');
    assert.ok(reportRows[0].includes('mailchimp.com'));
    assert.deepEqual(reportRows[1], ['notion.example'], 'the sender that embeds them');
    await checkLayout();

    await tap(page, '#cleanLinks');
    assert.equal((await astral(mock, (own) => own.trackerPrefs?.cleanLinks === false)).trackerPrefs.cleanLinks, false);
    await reload(page, '#cleanLinks');
    assert.equal(await isChecked(page, '#cleanLinks'), false);
    assert.equal(await exists(page, '.report-totals'), true, 'the report is kept in the account');

    await tap(page, `${PANEL} [data-reset]`);
    await dialogOpen(page);
    assert.equal(await textOf(page, `${DIALOG} h3`), 'Reset the privacy report?');
    await tap(page, DIALOG_DANGER);
    await waitForToast(page, 'Report reset');
    assert.equal(await textOf(page, '.report-empty b'), 'Nothing to report yet');
    assert.equal(await page.$eval(`${PANEL} [data-reset]`, (button) => button.disabled), true);
    assert.deepEqual((await astral(mock, (own) => Object.keys(own.trackerStats?.weeks ?? { left: 1 }).length === 0)).trackerStats.weeks, {});

    // Back to the default, which the rest of the suite expects.
    await tap(page, '#cleanLinks');
    await astral(mock, (own) => own.trackerPrefs?.cleanLinks === true);
  });

  scenario('Send later: the suggestion, its quiet hours and weekends are saved to the account', async ({ page, open, mock, checkLayout }) => {
    await open('#/settings/send-later');
    await shown(page, 'send-later');
    assert.equal(await isChecked(page, '#nudgeEnabled'), true);
    assert.equal(await isChecked(page, '#nudgeWeekends'), true);
    await tap(page, '#nudgeWeekends');
    await page.select('#nudgeStart', '1020');
    const nudge = (await astral(mock, (own) => own.sendNudge?.weekends === false && own.sendNudge.quietStart === 1020)).sendNudge;
    assert.equal(nudge.enabled, true);
    await checkLayout();

    await reload(page, '#nudgeEnabled');
    assert.equal(await isChecked(page, '#nudgeWeekends'), false);
    assert.equal(await valueOf(page, '#nudgeStart'), '1020');

    // Switching the suggestion off greys out the hours; the choice is saved as well.
    await tap(page, '#nudgeEnabled');
    assert.equal(await page.$eval('#nudgeStart', (select) => select.disabled), true);
    assert.equal(await page.$eval('#nudgeWeekends', (input) => input.disabled), true);
    await astral(mock, (own) => own.sendNudge?.enabled === false);
    await tap(page, '#nudgeEnabled');
    assert.equal(await page.$eval('#nudgeStart', (select) => select.disabled), false);
    await astral(mock, (own) => own.sendNudge?.enabled === true);
  });

  scenario('a choice that applies at once is kept when another section is saved right after it', async ({ page, open, mock }) => {
    await open('#/settings/send-later');
    await shown(page, 'send-later');
    await page.select('#nudgeEnd', '480');
    // No waiting: Save changes of another section is pressed while the choice above is still on its way to SOGo.
    await visit(page, 'mail');
    await tap(page, '#f-attachmentsAbove');
    await save(page);
    const { defaults, settings } = await preferences(mock);
    assert.equal(Number(defaults.SOGoMailDisplayAttachmentAbove), 1);
    assert.equal(settings.AstralMail?.sendNudge?.quietEnd, 480, 'saving Mail did not erase the Send later choice');

    // And the other way round: a choice saved a while ago survives a later save in the same visit.
    await visit(page, 'privacy');
    await tap(page, '#cardImages');
    const own = await astral(mock, (settings) => settings.cards?.images === true);
    await visit(page, 'mail');
    await tap(page, '#f-attachmentsAbove');
    await save(page);
    const after = await preferences(mock);
    assert.equal(Number(after.defaults.SOGoMailDisplayAttachmentAbove), 0);
    assert.deepEqual(after.settings.AstralMail, own, 'everything the app keeps in the settings is still there');

    await visit(page, 'privacy');
    assert.equal(await isChecked(page, '#cardImages'), true);
    await tap(page, '#cardImages');
    await astral(mock, (settings) => settings.cards?.images === false);
  });

  scenario('Scheduled send: the card goes from not set up to ready with the app password, keeps the inbox copy choice and can be removed', async ({ page, open, mock, guard, checkLayout }) => {
    guard.allow(/POST \/api\/scheduled\/credential -> 400/);
    const state = () => textOf(page, `${PANEL} .schedule-state b`);
    const result = (tone) => page.waitForFunction((expected) => {
      const line = document.querySelector('[data-result]');
      return line.classList.contains(`is-${expected}`) && !document.querySelector('#schedulePassword').disabled ? line.textContent : false;
    }, {}, tone).then((handle) => handle.jsonValue());
    await open('#/settings/scheduled-send');
    await shown(page, 'scheduled-send');
    await page.waitForFunction(() => document.querySelector('#settingsPanel .schedule-state b')?.textContent === 'Not set up');
    assert.equal(await textOf(page, '[data-credential-form] button[type="submit"]'), 'Check and save');
    assert.equal(await page.$eval('[data-auto-setup]', (button) => button.disabled), false, 'Set this up for me is offered');
    assert.equal(await exists(page, '#scheduleCopy'), false, 'nothing to configure without an app password');
    assert.equal(await exists(page, `${PANEL} [data-remove]`), false);
    await checkLayout();

    await tap(page, '[data-credential-form] button[type="submit"]');
    assert.equal(await result('error'), 'Paste the app password from mailcow.');
    await page.type('#schedulePassword', 'not-the-app-password');
    await tap(page, '[data-credential-form] button[type="submit"]');
    assert.match(await result('error'), /^The mail server did not accept that app password for sending\./);
    assert.equal(await state(), 'Not set up');

    await fill(page, '#schedulePassword', 'demo-app-password');
    await tap(page, '[data-credential-form] button[type="submit"]');
    assert.equal(await result('ok'), 'Your mail server accepted the app password. It is stored encrypted and you can now schedule messages.');
    assert.equal(await state(), 'Ready');
    assert.equal(await valueOf(page, '#schedulePassword'), '', 'the password is not left in the field');
    assert.equal(await textOf(page, '[data-credential-form] button[type="submit"]'), 'Check and replace');
    const { smtp } = await mock.state('mailServer');
    assert.deepEqual(smtp.authAttempts.slice(-2), ['demo@example.test:rejected', 'demo@example.test:accepted'], 'both passwords were tried at the mail server');
    await checkLayout();

    assert.equal(await isChecked(page, '#scheduleCopy'), false);
    await tap(page, '#scheduleCopy');
    await waitForToast(page, 'New scheduled messages will also be delivered to your inbox.');
    await reload(page, '#scheduleCopy');
    assert.equal(await state(), 'Ready');
    assert.equal(await isChecked(page, '#scheduleCopy'), true);

    await tap(page, `${PANEL} [data-test]`);
    assert.match(await result('ok'), /^The app password works for sending\./);

    await tap(page, `${PANEL} [data-remove]`);
    await dialogOpen(page);
    assert.equal(await textOf(page, `${DIALOG} h3`), 'Remove the app password');
    await tap(page, DIALOG_DANGER);
    await page.waitForFunction(() => document.querySelector('#settingsPanel .schedule-state b')?.textContent === 'Not set up');
    assert.equal(await exists(page, '#scheduleCopy'), false);
  });

  scenario('Appearance and Account and security: the theme is kept in this browser, and the account page links to the mail server', async ({ page, context, stack, open, checkLayout }) => {
    const theme = () => page.$eval('html', (root) => root.dataset.theme);
    await open('#/settings/appearance');
    await shown(page, 'appearance');
    assert.equal(await theme(), 'dark');
    await tap(page, '[data-theme-option="light"]');
    assert.equal(await theme(), 'light');
    assert.equal(await page.$eval('[data-theme-option="light"]', (button) => button.getAttribute('aria-pressed')), 'true');
    await checkLayout();
    await reload(page, '[data-theme-option]');
    assert.equal(await theme(), 'light');
    assert.equal(await page.$eval('[data-theme-option="light"]', (button) => button.getAttribute('aria-pressed')), 'true');

    await context.setPermission(new URL(stack.baseUrl).origin, { permission: { name: 'clipboard-read' }, state: 'granted' }, { permission: { name: 'clipboard-write' }, state: 'granted' });
    await visit(page, 'security');
    assert.deepEqual(await textsOf(page, '.account-summary b, .account-summary small'), ['Demo User', 'demo@example.test']);
    const link = await page.$eval(`${PANEL} .static-body a.btn.primary`, (anchor) => ({ href: anchor.getAttribute('href'), target: anchor.target, rel: anchor.rel }));
    assert.deepEqual(link, { href: `${stack.mockUrl}/user`, target: '_blank', rel: 'noopener noreferrer' });
    const address = await valueOf(page, `${PANEL} .copy-box input`);
    assert.equal(address, `${stack.mockUrl}/SOGo/dav/demo@example.test/`);
    await tap(page, `${PANEL} [data-copy]`);
    await waitForToast(page, 'Copied to the clipboard.');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), address);
    await checkLayout();
  });

  scenario('unsaved changes are marked, survive moving around, are asked about before the page is left, and can be discarded', async ({ page, open, mock }) => {
    const before = (await preferences(mock)).defaults;
    const categories = () => valuesOf(page, '[data-part="categories"] [aria-label="Category name"]');
    await open('#/settings/general');
    await shown(page, 'general');
    const untouched = (await isChecked(page, '#f-animationMode-0')) ? 0 : 2;
    assert.equal(await isDirty(page), false);
    assert.equal(await page.$eval(DISCARD, (button) => button.hidden), true);
    await tap(page, 'label:has(> #f-animationMode-1)');
    assert.equal(await isDirty(page), true);
    assert.equal(await page.$eval(SAVE, (button) => button.disabled), false);
    assert.equal(await dirtyDot(page, 'general'), true);

    await visit(page, 'contacts');
    assert.equal(await isDirty(page), false, 'each section has its own unsaved state');
    await tap(page, `${PANEL} [data-action="addCategory"]`);
    await page.keyboard.type('Not saved');
    assert.equal(await dirtyDot(page, 'contacts'), true);
    assert.equal(await dirtyDot(page, 'general'), true, 'the index still marks the other section');

    // Leaving Settings for the mailbox and coming straight back keeps both edits, also the one whose section is not opened.
    await tap(page, '#mailFolders a[href="#/mail/INBOX"]');
    await page.waitForSelector('.mail-workspace');
    await open('#/settings/contacts');
    await shown(page, 'contacts');
    assert.ok((await categories()).includes('Not saved'));
    assert.equal(await isDirty(page), true);
    assert.equal(await dirtyDot(page, 'general'), true);
    await tap(page, '#mailFolders a[href="#/mail/INBOX"]');
    await page.waitForSelector('.mail-workspace');
    await open('#/settings/mail');
    await shown(page, 'mail');
    assert.equal(await isDirty(page), false);
    assert.equal(await dirtyDot(page, 'general'), true, 'still marked after a second visit that did not open it');
    assert.equal(await dirtyDot(page, 'contacts'), true);

    // Reloading with unsaved changes asks first; staying keeps them. The page waits for the answer, so the reload is
    // only awaited once the question was answered.
    const asked = new Promise((resolve) => {
      page.once('dialog', resolve);
    });
    const reloading = page.evaluate(() => {
      window.location.reload();
    });
    const dialog = await asked;
    assert.equal(dialog.type(), 'beforeunload');
    await dialog.dismiss();
    await reloading;
    await visit(page, 'contacts');
    assert.ok((await categories()).includes('Not saved'));

    await tap(page, DISCARD);
    assert.equal((await categories()).includes('Not saved'), false);
    assert.equal(await dirtyDot(page, 'contacts'), false);
    await visit(page, 'general');
    assert.equal(await isChecked(page, '#f-animationMode-1'), true, 'the other section still holds its edit');
    await tap(page, DISCARD);
    assert.equal(await isChecked(page, `#f-animationMode-${untouched}`), true);
    assert.equal(await dirtyDot(page, 'general'), false);

    // Nothing is unsaved any more: the page reloads without a question, and nothing reached the server.
    await reload(page, '#f-timeZone');
    const after = (await preferences(mock)).defaults;
    assert.equal(after.SOGoAnimationMode, before.SOGoAnimationMode);
    assert.deepEqual(after.SOGoContactsCategories, before.SOGoContactsCategories);
  });

  scenario('on a phone every section fits the screen, and so does the filter dialog', { viewport: PHONE }, async ({ page, open, checkLayout }) => {
    for (const [id, title] of SECTIONS) {
      await open(`#/settings/${id}`);
      await page.waitForFunction((expected) => document.querySelector('#settingsPanel h2')?.textContent === expected, {}, title);
      await checkLayout();
    }
    await open('#/settings/filters');
    await tap(page, '[data-action="newFilter"]');
    await dialogOpen(page, `${DIALOG} #filter-name`);
    await checkLayout();
    await page.keyboard.press('Escape');
    await dialogClosed(page);
    await open('#/settings/labels');
    await tap(page, '[data-action="pickColor"][data-index="0"]');
    await page.waitForSelector('#labelColorPopover [data-done]');
    await checkLayout();
    await tap(page, '#labelColorPopover [data-done]');
  });
});

/**
 * A scenario in which SOGo takes over the Sieve script. From then on the mail server has no external script, which
 * SOGo reports with a 404 every time the app asks (at every start); the mock's script is put back afterwards, so the
 * next scenario starts where this one did.
 */
const takingOverSieve = (body) => async (fixtures) => {
  fixtures.guard.allow(NO_EXTERNAL_SIEVE);
  try {
    await body(fixtures);
  } finally {
    await fixtures.mock.action('external-sieve', { active: true });
  }
};

suite('Settings: filters and notification emails', { env: { MOCK_NOTIFICATION: '1' } }, (scenario) => {
  scenario('a filter made with the filter dialog is saved, and filters are edited, reordered, switched off and deleted', async ({ page, open, mock, checkLayout }) => {
    await open('#/settings/filters');
    await shown(page, 'filters');
    assert.deepEqual(await filterNames(page), ['Mailing lists', 'Big attachments', 'Everything']);
    assert.deepEqual(await textsOf(page, `${FILTER_ROWS} .row-preview`), ['2 rules: File the message in INBOX/Lists, Flag the message with seen', '1 rule: Flag the message with flagged', 'All messages: Keep the message']);

    await tap(page, '[data-action="newFilter"]');
    await dialogOpen(page, `${DIALOG} #filter-name`);
    assert.equal(await textOf(page, `${DIALOG} h3`), 'New filter');
    await tap(page, DIALOG_OK);
    await dialogError(page, 'Fix the highlighted fields.');
    assert.deepEqual(await textsOf(page, `${DIALOG} .filter-editor .field-error`), ['Enter a name for the filter.', 'Enter a value.', 'Fill in this action.']);
    await checkLayout();

    await page.type('#filter-name', 'Invoices');
    await page.select('#filter-match', 'any');
    await page.waitForSelector(`${DIALOG} [data-path="rules.0.value"]`);
    await page.type(`${DIALOG} [data-path="rules.0.value"]`, 'invoice');
    await tap(page, `${DIALOG} [data-add-rule]`);
    await page.select(`${DIALOG} [data-path="rules.1.field"]`, 'from');
    await page.waitForSelector(`${DIALOG} [data-path="rules.1.value"]`);
    await page.type(`${DIALOG} [data-path="rules.1.value"]`, 'billing@');
    await page.select(`${DIALOG} select[data-path="actions.0.argument"]`, 'Projects/Clients');
    await tap(page, `${DIALOG} [data-add-action]`);
    await page.select(`${DIALOG} [data-path="actions.1.method"]`, 'addflag');
    await page.select(`${DIALOG} select[data-path="actions.1.argument"]`, 'flagged');
    await tap(page, DIALOG_OK);
    await dialogClosed(page);
    assert.deepEqual(await filterNames(page), ['Mailing lists', 'Big attachments', 'Everything', 'Invoices']);
    assert.equal((await textsOf(page, `${FILTER_ROWS} .row-preview`))[3], '2 rules: File the message in Projects/Clients, Flag the message with flagged');
    assert.equal(await isDirty(page), true);

    // Edit it again: the dialog shows what was entered.
    await tap(page, '[aria-label="Edit Invoices"]');
    await dialogOpen(page, `${DIALOG} #filter-name`);
    assert.equal(await textOf(page, `${DIALOG} h3`), 'Edit filter');
    assert.equal(await valueOf(page, `${DIALOG} [data-path="rules.1.value"]`), 'billing@');
    await fill(page, `${DIALOG} [data-path="rules.1.value"]`, 'billing@example.test');
    await tap(page, DIALOG_OK);
    await dialogClosed(page);

    // Reorder with the arrow (focus follows the filter) and by dragging.
    await tap(page, '[aria-label="Move Invoices up"]');
    assert.deepEqual(await filterNames(page), ['Mailing lists', 'Big attachments', 'Invoices', 'Everything']);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Move Invoices up');
    const rows = await page.$$(FILTER_ROWS);
    await rows[0].drag(rows[1]);
    await rows[1].drop(rows[0]);
    assert.deepEqual(await filterNames(page), ['Big attachments', 'Mailing lists', 'Invoices', 'Everything']);

    await tap(page, '[aria-label="Enable Invoices"]');
    assert.equal(await isChecked(page, '[aria-label="Enable Invoices"]'), false);

    await tap(page, '[aria-label="Delete Big attachments"]');
    await dialogOpen(page);
    assert.equal(await textOf(page, `${DIALOG} .modal-message`), '"Big attachments" will be deleted when you save.');
    await tap(page, `${DIALOG} .form-actions button:not(.danger)`);
    await dialogClosed(page);
    assert.equal((await filterNames(page)).length, 4, 'Cancel keeps the filter');
    await tap(page, '[aria-label="Delete Big attachments"]');
    await dialogOpen(page);
    await tap(page, DIALOG_DANGER);
    await dialogClosed(page);
    assert.deepEqual(await filterNames(page), ['Mailing lists', 'Invoices', 'Everything']);
    await checkLayout();
    await save(page);

    const filters = await savedFilters(mock);
    assert.deepEqual(filters.map((filter) => filter.name), ['Mailing lists', 'Invoices', 'Everything']);
    const invoices = filters[1];
    assert.equal(Number(invoices.active), 0);
    assert.equal(invoices.match, 'any');
    assert.deepEqual(invoices.rules, [{ field: 'subject', operator: 'contains', value: 'invoice' }, { field: 'from', operator: 'contains', value: 'billing@example.test' }]);
    assert.deepEqual(invoices.actions, [{ method: 'fileinto', argument: 'Projects/Clients' }, { method: 'addflag', argument: 'flagged' }]);
    assert.equal(Number(filters[0].active), 1, 'the other filters are sent back as they were');
    assert.deepEqual(filters[2], { name: 'Everything', active: 1, match: 'allmessages', actions: [{ method: 'keep' }] });

    await reload(page, FILTER_ROWS);
    assert.deepEqual(await filterNames(page), ['Mailing lists', 'Invoices', 'Everything']);
    assert.equal(await isChecked(page, '[aria-label="Enable Invoices"]'), false);
    assert.equal(await isChecked(page, '[aria-label="Enable Mailing lists"]'), true);
  });

  scenario('"move receipts to Finance" is previewed as a sentence with its word list and match count, creates the folder and is saved as a filter', takingOverSieve(async ({ page, open, mock, checkLayout }) => {
    const words = ['receipt', 'invoice', 'order confirmation', 'payment received'];
    await open('#/settings/filters');
    await shown(page, 'filters');
    assert.equal(await textOf(page, '#nlTitle'), 'Write a rule in plain words');
    await previewRule(page, 'move receipts to Finance');
    const preview = await readPreview(page);
    assert.equal(preview.sentence, 'When a message has a subject containing any of "receipt", "invoice", "order confirmation" or "payment received", move it to Finance.');
    const expected = await inboxMatches(mock, (message) => words.some((word) => message.subject.toLowerCase().includes(word)));
    assert.ok(expected.matched > 0, 'the seed inbox has receipts');
    assert.equal(preview.count, countLine(expected));
    assert.equal(await valueOf(page, '#nl-set-0'), words.join(', '), 'the words behind "receipts" are shown and can be changed');
    assert.equal(await textOf(page, 'label[for="nl-set-0"]'), 'Subject words for receipts');
    // There is no folder called Finance: the preview says it will make one instead of guessing another folder.
    assert.deepEqual(preview.folderToCreate, ['Create the folder "Finance" when I add this filter']);
    assert.equal(await isChecked(page, '[data-nl-create="0"]'), true);
    assert.equal(preview.risk, null, 'moving mail needs no extra confirmation');
    assert.equal(preview.name, 'Receipts: move to Finance');
    assert.equal(preview.match, 'any');
    assert.deepEqual(preview.conditions, words.map((word) => ['subject', 'contains', word]));
    assert.deepEqual(preview.actions, [['fileinto', 'Finance']]);
    await checkLayout();

    // Taking a word out of the list changes the details, the sentence and the count with it.
    await fill(page, '#nl-set-0', 'receipt, invoice');
    await page.waitForFunction(() => document.querySelectorAll('#modalRoot .rule-row:not(.action-row)').length === 2);
    const narrowed = await readPreview(page);
    assert.equal(narrowed.sentence, 'When a message has a subject containing any of "receipt" or "invoice", move it to Finance.');
    assert.equal(narrowed.count, countLine(await inboxMatches(mock, (message) => ['receipt', 'invoice'].some((word) => message.subject.toLowerCase().includes(word)))));
    await fill(page, '#nl-set-0', words.join(', '));
    await page.waitForFunction(() => document.querySelectorAll('#modalRoot .rule-row:not(.action-row)').length === 4);

    await addPreviewedRule(page);
    assert.equal((await filterNames(page)).at(-1), 'Receipts: move to Finance');
    assert.equal((await textsOf(page, `${FILTER_ROWS} .row-preview`)).at(-1), '4 rules: File the message in Finance');
    assert.equal(await valueOf(page, '#nlText'), '', 'the box is ready for the next rule');
    assert.ok((await mock.state('mail')).folders.some((folder) => folder.path === 'Finance'), 'the folder was created');
    await page.waitForSelector('#mailFolders a[href="#/mail/Finance"]');
    assert.equal(await savedFilter(mock, 'Receipts: move to Finance'), undefined, 'nothing is saved before Save changes');
    assert.equal(await isDirty(page), true);

    await save(page);
    assert.deepEqual(await savedFilter(mock, 'Receipts: move to Finance'), {
      name: 'Receipts: move to Finance',
      active: 1,
      match: 'any',
      rules: words.map((value) => ({ field: 'subject', operator: 'contains', value })),
      actions: [{ method: 'fileinto', argument: 'Finance' }],
    });
    await reload(page, FILTER_ROWS);
    assert.ok((await filterNames(page)).includes('Receipts: move to Finance'));
  }));

  scenario('a rule with two conditions is previewed and saved, and a folder name that is only close is pointed out', takingOverSieve(async ({ page, open, mock, checkLayout }) => {
    const withAttachment = (word) => (message) => message.subject.toLowerCase().includes(word) && message.attachments.length > 0;
    await open('#/settings/filters');
    await shown(page, 'filters');

    // "Project" is not a folder, "Projects" is: the preview uses it and says so. Cancel adds nothing.
    await previewRule(page, 'move newsletters to Project');
    const guessed = await readPreview(page);
    assert.deepEqual(guessed.notes, ['I used the folder "Projects" for "Project".']);
    assert.deepEqual(guessed.folderToCreate, []);
    assert.deepEqual(guessed.actions, [['fileinto', 'Projects']]);
    assert.equal(guessed.sentence, 'When a message has a subject containing any of "newsletter" or "digest", move it to Projects.');
    await checkLayout();
    const listed = await filterNames(page);
    await tap(page, `${DIALOG} .form-actions button:not(.primary)`);
    await dialogClosed(page);
    assert.deepEqual(await filterNames(page), listed);
    assert.equal(await isDirty(page), false);

    await previewRule(page, 'if the subject has invoice and it has an attachment, move it to Billing');
    const preview = await readPreview(page);
    assert.equal(preview.sentence, 'When a message has a subject containing "invoice" and has an attachment, move it to Billing.');
    assert.equal(preview.match, 'all');
    assert.deepEqual(preview.conditions, [['subject', 'contains', 'invoice'], ['header', 'Content-Type', 'contains', 'multipart/mixed']]);
    assert.deepEqual(preview.actions, [['fileinto', 'Billing']]);
    assert.deepEqual(preview.folderToCreate, ['Create the folder "Billing" when I add this filter']);
    assert.equal(preview.count, countLine(await inboxMatches(mock, withAttachment('invoice'))));

    // The details are editable: with another subject word both conditions are tested against the inbox again.
    const launches = await inboxMatches(mock, withAttachment('launch'));
    assert.ok(launches.matched > 0, 'the seed inbox has mail about a launch with attachments');
    await fill(page, `${DIALOG} [data-path="rules.0.value"]`, 'launch');
    await page.waitForFunction((line) => document.querySelector('[data-nl-count]').textContent === line, {}, countLine(launches));
    assert.equal(await textOf(page, '[data-nl-summary]'), 'When a message has a subject containing "launch" and has an attachment, move it to Billing.');
    await fill(page, `${DIALOG} [data-path="rules.0.value"]`, 'invoice');

    await addPreviewedRule(page);
    await save(page);
    assert.deepEqual(await savedFilter(mock, 'Subject invoice: move to Billing'), {
      name: 'Subject invoice: move to Billing',
      active: 1,
      match: 'all',
      rules: [{ field: 'subject', operator: 'contains', value: 'invoice' }, { field: 'header', custom_header: 'Content-Type', operator: 'contains', value: 'multipart/mixed' }],
      actions: [{ method: 'fileinto', argument: 'Billing' }],
    });
    assert.ok((await mock.state('mail')).folders.some((folder) => folder.path === 'Billing'));
    await reload(page, FILTER_ROWS);
    assert.ok((await filterNames(page)).includes('Subject invoice: move to Billing'));
  }));

  scenario('a rule that deletes or forwards mail cannot be added before its box is ticked', takingOverSieve(async ({ page, open, mock, checkLayout }) => {
    await open('#/settings/filters');
    await shown(page, 'filters');
    const listed = await filterNames(page);

    await previewRule(page, 'forward mail from boss@example.com to me@partner.example.org');
    const forward = await readPreview(page);
    assert.equal(forward.sentence, 'When a message is from "boss@example.com", forward it to me@partner.example.org and keep it in your inbox.');
    assert.equal(forward.risk, 'I understand this filter will forward matching messages to me@partner.example.org.');
    assert.deepEqual(forward.actions, [['redirect', 'me@partner.example.org'], ['keep']]);
    assert.equal(forward.notes.length, 1, 'it says that a copy is kept');
    await tap(page, DIALOG_OK);
    await dialogError(page, 'Tick the box to confirm what this filter will do.');
    await checkLayout();
    await page.keyboard.press('Escape');
    await dialogClosed(page);
    assert.deepEqual(await filterNames(page), listed, 'nothing was added');

    await previewRule(page, 'delete mail from spam@example.com');
    const remove = await readPreview(page);
    assert.equal(remove.sentence, 'When a message is from "spam@example.com", move it to Trash (this deletes it).');
    assert.equal(remove.risk, 'I understand this filter will move matching messages to Trash.');
    assert.equal(await isChecked(page, `${DIALOG} [data-nl-ack]`), false);
    await tap(page, DIALOG_OK);
    await dialogError(page, 'Tick the box to confirm what this filter will do.');
    assert.deepEqual(await filterNames(page), listed);
    await tap(page, `${DIALOG} [data-nl-ack]`);
    await addPreviewedRule(page);
    assert.deepEqual(await filterNames(page), [...listed, 'From spam@example.com: delete']);
    await save(page);
    assert.deepEqual(await savedFilter(mock, 'From spam@example.com: delete'), {
      name: 'From spam@example.com: delete',
      active: 1,
      match: 'all',
      rules: [{ field: 'from', operator: 'contains', value: 'spam@example.com' }],
      actions: [{ method: 'fileinto', argument: 'Trash' }],
    });
  }));

  scenario('a sentence that is not a rule gets help and examples instead of a preview', async ({ page, open, checkLayout }) => {
    await open('#/settings/filters');
    await shown(page, 'filters');
    await tap(page, '[data-action="nlPreview"]');
    await page.waitForSelector('[data-part="nl-result"] .nl-help');
    assert.match(await textOf(page, '[data-part="nl-result"]'), /^Type what the rule should do first/);

    await fill(page, '#nlText', 'make me a sandwich');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-part="nl-result"]')?.textContent.includes('What I still need'));
    assert.match(await textOf(page, '[data-part="nl-result"]'), /I could not find a condition or an action in that sentence\..*I did not use: sandwich\./);
    assert.equal(await exists(page, DIALOG), false, 'no preview opens');
    await checkLayout();

    const examples = await textsOf(page, '[data-action="nlExample"]');
    assert.equal(examples[0], 'Move receipts to Finance');
    await tap(page, '[data-action="nlExample"]');
    assert.equal(await valueOf(page, '#nlText'), examples[0], 'an example can be taken over into the box');
    assert.equal(await isDirty(page), false);
  });

  scenario('Notification: emails about new mail are switched on for an address with a message', async ({ page, open, mock, checkLayout }) => {
    await open('#/settings/notification');
    await shown(page, 'notification');
    assert.equal(await isChecked(page, '#f-enabled'), false);
    await tap(page, '#f-enabled');
    await page.waitForSelector('#f-addresses', { visible: true });
    await page.type('#f-addresses', 'pager@example.org');
    await page.keyboard.press('Enter');
    await fill(page, '#f-message', 'New mail is waiting.');
    await checkLayout();
    await save(page);
    const notification = (await preferences(mock)).defaults.Notification;
    assert.equal(Number(notification.enabled), 1);
    assert.deepEqual(notification.notificationAddress, ['pager@example.org']);
    assert.equal(notification.notificationMessage, 'New mail is waiting.');

    await reload(page, '#f-enabled');
    assert.equal(await isChecked(page, '#f-enabled'), true);
    assert.equal(await valueOf(page, '#f-message'), 'New mail is waiting.');
    assert.deepEqual(await page.$$eval('[data-part="chips:addresses"] .chip', (nodes) => nodes.map((node) => node.firstChild.textContent)), ['pager@example.org']);
  });

  scenario('an active Sieve script of another program is announced, and a plain-words rule replaces it only with consent', takingOverSieve(async ({ page, open, mock, checkLayout }) => {
    const NOTICE = `${PANEL} [data-action="takeOverSieve"]`;
    assert.deepEqual(await mock.state('sieve'), { externalScriptActive: true });
    for (const id of ['filters', 'vacation', 'forward', 'notification']) {
      await open(`#/settings/${id}`);
      await shown(page, id);
      assert.equal(await textOf(page, `${PANEL} .notice.warn b`), 'An external Sieve script is active.', `${id} says so`);
      assert.equal(await textOf(page, NOTICE), 'Let SOGo handle everything');
    }

    await visit(page, 'filters');
    const listed = (await filterNames(page)).length;
    await previewRule(page, 'mark emails from newsletter@example.com as read');
    assert.equal(await textOf(page, `${DIALOG} .notice.warn b`), 'An external Sieve script is active.');
    await tap(page, DIALOG_OK);
    await dialogError(page, 'Tick the box to let SOGo handle your filters.');
    assert.equal((await filterNames(page)).length, listed, 'nothing was added');
    await checkLayout();
    await tap(page, `${DIALOG} [data-nl-consent]`);
    await addPreviewedRule(page);
    assert.equal(await exists(page, NOTICE), false, 'SOGo takes the script over with the next save');
    assert.equal(await isDirty(page), true);
    assert.deepEqual(await mock.state('sieve'), { externalScriptActive: true }, 'the script stays until the filters are saved');
    await save(page);
    assert.deepEqual(await mock.state('sieve'), { externalScriptActive: false }, 'the save told the server to replace the script');
    const added = (await savedFilters(mock)).at(-1);
    assert.deepEqual(added.rules, [{ field: 'from', operator: 'contains', value: 'newsletter@example.com' }]);
    assert.deepEqual(added.actions, [{ method: 'addflag', argument: 'seen' }]);

    // The server no longer reports an external script: none of the Sieve sections warns any more.
    await reload(page, FILTER_ROWS);
    for (const id of ['filters', 'vacation', 'forward', 'notification']) {
      await visit(page, id);
      assert.equal(await exists(page, NOTICE), false, `${id} no longer warns`);
    }
  }));
});
