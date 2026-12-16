/**
 * How the mail screen is laid out and how the app looks: the Modern and Classic layouts, the three densities, the reading
 * pane beside the list, under it or off, the divider between list and pane, the app text size, the light theme and a
 * phone sized window. Layout choices are saved in the user's SOGo settings (settings.AstralMail.layout) and shared by
 * the scenarios of a suite, so every scenario that changes one puts the defaults back before it ends.
 */
import assert from 'node:assert/strict';
import { appReady, waitForToast } from './lib/app.js';
import { DESKTOP, PHONE, suite } from './lib/harness.js';
import { until } from './lib/wait.js';

/** What a mailbox that never chose anything looks like (core/layout-prefs.js DEFAULT_LAYOUT). */
const DEFAULTS = { layoutStyle: 'modern', density: 'comfortable', pane: 'right', listFraction: 0.54, listHeightFraction: 0.5, textSize: 'default' };
/** Seed messages (dev/mock/mail-data.ts) the scenarios open: one in plain text, one in HTML. */
const LAUNCH = { subject: 'Quick update on the product launch', body: 'Everything is moving smoothly' };
const COFFEE = { subject: 'Coffee on Thursday?' };
const NOTION = { subject: 'Little things that make a big difference' };
const BRAND = { subject: 'The new brand direction looks amazing' };
/** Modern row heights per density, in pixels. */
const MODERN_ROW = { comfortable: 48, cozy: 40, compact: 32 };
const TEXT_SCALE = { small: 0.9, default: 1, large: 1.15, xlarge: 1.3 };
const SIDEBAR_WIDTH = 256;
/** The other screens a text size is checked on, each with what tells that it is drawn. */
const TOUR = [
  ['#/compose', '#composeEditor'],
  ['#/calendar', '.calendar-card [data-body] *'],
  ['#/contacts', '.contact-main [data-region="list"] *'],
  ['#/overview', '.ov-card'],
];
/** Text this faint against its background cannot be read: far below any real text style of the app. */
const UNREADABLE_CONTRAST = 2;

const row = (subject) => `#mailList .mail-row[aria-label*="${subject}"]`;
const near = (actual, expected, tolerance, message) => assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} is not within ${tolerance} of ${expected}`);

/** The stored layout: SOGo's settings.AstralMail.layout as the mock holds it. */
const storedLayout = async (mock) => (await mock.state('preferences')).settings.AstralMail?.layout ?? {};
/** Waits until the mock holds these layout values (a change is saved shortly after it is made). */
const saved = (mock, expected) =>
  mock.waitFor('preferences', (state) => {
    const layout = state.settings.AstralMail?.layout ?? {};
    return Object.entries(expected).every(([key, value]) => layout[key] === value);
  });

/** Whether a stored layout has the default for `key`: nothing stored, the default itself, or for a list size the same pixel. */
const isDefault = (layout, key) => {
  const value = layout[key] ?? DEFAULTS[key];
  return typeof value === 'number' ? Math.abs(value - DEFAULTS[key]) < 0.001 : value === DEFAULTS[key];
};

/** The attributes the stylesheet keys on: the workspace's own and the style of the mail view around it. */
const workspace = (page) => page.$eval('.mail-workspace', (node) => ({ ...node.dataset, viewStyle: node.closest('.mail-view').dataset.style }));

/** Where an element is on screen, and whether it is drawn at all. */
const box = (page, selector) =>
  page.$eval(selector, (node) => {
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height, shown: style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0 };
  });

/** The distinct heights of the message rows on screen. */
const rowHeights = (page) => page.$$eval('#mailList .mail-row[data-uid]', (rows) => [...new Set(rows.map((node) => node.getBoundingClientRect().height))]);

const rowsDrawn = (page) => page.waitForSelector('#mailList .mail-row[data-uid]');

/**
 * Clicks once the element is there, in view and has stopped moving. Lists, the sidebar and menus are drawn again when
 * counts and headers arrive, so a click aimed at the first drawing can miss.
 */
const click = (page, selector, options) => page.locator(selector).click(options);

/** The same for a finger: a tap that found its element gone tries again on the new one. */
const tap = (page, selector) =>
  until(
    async () => {
      const handle = await page.locator(selector).waitHandle();
      await handle.tap();
      return true;
    },
    { message: `${selector} could not be tapped` },
  );

async function openInbox(page, open) {
  await open('#/mail/INBOX');
  await rowsDrawn(page);
}

/** Settings, Display with its choices drawn. */
async function openDisplay(page, open) {
  await open('#/settings/display');
  await page.waitForSelector('#settingsPanel input[name="display-style"]');
}

async function reload(page) {
  await page.reload({ waitUntil: 'load' });
  await appReady(page);
}

/**
 * Every scenario here starts from the default layout and puts it back before it ends. One that failed halfway leaves
 * its choices in the mailbox: the next one restores the defaults first, so it is judged on its own.
 */
async function pristine({ page, mock, open }) {
  await rowsDrawn(page);
  const layout = await storedLayout(mock);
  if (Object.keys(DEFAULTS).every((key) => isDefault(layout, key))) return;
  await restoreDefaults({ page, open, mock });
  await openInbox(page, open);
}

/** Clicks a message in the list and waits for it in the reading pane. */
async function readInPane(page, { subject }) {
  await click(page, `${row(subject)} .mail-subject`);
  await page.waitForFunction((text) => document.querySelector('#mailPreview')?.textContent.includes(text) && document.querySelector('#mailPreview iframe.mail-frame')?.srcdoc, {}, subject);
  assert.equal(await page.$eval(row(subject), (node) => node.classList.contains('selected')), true, 'the open message is marked in the list');
}

/** Opens the View menu of the list (it stays open while choices are made). */
async function openViewMenu(page) {
  if ((await page.$('#viewPopover')) === null) await click(page, '#listToolbar [data-tool="view"]');
  await page.waitForSelector('#viewPopover');
}

/** Picks a choice in the View menu: `group` is "style", "density" or "pane". */
async function chooseInView(page, group, value) {
  await openViewMenu(page);
  await click(page, `#viewPopover input[name="view-${group}"][value="${value}"]`);
}

async function closeViewMenu(page) {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#viewPopover') === null);
}

/** Picks a card in Settings, Display: `group` is "style", "density" or "pane". */
async function chooseInSettings(page, group, value) {
  const input = `input[name="display-${group}"][value="${value}"]`;
  await click(page, `#settingsPanel label:has(${input})`);
  assert.equal(await page.$eval(input, (node) => node.checked), true, `${value} is selected`);
}

const settingsChoice = (page, group) => page.$eval(`input[name="display-${group}"]:checked`, (node) => node.value);

/** Settings, Display, Restore all defaults: how a scenario leaves the mailbox as it found it. */
async function restoreDefaults({ page, open, mock }) {
  await openDisplay(page, open);
  await click(page, '[data-display-reset]');
  await waitForToast(page, 'Display options restored.');
  await mock.waitFor('preferences', (state) => {
    const layout = state.settings.AstralMail?.layout ?? {};
    return Object.keys(DEFAULTS).every((key) => isDefault(layout, key));
  });
  for (const [group, key] of [['style', 'layoutStyle'], ['density', 'density'], ['pane', 'pane']]) assert.equal(await settingsChoice(page, group), DEFAULTS[key]);
}

const divider = (page) =>
  page.$eval('.pane-divider', (node) => ({
    now: Number(node.getAttribute('aria-valuenow')),
    min: Number(node.getAttribute('aria-valuemin')),
    max: Number(node.getAttribute('aria-valuemax')),
    orientation: node.getAttribute('aria-orientation'),
    text: node.getAttribute('aria-valuetext'),
  }));

/** Drags the divider with the mouse by (dx, dy) pixels and reports whether the page showed it as a drag while the button was down. */
async function dragDivider(page, dx, dy) {
  const grip = await box(page, '.pane-divider');
  const from = { x: grip.left + grip.width / 2, y: grip.top + grip.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
  const dragging = await page.evaluate(() => document.body.classList.contains('is-resizing-panes'));
  await page.mouse.up();
  return dragging;
}

/** How large the app is drawn: the zoom on the page and the real size of things it scales. */
const scaleOf = (page) =>
  page.evaluate(() => {
    const root = document.documentElement;
    const brand = document.createRange();
    brand.selectNodeContents(document.querySelector('#sidebar .brand-type'));
    return { zoom: Number(getComputedStyle(root).zoom), variable: root.style.getPropertyValue('--ui-zoom'), sidebar: document.querySelector('#sidebar').getBoundingClientRect().width, brandText: brand.getBoundingClientRect().width };
  });

/** The colors a surface is drawn with, as relative luminance (0 black, 1 white). A see-through surface shows the first solid one behind it. */
const tones = (page, selector) =>
  page.$eval(selector, (node) => {
    const luminance = (color) => {
      const [r, g, b] = color.match(/[\d.]+/g).map(Number);
      const channel = (value) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const solid = (color) => !/^rgba\(.*, 0\)$/.test(color) && color !== 'transparent';
    let behind = node;
    while (behind.parentElement && !solid(getComputedStyle(behind).backgroundColor)) behind = behind.parentElement;
    const background = getComputedStyle(behind).backgroundColor;
    const { color } = getComputedStyle(node);
    return { background: luminance(background), text: luminance(color), raw: `${color} on ${background}` };
  });

/**
 * Every piece of text on screen whose color is nearly the color behind it (the way a theme fails: light text left on a
 * light surface). Text over a picture or gradient is skipped, because its backdrop cannot be read from the styles.
 */
const unreadableText = (page, limit) =>
  page.evaluate((minimum) => {
    const parse = (value) => {
      const parts = value.match(/[\d.]+/g)?.map(Number);
      return parts && value.startsWith('rgb') ? { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 } : null;
    };
    const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
    const channel = (value) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
    const luminance = ({ r, g, b }) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    const backdrop = (element) => {
      const layers = [];
      for (let node = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.backgroundImage !== 'none') return null;
        const color = parse(style.backgroundColor);
        if (color && color.a > 0) layers.push(color);
        if (color?.a === 1) break;
      }
      return layers.reverse().reduce((under, layer) => over(layer, under), { r: 255, g: 255, b: 255, a: 1 });
    };
    const faint = [];
    for (const element of document.body.querySelectorAll('*')) {
      const text = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent.trim()).join(' ').trim();
      if (text.length < 2 || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (rect.width < 2 || rect.height < 2 || style.clipPath !== 'none' || style.clip !== 'auto') continue;
      const behind = backdrop(element);
      const color = parse(style.color);
      if (behind === null || color === null) continue;
      const [lighter, darker] = [luminance(over(color, behind)), luminance(behind)].sort((a, b) => b - a);
      const contrast = (lighter + 0.05) / (darker + 0.05);
      if (contrast < minimum) faint.push(`"${text.slice(0, 40)}" in ${element.tagName.toLowerCase()}.${element.className}: ${style.color} at contrast ${contrast.toFixed(2)}`);
    }
    return faint;
  }, limit);

/**
 * The document inside the message frame: its text and the colors it is drawn with. The frame is loaded again when the
 * message is drawn again (its flags arrive, the theme changes), so a reading that lost its frame starts over.
 */
const messageFrame = (page, scope) =>
  until(
    async () => {
      const frame = await (await page.$(`${scope} iframe.mail-frame`))?.contentFrame();
      if (!frame) return null;
      return frame.evaluate(() => {
        if (document.body === null || document.body.innerText.trim() === '') return null;
        const luminance = (color) => {
          const [r, g, b, a = 1] = color.match(/[\d.]+/g).map(Number);
          const channel = (value) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
          return a === 0 ? null : 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
        };
        const style = getComputedStyle(document.body);
        return { text: document.body.innerText, scheme: getComputedStyle(document.documentElement).colorScheme, textTone: luminance(style.color), background: luminance(style.backgroundColor) };
      });
    },
    { message: `the message in ${scope} could not be read` },
  );

suite('Mail layout', {}, (scenario) => {
  scenario('Classic chosen in Settings redraws the mail screen as cards, a message opens in both layouts, and the choice follows the person to a reload and another browser', async ({ page, mock, open, checkLayout, newPage }) => {
    await pristine({ page, mock, open });
    // Modern, the default: no heading, one toolbar, one line of 48 pixels per message, list and pane edge to edge.
    assert.deepEqual(await workspace(page), { style: 'modern', viewStyle: 'modern', density: 'comfortable', pane: 'right', avatars: 'off', checks: 'hover' });
    assert.equal((await box(page, '.mail-view .page-heading')).shown && (await box(page, '.mail-view .page-heading h1')).shown, false, 'Modern has no heading above the list');
    assert.notEqual(await page.$('#listToolbar .md-toolbar[role="toolbar"]'), null);
    assert.deepEqual(await rowHeights(page), [MODERN_ROW.comfortable]);
    let list = await box(page, '.mail-list-card');
    let pane = await box(page, '#mailPreview');
    near(pane.left - list.right, 1, 0.5, 'Modern separates list and pane with a one pixel divider');
    near(pane.right, DESKTOP.width, 0.5, 'the Modern pane reaches the edge of the window');
    await readInPane(page, LAUNCH);
    assert.notEqual(await page.$('#mailPreview .md-msg .md-reply [data-act="reply"]'), null, 'the Modern reading pane has its reply row');
    assert.match((await messageFrame(page, '#mailPreview')).text, new RegExp(LAUNCH.body));
    await checkLayout();

    await openDisplay(page, open);
    assert.equal(await settingsChoice(page, 'style'), 'modern');
    await chooseInSettings(page, 'style', 'classic');
    await saved(mock, { layoutStyle: 'classic' });

    await openInbox(page, open);
    assert.deepEqual(await workspace(page), { style: 'classic', viewStyle: 'classic', density: 'comfortable', pane: 'right', avatars: 'off', checks: 'hover' });
    assert.equal(await page.$eval('.mail-view .page-heading h1', (node) => node.textContent), 'Inbox');
    assert.equal(await page.$('#listToolbar .md-toolbar'), null, 'Classic has its own toolbar');
    assert.match(await page.$eval('#listToolbar .mail-list-title', (node) => node.textContent), /^Inbox/);
    assert.equal((await box(page, '#filterRow [data-chip="unread"]')).shown, true, 'Classic shows the filter chips');
    assert.ok((await rowHeights(page)).every((height) => height > 70), 'Classic rows are two-line cards');
    list = await box(page, '.mail-list-card');
    pane = await box(page, '#mailPreview');
    assert.ok(pane.left - list.right >= 8, 'Classic keeps a gap between the list card and the message card');
    assert.ok(list.left > SIDEBAR_WIDTH + 8 && pane.right < DESKTOP.width - 8, 'Classic cards sit inside the page margins');
    await readInPane(page, NOTION);
    assert.equal(await page.$eval('#mailPreview .preview-title', (node) => node.textContent), NOTION.subject);
    assert.notEqual(await page.$('#mailPreview .preview-topbar [data-act="reply"]'), null, 'the Classic reading pane has its own toolbar');
    assert.ok((await messageFrame(page, '#mailPreview')).text.length > 0);
    await checkLayout();

    await reload(page);
    await rowsDrawn(page);
    assert.equal((await workspace(page)).style, 'classic', 'Classic survives a reload');
    assert.equal(await page.$eval('.mail-view .page-heading h1', (node) => node.textContent), 'Inbox');

    // A browser that never saw this mailbox has no local copy: what it draws comes from the saved settings.
    const other = await newPage({ context: 'new' });
    await rowsDrawn(other.page);
    assert.equal((await workspace(other.page)).style, 'classic');
    await other.page.close();

    await openDisplay(page, open);
    assert.equal(await settingsChoice(page, 'style'), 'classic');
    await chooseInSettings(page, 'style', 'modern');
    await saved(mock, { layoutStyle: 'modern' });
    await openInbox(page, open);
    assert.equal((await workspace(page)).viewStyle, 'modern');
    assert.deepEqual(await rowHeights(page), [MODERN_ROW.comfortable]);
  });

  scenario('the View menu of the list switches between Modern and Classic at once and keeps the open message', async ({ page, mock, open, checkLayout }) => {
    await pristine({ page, mock, open });
    assert.equal((await workspace(page)).style, 'modern');
    await readInPane(page, COFFEE);

    await openViewMenu(page);
    assert.equal(await page.$eval('#viewPopover input[name="view-style"]:checked', (node) => node.value), 'modern');
    assert.equal(await page.$eval('#listToolbar [data-tool="view"]', (node) => node.getAttribute('aria-expanded')), 'true');
    await chooseInView(page, 'style', 'classic');
    await page.waitForSelector('.mail-view[data-style="classic"] #mailPreview .preview-title');
    assert.equal((await workspace(page)).style, 'classic');
    assert.equal(await page.$eval('#mailPreview .preview-title', (node) => node.textContent), COFFEE.subject, 'the open message is drawn again in the Classic pane');
    assert.equal(await page.$eval('.mail-view .page-heading h1', (node) => node.textContent), 'Inbox');
    await saved(mock, { layoutStyle: 'classic' });
    await checkLayout();
    // The other message opens from the Classic list too.
    await closeViewMenu(page);
    await readInPane(page, LAUNCH);
    assert.equal(await page.$eval('#mailPreview .preview-title', (node) => node.textContent), LAUNCH.subject);

    await openDisplay(page, open);
    assert.equal(await settingsChoice(page, 'style'), 'classic', 'Settings shows what the View menu chose');
    await openInbox(page, open);

    await chooseInView(page, 'style', 'modern');
    await page.waitForSelector('.mail-view[data-style="modern"] #listToolbar .md-toolbar');
    assert.equal((await workspace(page)).viewStyle, 'modern');
    assert.equal((await box(page, '.mail-view .page-heading')).shown && (await box(page, '.mail-view .page-heading h1')).shown, false, 'the heading is gone again');
    await saved(mock, { layoutStyle: 'modern' });
    await closeViewMenu(page);
    assert.equal(await page.$eval('#listToolbar [data-tool="view"]', (node) => node.getAttribute('aria-expanded')), 'false');
    await checkLayout();
  });

  scenario('Comfortable, Cozy and Compact change the height of every row, in both layouts, and the density survives a reload', async ({ page, mock, open, checkLayout }) => {
    await pristine({ page, mock, open });
    assert.equal((await workspace(page)).density, 'comfortable');
    assert.deepEqual(await rowHeights(page), [MODERN_ROW.comfortable]);

    // From the View menu of the list.
    for (const density of ['cozy', 'compact']) {
      await chooseInView(page, 'density', density);
      assert.equal((await workspace(page)).density, density);
      assert.deepEqual(await rowHeights(page), [MODERN_ROW[density]], `every Modern row is ${MODERN_ROW[density]} pixels high when ${density}`);
      await saved(mock, { density });
      await checkLayout();
    }
    await closeViewMenu(page);

    await reload(page);
    await rowsDrawn(page);
    assert.equal((await workspace(page)).density, 'compact', 'Compact survives a reload');
    assert.deepEqual(await rowHeights(page), [MODERN_ROW.compact]);
    // A compact row still opens its message.
    await readInPane(page, LAUNCH);

    // From Settings, Display.
    await openDisplay(page, open);
    assert.equal(await settingsChoice(page, 'density'), 'compact');
    await chooseInSettings(page, 'density', 'cozy');
    await saved(mock, { density: 'cozy' });
    await openInbox(page, open);
    assert.equal((await workspace(page)).density, 'cozy');
    assert.deepEqual(await rowHeights(page), [MODERN_ROW.cozy]);

    // Classic rows are cards of two or three lines: each density is tighter than the one before.
    await chooseInView(page, 'style', 'classic');
    await page.waitForSelector('.mail-view[data-style="classic"]');
    const tallest = {};
    for (const density of ['comfortable', 'cozy', 'compact']) {
      await chooseInView(page, 'density', density);
      assert.equal((await workspace(page)).density, density);
      tallest[density] = Math.max(...(await rowHeights(page)));
      await checkLayout();
    }
    assert.ok(tallest.comfortable > tallest.cozy && tallest.cozy > tallest.compact, `Classic rows get shorter: ${JSON.stringify(tallest)}`);
    await closeViewMenu(page);

    await restoreDefaults({ page, open, mock });
    await openInbox(page, open);
    assert.deepEqual(await workspace(page), { style: 'modern', viewStyle: 'modern', density: 'comfortable', pane: 'right', avatars: 'off', checks: 'hover' });
    assert.deepEqual(await rowHeights(page), [MODERN_ROW.comfortable]);
  });

  scenario('the reading pane sits right of the list, below it, or is off so that a message opens on its own page', async ({ page, mock, open, checkLayout }) => {
    await pristine({ page, mock, open });
    const frame = await box(page, '.mail-workspace');

    // Right of the list (the default).
    await readInPane(page, LAUNCH);
    let list = await box(page, '.mail-list-card');
    let pane = await box(page, '#mailPreview');
    assert.ok(pane.shown && pane.left >= list.right, 'the pane is beside the list');
    near(pane.top, list.top, 0.5, 'list and pane start at the same height');
    near(list.height, frame.height, 0.5, 'the list is as tall as the workspace');
    assert.equal((await divider(page)).orientation, 'vertical');

    // Below the list, from the View menu: the open message moves with the pane.
    await chooseInView(page, 'pane', 'below');
    await closeViewMenu(page);
    assert.equal((await workspace(page)).pane, 'below');
    list = await box(page, '.mail-list-card');
    pane = await box(page, '#mailPreview');
    assert.ok(pane.shown && pane.top >= list.bottom, 'the pane is under the list');
    near(pane.left, list.left, 0.5, 'list and pane start at the same left edge');
    near(list.width, frame.width, 0.5, 'the list is as wide as the workspace');
    near(pane.width, frame.width, 0.5, 'the pane is as wide as the workspace');
    assert.equal((await divider(page)).orientation, 'horizontal');
    assert.match(await page.$eval('#mailPreview', (node) => node.textContent), new RegExp(LAUNCH.subject));
    await readInPane(page, COFFEE);
    await saved(mock, { pane: 'below' });
    await checkLayout();

    await reload(page);
    await rowsDrawn(page);
    assert.equal((await workspace(page)).pane, 'below', 'the pane below survives a reload');
    assert.ok((await box(page, '#mailPreview')).top >= (await box(page, '.mail-list-card')).bottom);

    // Off, from Settings: the list takes the whole workspace and a message opens on its own page.
    await openDisplay(page, open);
    assert.equal(await settingsChoice(page, 'pane'), 'below');
    await chooseInSettings(page, 'pane', 'off');
    await saved(mock, { pane: 'off' });
    await openInbox(page, open);
    assert.equal((await workspace(page)).pane, 'off');
    assert.equal((await box(page, '#mailPreview')).shown, false, 'no reading pane');
    assert.equal((await box(page, '.pane-divider')).shown, false, 'no divider');
    list = await box(page, '.mail-list-card');
    near(list.width, frame.width, 0.5, 'the list fills the workspace');
    near(list.height, frame.height, 0.5, 'the list fills the workspace');
    await checkLayout();

    await click(page, `${row(NOTION.subject)} .mail-subject`);
    await page.waitForSelector('#view .message-layout .md-msg iframe.mail-frame');
    assert.match(new URL(page.url()).hash, /^#\/mail\/INBOX\/\d+$/);
    assert.match(await page.$eval('#view .md-msg .md-title', (node) => node.textContent), new RegExp(NOTION.subject));
    assert.equal(await page.$('.mail-workspace'), null, 'the message has the page to itself');
    assert.ok((await messageFrame(page, '#view')).text.length > 0);
    await checkLayout();
    await click(page, '#view a.back-link');
    await rowsDrawn(page);
    assert.equal(new URL(page.url()).hash, '#/mail/INBOX');

    await reload(page);
    await rowsDrawn(page);
    assert.equal((await workspace(page)).pane, 'off', 'no reading pane survives a reload');
    assert.equal((await box(page, '#mailPreview')).shown, false);

    await restoreDefaults({ page, open, mock });
    await openInbox(page, open);
    assert.equal((await workspace(page)).pane, 'right');
    assert.ok((await box(page, '#mailPreview')).left >= (await box(page, '.mail-list-card')).right);
  });

  scenario('dragging the divider resizes the list, the width is saved and survives a reload, and the arrow keys, Home, End and a double click move it too', async ({ page, mock, open, checkLayout }) => {
    await pristine({ page, mock, open });
    const frame = await box(page, '.mail-workspace');
    const start = await box(page, '.mail-list-card');
    near(start.width, frame.width * DEFAULTS.listFraction, 1, 'the list starts at its default share of the workspace');
    assert.equal((await divider(page)).now, Math.round(start.width));

    const dragging = await dragDivider(page, -120, 0);
    assert.equal(dragging, true, 'the page shows the drag while the button is down');
    assert.equal(await page.evaluate(() => document.body.classList.contains('is-resizing-panes')), false);
    const dragged = await box(page, '.mail-list-card');
    near(dragged.width, start.width - 120, 1, 'the list follows the mouse');
    near((await box(page, '#mailPreview')).width, frame.width - dragged.width - 1, 1, 'the pane takes the room the list gave up');
    const grip = await divider(page);
    assert.equal(grip.now, Math.round(dragged.width));
    assert.equal(grip.text, `Message list is ${grip.now} pixels wide`);
    const fraction = Math.round((grip.now / frame.width) * 10_000) / 10_000;
    await saved(mock, { listFraction: fraction });
    await checkLayout();

    await reload(page);
    await rowsDrawn(page);
    near((await box(page, '.mail-list-card')).width, dragged.width, 1, 'the width survives a reload');

    // The divider is a focusable separator: arrows move it 16 pixels, Home and End go to the limits.
    await page.focus('.pane-divider');
    const before = (await divider(page)).now;
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    assert.equal((await divider(page)).now, before + 32);
    await page.keyboard.press('ArrowLeft');
    assert.equal((await divider(page)).now, before + 16);
    near((await box(page, '.mail-list-card')).width, before + 16, 1, 'the list follows the keys');
    await saved(mock, { listFraction: Math.round(((before + 16) / frame.width) * 10_000) / 10_000 });
    await page.keyboard.press('Home');
    assert.equal((await divider(page)).now, grip.min);
    near((await box(page, '.mail-list-card')).width, grip.min, 1, 'Home makes the list as narrow as it may be');
    await page.keyboard.press('End');
    assert.equal((await divider(page)).now, grip.max);
    near((await box(page, '#mailPreview')).width, frame.width - grip.max - 1, 1, 'End leaves the pane its smallest width');
    await checkLayout();

    // A double click puts the divider back where it started.
    await click(page, '.pane-divider', { count: 2 });
    near((await box(page, '.mail-list-card')).width, start.width, 1, 'a double click restores the default width');
    // What is stored is the share of the workspace that the default width, a whole number of pixels, comes to.
    await saved(mock, { listFraction: Math.round((Math.round(start.width) / frame.width) * 10_000) / 10_000 });
  });

  scenario('with the pane below the list the divider moves the list height, by mouse and by the up and down keys', async ({ page, mock, open, checkLayout }) => {
    await pristine({ page, mock, open });
    await chooseInView(page, 'pane', 'below');
    await closeViewMenu(page);
    const frame = await box(page, '.mail-workspace');
    const start = await box(page, '.mail-list-card');
    near(start.height, frame.height * DEFAULTS.listHeightFraction, 1, 'the list starts at half the workspace');

    assert.equal(await dragDivider(page, 0, 90), true);
    const dragged = await box(page, '.mail-list-card');
    near(dragged.height, start.height + 90, 1, 'the list follows the mouse down');
    near(dragged.width, frame.width, 0.5, 'its width stays the whole workspace');
    const grip = await divider(page);
    assert.equal(grip.text, `Message list is ${grip.now} pixels tall`);
    await saved(mock, { pane: 'below', listHeightFraction: Math.round((grip.now / frame.height) * 10_000) / 10_000 });
    await checkLayout();

    await reload(page);
    await rowsDrawn(page);
    near((await box(page, '.mail-list-card')).height, dragged.height, 1, 'the height survives a reload');

    await page.focus('.pane-divider');
    await page.keyboard.press('ArrowUp');
    assert.equal((await divider(page)).now, grip.now - 16);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    assert.equal((await divider(page)).now, grip.now + 16);
    near((await box(page, '.mail-list-card')).height, grip.now + 16, 1, 'the list follows the keys');
    // The left and right arrows belong to the other direction and do nothing here.
    await page.keyboard.press('ArrowLeft');
    assert.equal((await divider(page)).now, grip.now + 16);

    await restoreDefaults({ page, open, mock });
    await openInbox(page, open);
    assert.equal((await workspace(page)).pane, 'right');
    near((await box(page, '.mail-list-card')).width, frame.width * DEFAULTS.listFraction, 1, 'the default width is back');
  });
});

// The app answers at most 600 mailbox requests a minute per client, and every load of the page costs some: the scenarios
// are spread over three stacks so that none comes near that, however fast the machine is.
suite('Text size', {}, (scenario) => {
  scenario('Small, Large and Extra large zoom the whole app without sideways scrolling, survive a reload, and Default puts it back', async ({ page, mock, open, checkLayout, newPage }) => {
    await pristine({ page, mock, open });
    const normal = await scaleOf(page);
    assert.equal(normal.zoom, 1);
    near(normal.sidebar, SIDEBAR_WIDTH, 0.5, 'the sidebar at the default size');

    const choose = async (size) => {
      await openDisplay(page, open);
      await click(page, `#settingsPanel label:has(input[name="text-textSize"][value="${size}"])`);
      assert.equal(await page.$eval('input[name="text-textSize"]:checked', (node) => node.value), size);
    };
    /** The app is really drawn `scale` times as large: the zoom, the sidebar, the letters and the rows, with the mail screen still ending at the window's edges. */
    const drawnAt = async (scale, where) => {
      const now = await scaleOf(page);
      assert.equal(now.zoom, scale, `page zoom ${where}`);
      assert.equal(now.variable, scale === 1 ? '' : String(scale), `--ui-zoom ${where}`);
      near(now.sidebar, SIDEBAR_WIDTH * scale, 1, `sidebar width ${where}`);
      near(now.brandText / normal.brandText, scale, 0.03, `width of the letters ${where}`);
    };
    const mailFits = async (scale, where) => {
      near((await rowHeights(page))[0], MODERN_ROW.comfortable * scale, 0.5, `row height ${where}`);
      const frame = await box(page, '.mail-workspace');
      near(frame.right, DESKTOP.width, 1, `the mail screen ends at the right edge ${where}`);
      near(frame.bottom, DESKTOP.height, 1, `the mail screen ends at the bottom edge ${where}`);
      const tools = await box(page, '#listToolbar [data-tool="view"]');
      assert.ok(tools.shown && tools.right <= DESKTOP.width, `the list toolbar fits ${where}`);
    };

    for (const size of ['small', 'large', 'xlarge']) {
      const scale = TEXT_SCALE[size];
      await choose(size);
      await drawnAt(scale, `at ${size} in Settings`);
      await saved(mock, { textSize: size });
      await checkLayout();

      // The other screens, at the smallest and at the largest size.
      for (const [route, content] of size === 'large' ? [] : TOUR) {
        await open(route);
        await page.waitForSelector(content);
        await checkLayout();
      }
      await openInbox(page, open);
      await mailFits(scale, `at ${size}`);
      await checkLayout();

      await reload(page);
      await rowsDrawn(page);
      await drawnAt(scale, `at ${size} after a reload`);
      await mailFits(scale, `at ${size} after a reload`);
      await checkLayout();
    }

    // Extra large in a browser that has no local copy: the size comes from the saved settings.
    const other = await newPage({ context: 'new' });
    await rowsDrawn(other.page);
    await other.page.waitForFunction((zoom) => getComputedStyle(document.documentElement).zoom === zoom, {}, String(TEXT_SCALE.xlarge));
    assert.equal(await other.guard.overflow(), null);
    await other.page.close();

    await choose('default');
    await drawnAt(1, 'back at Default');
    await saved(mock, { textSize: 'default' });
    await openInbox(page, open);
    await mailFits(1, 'back at Default');
    assert.equal((await box(page, '#mailPreview')).shown, true, 'the reading pane is beside the list again');
    await reload(page);
    await rowsDrawn(page);
    await drawnAt(1, 'at Default after a reload');
    await checkLayout();
  });
});

suite('Light theme and a phone sized window', {}, (scenario) => {
  scenario('the light theme from the top bar reaches every screen, keeps text readable, shows mail dark on light and survives a reload', async ({ page, mock, open, checkLayout }) => {
    await pristine({ page, mock, open });
    const theme = () => page.$eval('html', (root) => root.dataset.theme);
    /** Colors glide for a moment after a theme change or a pointer move: a screen is judged once they stopped. */
    const settled = () => page.waitForFunction(() => !document.getAnimations().some((animation) => animation instanceof CSSTransition));
    /** The screen is drawn light: light page, dark text, nothing unreadable, no sideways scrolling. */
    const drawnLight = async (where, surfaces) => {
      assert.equal(await theme(), 'light', where);
      await settled();
      for (const selector of ['body', '#sidebar', '.topbar', ...surfaces]) {
        const surface = await box(page, selector);
        assert.ok(surface.shown, `${selector} is drawn ${where}`);
        const tone = await tones(page, selector);
        assert.ok(tone.background > 0.8 && tone.text < 0.2, `${selector} is dark on light ${where}: ${tone.raw}`);
      }
      assert.deepEqual(await unreadableText(page, UNREADABLE_CONTRAST), [], `no unreadable text ${where}`);
      await checkLayout();
    };
    const filled = async (selector, minimum = 1) => {
      const texts = await page.$$eval(selector, (nodes) => nodes.filter((node) => node.getClientRects().length > 0).map((node) => node.textContent.trim()));
      assert.ok(texts.length >= minimum && texts.every((text) => text !== ''), `${selector}: ${texts.length} drawn, none empty`);
    };

    assert.equal(await theme(), 'dark');
    assert.ok((await tones(page, 'body')).background < 0.05, 'the app starts dark');
    await click(page, '.topbar [data-theme-toggle]');
    assert.equal(await theme(), 'light');
    assert.equal(await page.$eval('.topbar [data-theme-toggle]', (button) => button.getAttribute('aria-label')), 'Switch to dark theme');

    // Inbox.
    await filled('#mailList .mail-row[data-uid] .mail-subject', 20);
    await drawnLight('in the inbox', ['.mail-list-card', '#mailList .mail-row', '#mailPreview']);

    // An open message in plain text: the app colors it, dark on white.
    await readInPane(page, LAUNCH);
    let message = await messageFrame(page, '#mailPreview');
    assert.match(message.text, new RegExp(LAUNCH.body));
    assert.equal(message.scheme, 'light', 'a plain text message is not left in its dark colors');
    assert.ok(message.textTone < 0.2 && message.background > 0.8, `plain text is dark on light (text ${message.textTone}, background ${message.background})`);
    await filled('#mailPreview .md-title');
    await drawnLight('with a message open', ['#mailPreview']);
    // An open message in HTML is on white paper in every theme.
    await readInPane(page, BRAND);
    message = await messageFrame(page, '#mailPreview');
    assert.ok(message.text.length > 0 && message.background > 0.8, 'an HTML message is on white');
    await drawnLight('with an HTML message open', ['#mailPreview']);

    await open('#/compose');
    await page.waitForSelector('#composeEditor');
    await filled('#composeCard .compose-top b');
    await drawnLight('in the composer', ['#composeCard', '#composeSubject', '#composeEditor', '.compose-side .insight-card']);

    await open('#/calendar');
    await page.waitForSelector('.calendar-card [data-body] *');
    await filled('.calendar-card [data-toolbar]');
    await filled('.calendar-card [data-body]');
    await drawnLight('in the calendar', ['.calendar-card', '.agenda-card']);

    await open('#/contacts');
    await page.waitForSelector('.contact-main [data-region="list"] *');
    await filled('.contact-main [data-region="list"]');
    await drawnLight('in the contacts', ['.contact-main', '.contact-side-card']);

    await openDisplay(page, open);
    await filled('#settingsPanel h2');
    await filled('.settings-nav .settings-nav-link', 10);
    await drawnLight('in the settings', ['.settings-nav', '#settingsPanel']);

    await open('#/overview');
    await page.waitForSelector('.ov-card');
    await filled('.ov-card', 10);
    await drawnLight('in the overview', ['.ov-card']);

    await reload(page);
    await page.waitForSelector('.ov-card');
    assert.equal(await theme(), 'light', 'the theme survives a reload');
    await drawnLight('in the overview after a reload', ['.ov-card']);
    assert.equal(await page.evaluate(() => window.localStorage.getItem('astral-theme')), 'light', 'the theme is this browser only');

    // Back to dark with a plain text message open: the message follows the theme at once.
    await openInbox(page, open);
    await readInPane(page, LAUNCH);
    assert.equal((await messageFrame(page, '#mailPreview')).scheme, 'light');
    await click(page, '.topbar [data-theme-toggle]');
    assert.equal(await theme(), 'dark');
    await page.waitForFunction(() => document.querySelector('#mailPreview iframe.mail-frame').srcdoc.includes('color-scheme:dark'));
    message = await messageFrame(page, '#mailPreview');
    assert.ok(message.textTone > 0.5, 'plain text is light again in the dark theme');
    await settled();
    assert.ok((await tones(page, 'body')).background < 0.05, 'the app is dark again');
    assert.deepEqual(await unreadableText(page, UNREADABLE_CONTRAST), []);
  });

  /** Nothing drawn for `selector` sticks out of the phone's window, not even inside a clipped parent. */
  const inside = async (page, selector, what) => {
    const edges = await page.$$eval(selector, (nodes) => nodes.filter((node) => node.getClientRects().length > 0).map((node) => [Math.floor(node.getBoundingClientRect().left), Math.ceil(node.getBoundingClientRect().right)]));
    assert.ok(edges.length > 0, `${what} is drawn`);
    for (const [left, right] of edges) assert.ok(left >= 0 && right <= PHONE.width, `${what} fits the window: ${left} to ${right}`);
  };

  scenario('on a phone the inbox is a list of two-line rows above the dock, a message opens on its own page and Back returns to the list', { viewport: PHONE }, async ({ page, checkLayout }) => {
    await rowsDrawn(page);
    assert.equal(await page.evaluate(() => window.innerWidth), PHONE.width);
    await checkLayout();

    // Rows: the sender and time on one line, the subject under it, across the whole window.
    const first = '#mailList .mail-row[data-uid]';
    const line = await box(page, first);
    const from = await box(page, `${first} .mail-from`);
    const subject = await box(page, `${first} .mail-subject`);
    const time = await box(page, `${first} .mail-time`);
    near(line.width, PHONE.width, 0.5, 'a row spans the window');
    assert.ok(line.height > MODERN_ROW.comfortable, `a row is taller than one line: ${line.height}`);
    assert.ok(subject.top >= from.bottom - 1, 'the subject is on a second line under the sender');
    assert.ok(time.left >= from.right - 1 && Math.abs(time.top - from.top) < 6, 'the time is at the end of the first line');
    await inside(page, `${first} *`, 'everything in a row');

    // No reading pane and no sidebar on screen; the dock is at the bottom with its five ways.
    assert.equal((await box(page, '#mailPreview')).shown, false);
    assert.equal((await box(page, '.pane-divider')).shown, false);
    assert.ok((await box(page, '#sidebar')).right <= 0, 'the sidebar is off screen');
    const dock = await box(page, '.mobile-dock');
    assert.ok(dock.shown, 'the dock is drawn');
    near(dock.bottom, PHONE.height, 1, 'the dock sits at the bottom');
    near(dock.width, PHONE.width, 0.5, 'the dock spans the window');
    assert.deepEqual(await page.$$eval('.mobile-dock a.dock-link', (links) => links.map((link) => link.getAttribute('aria-label'))), ['Mail', 'Compose', 'Calendar', 'Contacts', 'Settings']);
    assert.equal(await page.$eval('.mobile-dock a.dock-link[aria-current="page"]', (link) => link.getAttribute('aria-label')), 'Mail');
    await inside(page, '.mobile-dock a.dock-link', 'every dock link');
    // The list toolbar and the floating Compose button are whole, and the list ends above the dock.
    await inside(page, '#listToolbar button', 'every toolbar button');
    await inside(page, '.topbar button', 'every top bar button');
    const compose = await box(page, '.mail-view .page-heading a[href="#/compose"]');
    assert.ok(compose.shown && compose.bottom <= dock.top && compose.right <= PHONE.width, 'the Compose button floats above the dock');
    assert.ok((await box(page, '.mail-workspace')).bottom <= dock.top + 1, 'the list ends where the dock starts');

    // A message opens on its own page.
    await tap(page, `${row(LAUNCH.subject)} .mail-subject`);
    await page.waitForSelector('#view .message-layout .md-msg iframe.mail-frame');
    assert.match(new URL(page.url()).hash, /^#\/mail\/INBOX\/\d+$/);
    assert.equal(await page.$('.mail-workspace'), null);
    assert.match(await page.$eval('#view .md-msg .md-title', (node) => node.textContent), new RegExp(LAUNCH.subject));
    assert.match((await messageFrame(page, '#view')).text, new RegExp(LAUNCH.body));
    await inside(page, '#view .md-msg button, #view .md-msg iframe, #view .md-msg .md-title', 'the message and its buttons');
    assert.ok((await box(page, '.mobile-dock')).shown, 'the dock stays');
    await checkLayout();

    await tap(page, '#view a.back-link');
    await rowsDrawn(page);
    assert.equal(new URL(page.url()).hash, '#/mail/INBOX');
    assert.equal(await page.$eval(row(LAUNCH.subject), (node) => node.classList.contains('unread')), false, 'the message was read');
    await checkLayout();
  });

  scenario('on a phone the composer opens from the dock and its recipient, subject and body can be typed into', { viewport: PHONE }, async ({ page, checkLayout }) => {
    await rowsDrawn(page);
    await tap(page, '.mobile-dock a.dock-link[aria-label="Compose"]');
    await page.waitForSelector('#composeEditor');
    assert.equal(new URL(page.url()).hash, '#/compose');
    await checkLayout();
    await inside(page, '#composeCard, #composeForm input, #composeForm select, #composeEditor, #composeForm button', 'every composer field and button');

    await tap(page, '#composeTo');
    await page.type('#composeTo', 'ada@example.test');
    await tap(page, '#composeSubject');
    await page.type('#composeSubject', 'Written on a phone');
    // Leaving the field turns what was typed into a recipient, a moment later.
    await page.waitForSelector('#toHost .recipient-chip');
    assert.deepEqual(await page.$$eval('#toHost .recipient-chip', (chips) => chips.map((chip) => chip.title)), ['ada@example.test'], 'the address became a recipient');
    assert.equal(await page.$eval('#composeTo', (input) => input.value), '');
    assert.equal(await page.$eval('#composeSubject', (input) => input.value), 'Written on a phone');
    // The first line of the body, above the signature.
    const editor = await box(page, '#composeEditor');
    await page.touchscreen.tap(editor.left + 24, editor.top + 14);
    await page.waitForFunction(() => document.activeElement?.id === 'composeEditor');
    await page.keyboard.type('Typed with two thumbs.');
    assert.match(await page.$eval('#composeEditor', (node) => node.innerText), /^Typed with two thumbs\./);
    await page.waitForFunction(() => document.querySelector('#saveState').textContent.trim() !== '');
    await inside(page, '#toHost .recipient-chip, #composeEditor', 'the recipient and the body');
    await checkLayout();

    // Send is reachable: scrolled to (at once, the page scrolls smoothly otherwise), it is inside the window with nothing over it.
    await page.$eval('#sendButton', (button) => button.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.waitForFunction(() => {
      const button = document.querySelector('#sendButton');
      const rect = button.getBoundingClientRect();
      const inside = rect.left >= 0 && rect.right <= window.innerWidth && rect.top >= 0 && rect.bottom <= window.innerHeight;
      return inside && button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    });
    assert.equal(await page.$eval('#sendButton', (button) => button.disabled), false);
    await checkLayout();

    // Nothing is sent: the message is discarded, through a dialog that fits the phone.
    await tap(page, '#discardCompose');
    await page.waitForSelector('#modalRoot .modal-panel[role="dialog"]');
    assert.equal(await page.$eval('#modalRoot .modal-panel h3', (node) => node.textContent), 'Discard this message?');
    await inside(page, '#modalRoot .modal-panel, #modalRoot .modal-panel button', 'the dialog and its buttons');
    await checkLayout();
    await tap(page, '#modalRoot .form-actions .btn.danger');
    await rowsDrawn(page);
    assert.equal(new URL(page.url()).hash, '#/mail/INBOX');
    await checkLayout();
  });

  scenario('on a phone Settings opens from the dock with its sections in a strip, a section opens, and the menu button slides the sidebar in', { viewport: PHONE }, async ({ page, checkLayout }) => {
    await rowsDrawn(page);
    await tap(page, '.mobile-dock a.dock-link[aria-label="Settings"]');
    await page.waitForSelector('#settingsPanel h2');
    assert.equal(new URL(page.url()).hash, '#/settings');
    assert.equal(await page.$eval('#settingsPanel h2', (node) => node.textContent), 'General');
    assert.equal(await page.$eval('.mobile-dock a.dock-link[aria-current="page"]', (link) => link.getAttribute('aria-label')), 'Settings');
    const strip = await box(page, '.settings-nav');
    const panel = await box(page, '#settingsPanel');
    assert.ok(strip.shown && strip.left >= 0 && strip.right <= PHONE.width, 'the sections are a strip inside the window');
    assert.ok(panel.shown && panel.top >= strip.bottom && panel.left >= 0 && panel.right <= PHONE.width, 'the section is under the strip, inside the window');
    assert.ok((await page.$$('.settings-nav a[data-section-link]')).length >= 15, 'every section is in the strip');
    await checkLayout();

    // One section: Display, with its choices drawn inside the window.
    await tap(page, '.settings-nav a[data-section-link="display"]');
    await page.waitForFunction(() => document.querySelector('#settingsPanel h2')?.textContent === 'Display');
    assert.equal(new URL(page.url()).hash, '#/settings/display');
    assert.equal(await page.$eval('.settings-nav a[aria-current="page"]', (link) => link.dataset.sectionLink), 'display');
    assert.equal(await page.$eval('input[name="display-style"]:checked', (node) => node.value), 'modern');
    await inside(page, '#settingsPanel label.display-choice, #settingsPanel label.text-choice, #settingsPanel button, #settingsPanel input.switch', 'every choice in Display');
    const current = await box(page, '.settings-nav a[aria-current="page"]');
    assert.ok(current.left >= 0 && current.right <= PHONE.width, 'the open section is in view in the strip');
    await checkLayout();

    // The sidebar slides in over the page from the menu button and goes away when a folder is picked.
    assert.ok((await box(page, '#sidebar')).right <= 0);
    await tap(page, '#openSidebar');
    await page.waitForFunction(() => document.body.classList.contains('sidebar-open') && document.querySelector('#sidebar').getBoundingClientRect().left === 0);
    const sidebar = await box(page, '#sidebar');
    assert.ok(sidebar.shown && sidebar.right <= PHONE.width && sidebar.width >= 200, 'the sidebar is on screen');
    assert.ok((await box(page, '#sidebarScrim')).shown, 'the page behind is dimmed');
    assert.deepEqual(await page.$$eval('#mailFolders a[href^="#/mail/"]', (links) => ['Inbox', 'Sent', 'Drafts', 'Trash'].filter((name) => links.some((link) => link.textContent.includes(name)))), ['Inbox', 'Sent', 'Drafts', 'Trash']);
    await inside(page, '#sidebar a, #sidebar button', 'everything in the sidebar');
    await checkLayout();
    await tap(page, '#mailFolders a[href="#/mail/Sent"]');
    await page.waitForFunction(() => window.location.hash === '#/mail/Sent' && !document.body.classList.contains('sidebar-open') && document.querySelector('#sidebar').getBoundingClientRect().right <= 0);
    await page.waitForSelector('.mail-workspace[aria-label="Sent messages"]');
    await checkLayout();

    // A tap beside the open sidebar closes it without going anywhere.
    await tap(page, '#openSidebar');
    await page.waitForFunction(() => document.querySelector('#sidebar').getBoundingClientRect().left === 0);
    await page.touchscreen.tap(PHONE.width - 20, PHONE.height / 2);
    await page.waitForFunction(() => !document.body.classList.contains('sidebar-open') && document.querySelector('#sidebar').getBoundingClientRect().right <= 0);
    assert.equal(new URL(page.url()).hash, '#/mail/Sent');
    await checkLayout();
  });
});
