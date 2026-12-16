/**
 * What an open message shows around its text: attachment cards, chips and the full-screen viewer for every kind of file,
 * email cards (order, parcel, invitation with RSVP), the unsubscribe and tracker banners, remote and inline images, SOGo's
 * own invitation part and the read receipt prompt.
 *
 * Not driven here, and why:
 *  - What the browser's PDF viewer paints inside the <iframe> (it is the browser's own, out of reach of the page): the
 *    scenario proves the frame, its same-origin address and the server's answer instead.
 *  - A one-click unsubscribe that succeeds: the server only ever posts to public addresses, and nothing outside this
 *    machine is contacted, so only the refusal and the fallbacks it offers are proven.
 *  - A card picture that loads: the server fetches it from the sender's public address, which does not exist here; the
 *    scenario proves when the request is made and what the card shows when it fails.
 */
import assert from 'node:assert/strict';
import { waitForToast } from './lib/app.js';
import { PHONE, suite } from './lib/harness.js';
import { until } from './lib/wait.js';

const LISBON = 'Files for the Lisbon launch (every kind of attachment)';
const NEWSLETTER = 'Little things that make a big difference';
const DIGEST = 'Your weekly project digest is ready';
const BRAND = 'The new brand direction looks amazing';
const RECEIPT = 'Contract for signature (read receipt requested)';
const SOGO_INVITATION = 'Invitation: Design review';
const CARD_INVITATION = 'Invitation: Design review @ 15:00 (Europe/Berlin)';
const ORDER = 'Your Northwind order 114-2847561 is confirmed';
const PARCEL = 'Your Northwind order is on its way';
const BROKEN = 'Your order (the markup is broken)';

/**
 * The attachments of the Lisbon message in SOGo's order: name, the kind and size the card shows, the part number, and how
 * the viewer shows it (null: no preview). The last one is a workbook declared as application/octet-stream.
 */
const FILES = [
  { name: 'Launch photo.png', kind: 'Image', size: '180 KB', part: '2', preview: 'image' },
  { name: 'Sunset over the river.jpg', kind: 'Image', size: '5 KB', part: '3', preview: 'image' },
  { name: 'Rapport trimestriel été 2026.pdf', kind: 'PDF', size: '2 KB', part: '4', preview: 'pdf' },
  { name: 'Meeting notes.txt', kind: 'Text', size: '2 KB', part: '5', preview: 'text' },
  { name: 'Revenue by quarter.csv', kind: 'Spreadsheet', size: '1 KB', part: '6', preview: 'table' },
  { name: 'Contacts export.csv', kind: 'Spreadsheet', size: '1 KB', part: '7', preview: 'table' },
  { name: 'Budget 2026.xlsx', kind: 'Spreadsheet', size: '4 KB', part: '8', preview: 'table' },
  { name: 'Old forecast.xls', kind: 'Spreadsheet', size: '23 KB', part: '9', preview: 'table' },
  { name: 'Contract draft.docx', kind: 'Document', size: '86 KB', part: '10', preview: 'document' },
  { name: 'Voice memo.wav', kind: 'Audio', size: '8 KB', part: '11', preview: 'audio' },
  { name: 'Product tour.mp4', kind: 'Video', size: '43 KB', part: '12', preview: 'video' },
  { name: 'Logo.svg', kind: 'Image', size: '1 KB', part: '13', preview: 'image' },
  { name: 'Nested scan.pdf', kind: 'PDF', size: '2 KB', part: '3.2', preview: 'pdf' },
  { name: 'server.log', kind: 'Text', size: '2.8 MB', part: '15', preview: 'text' },
  { name: 'All files.zip', kind: 'Archive', size: '117 KB', part: '16', preview: null },
  { name: 'Shared numbers.xlsx', kind: 'Spreadsheet', size: '4 KB', part: '17', preview: 'table' },
];
const PREVIEWABLE = FILES.filter((file) => file.preview !== null);

const OFFICE = 'Office files: Word, Excel, PowerPoint and OpenDocument';
/** The attachments of the Office message, in SOGo's order. */
const OFFICE_FILES = [
  ['Launch plan.docx', 'Document', '9 KB', 'document'], ['Launch deck.pptx', 'Presentation', '8 KB', 'slides'], ['Forecast.xls', 'Spreadsheet', '23 KB', 'table'], ['Budget.ods', 'Spreadsheet', '3 KB', 'table'],
  ['Minutes.odt', 'Document', '5 KB', 'document'], ['Pitch.odp', 'Presentation', '4 KB', 'slides'], ['Labelled octet-stream.docx', 'Document', '9 KB', 'document'], ['Long report.docx', 'Document', '117 KB', 'document'],
  ['Broken.docx', 'Document', '1 KB', 'document'], ['Protected.xls', 'Spreadsheet', '4 KB', 'table'], ['Excel 95.xls', 'Spreadsheet', '4 KB', 'table'], ['Old memo.doc', 'Document', '51 KB', null],
  ['Old deck.ppt', 'Presentation', '89 KB', null], ['Letter.rtf', 'Document', '3 KB', null], ['Report.pages', 'Document', '205 KB', null], ['Numbers.numbers', 'Spreadsheet', '176 KB', null], ['Keynote.key', 'Presentation', '879 KB', null],
].map(([name, kind, size, preview], index) => ({ name, kind, size, part: String(index + 2), preview }));
const fileNamed = (name) => [...FILES, ...OFFICE_FILES].find((file) => file.name === name);
const viewUrl = (uid, file) => `/api/sogo/me/Mail/0/folderINBOX/${uid}/${file.part}/${encodeURIComponent(file.name)}`;
/**
 * SOGo sends a download address of its own only for the few types it names an extension for (pictures, plain text, PDF: the
 * mock follows UIxMailPartViewer.m). For every other file, Office files included, the view address is the one that downloads.
 */
const SOGO_NAMED = /\.(?:png|jpg|gif|svg|pdf|txt|log)$/;
const downloadUrl = (uid, file) => (SOGO_NAMED.test(file.name) ? `${viewUrl(uid, file)}?asAttachment=1` : viewUrl(uid, file));
const position = (file) => `${PREVIEWABLE.indexOf(file) + 1} of ${PREVIEWABLE.length}`;

/** Opens the inbox message with this subject on its own page and resolves to its uid once it is drawn. */
async function openMessage({ page, mock, open }, subject) {
  const message = (await mock.messages('INBOX')).find((entry) => entry.subject === subject);
  assert.ok(message, `the mock's inbox has "${subject}"`);
  await open(`#/mail/INBOX/${message.uid}`);
  await page.waitForFunction((title) => document.querySelector('#view .msg h1, #view .msg h2')?.textContent === title && document.querySelector('#view .msg .msg-body') !== null, {}, subject);
  return message.uid;
}

/** Leaves the message and opens it again, the way coming back to it later does. */
async function reopenMessage(scenario, subject) {
  await scenario.open('#/mail/INBOX');
  await scenario.page.waitForFunction(() => document.querySelector('#view .msg .msg-body') === null);
  return openMessage(scenario, subject);
}

/**
 * Runs `read` inside the message frame until it returns something truthy. The message view draws itself again when a
 * banner arrives, which replaces the frame, so the frame is looked up on every try.
 */
function inFrame(page, read, ...args) {
  return until(
    async () => {
      const handle = await page.$('#view iframe.mail-frame');
      const frame = await handle?.contentFrame();
      return frame ? frame.evaluate(read, ...args) : null;
    },
    { message: 'the message frame did not show what was expected' },
  );
}

const banners = (page) => page.$$eval('#view .banner', (nodes) => nodes.map((node) => node.textContent.trim().replace(/\s+/g, ' ')));

/** The button on a card ('.att-grid') or a chip ('.att-chips') that previews the file with this name. */
const previewButton = (where, name) => `#view ${where} [data-att-open][aria-label="Preview ${name}"]`;

async function openViewer(page, where, name) {
  await page.locator(previewButton(where, name)).click();
  await page.waitForFunction((title) => document.querySelector('.av-overlay .av-name')?.textContent === title, {}, name);
}

/** The viewer's bar as a person sees it: a control that is not on screen is null. */
const viewerBar = (page) =>
  page.$eval('.av-overlay', (overlay) => {
    const shown = (name) => {
      const node = overlay.querySelector(`[data-av="${name}"]`);
      return node.getClientRects().length > 0 ? node : null;
    };
    return {
      name: overlay.querySelector('.av-name').textContent,
      kind: overlay.querySelector('.av-sub').textContent,
      count: overlay.querySelector('.av-count').textContent,
      download: shown('download')?.getAttribute('href') ?? null,
      downloadName: shown('download')?.getAttribute('download') ?? null,
      open: shown('open')?.getAttribute('href') ?? null,
      openTarget: shown('open') ? `${shown('open').target} ${shown('open').rel}` : null,
      steps: ['prev', 'next'].filter((name) => shown(name) !== null).length,
      zoom: shown('zoom-toggle')?.textContent ?? null,
    };
  });

const waitForViewerFile = (page, name) => page.waitForFunction((title) => document.querySelector('.av-overlay .av-name')?.textContent === title, {}, name);

async function closeViewer(page) {
  await page.keyboard.press('Escape');
  await page.waitForSelector('.av-overlay', { hidden: true });
}

const focusIsOn = (page, selector) => page.evaluate((target) => document.activeElement !== null && document.activeElement === document.querySelector(target), selector);

/** How the server answers for a message part: the status, the type, and whether the browser shows it or saves it. The body is not read. */
const partAnswer = (page, url) =>
  page.evaluate(async (address) => {
    const response = await fetch(address, { cache: 'no-store' });
    await response.body?.cancel();
    return { status: response.status, type: response.headers.get('content-type'), shown: (response.headers.get('content-disposition') ?? '').split(';')[0] };
  }, url);

/** The table of a CSV or workbook preview once its rows are drawn: sheet tabs, the note, the header cells and every row. */
async function sheet(page) {
  await page.waitForSelector('.av-overlay .av-grid tbody tr');
  return page.$eval('.av-overlay .av-sheet', (root) => ({
    tabs: [...root.querySelectorAll('.av-tabs [role="tab"]')].map((tab) => ({ name: tab.textContent, selected: tab.getAttribute('aria-selected') === 'true' })),
    note: root.querySelector('.av-sheet-note').textContent,
    header: [...root.querySelectorAll('.av-grid thead th')].slice(1).map((cell) => cell.textContent),
    headerIsFirstRow: root.querySelector('.av-grid thead th.av-head') !== null,
    rows: [...root.querySelectorAll('.av-grid tbody tr')].map((row) => [...row.children].map((cell) => cell.textContent)),
    markup: root.querySelectorAll('.av-grid td *').length,
  }));
}

/** Clicks the button of the dialog with this title (a real click on the button). */
async function answerDialog(page, title, label) {
  const button = await page.waitForFunction(
    (heading, text) => {
      const panel = [...document.querySelectorAll('#modalRoot .modal-panel')].find((node) => node.querySelector('h3')?.textContent === heading);
      return [...(panel?.querySelectorAll('.form-actions button') ?? [])].find((node) => node.textContent.trim() === text) ?? false;
    },
    {},
    title,
    label,
  );
  await button.asElement().click();
}

/** Waits for the dialog with this title and resolves to what it says and offers. */
async function dialog(page, title) {
  const handle = await page.waitForFunction(
    (heading) => {
      const panel = [...document.querySelectorAll('#modalRoot .modal-panel')].find((node) => node.querySelector('h3')?.textContent === heading);
      return panel ? { message: panel.querySelector('.modal-message')?.textContent ?? '', buttons: [...panel.querySelectorAll('.form-actions button')].map((node) => node.textContent.trim()) } : false;
    },
    {},
    title,
  );
  return handle.jsonValue();
}

/** Opens the message's More menu and picks an entry. */
async function pickFromMore(page, label) {
  await page.locator('#view .msg [data-act="more"]').click();
  const item = await page.waitForFunction((text) => [...document.querySelectorAll('#mailMenu [role="menuitem"]')].find((node) => node.textContent.trim() === text) ?? false, {}, label);
  await item.asElement().click();
}

const astral = async (mock) => (await mock.state('preferences')).settings.AstralMail ?? {};

suite('Attachment previews', {}, (scenario) => {
  scenario('the message lists every attachment as a card and as a chip, with its name, kind and size, and pictures get a real thumbnail', async (s) => {
    const { page, checkLayout } = s;
    const uid = await openMessage(s, LISBON);
    assert.equal(await page.$eval('#view .message-tags .mail-tag.green', (node) => node.textContent), `${FILES.length} attachments`);
    assert.equal(await page.$eval('#view .msg-attachments .attachments-title', (node) => node.textContent), `${FILES.length} attachments`);
    assert.equal(await page.$eval('#view .msg-attachments .attachments-head a[download]', (node) => node.getAttribute('href')), `/api/sogo/me/Mail/0/folderINBOX/${uid}/archiveAttachments`);

    const cards = await page.$$eval('#view .att-grid .att-card', (nodes) =>
      nodes.map((card) => ({
        name: card.querySelector('.attachment-text b').textContent,
        described: card.querySelector('.attachment-text span').textContent,
        thumbnail: card.querySelector('.att-thumb-image img')?.getAttribute('src') ?? null,
        badge: card.querySelector('.att-thumb-icon .att-ext')?.textContent ?? null,
        download: card.querySelector('a.att-download').getAttribute('href'),
        saves: card.querySelector('a.att-download').hasAttribute('download'),
      })),
    );
    assert.deepEqual(
      cards,
      FILES.map((file) => ({
        name: file.name,
        described: `${file.kind} · ${file.size}`,
        thumbnail: file.preview === 'image' ? viewUrl(uid, file) : null,
        badge: file.preview === 'image' ? null : file.name.split('.').pop(),
        download: downloadUrl(uid, file),
        saves: true,
      })),
    );

    // The thumbnails load when they come near the window: bring them there and they are real pictures.
    await page.$eval('#view .att-grid', (grid) => grid.scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => [...document.querySelectorAll('#view .att-thumb-image img')].every((image) => image.complete && image.naturalWidth > 0));
    assert.equal((await page.$$('#view .att-thumb-image img')).length, FILES.filter((file) => file.preview === 'image').length);
    await checkLayout();

    const chips = await page.$eval('#view .att-summary', (row) => ({
      label: row.getAttribute('aria-label'),
      title: row.querySelector('.att-summary-title').textContent.trim(),
      chips: [...row.querySelectorAll('.att-chip')].map((chip) => `${chip.querySelector('.att-chip-name').textContent} | ${chip.querySelector('small').textContent}`),
    }));
    assert.deepEqual(chips, { label: `${FILES.length} attachments`, title: `${FILES.length} attachments`, chips: FILES.map((file) => `${file.name} | ${file.size}`) });
    // The chip row is above the text and the cards below it.
    assert.equal(await page.$eval('#view .msg-body', (body) => [...body.children].map((node) => node.className.split(' ')[0]).filter((name) => ['att-summary', 'mail-frame', 'msg-attachments'].includes(name)).join(' ')), 'att-summary mail-frame msg-attachments');
  });

  scenario('a card opens the viewer on its picture, which can be shown at its own size and zoomed; Tab stays inside and Escape gives focus back to the card', async (s) => {
    const { page, checkLayout } = s;
    const uid = await openMessage(s, LISBON);
    const file = fileNamed('Sunset over the river.jpg');
    await openViewer(page, '.att-grid', file.name);
    await page.waitForFunction(() => {
      const image = document.querySelector('.av-overlay .av-stage img.av-image');
      return image !== null && image.complete && image.naturalWidth > 0 && !document.querySelector('.av-overlay .av-tools').hidden;
    });
    assert.deepEqual(await viewerBar(page), {
      name: file.name,
      kind: 'Image · 5 KB',
      count: position(file),
      download: downloadUrl(uid, file),
      downloadName: file.name,
      open: viewUrl(uid, file),
      openTarget: '_blank noopener noreferrer',
      steps: 2,
      zoom: 'Fit',
    });
    assert.equal(await page.$eval('.av-overlay', (overlay) => `${overlay.getAttribute('role')} ${overlay.getAttribute('aria-modal')}`), 'dialog true');
    assert.equal(await page.$eval('.app-shell', (shell) => shell.hasAttribute('inert')), true, 'the page behind is out of reach');
    assert.equal(await focusIsOn(page, '.av-overlay [data-av="close"]'), true);
    assert.equal(await page.$eval('.av-overlay .av-image', (image) => image.getAttribute('src')), viewUrl(uid, file));
    await checkLayout();

    const picture = () => page.$eval('.av-overlay', (overlay) => ({ label: overlay.querySelector('[data-av="zoom-toggle"]').textContent, offers: overlay.querySelector('[data-av="zoom-toggle"]').getAttribute('aria-label'), width: overlay.querySelector('.av-image').offsetWidth, natural: overlay.querySelector('.av-image').naturalWidth }));
    assert.equal((await picture()).offers, 'Show actual size');
    await page.locator('.av-overlay [data-av="zoom-toggle"]').click();
    const actual = await picture();
    assert.deepEqual({ label: actual.label, offers: actual.offers, width: actual.width }, { label: '100%', offers: 'Fit to window', width: actual.natural });
    await page.locator('.av-overlay [data-av="zoom-in"]').click();
    assert.deepEqual(await picture(), { label: '125%', offers: 'Fit to window', width: actual.natural * 1.25, natural: actual.natural });
    await page.locator('.av-overlay [data-av="zoom-out"]').click();
    await page.locator('.av-overlay [data-av="zoom-out"]').click();
    assert.deepEqual(await picture(), { label: '80%', offers: 'Fit to window', width: actual.natural * 0.8, natural: actual.natural });
    await page.keyboard.press('+');
    assert.equal((await picture()).label, '100%');
    await page.keyboard.press('0');
    assert.deepEqual({ label: (await picture()).label, offers: (await picture()).offers }, { label: 'Fit', offers: 'Show actual size' });
    await checkLayout();

    const stops = new Set();
    for (let presses = 0; presses < 10; presses += 1) {
      await page.keyboard.press('Tab');
      const stop = await page.evaluate(() => (document.activeElement?.closest('.av-overlay') ? document.activeElement.dataset.av : null));
      assert.notEqual(stop, null, 'Tab stays inside the viewer');
      stops.add(stop);
    }
    assert.deepEqual([...stops].sort(), ['close', 'download', 'next', 'open', 'prev', 'zoom-in', 'zoom-out', 'zoom-toggle']);

    await closeViewer(page);
    assert.equal(await focusIsOn(page, previewButton('.att-grid', file.name)), true, 'focus is back on the card that opened the viewer');
    assert.equal(await page.$eval('.app-shell', (shell) => shell.hasAttribute('inert')), false);
  });

  scenario('a chip opens the viewer too; Left and Right step through the previewable files and wrap round, and "Open in new tab" is offered only for what the server shows inline', async (s) => {
    const { page, checkLayout } = s;
    const uid = await openMessage(s, LISBON);
    const first = PREVIEWABLE[0];
    const last = PREVIEWABLE.at(-1);
    await openViewer(page, '.att-chips', first.name);
    assert.equal((await viewerBar(page)).count, `1 of ${PREVIEWABLE.length}`);

    await page.keyboard.press('ArrowLeft');
    await waitForViewerFile(page, last.name);
    assert.equal((await viewerBar(page)).count, `${PREVIEWABLE.length} of ${PREVIEWABLE.length}`, 'Left from the first file wraps to the last');
    await page.keyboard.press('ArrowRight');
    await waitForViewerFile(page, first.name);
    assert.equal((await viewerBar(page)).count, `1 of ${PREVIEWABLE.length}`, 'Right from the last file wraps to the first');
    await page.locator('.av-overlay [data-av="next"]').click();
    await waitForViewerFile(page, PREVIEWABLE[1].name);
    await page.locator('.av-overlay [data-av="prev"]').click();
    await waitForViewerFile(page, first.name);

    const savedOnly = [];
    for (const [index, file] of PREVIEWABLE.entries()) {
      await waitForViewerFile(page, file.name);
      const bar = await viewerBar(page);
      const answer = await partAnswer(page, viewUrl(uid, file));
      if (answer.shown !== 'inline') savedOnly.push(file.name);
      assert.equal(answer.status, 200, file.name);
      assert.deepEqual(
        { count: bar.count, kind: bar.kind, download: bar.download, downloadName: bar.downloadName, open: bar.open },
        { count: `${index + 1} of ${PREVIEWABLE.length}`, kind: `${file.kind} · ${file.size}`, download: downloadUrl(uid, file), downloadName: file.name, open: answer.shown === 'inline' ? viewUrl(uid, file) : null },
        file.name,
      );
      assert.equal(await page.$eval('.av-overlay > [role="status"]', (node) => node.textContent), `${file.name}, ${index + 1} of ${PREVIEWABLE.length}`);
      await page.keyboard.press('ArrowRight');
    }
    // The tables and the Word file are the files the server only hands out as downloads; everything else has "Open in new tab".
    assert.deepEqual(savedOnly, PREVIEWABLE.filter((file) => file.preview === 'table' || file.preview === 'document').map((file) => file.name));
    await waitForViewerFile(page, first.name);
    await checkLayout();
    await closeViewer(page);
    assert.equal(await focusIsOn(page, previewButton('.att-chips', first.name)), true, 'focus is back on the chip that opened the viewer');
  });

  scenario('a PDF is shown in a frame that points at the message part on this site, and the server answers it as an inline PDF', async (s) => {
    const { page, stack, checkLayout } = s;
    const uid = await openMessage(s, LISBON);
    const file = fileNamed('Rapport trimestriel été 2026.pdf');
    const answered = page.waitForResponse((response) => response.url() === `${stack.baseUrl}${viewUrl(uid, file)}` && response.request().resourceType() === 'document');
    await openViewer(page, '.att-grid', file.name);
    const frame = await page.$eval('.av-overlay .av-stage iframe.av-frame', (node) => ({ src: node.getAttribute('src'), sameOrigin: new URL(node.src).origin === window.location.origin, title: node.title, referrer: node.getAttribute('referrerpolicy') }));
    assert.deepEqual(frame, { src: viewUrl(uid, file), sameOrigin: true, title: `${file.name} (PDF)`, referrer: 'no-referrer' });
    const response = await answered;
    assert.equal(response.status(), 200);
    assert.equal(response.headers()['content-type'], 'application/pdf');
    assert.match(response.headers()['content-disposition'], /^inline;/);
    assert.equal(response.headers()['content-security-policy'], "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'", 'the framed PDF is not sandboxed, so the built-in viewer can start');
    assert.equal(await page.$eval('.av-overlay .av-stage .av-hint', (node) => node.textContent), 'Nothing showing? Some phones and browsers cannot show a PDF here. Use Download or Open in new tab.');
    const bar = await viewerBar(page);
    assert.deepEqual({ kind: bar.kind, download: bar.download, open: bar.open, zoom: bar.zoom }, { kind: 'PDF · 2 KB', download: downloadUrl(uid, file), open: viewUrl(uid, file), zoom: null });
    assert.deepEqual(await partAnswer(page, downloadUrl(uid, file)), { status: 200, type: 'application/pdf', shown: 'attachment' }, 'Download saves the file');
    await checkLayout();
    await closeViewer(page);

    // A PDF inside a forwarded message has a nested part number.
    const nested = fileNamed('Nested scan.pdf');
    await openViewer(page, '.att-grid', nested.name);
    assert.equal(await page.$eval('.av-overlay .av-stage iframe.av-frame', (node) => node.getAttribute('src')), `/api/sogo/me/Mail/0/folderINBOX/${uid}/3.2/Nested%20scan.pdf`);
    await closeViewer(page);
  });

  scenario('a text file is shown as plain text, and a big log shows its first megabyte and says so', async (s) => {
    const { page, checkLayout } = s;
    await openMessage(s, LISBON);
    await openViewer(page, '.att-grid', 'Meeting notes.txt');
    await page.waitForSelector('.av-overlay .av-stage pre.av-text');
    const notes = await page.$eval('.av-overlay .av-stage', (stage) => ({ text: stage.querySelector('pre').textContent, elements: stage.querySelector('pre').childElementCount, hints: stage.querySelectorAll('.av-hint').length }));
    assert.ok(notes.text.startsWith('Meeting notes, Thursday\n\n- Review the launch checklist\n'));
    assert.ok(notes.text.includes('- <b>Not bold</b> & <script>alert(1)</script> stay plain text here'), 'markup in the file is shown as text');
    assert.deepEqual({ elements: notes.elements, hints: notes.hints }, { elements: 0, hints: 0 });
    await checkLayout();
    await closeViewer(page);

    await openViewer(page, '.att-grid', 'server.log');
    await page.waitForSelector('.av-overlay .av-stage pre.av-text');
    const log = await page.$eval('.av-overlay .av-stage', (stage) => ({ note: stage.querySelector('.av-hint')?.textContent ?? null, noteFirst: stage.firstElementChild.classList.contains('av-hint'), start: stage.querySelector('pre').textContent.slice(0, 51), length: stage.querySelector('pre').textContent.length }));
    assert.deepEqual(log, { note: 'Showing the first 1 MB', noteFirst: true, start: '2026-11-14T10:00:00Z INFO request 0 handled in 0 ms', length: 1024 * 1024 });
    assert.equal((await viewerBar(page)).kind, 'Text · 2.8 MB');
    await checkLayout();
    await closeViewer(page);
  });

  scenario('CSV files are drawn as a table with a header row and row numbers, whatever their delimiter and quoting', async (s) => {
    const { page, checkLayout } = s;
    await openMessage(s, LISBON);
    await openViewer(page, '.att-grid', 'Revenue by quarter.csv');
    const revenue = await sheet(page);
    assert.deepEqual({ tabs: revenue.tabs, note: revenue.note, header: revenue.header, headerIsFirstRow: revenue.headerIsFirstRow }, { tabs: [], note: '41 rows, 3 columns', header: ['Quarter', 'Revenue', 'Costs'], headerIsFirstRow: true });
    assert.equal(revenue.rows.length, 40);
    assert.deepEqual(revenue.rows[0], ['2', 'Q1 2010', '12000', '8000']);
    assert.deepEqual(revenue.rows.at(-1), ['41', 'Q4 2019', String(12_000 + 39 * 731), String(8000 + 39 * 402)]);
    assert.deepEqual(revenue.rows.map((row) => row[0]), Array.from({ length: 40 }, (_unused, index) => String(index + 2)), 'rows are numbered like in a spreadsheet, the header being row 1');
    assert.equal((await viewerBar(page)).open, null, 'a CSV is not something the server shows in a tab');
    await checkLayout();
    await closeViewer(page);

    // Semicolons, a byte order mark, quotes, a doubled quote, a line break inside a field, accents and CJK.
    await openViewer(page, '.att-grid', 'Contacts export.csv');
    const contacts = await sheet(page);
    assert.deepEqual({ note: contacts.note, header: contacts.header, markup: contacts.markup }, { note: '4 rows, 4 columns', header: ['Name', 'Company', 'Notes', 'Amount'], markup: 0 });
    assert.deepEqual(contacts.rows, [
      ['2', 'Zoë Müller', 'Müller; Söhne & Co', 'Said "yes"\r\nthen called back', '1234,50'],
      ['3', 'Bob', 'Acme', 'plain', '99'],
      ['4', '東京 Taro', 'Tōkyō Ltd', '', '7'],
    ]);
    await checkLayout();
    await closeViewer(page);
  });

  scenario('an Excel workbook is drawn as a table with a tab for each visible sheet, and switching the tab changes the table', async (s) => {
    const { page, checkLayout } = s;
    await openMessage(s, LISBON);
    await openViewer(page, '.att-grid', 'Budget 2026.xlsx');
    const sales = await sheet(page);
    assert.deepEqual(sales.tabs, [{ name: 'Sales', selected: true }, { name: 'People', selected: false }], 'the hidden sheet has no tab');
    assert.deepEqual({ note: sales.note, header: sales.header, headerIsFirstRow: sales.headerIsFirstRow }, { note: '15 rows, 6 columns', header: ['A', 'B', 'C', 'D', 'E', 'F'], headerIsFirstRow: false });
    assert.deepEqual(sales.rows[0], ['1', 'Date', 'Region', 'Units', 'Revenue', 'Paid', '']);
    assert.deepEqual(sales.rows[1], ['2', '2026-01-05', 'Lisbon', '40', '500', 'FALSE', ''], 'a date cell is shown as a date and a formula as its result');
    assert.deepEqual(sales.rows[14], ['15', 'Total (inline string)', '', '1326', '#DIV/0!', '', '0.1']);
    await checkLayout();

    await page.locator('.av-overlay .av-tabs [role="tab"]:nth-child(2)').click();
    await page.waitForFunction(() => document.querySelector('.av-overlay .av-sheet-note')?.textContent === '5 rows, 2 columns');
    const people = await sheet(page);
    assert.deepEqual(people.tabs, [{ name: 'Sales', selected: false }, { name: 'People', selected: true }]);
    assert.deepEqual(people.header, ['A', 'B']);
    assert.deepEqual(people.rows.slice(0, 3), [['1', 'Name', 'Note'], ['2', 'Zoë Müller', 'Line one\nLine two'], ['3', '東京 launch', '<b>not bold</b> & "quoted"']]);
    assert.equal(people.markup, 0, 'markup in a cell stays text');
    assert.equal(await page.$eval('.av-overlay .av-sheet', (root) => root.textContent.includes('secret')), false, 'nothing of the hidden sheet is on screen');

    // Back with the keyboard: the arrow keys belong to the tabs while one of them has focus.
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(() => document.querySelector('.av-overlay .av-sheet-note')?.textContent === '15 rows, 6 columns');
    assert.deepEqual((await sheet(page)).rows[1], sales.rows[1]);
    assert.equal((await viewerBar(page)).name, 'Budget 2026.xlsx', 'the arrow key moved between sheets, not between files');
    await closeViewer(page);
  });

  /*
   * docs/reference.md, "What decides the preview", says a generic type such as application/octet-stream gets no preview. The
   * code makes one exception on purpose: attachment-model.js viaGenericType() lets the extension decide for the kinds this
   * page reads and draws itself (.xlsx, .xlsm, CSV), and test/web/attachments.test.js pins that ('AMA Sept.xlsx' as
   * octet-stream is 'xlsx'). This scenario states what the app does today: the workbook is previewed.
   */
  scenario('a workbook the sender labelled application/octet-stream is still previewed as a table, because its name ends in .xlsx', async (s) => {
    const { page, mock, checkLayout } = s;
    const uid = await openMessage(s, LISBON);
    const file = fileNamed('Shared numbers.xlsx');
    const declared = (await mock.messages('INBOX')).find((message) => message.uid === uid).attachments.find((attachment) => attachment.filename === file.name);
    assert.equal(declared.mimetype, 'application/octet-stream', 'the message declares the file as plain bytes');
    assert.deepEqual(await partAnswer(page, viewUrl(uid, file)), { status: 200, type: 'application/octet-stream', shown: 'attachment' });

    assert.equal(await page.$eval(`${previewButton('.att-grid', file.name)} .attachment-text span`, (node) => node.textContent), 'Spreadsheet · 4 KB');
    await openViewer(page, '.att-grid', file.name);
    const table = await sheet(page);
    assert.deepEqual(table.tabs, [{ name: 'Sales', selected: true }, { name: 'People', selected: false }]);
    assert.equal(table.note, '15 rows, 6 columns');
    assert.deepEqual(table.rows[1], ['2', '2026-01-05', 'Lisbon', '40', '500', 'FALSE', '']);
    const bar = await viewerBar(page);
    assert.deepEqual({ count: bar.count, download: bar.download, downloadName: bar.downloadName, open: bar.open }, { count: position(file), download: downloadUrl(uid, file), downloadName: file.name, open: null });
    assert.equal(await page.$('.av-overlay .av-fallback'), null);
    await checkLayout();
    await closeViewer(page);
  });

  scenario('a zip and the Office formats that are not read here get "No preview available" with their name, kind, size, a note about the format and a Download button', async (s) => {
    const { page, checkLayout } = s;
    const cases = [
      { subject: LISBON, name: 'All files.zip', where: '.att-grid', note: 'Download the file to open it in another app.' },
      { subject: OFFICE, name: 'Old memo.doc', where: '.att-chips', note: 'Older .doc files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.' },
      { subject: OFFICE, name: 'Old deck.ppt', where: '.att-grid', note: 'Older .ppt files cannot be previewed here. Download the file, or ask for a .pptx or PDF copy.' },
      { subject: OFFICE, name: 'Letter.rtf', where: '.att-grid', note: 'RTF files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.' },
      { subject: OFFICE, name: 'Report.pages', where: '.att-grid', note: 'Apple Pages files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.' },
      { subject: OFFICE, name: 'Numbers.numbers', where: '.att-grid', note: 'Apple Numbers files cannot be previewed here. Download the file, or ask for an .xlsx or CSV copy.' },
      { subject: OFFICE, name: 'Keynote.key', where: '.att-grid', note: 'Apple Keynote files cannot be previewed here. Download the file, or ask for a .pptx or PDF copy.' },
      { subject: OFFICE, name: 'Protected.xls', where: '.att-grid', note: 'This workbook is protected with a password, so it cannot be previewed. Download it to open it.' },
      { subject: OFFICE, name: 'Excel 95.xls', where: '.att-grid', note: 'This workbook was saved by Excel 95 or older (BIFF5), which cannot be previewed here. Download it to open it, or ask for an .xlsx or CSV copy.' },
      { subject: OFFICE, name: 'Broken.docx', where: '.att-grid', note: 'This file is damaged, or is not really a zip-based Office file.' },
    ];
    let uid = 0;
    let opened = '';
    for (const { subject, name, where, note } of cases) {
      if (opened !== subject) uid = await openMessage(s, subject);
      opened = subject;
      const file = fileNamed(name);
      await openViewer(page, where, name);
      await page.waitForSelector('.av-overlay .av-stage .av-fallback');
      const panel = await page.$eval('.av-overlay .av-stage .av-fallback', (node) => ({
        heading: node.querySelector('h3').textContent,
        name: node.querySelector('.av-fallback-name').textContent,
        described: node.querySelector('.av-fallback-meta').textContent,
        note: node.querySelector('.av-fallback-note').textContent,
        button: node.querySelector('a.btn.primary').textContent,
        href: node.querySelector('a.btn.primary').getAttribute('href'),
        saves: node.querySelector('a.btn.primary').getAttribute('download'),
      }));
      assert.deepEqual(panel, { heading: 'No preview available', name, described: `${file.kind} · ${file.size}`, note, button: 'Download', href: downloadUrl(uid, file), saves: name });
      // Nothing here is a picture, a PDF or a recording, so the server shows none of it in a tab.
      const bar = await viewerBar(page);
      assert.deepEqual({ open: bar.open, download: bar.download, zoom: bar.zoom }, { open: null, download: downloadUrl(uid, file), zoom: null });
      await checkLayout();
      await closeViewer(page);
      assert.equal(await focusIsOn(page, previewButton(where, name)), true);
    }
  });

  scenario('Word, OpenDocument text, PowerPoint, OpenDocument slides, old and OpenDocument spreadsheets are drawn in the viewer from the file, with nothing fetched from outside', async (s) => {
    const { page, checkLayout } = s;
    const outside = [];
    page.on('request', (request) => {
      if (!request.url().startsWith(s.stack.baseUrl) && !request.url().startsWith('blob:') && !request.url().startsWith('data:')) outside.push(request.url());
    });
    await openMessage(s, OFFICE);
    const tableOf = () => page.$eval('.av-overlay .av-sheet', (root) => ({ tabs: [...root.querySelectorAll('.av-tab')].map((tab) => tab.textContent), note: root.querySelector('.av-sheet-note').textContent, second: [...root.querySelectorAll('.av-grid tbody tr')][1]?.textContent }));
    const document = () => page.$eval('.av-overlay .av-doc', (root) => ({
      note: root.querySelector('.av-doc-note').textContent,
      headings: [...root.querySelectorAll('h3, h4')].map((node) => node.textContent),
      lists: [...root.querySelectorAll('.doc-li .doc-marker')].map((node) => node.textContent).join(' '),
      cells: root.querySelectorAll('.doc-table td').length,
      pictures: [...root.querySelectorAll('img.doc-image')].map((image) => `${image.src.split(':')[0]} ${image.alt} ${image.naturalWidth > 0}`),
      links: [...root.querySelectorAll('.doc-link')].map((node) => `${node.tagName} ${node.title}`),
      anchors: root.querySelectorAll('a, script, iframe, object, embed, form').length,
      text: root.querySelector('.av-doc-page').textContent,
    }));

    await openViewer(page, '.att-grid', 'Launch plan.docx');
    await page.waitForSelector('.av-overlay .av-doc .doc-title');
    const docx = await document();
    assert.deepEqual(
      { note: docx.note, headings: docx.headings, lists: docx.lists, cells: docx.cells, pictures: docx.pictures, links: docx.links, anchors: docx.anchors },
      { note: 'Simplified preview: layout, fonts and some formatting are not shown', headings: ['Lisbon launch plan', 'Quarterly planning', 'Checklist', 'Appendix'], lists: '\u2022 \u2022 \u25E6 1. a. b. 2.', cells: 10, pictures: ['blob Gradient sample picture true'], links: ['SPAN https://example.com/launch-plan'], anchors: 0 },
    );
    assert.ok(docx.text.includes('<b>not bold</b> & <script>alert(1)</script> are shown as text.'), 'markup in the file is text');
    assert.equal(docx.text.includes('HEADER TEXT'), false, 'headers are left out');
    await checkLayout();

    await page.keyboard.press('ArrowRight');
    await waitForViewerFile(page, 'Launch deck.pptx');
    await page.waitForSelector('.av-overlay .av-slides .av-slide .doc-title');
    assert.deepEqual(await page.$$eval('.av-overlay .av-slide-tab', (tabs) => tabs.map((tab) => tab.textContent)), ['1', '2', '3']);
    assert.equal(await page.$eval('.av-overlay .av-slide-position', (node) => node.textContent), 'Slide 1 of 3');
    await page.locator('.av-overlay .av-slide-bar button[aria-pressed]').click();
    assert.equal(await page.$eval('.av-overlay .av-slide-notes', (node) => `${node.hidden} ${node.textContent}`), 'false Speaker notesRemember to thank the venue team.Second note line');
    await page.locator('.av-overlay [aria-label="Next slide"]').click();
    await page.waitForFunction(() => document.querySelector('.av-overlay .av-slide .doc-title')?.textContent === 'Goals');
    assert.equal(await page.$eval('.av-overlay .av-slide-notes', (node) => node.textContent.includes('No speaker notes on this slide.')), true);
    assert.equal(await page.$eval('.av-overlay .av-slide img', (image) => `${image.src.split(':')[0]} ${image.alt} ${image.naturalWidth > 0}`), 'blob Gradient on a slide true');
    await page.focus('.av-overlay .av-slides-main');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('.av-overlay .av-slide .doc-title')?.textContent === 'Budget');
    assert.equal((await viewerBar(page)).count, '2 of 11', 'the arrow keys moved between slides while the slides had focus, not between files');
    await checkLayout();

    await page.focus('.av-overlay [data-av="close"]');
    await page.keyboard.press('ArrowRight');
    await waitForViewerFile(page, 'Forecast.xls');
    await page.waitForSelector('.av-overlay .av-grid tbody tr');
    assert.deepEqual(await tableOf(), { tabs: ['Sales', 'People'], note: '12 rows, 5 columns', second: '22026-01-05Lisbon40500FALSE' });

    await page.keyboard.press('ArrowRight');
    await waitForViewerFile(page, 'Budget.ods');
    await page.waitForSelector('.av-overlay .av-grid tbody tr');
    assert.deepEqual(await tableOf(), { tabs: ['Sales', 'Notes'], note: '7 rows, 5 columns', second: '205/01/2026Lisbon40\u20AC500.00TRUE' });

    await page.keyboard.press('ArrowRight');
    await waitForViewerFile(page, 'Minutes.odt');
    await page.waitForSelector('.av-overlay .av-doc .doc-title');
    const odt = await document();
    assert.deepEqual({ headings: odt.headings, lists: odt.lists, anchors: odt.anchors, pictures: odt.pictures.length, links: odt.links }, { headings: ['Lisbon launch plan', 'Quarterly planning', 'Appendix'], lists: '\u2022 \u2022 \u25E6 1. 2.', anchors: 0, pictures: 1, links: ['SPAN https://example.com/odt-plan'] });
    assert.match(odt.note, /1 picture is not shown/, 'the picture linked from outside is counted and was never fetched');

    await page.keyboard.press('ArrowRight');
    await waitForViewerFile(page, 'Pitch.odp');
    await page.waitForSelector('.av-overlay .av-slides .av-slide .doc-title');
    assert.equal(await page.$eval('.av-overlay .av-slide .doc-title', (node) => node.textContent), 'Lisbon launch');
    assert.equal(await page.$$eval('.av-overlay .av-slide-tab', (tabs) => tabs.length), 2);
    await checkLayout();

    await page.keyboard.press('ArrowRight');
    await waitForViewerFile(page, 'Labelled octet-stream.docx');
    await page.waitForSelector('.av-overlay .av-doc .doc-title');
    await page.keyboard.press('ArrowRight');
    await waitForViewerFile(page, 'Long report.docx');
    await page.waitForFunction(() => document.querySelectorAll('.av-overlay .doc-p').length === 5000);
    assert.match(await page.$eval('.av-overlay .av-doc-note', (node) => node.textContent), /Showing the first 5,000 paragraphs/);
    await closeViewer(page);
    assert.deepEqual(outside, [], 'nothing was loaded from outside this site');
  });

  scenario('a recording and a film get the browser\'s own players, and an SVG is only ever a picture', async (s) => {
    const { page, checkLayout } = s;
    const dialogs = [];
    page.on('dialog', (shown) => {
      dialogs.push(shown.message());
      void shown.dismiss();
    });
    const uid = await openMessage(s, LISBON);

    await openViewer(page, '.att-grid', 'Voice memo.wav');
    await page.waitForFunction(() => document.querySelector('.av-overlay .av-stage audio')?.readyState >= 1);
    assert.deepEqual(
      await page.$eval('.av-overlay .av-stage audio', (audio) => ({ controls: audio.controls, src: audio.getAttribute('src'), seconds: audio.duration, name: audio.parentElement.querySelector('.av-fallback-name').textContent })),
      { controls: true, src: viewUrl(uid, fileNamed('Voice memo.wav')), seconds: 0.5, name: 'Voice memo.wav' },
    );
    await checkLayout();

    await page.keyboard.press('ArrowRight');
    await waitForViewerFile(page, 'Product tour.mp4');
    await page.waitForFunction(() => document.querySelector('.av-overlay .av-stage video')?.readyState >= 1);
    const film = await page.$eval('.av-overlay .av-stage video', (video) => ({ controls: video.controls, inline: video.playsInline, src: video.getAttribute('src'), hasPicture: video.videoWidth > 0 && video.duration > 0 }));
    assert.deepEqual(film, { controls: true, inline: true, src: viewUrl(uid, fileNamed('Product tour.mp4')), hasPicture: true });
    assert.equal(await page.$('.av-overlay .av-stage audio'), null, 'the recording is gone when the film is shown');
    await checkLayout();

    // The sample SVG carries a script. As an <img> it is a picture and nothing in it runs.
    await page.keyboard.press('ArrowRight');
    await waitForViewerFile(page, 'Logo.svg');
    await page.waitForFunction(() => {
      const image = document.querySelector('.av-overlay .av-stage img.av-image');
      return image !== null && image.complete && image.naturalWidth > 0 && !document.querySelector('.av-overlay .av-tools').hidden;
    });
    assert.deepEqual(
      await page.$eval('.av-overlay .av-stage', (stage) => ({ children: [...stage.children].map((node) => node.tagName), src: stage.querySelector('img').getAttribute('src'), width: stage.querySelector('img').naturalWidth, live: stage.querySelectorAll('svg, script, object, embed, iframe').length })),
      { children: ['IMG'], src: viewUrl(uid, fileNamed('Logo.svg')), width: 320, live: 0 },
    );
    assert.equal((await viewerBar(page)).zoom, 'Fit');
    await checkLayout();
    await closeViewer(page);
    assert.deepEqual(dialogs, [], 'no script of the SVG ran');
  });

  scenario('on a phone the viewer fills the screen, with the step buttons at the bottom', { viewport: PHONE }, async (s) => {
    const { page, checkLayout } = s;
    await openMessage(s, LISBON);
    await checkLayout();
    const file = fileNamed('Budget 2026.xlsx');
    await page.tap(previewButton('.att-chips', file.name));
    await waitForViewerFile(page, file.name);
    assert.equal((await sheet(page)).tabs.length, 2);
    const box = await page.$eval('.av-overlay', (overlay) => {
      const rect = overlay.getBoundingClientRect();
      const buttons = ['prev', 'next'].map((name) => overlay.querySelector(`[data-av="${name}"]`).getBoundingClientRect());
      return { fills: rect.width === window.innerWidth && rect.height === window.innerHeight, stepsAtBottom: buttons.every((button) => button.height > 0 && button.top > window.innerHeight * 0.8 && button.bottom <= window.innerHeight) };
    });
    assert.deepEqual(box, { fills: true, stepsAtBottom: true });
    assert.equal((await viewerBar(page)).count, position(file));
    await checkLayout();

    await page.tap('.av-overlay [data-av="next"]');
    await waitForViewerFile(page, 'Old forecast.xls');
    await page.waitForSelector('.av-overlay .av-grid tbody tr');
    await checkLayout();
    await page.tap('.av-overlay [data-av="close"]');
    await page.waitForSelector('.av-overlay', { hidden: true });
    assert.equal(await focusIsOn(page, previewButton('.att-chips', file.name)), true);
  });
});

suite('Email cards', {}, (scenario) => {
  const CARD_IMAGE = /^GET \/api\/cards\/image\?/;
  const cardFields = (page) => page.$$eval('#view .ec-card .ec-fields dt', (terms) => Object.fromEntries(terms.map((term) => [term.textContent, term.nextElementSibling.textContent])));
  const ownAnswer = (page) => page.$eval('#view .ec-card .ec-chip:has(.ec-you)', (chip) => `${chip.dataset.answer}: ${chip.querySelector('.ec-resp').textContent.trim()}`);
  const answerButtons = (page) => page.$$eval('#view .ec-card [aria-label="Your response"] button', (buttons) => buttons.map((button) => `${button.textContent.trim()}${button.getAttribute('aria-pressed') === 'true' ? ' (chosen)' : ''}${button.disabled ? ' (off)' : ''}`));

  /** Presses Yes, No or Maybe on the invitation card and waits until SOGo's answer is on the card and in the mock. */
  async function answer({ page, mock }, uid, action, expected) {
    await page.locator(`#view .ec-card [data-card-act="imip"][data-arg="${action}"]`).click();
    await mock.waitFor('mail', (mail) => mail.invites[String(uid)] === expected);
    await page.waitForSelector(`#view .ec-card [data-card-act="imip"][data-arg="${action}"][aria-pressed="true"]`);
  }

  scenario('an order confirmation gets an order card, and its picture is not asked for until the person loads images', async (s) => {
    const { page, guard, checkLayout } = s;
    await openMessage(s, ORDER);
    await page.waitForSelector('#view [data-ec-slot] .ec-card');
    const card = await page.$eval('#view .ec-card', (node) => ({
      label: node.getAttribute('aria-label'),
      title: node.querySelector('.ec-title').textContent,
      number: node.querySelector('.ec-sub').textContent,
      badges: [...node.querySelectorAll('.ec-badge')].map((badge) => badge.textContent),
      items: [...node.querySelectorAll('.ec-item')].map((item) => item.textContent.replace(/\s+/g, ' ').trim()),
      total: node.querySelector('.ec-total').textContent.replace(/\s+/g, ' ').trim(),
      placed: node.querySelector('.ec-order-main > .ec-muted').textContent,
      actions: [...node.querySelectorAll('.ec-actions button')].map((button) => button.textContent.trim()),
      pictures: node.querySelectorAll('img').length,
      placeholder: node.querySelector('.ec-media.ec-media-empty') !== null,
      foot: [...(node.querySelector('.ec-foot')?.children ?? [])].map((part) => part.textContent.trim()),
    }));
    assert.deepEqual({ label: card.label, title: card.title, number: card.number, badges: card.badges, actions: card.actions }, { label: 'Order: Northwind Store', title: 'Northwind Store', number: 'Order 114-2847561', badges: ['Processing'], actions: ['View order'] });
    assert.equal(card.items.length, 2);
    assert.match(card.items[0], /^Trailhead 28L backpack x2\D*129\.99$/);
    assert.match(card.items[1], /^Merino hiking socks \(3 pack\)\D*29\.99$/);
    assert.match(card.total, /^Total\D*289\.97$/);
    assert.match(card.placed, /^Placed \S/);
    assert.equal(await page.$eval('#view .ec-tail .ec-note', (node) => node.textContent.trim()), 'Based on this email');
    await checkLayout();

    // Before the decision: an icon where the picture would be, an offer to load it, and no request for it.
    assert.deepEqual({ pictures: card.pictures, placeholder: card.placeholder, foot: card.foot }, { pictures: 0, placeholder: true, foot: ['Pictures in this card are hidden.', 'Load images'] });
    assert.deepEqual(guard.requests().filter((line) => CARD_IMAGE.test(line)), []);
    assert.deepEqual(guard.external(), []);

    // After it the picture is asked for from this server, with a signed address, never from the sender. The sender's
    // name does not exist here, so the server answers 502 and the card keeps its icon.
    guard.allow(/^GET \/api\/cards\/image\?u=[\w-]+&s=[\w-]+ -> 502$/);
    const refused = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/cards/image');
    await page.locator('#view .ec-card .ec-foot button').click();
    assert.equal((await refused).status(), 502);
    const asked = guard.requests().filter((line) => CARD_IMAGE.test(line));
    // One picture, one address (the browser may ask for it again when the message is drawn again).
    assert.equal(new Set(asked).size, 1);
    const query = new URLSearchParams(asked[0].split('?')[1]);
    assert.match(Buffer.from(query.get('u'), 'base64url').toString(), /^https:\/\/cdn\.northwind\.example\/\S+$/, 'the address is the one in the message');
    await page.waitForFunction(() => document.querySelector('#view .ec-card .ec-media.ec-media-empty') !== null && document.querySelector('#view .ec-card img') === null && document.querySelector('#view .ec-card .ec-foot') === null);
    assert.deepEqual(guard.external(), [], 'the browser itself never asked the sender for anything');
    await checkLayout();
  });

  scenario('a shipping notice gets a parcel card with the carrier, the tracking number and when it is expected', async (s) => {
    const { page, checkLayout } = s;
    await openMessage(s, PARCEL);
    await page.waitForSelector('#view [data-ec-slot] .ec-card');
    const card = await page.$eval('#view .ec-card', (node) => ({
      label: node.getAttribute('aria-label'),
      title: node.querySelector('.ec-title').textContent,
      carrier: node.querySelector('.ec-sub').textContent,
      expected: node.querySelector('.ec-total').textContent.replace(/\s+/g, ' ').trim(),
      actions: [...node.querySelectorAll('.ec-actions button')].map((button) => button.textContent.trim()),
    }));
    assert.deepEqual({ label: card.label, title: card.title, carrier: card.carrier, actions: card.actions }, { label: 'Parcel: Trailhead 28L backpack', title: 'Trailhead 28L backpack', carrier: 'Shipped with ParcelPoint', actions: ['Track package'] });
    assert.match(card.expected, /^Expected.*\d{4}/);
    assert.deepEqual(await cardFields(page), { Carrier: 'ParcelPoint', 'Tracking number': 'PP-77120934DE', 'Delivering to': 'Kastanienallee 12, Berlin, 10435, DE', Order: 'Northwind Store, 114-2847561' });
    await checkLayout();
  });

  scenario('a message whose markup is broken shows no card and no error, only the message', async (s) => {
    const { page, checkLayout } = s;
    const answered = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/cards' && response.request().method() === 'POST');
    await openMessage(s, BROKEN);
    const response = await answered;
    assert.equal(response.status(), 200);
    assert.deepEqual(await response.json(), { cards: [] });
    await page.waitForFunction(() => {
      const slot = document.querySelector('#view [data-ec-slot]');
      return slot !== null && slot.hidden && slot.childElementCount === 0;
    });
    assert.equal(await page.$('#view .ec-card'), null);
    assert.deepEqual(await page.$$eval('#toastStack .toast', (nodes) => nodes.map((node) => node.textContent)), []);
    assert.equal(await inFrame(page, () => document.body.innerText.trim()), 'Thanks for ordering.');
    await checkLayout();
  });

  scenario('an invitation gets a calendar card; Yes, Maybe and No each reach SOGo and show on the card', async (s) => {
    const { page, mock, checkLayout } = s;
    const uid = await openMessage(s, CARD_INVITATION);
    await page.waitForSelector('#view .ec-card [aria-label="Your response"]');
    const card = await page.$eval('#view .ec-card', (node) => ({
      label: node.getAttribute('aria-label'),
      title: node.querySelector('.ec-title').textContent,
      kind: node.querySelector('.ec-sub').textContent,
      when: node.querySelector('.ec-date').textContent,
      lines: [...node.querySelectorAll('.ec-line')].slice(1).map((line) => line.textContent.trim()),
      join: node.querySelector('[data-card-act="open"]').textContent.trim(),
      guests: [...node.querySelectorAll('.ec-chip')].map((chip) => `${chip.querySelector('.ec-chip-name').textContent.trim().replace(/\s+/g, ' ')}: ${chip.querySelector('.ec-resp').textContent.trim()}`),
    }));
    assert.deepEqual(
      { label: card.label, title: card.title, kind: card.kind, lines: card.lines, join: card.join, guests: card.guests },
      {
        label: 'Calendar: Design review',
        title: 'Design review',
        kind: 'Invitation',
        lines: ['Studio B, Kastanienallee 12, Berlin', 'Organized by Sophie Moore'],
        join: 'Join with Google Meet',
        guests: ['Sophie Moore: Accepted', 'Demo User You: No reply', 'Noah Williams: Maybe', 'Maya Chen: Declined'],
      },
    );
    assert.match(card.when, /\d{1,2}:\d{2}/, 'the card says when the event is');
    assert.deepEqual(await answerButtons(page), ['Yes', 'No', 'Maybe']);
    assert.equal((await mock.state('mail')).invites[String(uid)], undefined, 'nothing was answered yet');
    await checkLayout();

    await answer(s, uid, 'accept', 'accepted');
    await waitForToast(page, 'Calendar updated');
    assert.equal(await ownAnswer(page), 'accepted: Accepted');
    assert.deepEqual(await answerButtons(page), ['Yes (chosen) (off)', 'No', 'Maybe']);

    await answer(s, uid, 'tentative', 'tentative');
    assert.equal(await ownAnswer(page), 'tentative: Maybe');
    assert.deepEqual(await answerButtons(page), ['Yes', 'No', 'Maybe (chosen) (off)']);

    await answer(s, uid, 'decline', 'declined');
    assert.equal(await ownAnswer(page), 'declined: Declined');
    assert.deepEqual(await answerButtons(page), ['Yes', 'No (chosen) (off)', 'Maybe']);
    await checkLayout();

    // The answer is SOGo's, so it is still there when the message is opened again.
    await reopenMessage(s, CARD_INVITATION);
    await page.waitForSelector('#view .ec-card [data-arg="decline"][aria-pressed="true"]');
    assert.equal(await ownAnswer(page), 'declined: Declined');
  });

  scenario('SOGo\'s own invitation part becomes a card as well, and Yes and No change the answer SOGo holds', async (s) => {
    const { page, mock, checkLayout } = s;
    const uid = await openMessage(s, SOGO_INVITATION);
    await page.waitForSelector('#view .ec-card [aria-label="Your response"]');
    assert.deepEqual(await page.$eval('#view .ec-card', (node) => ({ label: node.getAttribute('aria-label'), note: node.querySelector('.ec-sub').textContent })), { label: 'Calendar: Calendar invitation', note: 'Organizer Sophie Moore has invited you to this event.' });
    assert.deepEqual(await cardFields(page), { Organizer: 'Sophie Moore', Time: 'Friday, November 20 2026, 10:00 AM to 11:00 AM', Location: 'Meeting room 3' });
    assert.equal(await ownAnswer(page), 'needs-action: No reply');
    assert.deepEqual(await answerButtons(page), ['Yes', 'No', 'Maybe']);
    await checkLayout();

    await answer(s, uid, 'accept', 'accepted');
    await waitForToast(page, 'Calendar updated');
    assert.equal(await ownAnswer(page), 'accepted: Accepted');
    assert.deepEqual(await answerButtons(page), ['Yes (chosen) (off)', 'No', 'Maybe']);

    await answer(s, uid, 'decline', 'declined');
    assert.equal(await ownAnswer(page), 'declined: Declined');
    assert.deepEqual(await answerButtons(page), ['Yes', 'No (chosen) (off)', 'Maybe']);
    assert.equal((await mock.state('mail')).invites[String(uid)], 'declined');
    await checkLayout();
  });
});

suite('Unsubscribe, trackers and remote content', {}, (scenario) => {
  const ONE_CLICK_REFUSED = /^POST \/api\/unsubscribe\/perform -> 502$/;
  const CLEANED_LINK = 'https://click.list-manage.com/track/click?u=1&id=2&keep=1';
  const TAGGED_LINK = 'https://click.list-manage.com/track/click?u=1&id=2&utm_source=newsletter&utm_medium=email&keep=1';
  const storyLink = (page, expected) =>
    inFrame(
      page,
      (address) => {
        const link = [...document.querySelectorAll('a')].find((node) => node.textContent === 'Read the story');
        return link?.getAttribute('href') === address ? { href: link.getAttribute('href'), target: link.target, rel: link.rel } : null;
      },
      expected,
    );
  const unsubscribed = async (mock) => (await astral(mock)).unsubscribed ?? [];

  scenario('the newsletter says how many trackers were blocked, Details names them with shortened addresses, and the privacy report counts them', async (s) => {
    const { page, guard, mock, open, checkLayout } = s;
    await openMessage(s, NEWSLETTER);
    // The unsubscribe banner arrives last and draws the message again: wait for it before touching anything.
    await page.waitForSelector('#view .unsub-banner');
    await page.waitForSelector('#view .tracker-banner');
    assert.equal(await page.$eval('#view .tracker-banner > span:not(.icon):not(.banner-actions)', (node) => node.textContent), 'Blocked 2 trackers from mailchimp.com and 1 more');
    assert.equal(await page.$('#trackerDetails'), null);
    await checkLayout();

    await page.locator('#view .tracker-banner [data-act="trackers"]').click();
    await page.waitForSelector('#trackerDetails');
    assert.equal(await page.$eval('#view .tracker-banner [data-act="trackers"]', (button) => button.getAttribute('aria-expanded')), 'true');
    const details = await page.$eval('#trackerDetails', (panel) => {
      const lists = [...panel.querySelectorAll('.tracker-list')];
      return {
        headings: [...panel.querySelectorAll('h4')].map((node) => node.textContent),
        images: [...lists[0].children].map((row) => ({ service: [...row.querySelector('.tracker-who').childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join('').trim(), domain: row.querySelector('.tracker-who small').textContent, what: row.querySelector('.tracker-what').firstChild.textContent, address: row.querySelector('code').textContent, state: row.querySelector('.tracker-state').textContent })),
        links: [...lists[1].children].map((row) => [...row.children].map((part) => part.textContent.replace(/\s+/g, ' ').trim())),
        parameters: [...panel.querySelectorAll('.param-chip')].map((node) => node.textContent),
        cleaning: panel.querySelector('[data-act="clean-links"]').checked,
        notes: [...panel.querySelectorAll('.tracker-note')].map((node) => node.textContent),
      };
    });
    assert.deepEqual(details.headings, ['Images that report back', 'Links that go through a tracker', 'Tracking parameters in links']);
    assert.deepEqual(details.images, [
      { service: 'Mailchimp', domain: 'mailchimp.com', what: 'Tracking pixel (1 by 1)', address: 'track.list-manage.com/track/open.php?...', state: 'Not loaded' },
      { service: 'Mailchimp', domain: 'mailchimp.com', what: 'Hidden image', address: 'us1.list-manage.com/track/open.php?...', state: 'Not loaded' },
      { service: '', domain: 'example.net', what: 'Tracking pixel (1 by 1)', address: 'tracker.example.net/pixel.gif', state: 'Not loaded' },
    ]);
    assert.deepEqual(details.links, [['Mailchimp mailchimp.com', '1 link records that you clicked']]);
    assert.deepEqual(details.parameters, ['utm_medium', 'utm_source']);
    assert.equal(details.cleaning, true);
    assert.ok(details.notes.some((note) => note.startsWith('If you load images, each of these tells its sender that you opened this message, when, your IP address')));
    assert.ok(details.notes.includes('Nothing listed here was loaded or contacted. This check ran in your browser and nothing was sent anywhere.'));
    await checkLayout();

    // In the message itself the link lost its utm_* parameters and kept the rest, and its text is untouched.
    assert.deepEqual(await storyLink(page, CLEANED_LINK), { href: CLEANED_LINK, target: '_blank', rel: 'noopener noreferrer' });
    assert.deepEqual(await inFrame(page, () => [...document.querySelectorAll('img')].map((image) => `${image.getAttribute('src')} ${image.dataset.blocked}`)), ['data:, 1', 'data:, 1', 'data:, 1']);
    assert.deepEqual(guard.external(), [], 'no tracker was contacted');

    await page.locator('#trackerDetails [data-act="trackers"]').click();
    await page.waitForSelector('#trackerDetails', { hidden: true });
    assert.equal(await page.$eval('#view .tracker-banner [data-act="trackers"]', (button) => button.getAttribute('aria-expanded')), 'false');

    // The privacy report: three hits for Mailchimp (two images and its link tracking), one for the unknown pixel, one message.
    await open('#/settings/privacy');
    await page.waitForSelector('#view .privacy-report .report-rows');
    const report = await page.$eval('#view .privacy-report', (node) => ({
      totals: [...node.querySelectorAll('.report-totals > div')].map((box) => `${box.querySelector('b').textContent} ${box.querySelector('span').textContent}`),
      lists: [...node.querySelectorAll('.report-rows')].map((list) => [...list.children].map((row) => `${row.querySelector('.report-name').textContent}: ${row.querySelector('.report-count').textContent}`)),
    }));
    assert.deepEqual(report, { totals: ['4 tracker hits blocked', '1 message with trackers', '2 tracking services'], lists: [['mailchimp.com: 3 times', 'example.net: 1 time'], ['notion.example: 1 message']] });
    await checkLayout();
    const stored = await mock.waitFor('preferences', (preferences) => preferences.settings.AstralMail?.trackerStats);
    assert.deepEqual(Object.values(stored.weeks), [{ n: 1, t: { 'mailchimp.com': 3, 'example.net': 1 }, s: { 'notion.example': 1 } }]);
    assert.equal(stored.seen.length, 1);
  });

  scenario('link cleaning can be switched off and on in Details: the address behind the link changes, its text does not', async (s) => {
    const { page, mock } = s;
    await openMessage(s, NEWSLETTER);
    await page.waitForSelector('#view .unsub-banner');
    await page.waitForSelector('#view .tracker-banner');
    await storyLink(page, CLEANED_LINK);
    await page.locator('#view .tracker-banner [data-act="trackers"]').click();
    await page.locator('#trackerDetails [data-act="clean-links"]').click();
    await storyLink(page, TAGGED_LINK);
    await mock.waitFor('preferences', (preferences) => preferences.settings.AstralMail?.trackerPrefs?.cleanLinks === false);
    assert.equal(await page.$eval('#trackerDetails [data-act="clean-links"]', (input) => input.checked), false, 'the details stay open and show the choice');

    await page.locator('#trackerDetails [data-act="clean-links"]').click();
    await storyLink(page, CLEANED_LINK);
    await mock.waitFor('preferences', (preferences) => preferences.settings.AstralMail?.trackerPrefs?.cleanLinks === true);
  });

  scenario('one-click unsubscribe asks first, the server tries it, and when the sender cannot be reached the email and the page are offered; the email opens a filled-in message', async (s) => {
    const { page, guard, mock, checkLayout } = s;
    guard.allow(ONE_CLICK_REFUSED);
    await openMessage(s, NEWSLETTER);
    await page.waitForSelector('#view .unsub-banner [data-act="unsub-start"]');
    assert.equal(await page.$eval('#view .unsub-banner', (node) => node.textContent.trim().replace(/\s+/g, ' ')), 'Stop getting mail from Notion Community? One click. Nothing opens in your browser.Unsubscribe');
    await checkLayout();

    await page.locator('#view .unsub-banner [data-act="unsub-start"]').click();
    const ask = await dialog(page, 'Unsubscribe from Notion Community?');
    assert.deepEqual(ask.buttons, ['Cancel', 'Unsubscribe']);
    assert.match(ask.message, /^Astral Mail sends the unsubscribe request to notion\.example for you\. Your browser never visits the sender/);
    assert.deepEqual(guard.requests().filter((line) => line.includes('/api/unsubscribe/perform')), [], 'nothing is sent before the person confirms');
    await checkLayout();

    // notion.example is not a public name, so the server's outbound rules refuse the request: 502 and one plain message.
    const refused = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/unsubscribe/perform');
    await answerDialog(page, 'Unsubscribe from Notion Community?', 'Unsubscribe');
    assert.equal((await refused).status(), 502);
    assert.equal(await waitForToast(page, 'The sender did not accept the request.'), 'The sender did not accept the request.');
    assert.equal(await page.$eval('#toastStack .toast', (node) => node.classList.contains('error')), true);
    assert.deepEqual(await unsubscribed(mock), [], 'a refused request is not remembered as unsubscribed');

    const fallback = await dialog(page, 'Unsubscribe');
    assert.deepEqual(fallback.buttons, ['Cancel', 'Open the page', 'Write the email']);
    assert.match(fallback.message, /^notion\.example gives two ways to unsubscribe\./);
    await checkLayout();

    await answerDialog(page, 'Unsubscribe', 'Write the email');
    const email = await dialog(page, 'Unsubscribe by email');
    assert.equal(email.message, 'This opens a new message to unsubscribe@notion.example asking to be taken off the list. You send it yourself.');
    await answerDialog(page, 'Unsubscribe by email', 'Open message');

    await page.waitForFunction(() => window.location.hash.startsWith('#/compose') && document.querySelector('#toHost .recipient-chip') !== null);
    assert.deepEqual(await page.$$eval('#toHost .recipient-chip', (chips) => chips.map((chip) => chip.title)), ['unsubscribe@notion.example']);
    assert.equal(await page.$eval('#composeSubject', (input) => input.value), 'unsubscribe');
    await page.waitForFunction(() => document.querySelector('#composeEditor')?.innerText.startsWith('Please remove me'));
    await checkLayout();
    const remembered = await mock.waitFor('preferences', (preferences) => preferences.settings.AstralMail?.unsubscribed?.[0]);
    assert.deepEqual({ email: remembered.email, how: remembered.how }, { email: 'hello@notion.example', how: 'email' });
    assert.deepEqual(guard.external(), [], 'the browser never visited the sender');
  });

  scenario('"Unsubscribe..." in the More menu works on the newsletter too; the page opens in a new tab only after a confirmation, and the message then says what was done', async (s) => {
    const { page, guard, mock, context, checkLayout } = s;
    guard.allow(ONE_CLICK_REFUSED);
    await openMessage(s, NEWSLETTER);
    await page.waitForSelector('#view .unsub-banner');
    await pickFromMore(page, 'Unsubscribe...');
    await answerDialog(page, 'Unsubscribe from Notion Community?', 'Unsubscribe');
    await waitForToast(page, 'The sender did not accept the request.');
    await answerDialog(page, 'Unsubscribe', 'Open the page');
    const leaving = await dialog(page, 'Open the sender\u2019s page?');
    assert.deepEqual(leaving, { message: 'This leaves Astral Mail and opens notion.example in a new tab. The sender will see your visit.', buttons: ['Cancel', 'Open page'] });
    assert.equal(context.targets().filter((target) => target.type() === 'page').length, 1, 'nothing is opened before the confirmation');

    const opened = context.waitForTarget((target) => target.url().startsWith('https://notion.example/'));
    await answerDialog(page, 'Open the sender\u2019s page?', 'Open page');
    const target = await opened;
    assert.equal(target.url(), 'https://notion.example/u/abc?x=1&y=2', 'the address is the one in the List-Unsubscribe header');
    const tab = await target.page();
    await tab?.close();

    await page.waitForFunction(() => document.querySelector('#view .unsub-banner')?.textContent.includes('You opened the unsubscribe page of Notion Community'));
    assert.deepEqual(await page.$$eval('#view .unsub-banner .banner-actions button', (buttons) => buttons.map((button) => button.textContent)), ['Move their mail', 'Create filter']);
    assert.equal(await page.$('#view [data-act="unsub-start"]'), null);
    await checkLayout();
    const remembered = await mock.waitFor('preferences', (preferences) => preferences.settings.AstralMail?.unsubscribed?.find((entry) => entry.how === 'web'));
    assert.equal(remembered.email, 'hello@notion.example');
    assert.equal((await unsubscribed(mock)).length, 1, 'a sender is remembered once, with the latest way');
  });

  scenario('"Unsubscribe..." on an ordinary message says there is no way to, and on a list with only a web page it asks before opening anything', async (s) => {
    const { page, mock, context } = s;
    const before = await unsubscribed(mock);
    await openMessage(s, 'Coffee on Thursday?');
    assert.equal(await page.$('#view .unsub-banner'), null, 'ordinary mail gets no unsubscribe banner');
    await pickFromMore(page, 'Unsubscribe...');
    assert.equal(await waitForToast(page, 'This message does not offer a way to unsubscribe.'), 'This message does not offer a way to unsubscribe.');
    assert.equal(await page.$('#modalRoot .modal-panel'), null);

    await openMessage(s, DIGEST);
    await pickFromMore(page, 'Unsubscribe...');
    const leaving = await dialog(page, 'Open the sender\u2019s page?');
    assert.equal(leaving.message, 'This leaves Astral Mail and opens linear.example in a new tab. The sender will see your visit.');
    await answerDialog(page, 'Open the sender\u2019s page?', 'Cancel');
    await page.waitForSelector('#modalRoot .modal-panel', { hidden: true });
    assert.equal(context.targets().filter((target) => target.type() === 'page').length, 1, 'Cancel opens nothing');
    assert.deepEqual(await unsubscribed(mock), before, 'and nothing is remembered');
  });

  scenario('remote images stay blocked until "Load remote images", which lets the message frame ask for them', async (s) => {
    const { page, guard, checkLayout } = s;
    const chart = 'https://cdn.example.net/digest/chart.png';
    const background = 'https://cdn.example.net/track.gif';
    await openMessage(s, DIGEST);
    await page.waitForSelector('#view .banner [data-act="remote"]');
    assert.deepEqual(await banners(page), ['Images and other remote content are hidden. Loading them tells the sender that you opened this message, when, and your IP address.Load remote images']);
    const blocked = await inFrame(page, () => {
      const image = document.querySelector('img[alt="Weekly chart"]');
      return image ? { src: image.getAttribute('src'), blocked: image.dataset.blocked, footer: [...document.querySelectorAll('div')].find((node) => node.textContent === 'Footer').getAttribute('style'), policy: document.querySelector('meta[http-equiv="Content-Security-Policy"]').content } : null;
    });
    assert.deepEqual({ src: blocked.src, blocked: blocked.blocked, footer: blocked.footer }, { src: 'data:,', blocked: '1', footer: 'background:url("data:,")' });
    assert.match(blocked.policy, /img-src data:;/, 'the frame itself may only show pictures it carries');
    assert.deepEqual(guard.external(), [], 'nothing outside the app was asked for');
    await checkLayout();

    await page.locator('#view .banner [data-act="remote"]').click();
    await until(() => guard.external().includes(chart) && guard.external().includes(background), { message: 'the frame did not ask for the remote picture and the remote background' });
    assert.deepEqual([...new Set(guard.external())].sort(), [chart, background].sort(), 'only what the message refers to');
    assert.deepEqual(
      await inFrame(page, (address) => {
        const image = document.querySelector('img[alt="Weekly chart"]');
        return image?.getAttribute('src') === address ? { blocked: image.dataset.blocked ?? null, footer: [...document.querySelectorAll('div')].find((node) => node.textContent === 'Footer').getAttribute('style') } : null;
      }, chart),
      { blocked: null, footer: `background:url('${background}')` },
    );
    assert.deepEqual(await banners(page), [], 'the offer is gone once the images were loaded');
    await checkLayout();
  });

  scenario('a picture that is part of the message (cid:) shows without asking, and is not listed as an attachment', async (s) => {
    const { page, guard, checkLayout } = s;
    await openMessage(s, BRAND);
    const picture = await inFrame(page, () => {
      const image = document.querySelector('img[alt="Moodboard"]');
      return image?.complete && image.naturalWidth > 0 ? { kind: image.getAttribute('src').slice(0, 22), width: image.naturalWidth, height: image.naturalHeight } : null;
    });
    assert.deepEqual(picture, { kind: 'data:image/png;base64,', width: 420, height: 240 });
    assert.equal(await page.$('#view [data-act="remote"]'), null, 'there is nothing to ask about');
    assert.deepEqual(await page.$$eval('#view .att-grid .attachment-text b', (nodes) => nodes.map((node) => node.textContent)), ['Brand-guidelines.pdf', 'Palette.pdf']);
    assert.deepEqual(guard.external(), []);
    await checkLayout();
  });

  scenario('a read receipt is only sent when the person says so: "Not now" sends nothing and the question comes back, "Send receipt" sends it once', async (s) => {
    const { page, mock, checkLayout } = s;
    const uid = await openMessage(s, RECEIPT);
    await page.waitForSelector('#view .banner [data-act="mdn"]');
    assert.deepEqual(await banners(page), ['The sender asked to be told when you read this message.Send receiptNot now']);
    await checkLayout();

    await page.locator('#view .banner [data-act="mdn-skip"]').click();
    await page.waitForSelector('#view .banner [data-act="mdn"]', { hidden: true });
    assert.deepEqual((await mock.state('mail')).readReceipts, []);

    await reopenMessage(s, RECEIPT);
    await page.waitForSelector('#view .banner [data-act="mdn"]');
    assert.deepEqual((await mock.state('mail')).readReceipts, [], 'opening the message again sends nothing either');
    await page.locator('#view .banner [data-act="mdn"]').click();
    assert.equal(await waitForToast(page, 'Read receipt sent'), 'Read receipt sent');
    await mock.waitFor('mail', (mail) => mail.readReceipts.includes(uid));
    assert.equal(await page.$('#view .banner [data-act="mdn"]'), null);

    await reopenMessage(s, RECEIPT);
    assert.deepEqual(await banners(page), [], 'the sender is not told twice');
    assert.deepEqual((await mock.state('mail')).readReceipts, [uid]);
  });
});
