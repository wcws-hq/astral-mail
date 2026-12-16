/**
 * Search and labels: the search box of a folder with its scopes and filters, the search across all folders (Overview and
 * the command palette), saved searches, the label panel ("Label as:"), label chips, filtering by label and the filters
 * that label incoming mail.
 *
 * Not covered here, with the reason:
 *  - The label panel as a bottom sheet on a phone: the same code path with other CSS; the phone layout is covered by the display file.
 *  - The Filter menu without an "Important" entry: it needs the label renamed in Settings, Labels, which is another file's area.
 *  - Settings, Labels beyond the "Filters that apply it" column (colors, renaming, "Color rows by label"): another file's area.
 */
import assert from 'node:assert/strict';
import { appReady, signIn, waitForToast } from './lib/app.js';
import { suite } from './lib/harness.js';
import { until } from './lib/wait.js';

/** SOGo's default labels in the mock (dev/mock/preferences.ts SOGoMailLabelsColors). */
const LABEL = { important: '$label1', work: '$label2', personal: '$label3', todo: '$label4', later: '$label5' };
/**
 * SOGo answers "is an external Sieve script active" with 204 for yes and 404 for no (settings/store.js). The mock starts
 * with one active; once a filter is saved SOGo manages the filters and the answer is the 404, which is not a failure.
 */
const NO_EXTERNAL_SIEVE = /GET \/api\/sogo\/me\/activeExternalSieveScripts -> 404/;

const sorted = (list) => [...list].sort((a, b) => a - b);
const row = (uid) => `#mailList .mail-row[data-uid="${uid}"]`;
const option = (labelId) => `#lblList .lbl-opt[data-id="${labelId}"]`;
const text = (page, selector) => page.$eval(selector, (node) => node.textContent.trim());
const texts = (page, selector) => page.$$eval(selector, (nodes) => nodes.map((node) => node.textContent.trim()));

/** Retries an assertion until it holds: the screen and the mock settle a moment after an action. */
const eventually = (assertion, message) =>
  until(
    async () => {
      await assertion();
      return true;
    },
    { message },
  );

/**
 * The sidebar and the lists are drawn again whenever counts or headers arrive, which replaces their elements. A click
 * therefore looks its element up afresh and, when the element was replaced or is not on screen yet, tries again.
 * (Puppeteer's locator click is not used: it keeps waiting on the replaced element once it has started to scroll to it.)
 */
const act = (page, selector, perform) =>
  eventually(async () => {
    const element = await page.$(selector);
    assert.ok(element, `nothing on the page matches ${selector}`);
    await perform(element);
  }, `${selector} could not be reached`);
const click = (page, selector, options) => act(page, selector, (element) => element.click(options));
const hover = (page, selector) => act(page, selector, (element) => element.hover());

/** The uids of the messages the mock holds in a folder, optionally only those `keep` accepts. */
async function uidsIn(mock, folder, keep = () => true) {
  return (await mock.messages(folder)).filter((message) => !message.flags.includes('deleted') && keep(message)).map((message) => message.uid);
}
const flagsOf = async (mock, uid) => (await mock.messages()).find((message) => message.uid === uid).flags;
const hasFlag = (flag) => (message) => message.flags.includes(flag);
/** Waits until the mock's copy of these messages has (or lacks) the flag. */
const waitForFlag = (mock, uids, flag, present = true) =>
  mock.waitFor('mail', (state) => uids.every((uid) => state.messages.find((message) => message.uid === uid).flags.includes(flag) === present));

const rowUids = (page) => page.$$eval('#mailList .mail-row[data-uid]', (rows) => rows.map((node) => Number(node.dataset.uid)));
/** Waits until the list shows exactly these messages, in any order. */
function waitForRows(page, uids) {
  const expected = sorted(uids);
  return eventually(async () => assert.deepEqual(sorted(await rowUids(page)), expected), `the list did not show exactly the messages ${expected.join(', ')}`);
}
/** Waits for the "nothing matches" state of the list. */
async function waitForNoMatches(page) {
  await page.waitForFunction(() => document.querySelector('#mailList .empty-state b')?.textContent === 'No messages match');
  assert.equal(await text(page, '#mailList .empty-state p'), 'Try a different search or clear the filters.');
  assert.deepEqual(await rowUids(page), []);
}
const counter = (page) => text(page, '#listCounter .md-count-text');
/** Waits until the Inbox on screen has loaded all its rows: a scenario acts on the list only after that. Resolves to the uids. */
async function inboxLoaded(page, mock) {
  const all = await uidsIn(mock, 'INBOX');
  await waitForRows(page, all);
  return all;
}

/** Empties a text field with Select all and Backspace, so the app hears a real key press. */
async function emptyField(page, selector) {
  await page.focus(selector);
  await page.$eval(selector, (input) => input.select());
  await page.keyboard.press('Backspace');
}
/** Replaces what a text field holds by typing over the selected text. */
async function retype(page, selector, value) {
  await page.focus(selector);
  await page.$eval(selector, (input) => input.select());
  await page.keyboard.type(value);
}

const menuLabels = (page) => texts(page, '#mailMenu button .menu-label');
const checkedMenuLabels = (page) => texts(page, '#mailMenu button[aria-checked="true"] .menu-label');
/** Clicks the entry of the open popup menu with exactly this label. */
async function pickMenu(page, label) {
  await page.waitForSelector('#mailMenu');
  await eventually(async () => {
    const handle = await page.evaluateHandle((wanted) => [...document.querySelectorAll('#mailMenu button')].find((button) => button.querySelector('.menu-label')?.textContent === wanted) ?? null, label);
    const item = handle.asElement();
    assert.ok(item, `the menu has no "${label}" entry; it has: ${(await menuLabels(page)).join(' | ')}`);
    await item.click();
  }, `the menu entry "${label}" could not be chosen`);
}
/** Opens the Filter menu of the search box and chooses one entry. */
async function filterBy(page, label) {
  await click(page, '#searchOptions');
  await pickMenu(page, label);
}
/** The filters named in the "Showing" strip; empty while the strip is hidden. */
const showing = (page) => page.$eval('#filterRow', (strip) => (strip.hidden ? [] : [...strip.querySelectorAll('.md-filter-chip')].map((chip) => chip.textContent.trim())));

async function goToFolder(page, path, title) {
  await click(page, `#mailFolders a[href="#/mail/${path}"]`);
  await page.waitForSelector(`.mail-workspace[aria-label="${title} messages"]`);
  await appReady(page);
}

/** Opens a message in the reading pane and waits until it is drawn with its body. */
async function openMessage(page, uid) {
  await page.waitForSelector(row(uid));
  await click(page, row(uid));
  await page.waitForSelector(`${row(uid)}.selected`);
  await page.waitForSelector('#mailPreview .mail-frame');
  await page.waitForSelector('#mailPreview [data-act="label"]');
}
async function check(page, uids) {
  for (const uid of uids) {
    await page.waitForSelector(row(uid));
    await hover(page, row(uid));
    await click(page, `${row(uid)} [data-select]`);
    await page.waitForSelector(`${row(uid)}.checked`);
  }
}
/** Opens the right-click menu of a row. */
async function rowMenu(page, uid) {
  await page.waitForSelector(row(uid));
  await click(page, row(uid), { button: 'right' });
  await page.waitForSelector('#mailMenu');
}
const rowChips = (page, uid) => texts(page, `${row(uid)} .lbl-chip:not(.lbl-more) .lbl-name`);
const headerChips = (page) => texts(page, '#mailPreview .message-tags .lbl-chip .lbl-name');
const focused = (page) => page.evaluate(() => document.activeElement?.id || document.activeElement?.dataset.act || document.activeElement?.dataset.uid || document.activeElement?.tagName);
const optionState = (page, labelId) => page.$eval(option(labelId), (node) => node.dataset.state);
const panelOptions = (page) => texts(page, '#lblList .lbl-opt .lbl-opt-name');
const activeOption = (page) => page.$eval('#lblSearch', (input) => document.getElementById(input.getAttribute('aria-activedescendant'))?.dataset.id ?? null);
async function waitForPanel(page) {
  await page.waitForSelector('#labelPanel #lblList .lbl-opt');
  assert.equal(await text(page, '#labelPanel .lbl-view[data-view="list"] .lbl-title'), 'Label as:');
  assert.equal(await focused(page), 'lblSearch', 'the panel opens with the search box focused');
}
/** Presses Undo on the toast with this text. */
async function undo(page, toastText) {
  const handle = await page.waitForFunction(
    (wanted) => [...document.querySelectorAll('#toastStack .undo-toast')].find((toast) => toast.querySelector('.undo-text')?.textContent === wanted)?.querySelector('.undo-button') ?? false,
    {},
    toastText,
  );
  await handle.asElement().click();
}

const savedSearches = async (mock) => (await mock.state('preferences')).settings.AstralMail?.savedSearches ?? [];
const sidebarSearches = (page) => page.$$eval('#sidebar .nav-saved [data-saved-search]', (links) => links.map((link) => ({ name: link.querySelector('.nav-name').textContent, about: link.querySelector('.nav-meta').textContent })));
/** Saves the search on screen through the folder section's menu and waits until SOGo holds it. Resolves to the stored entry. */
async function saveSearch(page, mock, name) {
  await click(page, '#mailFolders [data-section-menu]');
  await pickMenu(page, 'Save this search...');
  await page.waitForSelector('#modalRoot #savedSearchName');
  assert.equal(await text(page, '#modalRoot .modal-panel h3'), 'Save this search');
  await retype(page, '#savedSearchName', name);
  await click(page, '#modalRoot .form-actions button.primary');
  await waitForToast(page, 'Search saved');
  await page.waitForSelector('#modalRoot .modal-panel', { hidden: true });
  return mock.waitFor('preferences', (state) => state.settings.AstralMail?.savedSearches?.find((entry) => entry.name === name));
}
const savedLink = (id) => `#sidebar .nav-saved [data-saved-search="${id}"]`;
async function deleteSavedSearch(page, mock, entry) {
  await hover(page, savedLink(entry.id));
  await click(page, `#sidebar .nav-saved [data-saved-menu="${entry.id}"]`);
  await pickMenu(page, 'Delete');
  await waitForToast(page, 'Saved search deleted');
  await page.waitForSelector(savedLink(entry.id), { hidden: true });
  await mock.waitFor('preferences', (state) => !(state.settings.AstralMail?.savedSearches ?? []).some((item) => item.id === entry.id));
}

suite('Search', {}, (scenario) => {
  scenario('typing in the search box lists exactly the matching messages, and emptying it brings the folder back', async ({ page, mock, checkLayout }) => {
    const all = await uidsIn(mock, 'INBOX');
    await waitForRows(page, all);
    assert.equal(await counter(page), `${all.length} messages`);

    await page.type('#globalSearch', 'Lisbon');
    // 111 has the word in its subject and its sender's address, 147 in its subject.
    await waitForRows(page, [111, 147]);
    for (const subject of await texts(page, '#mailList .mail-row .mail-subject')) assert.match(subject, /Lisbon/);
    assert.equal(await counter(page), '2 messages');
    assert.equal(await text(page, '#listFooter'), '2 messages');
    await checkLayout();

    await emptyField(page, '#globalSearch');
    await waitForRows(page, all);
    assert.equal(await counter(page), `${all.length} messages`);

    // One letter is not searched: the list stays and a toast says why.
    await page.type('#globalSearch', 'L');
    await waitForToast(page, 'Type at least 2 characters to search.');
    assert.deepEqual(sorted(await rowUids(page)), sorted(all));
  });

  scenario('a search that matches nothing shows the empty state, and emptying the box restores the list', async ({ page, mock, checkLayout }) => {
    await inboxLoaded(page, mock);
    await page.type('#globalSearch', 'no-such-words');
    await waitForNoMatches(page);
    assert.equal(await counter(page), '');
    await checkLayout();
    await emptyField(page, '#globalSearch');
    await waitForRows(page, await uidsIn(mock, 'INBOX'));
  });

  scenario('the Filter menu chooses where the search looks: subject or sender, subject, sender, recipients, the entire message', async ({ page, mock, checkLayout }) => {
    await inboxLoaded(page, mock);
    // Maya wrote 104 and 106, and 105 was sent to her; no subject has her name.
    await page.type('#globalSearch', 'Maya');
    await waitForRows(page, [104, 106]);

    await click(page, '#searchOptions');
    await page.waitForSelector('#mailMenu');
    assert.deepEqual((await menuLabels(page)).filter((label) => label.startsWith('Search in: ')), ['Search in: Subject or sender', 'Search in: Subject', 'Search in: Sender', 'Search in: To or Cc', 'Search in: Entire message']);
    assert.deepEqual(await checkedMenuLabels(page), ['All mail', 'Search in: Subject or sender']);
    await checkLayout();
    await pickMenu(page, 'Search in: Subject');
    await waitForNoMatches(page);

    await filterBy(page, 'Search in: Sender');
    await waitForRows(page, [104, 106]);
    // 105 was sent to her and 103 has her in Cc.
    await filterBy(page, 'Search in: To or Cc');
    await waitForRows(page, [103, 105]);

    // "smoothly" is only in the text of 108.
    await emptyField(page, '#globalSearch');
    await page.type('#globalSearch', 'smoothly');
    await waitForNoMatches(page);
    await filterBy(page, 'Search in: Entire message');
    await waitForRows(page, [108]);
    await click(page, '#searchOptions');
    await page.waitForSelector('#mailMenu');
    assert.deepEqual(await checkedMenuLabels(page), ['All mail', 'Search in: Entire message']);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#mailMenu', { hidden: true });
  });

  scenario('the Filter menu narrows the list to unread, starred or with attachments, alone and with a search, and the Showing strip clears it', async ({ page, mock, checkLayout }) => {
    const all = await uidsIn(mock, 'INBOX');
    await waitForRows(page, all);
    assert.deepEqual(await showing(page), []);

    await filterBy(page, 'Unread');
    const unread = await uidsIn(mock, 'INBOX', (message) => !message.flags.includes('seen'));
    assert.ok(unread.length > 0 && unread.length < all.length);
    await waitForRows(page, unread);
    assert.deepEqual(await showing(page), ['Unread']);
    assert.equal(await text(page, '#filterRow .md-filter-title'), 'Showing');
    assert.equal(await page.$eval('#listToolbar [data-tool="filter"]', (button) => button.classList.contains('is-active')), true, 'the Filter button shows that a filter is on');
    assert.ok(await page.$$eval('#mailList .mail-row', (rows) => rows.every((node) => node.classList.contains('unread'))));
    await checkLayout();

    await filterBy(page, 'Starred');
    await waitForRows(page, await uidsIn(mock, 'INBOX', hasFlag('flagged')));
    assert.deepEqual(await showing(page), ['Starred']);

    await filterBy(page, 'Attachments');
    const withFiles = await uidsIn(mock, 'INBOX', (message) => message.attachments.length > 0);
    await waitForRows(page, withFiles);
    assert.deepEqual(await showing(page), ['Attachments']);

    // The filter and the search work together: "update" is in two subjects and one sender's address, and only 108 has a file.
    await page.type('#globalSearch', 'update');
    await waitForRows(page, [108]);
    await click(page, '#filterRow [data-filter-clear="chip"]');
    await waitForRows(page, [102, 108, 144]);
    assert.deepEqual(await showing(page), []);
    await emptyField(page, '#globalSearch');
    await waitForRows(page, all);

    await filterBy(page, 'Starred');
    await waitForRows(page, await uidsIn(mock, 'INBOX', hasFlag('flagged')));
    await click(page, '#filterRow [data-filter-clear="all"]');
    await waitForRows(page, all);
    assert.equal(await page.$eval('#listToolbar [data-tool="filter"]', (button) => button.classList.contains('is-active')), false);

    await filterBy(page, 'Unread');
    await waitForRows(page, unread);
    await filterBy(page, 'All mail');
    await waitForRows(page, all);
  });

  scenario('each folder is searched on its own: Sent by recipient, Archive only in Archive, and leaving a folder empties the box', async ({ page, mock, checkLayout }) => {
    await inboxLoaded(page, mock);
    // In the Inbox "Sophie" finds what she sent.
    await page.type('#globalSearch', 'Sophie');
    await waitForRows(page, [109, 142, 143, 144, 149]);

    await goToFolder(page, 'Sent', 'Sent');
    assert.equal(await page.$eval('#globalSearch', (input) => input.value), '', 'the search does not follow into another folder');
    await waitForRows(page, [130, 131]);
    // In Sent the same word finds what was sent to her.
    await page.type('#globalSearch', 'Sophie');
    await waitForRows(page, [130]);
    assert.equal(await text(page, `${row(130)} .mail-from`), 'To: Sophie Moore');
    await click(page, '#searchOptions');
    await page.waitForSelector('#mailMenu');
    assert.deepEqual(await checkedMenuLabels(page), ['All mail', 'Search in: Subject or recipient']);
    assert.ok(!(await menuLabels(page)).includes('Search in: Subject or sender'));
    await page.keyboard.press('Escape');
    await checkLayout();
    // A word of an Inbox subject finds nothing here.
    await emptyField(page, '#globalSearch');
    await waitForRows(page, [130, 131]);
    await page.type('#globalSearch', 'Lisbon');
    await waitForNoMatches(page);

    await goToFolder(page, 'Archive', 'Archive');
    await waitForRows(page, [135]);
    // Three Inbox subjects have "feedback" too; only the archived message is listed.
    await page.type('#globalSearch', 'feedback');
    await waitForRows(page, [135]);
    assert.equal(await counter(page), '1 message');
    await emptyField(page, '#globalSearch');
    await page.type('#globalSearch', 'Lisbon');
    await waitForNoMatches(page);
  });

  scenario('the Overview searches every folder at once and a result opens its message', { route: '#/overview' }, async ({ page, open, checkLayout }) => {
    const groups = () =>
      page.$$eval('#view .ov-hit-group', (sections) =>
        sections.map((section) => ({ folder: section.getAttribute('aria-label'), count: section.querySelector('.ov-count').textContent, subjects: [...section.querySelectorAll('.ov-hit-subject')].map((node) => node.textContent).sort() })).sort((a, b) => a.folder.localeCompare(b.folder)),
      );
    await page.waitForSelector('#view [data-search-input]');
    await page.type('#view [data-search-input]', 'launch');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#view .ov-search-summary');
    assert.equal(await text(page, '#view .ov-search-summary span'), '3 messages in 2 folders match "launch"');
    assert.deepEqual(await groups(), [
      { folder: 'Astral', count: '1', subjects: ['Launch checklist v2'] },
      { folder: 'Inbox', count: '2', subjects: ['Files for the Lisbon launch (every kind of attachment)', 'Quick update on the product launch'] },
    ]);
    await checkLayout();

    // A result opens the message itself, in its own folder.
    await click(page, '#view .ov-hit-group[aria-label="Astral"] a.ov-hit-row');
    await page.waitForFunction(() => window.location.hash === '#/mail/Projects/Astral/136');
    await page.waitForSelector('#view .mail-frame');
    assert.equal(await text(page, '#view .md-subject'), 'Launch checklist v2');
    assert.match(await page.$eval('#view .mail-frame', (frame) => frame.srcdoc), /Updated checklist for the Astral launch\./);
    assert.equal(await text(page, '#view .back-link'), 'Back to Astral');
    await checkLayout();

    // The scope applies to every folder too: Ethan wrote one message in the Inbox and one in Astral.
    await open('#/overview');
    await page.waitForSelector('#view [data-search-input]');
    await page.select('#view [data-search-scope]', 'from');
    await page.type('#view [data-search-input]', 'ethan');
    await click(page, '#view [data-search-form] button[type="submit"]');
    await page.waitForSelector('#view .ov-search-summary');
    assert.deepEqual(await groups(), [
      { folder: 'Astral', count: '1', subjects: ['Launch checklist v2'] },
      { folder: 'Inbox', count: '1', subjects: ['Quick update on the product launch'] },
    ]);

    // Clear empties the results and the box.
    await click(page, '#view [data-clear-search]');
    await page.waitForSelector('#view .ov-search-summary', { hidden: true });
    assert.equal(await page.$eval('#view [data-search-input]', (input) => input.value), '');
    assert.equal(await page.$eval('#view [data-search-results]', (node) => node.childElementCount), 0);

    await page.type('#view [data-search-input]', 'no-such-words');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#view .ov-empty');
    assert.equal(await text(page, '#view .ov-empty'), 'No messages match "no-such-words".');
    await emptyField(page, '#view [data-search-input]');
    await page.type('#view [data-search-input]', 'x');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#view [data-search-results] .ov-state.error');
    assert.equal(await text(page, '#view [data-search-results] .ov-state.error'), 'Type at least 2 characters to search.');
  });

  scenario('the command palette offers Search mail for the typed words, from any page, and runs it in the mail list', { route: '#/contacts' }, async ({ page, checkLayout }) => {
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await page.waitForSelector('.palette-panel .palette-input');
    await page.keyboard.type('Lisbon');
    await page.waitForFunction(() => document.querySelector('.palette-option[aria-selected="true"] .palette-label')?.textContent === 'Search mail for "Lisbon"');
    await checkLayout();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.palette-panel', { hidden: true });
    await page.waitForFunction(() => window.location.hash === '#/mail/INBOX');
    await waitForRows(page, [111, 147]);
    assert.equal(await page.$eval('#globalSearch', (input) => input.value), 'Lisbon');

    // A result opens like any message of the list.
    await openMessage(page, 147);
    assert.equal(await text(page, '#mailPreview .md-subject'), 'Your trip to Lisbon: order and meetings');
    assert.match(await page.$eval('#mailPreview .mail-frame', (frame) => frame.srcdoc), /Your trip is booked\./);
    await checkLayout();

    // With a folder on screen the palette searches that folder.
    await goToFolder(page, 'Sent', 'Sent');
    await click(page, '[data-palette-open]');
    await page.waitForSelector('.palette-panel .palette-input');
    await page.keyboard.type('proposal');
    await page.waitForFunction(() => document.querySelector('.palette-option[aria-selected="true"] .palette-label')?.textContent === 'Search mail for "proposal"');
    await page.keyboard.press('Enter');
    await waitForRows(page, [130]);
    assert.equal(await page.evaluate(() => window.location.hash), '#/mail/Sent');
  });

  scenario('a search is saved with its folder, words and scope, listed in the sidebar, kept in SOGo settings, and still there after a reload and in another browser', async ({ page, mock, newPage, checkLayout }) => {
    await inboxLoaded(page, mock);
    // Nothing to save while nothing is searched.
    await click(page, '#mailFolders [data-section-menu]');
    await page.waitForSelector('#mailMenu');
    assert.ok(!(await menuLabels(page)).includes('Save this search...'));
    await page.keyboard.press('Escape');

    await filterBy(page, 'Search in: Entire message');
    await page.type('#globalSearch', 'smoothly');
    await waitForRows(page, [108]);
    await click(page, '#mailFolders [data-section-menu]');
    await pickMenu(page, 'Save this search...');
    await page.waitForSelector('#modalRoot #savedSearchName');
    assert.equal(await page.$eval('#savedSearchName', (input) => input.value), 'smoothly', 'the name starts as the searched words');
    await checkLayout();
    await page.keyboard.press('Escape');
    await page.waitForSelector('#modalRoot .modal-panel', { hidden: true });

    const entry = await saveSearch(page, mock, 'Smooth launch');
    assert.deepEqual({ ...entry, id: '' }, { id: '', name: 'Smooth launch', query: 'smoothly', scope: 'body', accountId: '0', path: 'INBOX' });
    assert.deepEqual(await sidebarSearches(page), [{ name: 'Smooth launch', about: 'smoothly in entire message' }]);
    assert.equal(await text(page, '#sidebar .nav-saved .nav-sub-label'), 'SAVED SEARCHES');
    await checkLayout();

    await page.reload();
    await appReady(page);
    await page.waitForSelector(savedLink(entry.id));
    assert.deepEqual(await sidebarSearches(page), [{ name: 'Smooth launch', about: 'smoothly in entire message' }]);

    // Another browser of the same person has nothing stored locally: the list comes from SOGo.
    const other = await newPage({ context: 'new' });
    await other.page.waitForSelector(savedLink(entry.id));
    assert.deepEqual(await sidebarSearches(other.page), [{ name: 'Smooth launch', about: 'smoothly in entire message' }]);

    await deleteSavedSearch(page, mock, entry);
  });

  scenario('a saved search runs from anywhere: it opens its folder, fills the search box and searches with its scope', async ({ page, mock, open, checkLayout }) => {
    await inboxLoaded(page, mock);
    await filterBy(page, 'Search in: Entire message');
    await page.type('#globalSearch', 'smoothly');
    await waitForRows(page, [108]);
    const inbox = await saveSearch(page, mock, 'Smooth launch');

    await goToFolder(page, 'Sent', 'Sent');
    await page.type('#globalSearch', 'Sophie');
    await waitForRows(page, [130]);
    const sent = await saveSearch(page, mock, 'To Sophie');
    assert.deepEqual({ ...sent, id: '' }, { id: '', name: 'To Sophie', query: 'Sophie', scope: 'subject_or_to', accountId: '0', path: 'Sent' });
    assert.deepEqual(await sidebarSearches(page), [
      { name: 'Smooth launch', about: 'smoothly in entire message' },
      { name: 'To Sophie', about: 'Sophie in subject or recipient' },
    ]);

    // From Sent, the Inbox search: the folder changes, and the scope is "Entire message" again although a new list starts with "Subject or sender".
    await click(page, savedLink(inbox.id));
    await page.waitForFunction(() => window.location.hash === '#/mail/INBOX' && document.querySelector('#globalSearch').value === 'smoothly');
    await waitForRows(page, [108]);
    await click(page, '#searchOptions');
    await page.waitForSelector('#mailMenu');
    assert.deepEqual(await checkedMenuLabels(page), ['All mail', 'Search in: Entire message']);
    await page.keyboard.press('Escape');
    await checkLayout();

    // From a page without a mail list.
    await open('#/settings/general');
    await click(page, savedLink(sent.id));
    await page.waitForFunction(() => window.location.hash === '#/mail/Sent' && document.querySelector('#globalSearch').value === 'Sophie');
    await waitForRows(page, [130]);

    // In its own folder, over another search.
    await emptyField(page, '#globalSearch');
    await page.type('#globalSearch', 'Website');
    await waitForRows(page, [131]);
    await click(page, savedLink(sent.id));
    await waitForRows(page, [130]);
    assert.equal(await page.$eval('#globalSearch', (input) => input.value), 'Sophie');

    await deleteSavedSearch(page, mock, inbox);
    await deleteSavedSearch(page, mock, sent);
  });

  scenario('a saved search can be renamed and deleted from its menu', async ({ page, mock }) => {
    await inboxLoaded(page, mock);
    await page.type('#globalSearch', 'Weekly report');
    await waitForRows(page, await uidsIn(mock, 'INBOX', (message) => message.subject.startsWith('Weekly report')));
    const entry = await saveSearch(page, mock, 'Reports');

    await hover(page, savedLink(entry.id));
    await click(page, `#sidebar .nav-saved [data-saved-menu="${entry.id}"]`);
    await page.waitForSelector('#mailMenu');
    assert.deepEqual(await menuLabels(page), ['Rename', 'Delete']);
    await pickMenu(page, 'Rename');
    await page.waitForSelector('#modalRoot #savedSearchName');
    assert.equal(await text(page, '#modalRoot .modal-panel h3'), 'Rename saved search');
    assert.equal(await page.$eval('#savedSearchName', (input) => input.value), 'Reports');
    await retype(page, '#savedSearchName', 'Every weekly report');
    await click(page, '#modalRoot .form-actions button.primary');
    await page.waitForFunction((selector) => document.querySelector(`${selector} .nav-name`)?.textContent === 'Every weekly report', {}, savedLink(entry.id));
    await mock.waitFor('preferences', (state) => state.settings.AstralMail?.savedSearches?.some((item) => item.id === entry.id && item.name === 'Every weekly report' && item.query === 'Weekly report'));

    // Saving the same search again renames it instead of listing it twice.
    await saveSearch(page, mock, 'Reports again');
    assert.deepEqual(await sidebarSearches(page), [{ name: 'Reports again', about: 'Weekly report in subject or sender' }]);

    await deleteSavedSearch(page, mock, entry);
    assert.deepEqual(await savedSearches(mock), []);
    assert.equal(await page.$('#sidebar .nav-saved'), null, 'the section goes when the last saved search is deleted');
  });
});

suite('Labels', {}, (scenario) => {
  scenario('the open message is labeled from its Labels button with the keyboard, the label can be taken off again, and Escape returns to the button', async ({ page, mock, checkLayout }) => {
    await inboxLoaded(page, mock);
    const uid = 107;
    await openMessage(page, uid);
    assert.deepEqual(await headerChips(page), []);
    await click(page, '#mailPreview [data-act="label"]');
    await waitForPanel(page);
    assert.deepEqual((await panelOptions(page)).slice(0, 5), ['Important', 'Work', 'Personal', 'To Do', 'Later']);
    assert.equal(await activeOption(page), LABEL.important, 'the first label is highlighted');
    await checkLayout();

    // The arrow keys move the highlight and wrap; Home and End jump.
    const last = await page.$eval('#lblList .lbl-opt:last-child', (node) => node.dataset.id);
    await page.keyboard.press('ArrowUp');
    assert.equal(await activeOption(page), last);
    await page.keyboard.press('ArrowDown');
    assert.equal(await activeOption(page), LABEL.important);
    await page.keyboard.press('End');
    assert.equal(await activeOption(page), last);
    await page.keyboard.press('Home');
    assert.equal(await activeOption(page), LABEL.important);
    await page.keyboard.press('ArrowDown');
    assert.equal(await activeOption(page), LABEL.work);
    assert.equal(await page.$eval(option(LABEL.work), (node) => node.classList.contains('is-active')), true);

    await page.keyboard.press('Enter');
    await page.waitForSelector(`${option(LABEL.work)}[data-state="all"]`);
    assert.equal(await page.$eval(option(LABEL.work), (node) => `${node.getAttribute('aria-label')} / ${node.getAttribute('aria-selected')}`), 'Work, applied / true');
    await eventually(async () => assert.deepEqual(await headerChips(page), ['Work']), 'the open message did not get the Work chip');
    assert.deepEqual(await rowChips(page, uid), ['Work']);
    assert.match(await page.$eval(row(uid), (node) => node.getAttribute('aria-label')), /\. Labels: Work$/);
    await waitForFlag(mock, [uid], LABEL.work);
    await page.waitForFunction(() => document.querySelector('#labelPanel [data-live]').textContent === 'Work applied to 1 message');
    assert.equal(await page.$('#toastStack .undo-toast'), null, 'one message needs no Undo toast');
    assert.ok(await page.$('#labelPanel'), 'the panel stays open for more labels');
    await checkLayout();

    // Enter on a label the message has takes it off.
    await page.keyboard.press('Enter');
    await page.waitForSelector(`${option(LABEL.work)}[data-state="none"]`);
    assert.equal(await page.$eval(option(LABEL.work), (node) => node.getAttribute('aria-label')), 'Work, not applied');
    await eventually(async () => assert.deepEqual(await headerChips(page), []), 'the Work chip stayed on the open message');
    assert.deepEqual(await rowChips(page, uid), []);
    await waitForFlag(mock, [uid], LABEL.work, false);
    await page.waitForFunction(() => document.querySelector('#labelPanel [data-live]').textContent === 'Work removed from 1 message');

    await page.keyboard.press('Escape');
    await page.waitForSelector('#labelPanel', { hidden: true });
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#mailPreview [data-act="label"]')), true, 'focus is back on the Labels button of the message');
  });

  scenario('the toolbar Labels button labels every checked message at once, and the toast undoes it', async ({ page, mock, checkLayout }) => {
    await inboxLoaded(page, mock);
    const uids = [127, 128, 129];
    assert.equal(await page.$eval('#listToolbar [data-bulk="label"]', (button) => button.disabled), true, 'nothing to label yet');
    await check(page, uids);
    assert.equal(await counter(page), '3 selected');
    await click(page, '#listToolbar [data-bulk="label"]');
    await waitForPanel(page);
    assert.equal(await page.$eval(option(LABEL.later), (node) => node.getAttribute('aria-label')), 'Later, not applied');

    await click(page, option(LABEL.later));
    assert.equal(await waitForToast(page, 'Labeled 3 messages.'), 'Labeled 3 messages.Undo');
    await page.waitForSelector(`${option(LABEL.later)}[data-state="all"]`);
    assert.equal(await page.$eval(option(LABEL.later), (node) => node.getAttribute('aria-label')), 'Later, applied to all selected messages');
    for (const uid of uids) assert.deepEqual(await rowChips(page, uid), ['Later']);
    await waitForFlag(mock, uids, LABEL.later);
    await checkLayout();

    await undo(page, 'Labeled 3 messages.');
    await waitForFlag(mock, uids, LABEL.later, false);
    await eventually(async () => {
      for (const uid of uids) assert.deepEqual(await rowChips(page, uid), []);
    }, 'the chips stayed after Undo');
    await page.waitForFunction(() => ![...document.querySelectorAll('#toastStack .undo-text')].some((node) => node.textContent === 'Labeled 3 messages.'));

    // Pressing Undo was a click outside the panel, which closes it; the selection is kept.
    await page.waitForSelector('#labelPanel', { hidden: true });
    assert.equal(await counter(page), '3 selected');

    // Taking a label off a selection can be undone as well.
    await click(page, '#listToolbar [data-bulk="label"]');
    await waitForPanel(page);
    await click(page, option(LABEL.later));
    await page.waitForSelector(`${option(LABEL.later)}[data-state="all"]`);
    await waitForFlag(mock, uids, LABEL.later);
    await click(page, option(LABEL.later));
    await waitForToast(page, 'Removed the label from 3 messages.');
    await waitForFlag(mock, uids, LABEL.later, false);
    await undo(page, 'Removed the label from 3 messages.');
    await waitForFlag(mock, uids, LABEL.later);
    await eventually(async () => {
      for (const uid of uids) assert.deepEqual(await rowChips(page, uid), ['Later']);
    }, 'the chips did not come back after Undo');
  });

  scenario('the row menu labels one message or the whole selection, and a label only some of them have shows a dash until it is put on all', async ({ page, mock, checkLayout }) => {
    await inboxLoaded(page, mock);
    const [first, second, third] = [124, 125, 126];
    await rowMenu(page, first);
    assert.ok((await menuLabels(page)).includes('Label as'));
    await checkLayout();
    await pickMenu(page, 'Label as');
    await waitForPanel(page);
    await click(page, option(LABEL.todo));
    await page.waitForSelector(`${option(LABEL.todo)}[data-state="all"]`);
    await waitForFlag(mock, [first], LABEL.todo);
    assert.deepEqual(await rowChips(page, first), ['To Do']);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#labelPanel', { hidden: true });
    assert.equal(await page.evaluate((selector) => document.activeElement === document.querySelector(selector), row(first)), true, 'focus is back on the row the menu was opened for');

    await check(page, [first, second, third]);
    await rowMenu(page, second);
    await pickMenu(page, 'Label 3 messages as');
    await waitForPanel(page);
    assert.equal(await optionState(page, LABEL.todo), 'some');
    assert.equal(await page.$eval(option(LABEL.todo), (node) => node.getAttribute('aria-label')), 'To Do, applied to some of the selected messages');
    assert.ok(await page.$(`${option(LABEL.todo)} .lbl-check .lbl-dash`), 'the checkbox shows a dash');
    assert.equal(await page.$eval(option(LABEL.todo), (node) => node.getAttribute('aria-selected')), 'false');
    assert.equal(await activeOption(page), LABEL.todo, 'the label the selection has is highlighted');
    assert.equal(await optionState(page, LABEL.work), 'none');
    assert.equal(await page.$(`${option(LABEL.work)} .lbl-check > *`), null);
    await checkLayout();

    // Choosing it labels the two that lack it.
    await page.keyboard.press('Enter');
    await waitForToast(page, 'Labeled 2 messages.');
    await page.waitForSelector(`${option(LABEL.todo)}[data-state="all"]`);
    assert.equal(await page.$(`${option(LABEL.todo)} .lbl-check .lbl-dash`), null);
    await waitForFlag(mock, [first, second, third], LABEL.todo);
    for (const uid of [first, second, third]) assert.deepEqual(await rowChips(page, uid), ['To Do']);

    // Now every message has it, so choosing it again takes it off all three.
    await page.keyboard.press('Enter');
    await waitForToast(page, 'Removed the label from 3 messages.');
    await waitForFlag(mock, [first, second, third], LABEL.todo, false);
    assert.equal(await optionState(page, LABEL.todo), 'none');
    for (const uid of [first, second, third]) assert.deepEqual(await rowChips(page, uid), []);
  });

  scenario('typing in the panel filters the labels, and Create new label saves a name and a color and puts the label on the message', async ({ page, mock, checkLayout }) => {
    await inboxLoaded(page, mock);
    const uid = 108;
    await openMessage(page, uid);
    // With nothing checked the toolbar button acts on the open message.
    await click(page, '#listToolbar [data-bulk="label"]');
    await waitForPanel(page);

    await page.keyboard.type('p');
    // Names that start with the letter come first, then names that contain it, then the offer to create it.
    assert.deepEqual(await panelOptions(page), ['Personal', 'Important', 'Create "p"']);
    assert.equal(await activeOption(page), LABEL.personal);
    await page.keyboard.type('ERSONAL');
    assert.deepEqual(await panelOptions(page), ['Personal'], 'a name that exists is not offered again, whatever its case');
    await emptyField(page, '#lblSearch');
    assert.deepEqual((await panelOptions(page)).slice(0, 5), ['Important', 'Work', 'Personal', 'To Do', 'Later']);

    await page.keyboard.type('Invoices');
    assert.deepEqual(await panelOptions(page), ['Create "Invoices"']);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#labelPanel .lbl-create:not([hidden])');
    assert.equal(await text(page, '#lblCreateTitle'), 'New label');
    assert.equal(await page.$eval('#lblName', (input) => input.value), 'Invoices');
    assert.equal(await focused(page), 'lblName');
    await checkLayout();

    // Escape leaves the form, not the panel; the button below the list opens it again.
    await page.keyboard.press('Escape');
    await page.waitForSelector('#labelPanel .lbl-create', { hidden: true });
    assert.equal(await focused(page), 'lblSearch');
    await click(page, '#labelPanel [data-open-create]');
    await page.waitForSelector('#labelPanel .lbl-create:not([hidden])');

    await emptyField(page, '#lblName');
    await click(page, '#labelPanel [data-submit-create]');
    assert.equal(await text(page, '#lblNameError'), 'Enter a label name.');
    await page.keyboard.type('work');
    assert.equal(await page.$eval('#lblNameError', (node) => node.hidden), true, 'typing clears the error');
    await page.keyboard.press('Enter');
    assert.equal(await text(page, '#lblNameError'), 'A label with this name exists.');
    await retype(page, '#lblName', 'Invoices');

    await click(page, '#labelPanel .lbl-pick[data-hex="#3f9d9a"]');
    assert.deepEqual(await page.$$eval('#labelPanel .lbl-pick[aria-checked="true"]', (picks) => picks.map((pick) => pick.getAttribute('aria-label'))), ['Teal']);
    await click(page, '#labelPanel [data-submit-create]');

    // The label is saved in SOGo's preferences under a lowercase key, with the chosen color.
    const stored = await mock.waitFor('preferences', (state) => Object.entries(state.defaults.SOGoMailLabelsColors).find(([, value]) => value[0] === 'Invoices'));
    assert.deepEqual(stored, ['invoices', ['Invoices', '#3f9d9a']]);
    assert.deepEqual(Object.keys((await mock.state('preferences')).defaults.SOGoMailLabelsColors).slice(0, 5), Object.values(LABEL), 'the other labels are kept');

    // And it is on the message at once.
    await page.waitForSelector(`${option('invoices')}[data-state="all"]`);
    assert.equal(await page.$eval('#labelPanel .lbl-view[data-view="list"]', (view) => view.hidden), false);
    assert.equal(await page.$eval('#lblSearch', (input) => input.value), '');
    await waitForFlag(mock, [uid], 'invoices');
    await eventually(async () => assert.deepEqual(await headerChips(page), ['Invoices']), 'the open message did not get the new chip');
    assert.deepEqual(await rowChips(page, uid), ['Invoices']);
    assert.match(await page.$eval(`${row(uid)} .lbl-chip[data-label="invoices"]`, (chip) => chip.getAttribute('style')), /--lbl:#3f9d9a/);
    assert.equal(await page.$eval(`${row(uid)} .lbl-chip[data-label="invoices"]`, (chip) => chip.title), 'Label: Invoices');
    assert.equal(await text(page, '#sidebar .nav-labels [data-label-filter="invoices"] .nav-name'), 'Invoices');
    await checkLayout();
    await page.keyboard.press('Escape');
    await page.waitForSelector('#labelPanel', { hidden: true });
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#listToolbar [data-bulk="label"]')), true);
  });

  scenario('a row shows the chips that fit and +N for the rest, and the open message shows every label by name', async ({ page, mock, checkLayout }) => {
    await inboxLoaded(page, mock);
    const uid = 113;
    const names = ['Important', 'Work', 'Personal', 'To Do'];
    await openMessage(page, uid);
    await click(page, '#mailPreview [data-act="label"]');
    await waitForPanel(page);
    for (const id of [LABEL.todo, LABEL.important, LABEL.personal, LABEL.work]) {
      await click(page, option(id));
      await page.waitForSelector(`${option(id)}[data-state="all"]`);
      await waitForFlag(mock, [uid], id);
    }
    await page.keyboard.press('Escape');
    await page.waitForSelector('#labelPanel', { hidden: true });

    // The message lists them all, in the order the labels are defined.
    await eventually(async () => assert.deepEqual(await headerChips(page), names), 'the open message did not show its four labels');
    assert.equal(await page.$('#mailPreview .message-tags .lbl-more'), null);

    const shown = await rowChips(page, uid);
    assert.ok(shown.length >= 1 && shown.length < names.length, `a row keeps room for its subject (it shows ${shown.length} chips)`);
    assert.deepEqual(shown, names.slice(0, shown.length));
    const rest = names.slice(shown.length);
    assert.equal(await text(page, `${row(uid)} .lbl-more`), `+${rest.length}`);
    assert.equal(await page.$eval(`${row(uid)} .lbl-more`, (chip) => chip.title), rest.join(', '));
    assert.equal(await page.$eval(`${row(uid)} .lbl-more`, (chip) => chip.getAttribute('aria-label')), `${rest.length} more labels: ${rest.join(', ')}`);
    assert.match(await page.$eval(row(uid), (node) => node.getAttribute('aria-label')), /\. Labels: Important, Work, Personal, To Do$/);
    assert.ok(await page.$eval(`${row(uid)} .mail-subject`, (node) => node.getBoundingClientRect().width > 60), 'the subject is still readable');
    await checkLayout();
  });

  scenario('a label in the sidebar shows only the messages that have it, also when chosen from another page', async ({ page, mock, open, checkLayout }) => {
    const all = await uidsIn(mock, 'INBOX');
    await waitForRows(page, all);
    assert.equal(await text(page, '#sidebar .nav-labels .nav-sub-label'), 'LABELS');
    assert.deepEqual((await texts(page, '#sidebar .nav-labels [data-label-filter] .nav-name')).slice(0, 5), ['Important', 'Work', 'Personal', 'To Do', 'Later']);

    const personal = await uidsIn(mock, 'INBOX', hasFlag(LABEL.personal));
    assert.ok(personal.includes(103));
    await click(page, `#sidebar .nav-labels [data-label-filter="${LABEL.personal}"]`);
    await waitForRows(page, personal);
    assert.deepEqual(await showing(page), ['Personal']);
    for (const uid of personal) assert.match(await page.$eval(row(uid), (node) => node.getAttribute('aria-label')), /\. Labels: .*Personal/);
    await checkLayout();

    // Another label replaces the first.
    const important = await uidsIn(mock, 'INBOX', hasFlag(LABEL.important));
    assert.ok(important.includes(101));
    await click(page, `#sidebar .nav-labels [data-label-filter="${LABEL.important}"]`);
    await waitForRows(page, important);
    assert.deepEqual(await showing(page), ['Important']);

    await click(page, `#filterRow [data-filter-clear="label:${LABEL.important}"]`);
    await waitForRows(page, all);
    assert.deepEqual(await showing(page), []);

    // From a page without a mail list it opens the Inbox with the label chosen.
    await open('#/contacts');
    await click(page, `#sidebar .nav-labels [data-label-filter="${LABEL.personal}"]`);
    await page.waitForFunction(() => window.location.hash === '#/mail/INBOX');
    await waitForRows(page, personal);
    assert.deepEqual(await showing(page), ['Personal']);
  });

  scenario('the Filter menu filters by one or more labels, and Important has its own entry', async ({ page, mock, checkLayout }) => {
    const all = await uidsIn(mock, 'INBOX');
    const personal = await uidsIn(mock, 'INBOX', hasFlag(LABEL.personal));
    const important = await uidsIn(mock, 'INBOX', hasFlag(LABEL.important));
    await waitForRows(page, all);

    await click(page, '#listToolbar [data-tool="filter"]');
    await pickMenu(page, 'Labels...');
    await page.waitForFunction(() => document.querySelector('#mailMenu button .menu-label')?.textContent === 'Important');
    assert.deepEqual((await menuLabels(page)).slice(0, 5), ['Important', 'Work', 'Personal', 'To Do', 'Later']);
    assert.deepEqual(await checkedMenuLabels(page), []);
    await checkLayout();
    await pickMenu(page, 'Personal');
    await waitForRows(page, personal);
    assert.deepEqual(await showing(page), ['Personal']);

    // A second label widens the list to messages with either.
    await click(page, '#listToolbar [data-tool="filter"]');
    await pickMenu(page, 'Labels (1)...');
    await page.waitForFunction(() => document.querySelector('#mailMenu button .menu-label')?.textContent === 'Important');
    assert.deepEqual(await checkedMenuLabels(page), ['Personal']);
    await pickMenu(page, 'Important');
    await waitForRows(page, [...new Set([...personal, ...important])]);
    assert.deepEqual(await showing(page), ['Personal', 'Important']);

    await click(page, `#filterRow [data-filter-clear="label:${LABEL.personal}"]`);
    await waitForRows(page, important);
    await click(page, '#filterRow [data-filter-clear="all"]');
    await waitForRows(page, all);

    // "Important" is there because a label has that name; it filters by the label, not by the star.
    await click(page, '#listToolbar [data-tool="filter"]');
    await pickMenu(page, 'Important');
    await waitForRows(page, important);
    assert.notDeepEqual(sorted(important), sorted(await uidsIn(mock, 'INBOX', hasFlag('flagged'))));
    assert.deepEqual(await showing(page), ['Important']);
    await click(page, '#searchOptions');
    await page.waitForSelector('#mailMenu');
    assert.ok((await checkedMenuLabels(page)).includes('Important'));
    await pickMenu(page, 'All mail');
    await waitForRows(page, all);
  });
});

suite('Filters that label incoming mail', {}, (scenario) => {
  /** Puts a new message in the inbox and resolves to its uid once the list shows it. */
  async function deliver(page, mock, name, subject) {
    // Refresh does nothing while the list is still loading.
    await page.waitForSelector('#mailList .mail-row[data-uid]');
    await mock.action('deliver', { name, subject });
    const uid = (await mock.messages('INBOX')).find((message) => message.subject === subject).uid;
    await click(page, '#listToolbar [data-tool="refresh"]');
    await page.waitForSelector(row(uid));
    return uid;
  }
  const filters = async (mock) => (await mock.state('preferences')).defaults.SOGoSieveFilters;
  const fields = (page) => page.$$eval('#modalRoot [data-field]', (controls) => Object.fromEntries(controls.map((control) => [control.dataset.field, control.type === 'checkbox' ? control.checked : control.value])));
  const EMPTY = { from: '', to: '', subject: '', attachment: false, move: '', markRead: false, star: false, label: '', forward: '', discard: false, stop: false, name: '' };
  async function waitForDialog(page) {
    await page.waitForSelector('#modalRoot .quick-filter [data-field="from"]');
    assert.equal(await text(page, '#modalRoot .modal-panel h3'), 'Label incoming mail');
  }
  /** While SOGo does not manage the filters yet (an external script is active) saving needs the person's consent. */
  async function consent(page) {
    const box = await page.$('#modalRoot [data-consent]');
    if (box) await box.click();
  }
  async function finish(page) {
    await waitForToast(page, 'Filter created');
    await page.waitForSelector('#modalRoot [data-done]:not([hidden])');
    const done = await text(page, '#modalRoot [data-done] p');
    assert.deepEqual(await page.$$eval('#modalRoot .form-actions button', (buttons) => buttons.filter((button) => !button.hidden).map((button) => button.textContent)), ['Done']);
    await click(page, '#modalRoot .form-actions button');
    await page.waitForSelector('#modalRoot .modal-panel', { hidden: true });
    return done;
  }

  scenario('"Always label mail from <sender> as <label>" in the label panel saves a Sieve filter, Settings lists it for the label, and new mail from the sender arrives labeled', async ({ page, guard, mock, open, checkLayout }) => {
    guard.allow(NO_EXTERNAL_SIEVE);
    const before = await filters(mock);
    const uid = await deliver(page, mock, 'Casey Rule', 'Quarterly numbers');
    assert.deepEqual(await rowChips(page, uid), []);
    await openMessage(page, uid);
    await click(page, '#mailPreview [data-act="label"]');
    await waitForPanel(page);

    // The offer follows the highlighted label.
    assert.deepEqual(await texts(page, '#labelPanel [data-rule] .lbl-rule-text'), ['Always label mail from casey.rule@example.test as Important', 'Always label mail with subject containing "Quarterly numbers" as Important']);
    await page.keyboard.press('ArrowDown');
    assert.equal(await text(page, '#labelPanel [data-rule="from"] .lbl-rule-text'), 'Always label mail from casey.rule@example.test as Work');
    await checkLayout();
    await click(page, '#labelPanel [data-rule="from"]');
    await page.waitForSelector('#labelPanel', { hidden: true });

    await waitForDialog(page);
    assert.deepEqual(await fields(page), { ...EMPTY, from: 'casey.rule@example.test', label: LABEL.work });
    assert.equal(await text(page, '#modalRoot [data-summary]'), 'When a message is from casey.rule@example.test, label it Work.');
    await checkLayout();

    // The mock starts with an external Sieve script: saving asks before SOGo takes the filters over.
    assert.equal(await text(page, '#modalRoot .notice b'), 'An external Sieve script is active.');
    await click(page, '#modalRoot .form-actions button.primary');
    await page.waitForSelector('#modalRoot .modal-error');
    assert.equal(await text(page, '#modalRoot .modal-error'), 'Tick the box to let SOGo handle your filters.');
    assert.deepEqual(await filters(mock), before, 'nothing is saved without it');
    await consent(page);
    await click(page, '#modalRoot .form-actions button.primary');
    assert.equal(await finish(page), 'From casey.rule@example.test is on. When a message is from casey.rule@example.test, label it Work.');

    const after = await filters(mock);
    assert.deepEqual(after.slice(0, before.length), before, 'the filters that were there are kept, in order');
    assert.deepEqual(after.slice(before.length), [
      { name: 'From casey.rule@example.test', match: 'all', active: 1, rules: [{ field: 'from', operator: 'contains', value: 'casey.rule@example.test' }], actions: [{ method: 'addflag', argument: LABEL.work }] },
    ]);

    // Settings, Labels names the filter beside the label it applies, and only there.
    await open('#/settings/labels');
    await page.waitForSelector('#settingsPanel .lbl-table .lbl-row');
    const rules = await page.$$eval('#settingsPanel .lbl-table .lbl-row', (rows) =>
      Object.fromEntries(rows.map((node) => [node.querySelector('input[data-bind$=".name"]').value, [...node.querySelectorAll('.lbl-rules-col a.lbl-rule-link')].map((link) => `${link.textContent} -> ${link.getAttribute('href')}`)])),
    );
    assert.deepEqual(rules, { Important: [], Work: [`From casey.rule@example.test -> #/settings/filters/edit/${before.length}`], Personal: [], 'To Do': [], Later: [] });
    assert.equal(await text(page, '#settingsPanel .lbl-table .lbl-row .lbl-rules-none'), 'No filters');
    await checkLayout();

    // New mail from that sender comes in with the label; mail from someone else does not.
    await open('#/mail/INBOX');
    await page.waitForSelector(row(uid));
    const labeled = await deliver(page, mock, 'Casey Rule', 'Follow-up numbers');
    const plain = await deliver(page, mock, 'Jordan Fields', 'Hello from Jordan');
    assert.ok((await flagsOf(mock, labeled)).includes(LABEL.work));
    assert.ok(!(await flagsOf(mock, plain)).includes(LABEL.work));
    assert.deepEqual(await rowChips(page, labeled), ['Work']);
    assert.equal(await page.$eval(row(labeled), (node) => node.getAttribute('aria-label')), 'Unread. Casey Rule: Follow-up numbers. Labels: Work');
    assert.deepEqual(await rowChips(page, plain), []);
    assert.deepEqual(await rowChips(page, uid), [], 'the filter does not touch mail that was already there');
    await checkLayout();
  });

  // This scenario signs in by itself: with the first filter saved, the page asks about the external script while it loads, before a scenario body could declare the 404.
  scenario('"Always label mail with subject containing ..." in the row menu opens the filter with the subject, asks for the label, and matching mail arrives labeled', { signedIn: false }, async ({ page, guard, stack, mock, checkLayout }) => {
    guard.allow(NO_EXTERNAL_SIEVE);
    await signIn(page, stack.baseUrl);
    const before = await filters(mock);
    const uid = await deliver(page, mock, 'Robin Subject', 'Re: Standup notes');
    await rowMenu(page, uid);
    // The message has no label yet, so the entries end in "as..." and the dialog asks for it. "Re:" is not part of the rule.
    const entries = (await menuLabels(page)).filter((label) => label.startsWith('Always label'));
    assert.deepEqual(entries, ['Always label mail from robin.subject@example.test as...', 'Always label mail with subject containing "Standup notes" as...']);
    await pickMenu(page, entries[1]);

    await waitForDialog(page);
    assert.deepEqual(await fields(page), { ...EMPTY, subject: 'Standup notes' });
    assert.equal(await focused(page), 'qf-label', 'the label still to choose has the focus');
    assert.equal(await text(page, '#modalRoot [data-summary]'), 'When a message has a subject containing "Standup notes", choose what to do with it.');
    await consent(page);
    await click(page, '#modalRoot .form-actions button.primary');
    await page.waitForSelector('#modalRoot .modal-error');
    assert.equal(await text(page, '#modalRoot .modal-error'), 'Choose at least one action.');

    await page.select('#qf-label', LABEL.personal);
    assert.equal(await text(page, '#modalRoot [data-summary]'), 'When a message has a subject containing "Standup notes", label it Personal.');
    await page.type('#qf-name', 'Standup to Personal');
    await checkLayout();
    await click(page, '#modalRoot .form-actions button.primary');
    assert.equal(await finish(page), 'Standup to Personal is on. When a message has a subject containing "Standup notes", label it Personal.');
    assert.deepEqual((await filters(mock)).slice(before.length), [
      { name: 'Standup to Personal', match: 'all', active: 1, rules: [{ field: 'subject', operator: 'contains', value: 'Standup notes' }], actions: [{ method: 'addflag', argument: LABEL.personal }] },
    ]);

    const labeled = await deliver(page, mock, 'Someone Else', 'Standup notes for Friday');
    assert.ok((await flagsOf(mock, labeled)).includes(LABEL.personal));
    assert.deepEqual(await rowChips(page, labeled), ['Personal']);

    // On a message that has a label the entries name it, and the dialog starts with it chosen.
    await rowMenu(page, labeled);
    assert.deepEqual((await menuLabels(page)).filter((label) => label.startsWith('Always label')), ['Always label mail from someone.else@example.test as Personal', 'Always label mail with subject containing "Standup notes for Friday" as Personal']);
    await pickMenu(page, 'Always label mail from someone.else@example.test as Personal');
    await waitForDialog(page);
    assert.deepEqual(await fields(page), { ...EMPTY, from: 'someone.else@example.test', label: LABEL.personal });
    await click(page, '#modalRoot .form-actions button:not(.primary)');
    await page.waitForSelector('#modalRoot .modal-panel', { hidden: true });
    assert.equal((await filters(mock)).length, before.length + 1, 'Cancel saves nothing');
  });
});

suite('Search and labels in the Classic layout', {}, (scenario) => {
  /** The layout style is a display choice kept in SOGo settings: every scenario of this suite chooses Classic itself, through the View options. */
  async function useClassic(page) {
    if (await page.$('#filterRow [data-chip]')) return;
    await click(page, '#listToolbar [data-tool="view"]');
    await page.waitForSelector('.view-popover input[name="view-style"][value="classic"]');
    await click(page, '.view-popover input[name="view-style"][value="classic"]');
    await page.waitForSelector('#filterRow [data-chip="all"]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.view-popover', { hidden: true });
  }
  const pressed = (page) => page.$$eval('#filterRow [data-chip][aria-pressed="true"]', (chips) => chips.map((chip) => chip.textContent.trim()));

  scenario('the filter chips, the Important chip, the Labels chip and the Search in select filter the list', async ({ page, mock, checkLayout }) => {
    await inboxLoaded(page, mock);
    await useClassic(page);
    const all = await uidsIn(mock, 'INBOX');
    const important = await uidsIn(mock, 'INBOX', hasFlag(LABEL.important));
    const personal = await uidsIn(mock, 'INBOX', hasFlag(LABEL.personal));
    await waitForRows(page, all);
    assert.deepEqual(await texts(page, '#filterRow [data-chip]'), ['All mail', 'Unread', 'Starred', 'Attachments', 'Important']);
    assert.deepEqual(await pressed(page), ['All mail']);
    assert.equal(await text(page, '#listToolbar .mail-list-title'), `Inbox(${all.length})`);
    await checkLayout();

    await click(page, '#filterRow [data-chip="important"]');
    await waitForRows(page, important);
    assert.deepEqual(await pressed(page), ['Important']);
    assert.deepEqual(await rowChips(page, important[0]), ['Important']);

    await click(page, '#filterRow [data-chip="starred"]');
    await waitForRows(page, await uidsIn(mock, 'INBOX', hasFlag('flagged')));
    await click(page, '#filterRow [data-chip="attachments"]');
    await waitForRows(page, await uidsIn(mock, 'INBOX', (message) => message.attachments.length > 0));
    await click(page, '#filterRow [data-chip="all"]');
    await waitForRows(page, all);

    // The Labels chip opens the labels; the chosen one is counted on the chip.
    await click(page, '#filterRow [data-chip-labels]');
    await page.waitForSelector('#mailMenu');
    assert.deepEqual((await menuLabels(page)).slice(0, 5), ['Important', 'Work', 'Personal', 'To Do', 'Later']);
    await pickMenu(page, 'Personal');
    await waitForRows(page, personal);
    assert.equal(await text(page, '#filterRow [data-chip-labels]'), 'Labels (1)');
    await checkLayout();
    await click(page, '#filterRow [data-chip-labels]');
    await page.waitForSelector('#mailMenu');
    assert.deepEqual(await checkedMenuLabels(page), ['Personal']);
    await pickMenu(page, 'Personal');
    await waitForRows(page, all);
    assert.equal(await text(page, '#filterRow [data-chip-labels]'), 'Labels');

    // Where the search looks is a select here.
    assert.deepEqual(await texts(page, '#filterRow select[data-scope] option'), ['Subject or sender', 'Subject', 'Sender', 'To or Cc', 'Entire message']);
    await page.type('#globalSearch', 'Maya');
    await waitForRows(page, [104, 106]);
    assert.equal(await text(page, '#listToolbar .mail-list-title'), 'Search results(2)');
    await page.select('#filterRow select[data-scope]', 'to_or_cc');
    await waitForRows(page, [103, 105]);
    await page.select('#filterRow select[data-scope]', 'subject');
    await waitForNoMatches(page);
    await checkLayout();
  });

  scenario('a saved search keeps the scope chosen in the select and sets it again when it runs', async ({ page, mock, checkLayout }) => {
    await inboxLoaded(page, mock);
    await useClassic(page);
    await page.select('#filterRow select[data-scope]', 'body');
    await page.type('#globalSearch', 'smoothly');
    await waitForRows(page, [108]);
    const entry = await saveSearch(page, mock, 'Classic body search');
    assert.deepEqual({ ...entry, id: '' }, { id: '', name: 'Classic body search', query: 'smoothly', scope: 'body', accountId: '0', path: 'INBOX' });

    await goToFolder(page, 'Sent', 'Sent');
    assert.equal(await page.$eval('#filterRow select[data-scope]', (select) => select.value), 'subject_or_to');
    await click(page, savedLink(entry.id));
    await page.waitForFunction(() => window.location.hash === '#/mail/INBOX' && document.querySelector('#globalSearch').value === 'smoothly');
    await waitForRows(page, [108]);
    assert.equal(await page.$eval('#filterRow select[data-scope]', (select) => select.value), 'body');
    await checkLayout();
    await deleteSavedSearch(page, mock, entry);
  });
});
