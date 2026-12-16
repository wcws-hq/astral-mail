/**
 * Security centre, install and offline reading, Sharing and delegation, and the Overview page.
 *
 * Not driven here, because headless Chrome cannot do it honestly:
 *  - the browser's own install dialog (only the manifest, the worker and what the Offline card says are checked);
 *  - the idle lock running out (it needs at least five minutes without input; only the saved choice is checked).
 */
import assert from 'node:assert/strict';
import { DEMO_USER, appReady, signIn, submitSignIn, waitForToast } from './lib/app.js';
import { PHONE, suite } from './lib/harness.js';
import { until } from './lib/wait.js';

/* ---------- shared steps ---------- */

const text = (page, selector) => page.$eval(selector, (node) => node.innerText.trim());
const exists = async (page, selector) => (await page.$(selector)) !== null;
const hash = (page) => page.evaluate(() => window.location.hash);
const onLoginPage = (page) => page.waitForFunction(() => window.location.pathname === '/login' && document.querySelector('#loginSubmit') !== null);
const signedIn = async (mock) => (await mock.state('mailcow')).signedIn;

async function reloadApp(page) {
  await page.reload({ waitUntil: 'load' });
  await appReady(page);
}

/**
 * Answers the dialog on screen: the confirming button by default, Cancel otherwise. Resolves to its title and message.
 * `leaves` is for a confirmation that takes the page somewhere else, so the dialog is never seen closing.
 */
async function answerDialog(page, { confirm = true, leaves = false } = {}) {
  await page.waitForSelector('#modalRoot .modal-panel[role="dialog"] .form-actions button');
  const shown = await page.$eval('#modalRoot .modal-panel', (panel) => ({ title: panel.querySelector('h3').textContent.trim(), message: panel.querySelector('.modal-body').innerText.trim() }));
  await page.locator(confirm ? '#modalRoot .form-actions button[type="submit"]' : '#modalRoot .form-actions button[type="button"]').click();
  if (!leaves) await page.waitForFunction(() => document.querySelector('#modalRoot .modal-panel') === null);
  return shown;
}

/** What scrolls sideways inside `root` or reaches past the window (the frame's own check only sees the document). */
function sidewaysScroll(page, root) {
  return page.evaluate((selector) => {
    const limit = document.documentElement.clientWidth + 1;
    const describe = (element) => `${element.tagName.toLowerCase()}.${[...element.classList].join('.')}`;
    const scrolling = [...document.querySelectorAll(`${selector}, ${selector} *`)].filter((element) => element.scrollWidth - element.clientWidth > 1 && ['auto', 'scroll'].includes(getComputedStyle(element).overflowX));
    const wide = [...document.querySelectorAll(`${selector} *`)].filter((element) => element.getClientRects().length > 0 && element.getBoundingClientRect().right > limit);
    return [...scrolling, ...wide].slice(0, 6).map(describe);
  }, root);
}

/* ---------- Security centre ---------- */

const LOGIN_REFUSED = /^POST \/api\/auth\/login -> 401$/;
const FIREFOX_WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const SECURITY_ROUTE = '#/settings/security-centre';
const SESSION_LIST = '#settingsPanel [aria-label="Active sessions"]';
const OTHER_SESSION = `${SESSION_LIST} .sec-item:not(:has(.sec-chip.is-current))`;
const THIS_SESSION = `${SESSION_LIST} .sec-item:has(.sec-chip.is-current)`;
// The frame gives every scenario its own client address in 10.20.0.x (X-Forwarded-For, see e2e/lib/harness.js); the
// Security centre shows the network it belongs to, cut to /24.
const SESSION_META = /^Network 10\.20\.0\.0\/24 · Signed in .+ · Active just now$/;

const sessionRows = (page) =>
  page.$$eval(`${SESSION_LIST} .sec-item`, (items) =>
    items.map((item) => ({
      name: item.querySelector('.sec-name').textContent.replace('This device', '').trim(),
      current: item.querySelector('.sec-chip.is-current') !== null,
      meta: item.querySelector('.sec-meta').textContent.trim(),
      danger: item.querySelector('[data-end-session]').classList.contains('danger'),
    })),
  );

const signInRows = (page) =>
  page.$$eval('#settingsPanel [aria-label="Recent sign-ins"] .sec-item', (items) =>
    items.map((item) => ({
      title: item.querySelector('.sec-name').textContent.replace('This session', '').trim(),
      thisSession: item.querySelector('.sec-chip.is-current') !== null,
      warning: item.classList.contains('is-warn'),
      meta: item.querySelector('.sec-meta').textContent.trim(),
    })),
  );

/** Opens the Security centre anew (by way of another settings card when it is already open), so its lists are what the server says now. */
async function freshSecurityCentre(page) {
  await page.evaluate(() => {
    window.location.hash = '#/settings/offline';
  });
  await page.waitForSelector('#settingsPanel #offlineToggle');
  await page.evaluate((route) => {
    window.location.hash = route;
  }, SECURITY_ROUTE);
  await page.waitForSelector(`${SESSION_LIST} .sec-item`);
}

/** Another browser of the same person, signed in through the sign-in page. */
async function otherBrowser(newPage, stack, userAgent) {
  const other = await newPage({ context: 'new', signedIn: false });
  if (userAgent !== undefined) await other.page.setUserAgent(userAgent);
  await signIn(other.page, stack.baseUrl);
  return other;
}

/** A session that was ended elsewhere finds out on its next request: the answer is 401 and the app goes to the sign-in page. */
async function expectSentToSignIn({ page, guard }) {
  guard.allow(/^(GET|POST) \/api\/sogo\/\S* -> 401$/);
  guard.allow(/^GET \/api\/auth\/session -> 401$/);
  await page.evaluate(() => {
    window.location.hash = '#/mail/Sent';
  });
  await onLoginPage(page);
}

suite('Security centre', {}, (scenario) => {
  scenario('the card shows the checklist, this browser as the only session and the sign-in that opened it', { route: SECURITY_ROUTE }, async ({ page, mock, stack, checkLayout }) => {
    await page.waitForSelector(`${SESSION_LIST} .sec-item`);
    assert.equal(await text(page, '#settingsPanel h2'), 'Security centre');

    const checks = await page.$$eval('#settingsPanel .sec-checklist .sec-check', (items) => items.map((item) => [item.querySelector('b').textContent, item.querySelector('.sec-chip').textContent, item.querySelector('p').textContent]));
    assert.deepEqual(
      checks.map(([label, status]) => [label, status]),
      [['Two-step verification', 'Not checked'], ['Passkey added', 'No'], ['App password for scheduled send', 'No']],
    );
    assert.match(checks[0][2], /This page cannot tell whether it is on/);
    assert.equal(checks[1][2], 'No passkey yet. Your password is the only way in.');
    assert.equal(checks[2][2], 'None stored on this server.');

    const sessions = await sessionRows(page);
    assert.equal(sessions.length, 1);
    assert.equal(await signedIn(mock), 1, 'one session here, one at the mail server');
    assert.equal(sessions[0].current, true, 'marked as this device');
    assert.match(sessions[0].name, /^.+ on .+$/);
    assert.match(sessions[0].meta, SESSION_META);
    assert.equal(sessions[0].danger, false);
    assert.equal(await page.$eval('#settingsPanel [data-end-others]', (button) => button.disabled), true, 'nothing else to sign out');

    const signIns = await signInRows(page);
    assert.equal(signIns.length, 1);
    assert.equal(signIns[0].title, 'Signed in');
    assert.equal(signIns[0].thisSession, true);
    assert.equal(signIns[0].warning, false);
    assert.ok(signIns[0].meta.includes(' · Network 10.20.0.0/24 · Password · '), signIns[0].meta);
    assert.match(await text(page, '#settingsPanel'), /The server keeps your last 30 sign-ins and 20 failed attempts/);

    assert.equal(await page.$eval('#settingsPanel a[href="#/settings/passkeys"]', (link) => link.textContent), 'Manage passkeys');
    assert.equal(await page.$eval('#settingsPanel a[href="#/settings/scheduled-send"]', (link) => link.textContent), 'Open Scheduled send');
    assert.equal(await exists(page, '#settingsPanel [data-remove-app-password]'), false);
    const account = await page.$eval('#settingsPanel a.inline-link', (link) => ({ href: link.href, target: link.target, rel: link.rel }));
    assert.deepEqual(account, { href: `${stack.mockUrl}/user`, target: '_blank', rel: 'noopener noreferrer' });
    await checkLayout();
  });

  scenario('a sign-in from a browser the account never used is shown in the Security centre only, never as a banner, and Dismiss silences it for that session', async ({ page, mock, stack, newPage, checkLayout }) => {
    const before = await signedIn(mock);
    const other = await otherBrowser(newPage, stack, FIREFOX_WINDOWS);
    assert.equal(await signedIn(mock), before + 1);

    await reloadApp(page);
    assert.equal(await exists(page, '.security-banner'), false, 'no banner on the page the person lands on');
    await freshSecurityCentre(page);
    await page.waitForSelector('#settingsPanel .sec-alert[role="alert"]');
    assert.equal(await exists(page, '.security-banner'), false, 'no banner in the Security centre either');
    assert.match(
      await text(page, '#settingsPanel .sec-alert'),
      /New sign-in from Firefox 128 on Windows\s*Network 10\.20\.0\.0\/24, .+\. If that was not you, sign out other sessions below and change your password on the mail server\./,
    );
    assert.equal(await exists(other.page, '.security-banner, #settingsPanel .sec-alert'), false, 'the new browser is not warned about itself');
    await checkLayout();

    const answered = page.waitForResponse((response) => response.url().endsWith('/api/security/alert/dismiss'));
    await page.locator('#settingsPanel .sec-alert button').click();
    await page.waitForFunction(() => document.querySelector('#settingsPanel .sec-alert') === null);
    assert.equal((await answered).status(), 204);
    await reloadApp(page);
    await freshSecurityCentre(page);
    assert.equal(await exists(page, '.security-banner, #settingsPanel .sec-alert'), false, 'dismissed for this session');

    // The other browser sees both sessions and signs itself out from its own Security centre.
    await freshSecurityCentre(other.page);
    const seen = await sessionRows(other.page);
    assert.equal(seen.length, before + 1);
    assert.deepEqual(seen.filter((row) => row.current).map((row) => row.name), ['Firefox 128 on Windows']);
    await other.page.locator(`${THIS_SESSION} [data-end-session]`).click();
    const asked = await answerDialog(other.page, { leaves: true });
    assert.equal(asked.title, 'Sign out of this device');
    await onLoginPage(other.page);
    assert.equal(await signedIn(mock), before, 'its mail server session ended too');
  });

  scenario('the Security centre lists the other session and the new sign-in; Sign out on it ends it at the mail server and sends that browser to the sign-in page', async ({ page, mock, stack, newPage, checkLayout }) => {
    const before = await signedIn(mock);
    const phone = await otherBrowser(newPage, stack, SAFARI_IPHONE);
    assert.equal(await signedIn(mock), before + 1);

    await reloadApp(page);
    assert.equal(await exists(page, '.security-banner'), false, 'no banner on the page the person lands on');
    await freshSecurityCentre(page);
    assert.equal(await hash(page), SECURITY_ROUTE);

    assert.match(await text(page, '#settingsPanel .sec-alert'), /^New sign-in from Safari 17 on iOS\s+Network 10\.20\.0\.0\/24, .+ If that was not you, sign out other sessions below and change your password on the mail server\./);
    const sessions = await sessionRows(page);
    assert.equal(sessions.length, before + 1, 'the list shows both browsers');
    assert.equal(sessions.filter((row) => row.current).length, 1);
    const [added] = sessions.filter((row) => !row.current && row.name === 'Safari 17 on iOS');
    assert.ok(added, JSON.stringify(sessions));
    assert.match(added.meta, SESSION_META);
    assert.equal(added.danger, true);
    assert.equal(await page.$eval('#settingsPanel [data-end-others]', (button) => button.disabled), false);
    const [newest] = await signInRows(page);
    assert.equal(newest.title, 'Signed in from a new browser');
    assert.equal(newest.thisSession, false);
    assert.ok(newest.meta.startsWith('Safari 17 on iOS · Network 10.20.0.0/24 · Password · '), newest.meta);
    await checkLayout();

    // Dismiss in the card clears the notice, and the server remembers it.
    await page.locator('#settingsPanel [data-dismiss-alert]').click();
    await page.waitForFunction(() => document.querySelector('.sec-alert') === null);
    await freshSecurityCentre(page);
    assert.equal(await exists(page, '.security-banner, #settingsPanel .sec-alert'), false);

    // Cancel keeps the session.
    const target = `${SESSION_LIST} .sec-item:not(:has(.sec-chip.is-current)) [data-end-session]`;
    await page.locator(target).click();
    const asked = await answerDialog(page, { confirm: false });
    assert.deepEqual(asked, { title: 'Sign out this session', message: 'Safari 17 on iOS will be signed out and can no longer open your mail.' });
    assert.equal(await signedIn(mock), before + 1);

    await page.locator(target).click();
    await answerDialog(page);
    await waitForToast(page, 'Session signed out.');
    await page.waitForFunction((selector) => document.querySelector(selector) === null, {}, OTHER_SESSION);
    assert.equal((await sessionRows(page)).length, before);
    assert.equal(await signedIn(mock), before, 'the mail server session of that browser was logged out');
    assert.equal(await page.$eval('#settingsPanel [data-end-others]', (button) => button.disabled), before === 1);
    await expectSentToSignIn(phone);
  });

  scenario('Sign out everywhere else ends every other session and keeps this one', async ({ page, mock, stack, newPage, open, checkLayout }) => {
    const before = await signedIn(mock);
    const [second, third] = await Promise.all([otherBrowser(newPage, stack), otherBrowser(newPage, stack)]);
    assert.equal(await signedIn(mock), before + 2);

    await freshSecurityCentre(page);
    const sessions = await sessionRows(page);
    assert.equal(sessions.length, before + 2);
    assert.equal(sessions.filter((row) => row.current).length, 1);
    await checkLayout();

    await page.locator('#settingsPanel [data-end-others]').click();
    const asked = await answerDialog(page);
    assert.equal(asked.title, 'Sign out everywhere else');
    assert.match(asked.message, /^Every other browser signed in to this account is signed out\. This device stays signed in\./);
    await waitForToast(page, `${before + 1} sessions signed out.`);
    await page.waitForFunction((selector) => document.querySelector(selector) === null, {}, OTHER_SESSION);
    assert.deepEqual((await sessionRows(page)).map((row) => row.current), [true]);
    assert.equal(await page.$eval('#settingsPanel [data-end-others]', (button) => button.disabled), true);
    assert.equal(await signedIn(mock), 1, 'only this browser is still signed in at the mail server');

    await expectSentToSignIn(second);
    await expectSentToSignIn(third);
    // This browser was not touched.
    await open('#/mail/INBOX');
    await page.waitForSelector('#mailList .mail-row');
  });

  scenario('a wrong password typed at the sign-in page is listed as a failed attempt, and a repeat is counted on the same entry', async ({ page, mock, stack, newPage }) => {
    const before = await signedIn(mock);
    const stranger = await newPage({ context: 'new', signedIn: false });
    stranger.guard.allow(LOGIN_REFUSED);
    const wrongPassword = async () => {
      await submitSignIn(stranger.page, { password: 'not-the-password' });
      await stranger.page.waitForFunction(() => document.querySelector('#loginError')?.textContent.includes('Incorrect email address or password.') && !document.querySelector('#loginSubmit').disabled);
    };
    await stranger.page.goto(`${stack.baseUrl}/login`, { waitUntil: 'load' });
    await stranger.page.waitForSelector('#loginSubmit');
    await wrongPassword();

    await freshSecurityCentre(page);
    const [failed] = await signInRows(page);
    assert.equal(failed.title, 'Wrong password or code');
    assert.equal(failed.warning, true);
    assert.equal(failed.thisSession, false);
    assert.ok(failed.meta.includes(' · Network 10.20.0.0/24 · Password · '), failed.meta);
    const successes = (await signInRows(page)).filter((row) => !row.warning);
    assert.ok(successes.length >= 1 && successes.every((row) => row.title.startsWith('Signed in')), 'successful sign-ins are still listed');
    assert.equal(successes.filter((row) => row.thisSession).length, 1);

    await stranger.page.$eval('#loginError', (node) => {
      node.textContent = '';
    });
    await wrongPassword();
    await freshSecurityCentre(page);
    const rows = await signInRows(page);
    assert.equal(rows[0].title, 'Wrong password or code, 2 times');
    assert.equal(rows.filter((row) => row.warning).length, 1, 'one entry with a count, not two entries');
    assert.equal(await signedIn(mock), before, 'nobody was signed in by it');
    assert.equal((await sessionRows(page)).length, before);
  });
});

/* ---------- Install and offline ---------- */

const OFFLINE_CARD = '#/settings/offline';
const OFFLINE_SETTINGS_KEY = 'astral.offline.v1';
const OFFLINE_MESSAGE = 'You are offline. This needs a connection.';
const BANNER_WITH_SAVED_MAIL = 'You are offline. You can read the mail saved on this device. Changes and sending need a connection.';
const BANNER_PLAIN = 'You are offline. Mail that was not saved on this device cannot be opened, and changes and sending need a connection.';
/** While the connection is off, the app's calls to the server and its two reachability checks fail. Nothing else may. */
const OFFLINE_FAILURES = /^(GET|POST) \/(api\/\S*|healthz|readyz) -> net::ERR_INTERNET_DISCONNECTED$/;
/** The app's own files: code under the build's prefix (/b/<build id>/), pictures and sounds beside it. */
const SHELL_FILE = /^GET \/(?:b\/[^/]+\/(?:js|css|vendor)|img|icons|audio)\//;
const COFFEE = { subject: 'Coffee on Thursday?', phrase: 'be in your area on Thursday afternoon', sender: 'Noah Williams' };
const LAUNCH = { subject: 'Quick update on the product launch', phrase: 'we are on track for launch', sender: 'Ethan Carter' };
const REPORT = { subject: 'Weekly report 18', phrase: 'Numbers for week 18.', sender: 'Reports Bot' };
/** Text that would be readable in the browser's storage if a saved message were not encrypted. */
const PLAIN_TEXT = [COFFEE, LAUNCH, REPORT].flatMap((message) => [message.subject, message.phrase, message.sender]).concat([DEMO_USER, 'INBOX']);

const mailRow = (uid) => `#mailList .mail-row[data-uid="${uid}"]`;

async function inboxMessage(mock, { subject }) {
  const found = (await mock.messages('INBOX')).find((message) => message.subject === subject);
  assert.ok(found, `the mock has "${subject}" in the inbox`);
  return found;
}

/** Opens a message of the list in the reading pane and waits for its subject and text. Resolves to the message as the mock holds it. */
async function readMessage(page, mock, wanted) {
  const message = await inboxMessage(mock, wanted);
  await page.waitForSelector(mailRow(message.uid));
  await page.locator(mailRow(message.uid)).click();
  await page.waitForFunction(
    (subject, phrase) => document.querySelector('#mailPreview .md-subject')?.textContent === subject && document.querySelector('#mailPreview iframe.mail-frame')?.srcdoc.includes(phrase) === true,
    {},
    wanted.subject,
    wanted.phrase,
  );
  return message;
}

/**
 * What the offline store holds, read straight from IndexedDB and not through the app: how many keys and records, the
 * kinds the store's own index names, and which of `needles` can be read in the stored bytes or the index.
 */
function savedMail(page, needles = PLAIN_TEXT) {
  return page.evaluate(async (wanted) => {
    const empty = { database: false, keys: 0, records: 0, kinds: {}, ids: [], sealed: true, readable: [] };
    if (!(await indexedDB.databases()).some((entry) => entry.name === 'astral-offline')) return empty;
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('astral-offline');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.onversionchange = () => db.close();
    try {
      if (!db.objectStoreNames.contains('records')) return empty;
      const all = (store, method) =>
        new Promise((resolve, reject) => {
          const request = db.transaction(store).objectStore(store)[method]();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      const [records, ids, meta, keys] = await Promise.all([all('records', 'getAll'), all('records', 'getAllKeys'), all('meta', 'getAll'), all('keys', 'getAllKeys')]);
      const kinds = {};
      for (const entry of meta.flat()) kinds[entry.kind] = (kinds[entry.kind] ?? 0) + 1;
      const latin = new TextDecoder('latin1');
      const haystack = [...records.map((record) => latin.decode(record.data)), JSON.stringify(meta), JSON.stringify(ids), JSON.stringify(keys)].join('\n');
      return {
        database: true,
        keys: keys.length,
        records: records.length,
        kinds,
        ids: [...ids, ...keys].map(String),
        sealed: records.every((record) => record.iv instanceof Uint8Array && record.iv.length === 12 && record.data instanceof ArrayBuffer && Object.keys(record).length === 2),
        readable: wanted.filter((needle) => haystack.includes(needle)),
      };
    } finally {
      db.close();
    }
  }, needles);
}

const offlineChoice = (page) =>
  page.evaluate((key) => {
    const settings = JSON.parse(localStorage.getItem(key) ?? '{}');
    const users = Object.values(settings.users ?? {});
    return { last: settings.last ?? null, choice: users[0] ?? null, users: users.length };
  }, OFFLINE_SETTINGS_KEY);

/** Switches offline reading on in Settings, Offline. */
async function turnOnOfflineReading(page, open) {
  await open(OFFLINE_CARD);
  await page.waitForSelector('#offlineToggle:not(:checked):not([disabled])');
  await page.locator('#offlineToggle').click();
  await waitForToast(page, 'Recent mail will now be kept on this device.');
  await page.waitForSelector('#offlineLock:not([disabled])');
}

/** Resolves when the service worker controls the page and has saved every one of the app's own files this page asked for. */
async function shellSaved(page, guard) {
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await until(
    async () => {
      // What the app loaded since it was last opened (the sign-in page before it has scripts of its own).
      const requests = guard.requests();
      const loaded = requests.slice(requests.lastIndexOf('GET /') + 1).filter((line) => SHELL_FILE.test(line));
      const wanted = ['/', ...new Set(loaded.map((line) => line.slice('GET '.length)))];
      assert.ok(wanted.length > 50, 'the page loaded the app');
      const missing = await page.evaluate(async (paths) => {
        const [name] = (await caches.keys()).filter((key) => key.startsWith('astral-shell-'));
        if (name === undefined) return ['no cache yet'];
        const cache = await caches.open(name);
        const found = await Promise.all(paths.map((path) => cache.match(path)));
        return paths.filter((_path, index) => found[index] === undefined);
      }, wanted);
      if (missing.length > 0) throw new Error(`${missing.length} files not saved by the service worker: ${missing.slice(0, 8).join(', ')}`);
      return true;
    },
    { timeout: 30_000, interval: 250, message: 'the service worker did not save the app' },
  );
}

/**
 * Takes the connection away and gives it back. Chrome's offline switch for a page does not reach its service worker,
 * which would go on answering from the network, so the worker is switched first and the page after it.
 * @returns {Promise<{set: (offline: boolean) => Promise<void>, workerReaches: () => Promise<boolean>}>}
 */
async function connection(page) {
  const target = await until(() => page.browserContext().targets().find((candidate) => candidate.type() === 'service_worker'), { message: 'the service worker did not start' });
  const session = await target.createCDPSession();
  await session.send('Network.enable');
  const worker = await target.worker();
  return {
    async set(offline) {
      await session.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      await page.setOfflineMode(offline);
    },
    workerReaches: () => worker.evaluate(() => fetch('/healthz', { cache: 'no-store' }).then((response) => response.ok, () => false)),
  };
}

const bannerText = async (page) => {
  await page.waitForFunction(() => document.querySelector('.offline-banner')?.hidden === false);
  return text(page, '.offline-banner');
};
const bannerGone = (page) => page.waitForFunction(() => document.querySelector('.offline-banner')?.hidden === true && !document.documentElement.hasAttribute('data-offline'));
const isFlagged = async (mock, uid) => (await mock.messages('INBOX')).find((message) => message.uid === uid).flags.includes('flagged');

/** With no connection: starring is refused with the plain message and nothing changes; Compose is refused and the route stays. */
async function expectReadOnly(page, mock, message) {
  await page.locator('#mailPreview [data-act="star"]').click();
  assert.equal(await waitForToast(page, OFFLINE_MESSAGE), OFFLINE_MESSAGE);
  await page.waitForFunction(() => document.querySelector('#mailPreview [data-act="star"]')?.getAttribute('aria-pressed') === 'false');
  assert.equal(await isFlagged(mock, message.uid), false, 'the server was not told');
  const route = await hash(page);
  await page.locator('a.sidebar-compose').click();
  await waitForToast(page, 'Compose needs a connection.');
  assert.equal(await hash(page), route, 'the composer did not open');
  assert.equal(await exists(page, '#view .compose-view, #composeForm'), false);
}

/** With the connection back the session is live again: a star reaches the mail server. The star is taken off again. */
async function expectWritable(page, mock, message) {
  await page.locator('#mailPreview [data-act="star"]').click();
  await mock.waitFor('mail', (state) => state.messages.find((candidate) => candidate.uid === message.uid && candidate.folder === 'INBOX').flags.includes('flagged'));
  await page.waitForFunction(() => document.querySelector('#mailPreview [data-act="star"]')?.getAttribute('aria-pressed') === 'true');
  await page.locator('#mailPreview [data-act="star"]').click();
  await mock.waitFor('mail', (state) => !state.messages.find((candidate) => candidate.uid === message.uid && candidate.folder === 'INBOX').flags.includes('flagged'));
}

suite('Install and offline reading', {}, (scenario) => {
  scenario('the manifest and the service worker are served as documented, and the worker registers, controls the page and keeps only the app itself', async ({ page, guard, stack, open }) => {
    const manifestResponse = await fetch(`${stack.baseUrl}/manifest.webmanifest`);
    assert.equal(manifestResponse.status, 200);
    assert.match(manifestResponse.headers.get('content-type'), /^application\/manifest\+json/);
    const manifest = await manifestResponse.json();
    assert.equal(manifest.name, 'Astral Mail');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.scope, '/');
    assert.deepEqual(manifest.icons.map((icon) => `${icon.sizes} ${icon.purpose}`), ['192x192 any', '512x512 any', '512x512 maskable', 'any any']);
    for (const icon of [...manifest.icons, { src: '/icons/apple-touch-icon.png', type: 'image/png' }]) {
      const response = await fetch(`${stack.baseUrl}${icon.src}`);
      assert.equal(response.status, 200, icon.src);
      assert.match(response.headers.get('content-type'), new RegExp(`^${icon.type.replace('+', '\\+')}`), icon.src);
      assert.ok((await response.arrayBuffer()).byteLength > 100, icon.src);
    }

    // The worker is a file of the build: served under the build's own address, allowed to control the whole site, and nowhere else.
    const { build } = await (await fetch(`${stack.baseUrl}/api/app-version`)).json();
    assert.match(build, /^[A-Za-z0-9_-]{1,64}$/);
    const workerResponse = await fetch(`${stack.baseUrl}/b/${build}/sw.js`);
    assert.equal(workerResponse.status, 200);
    assert.match(workerResponse.headers.get('content-type'), /javascript/);
    assert.equal(workerResponse.headers.get('cache-control'), 'no-cache');
    assert.equal(workerResponse.headers.get('service-worker-allowed'), '/');
    assert.equal((await fetch(`${stack.baseUrl}/sw.js`)).status, 404);
    const policy = (await fetch(`${stack.baseUrl}/`)).headers.get('content-security-policy');
    assert.match(policy, /(^|;)worker-src 'self'(;|$)/);
    assert.match(policy, /(^|;)manifest-src 'self'(;|$)/);

    assert.equal(await page.$eval('link[rel="manifest"]', (link) => link.getAttribute('href')), '/manifest.webmanifest');
    await shellSaved(page, guard);
    const worker = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      const names = await caches.keys();
      const saved = (await Promise.all(names.map(async (name) => (await (await caches.open(name)).keys()).map((request) => new URL(request.url).pathname)))).flat();
      return { script: registration.active.scriptURL, state: registration.active.state, scope: registration.scope, controller: navigator.serviceWorker.controller.scriptURL, names, saved };
    });
    assert.equal(worker.script, `${stack.baseUrl}/b/${build}/sw.js`);
    assert.equal(worker.controller, worker.script, 'the worker controls the page');
    assert.equal(worker.state, 'activated');
    assert.equal(worker.scope, `${stack.baseUrl}/`);
    assert.deepEqual(worker.names, [`astral-shell-${build}`], 'one cache, named after the deployment');
    for (const path of ['/', `/b/${build}/css/theme.css`, `/b/${build}/js/app.js`, '/img/favicon.svg', '/manifest.webmanifest']) assert.ok(worker.saved.includes(path), `${path} is saved`);
    assert.deepEqual(worker.saved.filter((path) => path.startsWith('/api') || path.startsWith('/login')), [], 'no mail, session or sign-in page in the cache');
    assert.ok(guard.requests().some((line) => line.startsWith('GET /api/sogo/')), 'the page did ask for mail, and none of it was kept');

    await open(OFFLINE_CARD);
    await page.waitForFunction(() => document.querySelector('#settingsPanel')?.innerText.includes("The app's own files are kept on this device, so the app opens without a connection."));
    assert.match(await text(page, '#settingsPanel .settings-subgroup.first'), /^Install\n/);
  });

  scenario('offline reading is off until switched on; then opened messages are kept encrypted, the choices are remembered, Clear offline data empties the store and switching off erases it', async ({ page, mock, open, checkLayout }) => {
    await open(OFFLINE_CARD);
    await page.waitForSelector('#offlineToggle');
    assert.equal(await text(page, '#settingsPanel h2'), 'Offline');
    assert.equal(await page.$eval('#offlineToggle', (input) => input.checked), false, 'off by default');
    assert.equal(await exists(page, '#offlineCount, #offlineLock, [data-clear]'), false);
    assert.match(await text(page, '#settingsPanel .sec-note-box'), /What is protected\..+What is saved\..+While offline\..+Erasing\./s);
    assert.equal((await savedMail(page)).records, 0);
    await checkLayout();

    await turnOnOfflineReading(page, open);
    assert.deepEqual(await page.$$eval('#offlineCount option', (options) => options.map((option) => `${option.value}${option.selected ? '*' : ''}`)), ['25', '50*', '100', '200']);
    assert.deepEqual(await page.$$eval('#offlineLock option', (options) => options.map((option) => `${option.textContent}${option.selected ? '*' : ''}`)), ['5 minutes', '15 minutes*', '30 minutes', '60 minutes']);
    assert.deepEqual((await offlineChoice(page)).choice, { enabled: true });
    await checkLayout();

    await open('#/mail/INBOX');
    for (const wanted of [COFFEE, LAUNCH, REPORT]) await readMessage(page, mock, wanted);
    const saved = await until(async () => {
      const now = await savedMail(page);
      return now.kinds.message === 3 && now;
    });
    assert.ok(saved.kinds.list >= 1 && saved.kinds.boot >= 1 && saved.kinds.session === 1, JSON.stringify(saved.kinds));
    assert.ok(saved.records >= 6, 'records exist in IndexedDB');
    assert.equal(saved.keys, 1);
    assert.equal(saved.sealed, true, 'every record is an initialisation vector and ciphertext, nothing else');
    assert.deepEqual(saved.readable, [], 'no subject, sender, text, address or folder name can be read in the stored data');
    assert.ok(saved.ids.every((id) => /^[0-9a-f]{32}$/.test(id)), 'record and user ids are hashes');

    // The card counts them, and the two choices are saved in this browser.
    await open(OFFLINE_CARD);
    await page.waitForSelector('[data-usage]');
    assert.match(await text(page, '[data-usage]'), /^3 messages saved with the inbox list, [\d.]+ (KB|MB) of 25 MB\. Last saved .+\.$/);
    await page.select('#offlineLock', '30');
    await page.waitForFunction(() => document.querySelector('#offlineLock:not([disabled])')?.value === '30');
    await page.select('#offlineCount', '25');
    await page.waitForFunction(() => document.querySelector('#offlineCount:not([disabled])')?.value === '25');
    assert.deepEqual((await offlineChoice(page)).choice, { enabled: true, lockMinutes: 30, maxMessages: 25 });
    await reloadApp(page);
    await page.waitForSelector('#offlineLock:not([disabled])');
    assert.equal(await page.$eval('#offlineToggle', (input) => input.checked), true);
    assert.equal(await page.$eval('#offlineLock', (select) => select.value), '30', 'the idle lock choice survived a reload');
    assert.equal(await page.$eval('#offlineCount', (select) => select.value), '25');
    assert.equal((await savedMail(page)).kinds.message, 3);

    // Clear offline data: asks first, then nothing of the mail is left; offline reading stays on.
    await page.locator('#settingsPanel [data-clear]').click();
    assert.equal((await answerDialog(page, { confirm: false })).title, 'Clear offline data');
    assert.equal((await savedMail(page)).kinds.message, 3, 'Cancel erased nothing');
    await page.locator('#settingsPanel [data-clear]').click();
    await answerDialog(page);
    await waitForToast(page, 'Offline data cleared.');
    await page.waitForFunction(() => document.querySelector('[data-usage]')?.textContent.startsWith('0 messages saved, '));
    const cleared = await savedMail(page);
    assert.deepEqual([cleared.kinds.message, cleared.kinds.list, cleared.kinds.boot], [undefined, undefined, undefined]);
    assert.equal(await page.$eval('#offlineToggle', (input) => input.checked), true);

    // It fills up again, and switching off erases everything, the key included.
    await open('#/mail/INBOX');
    await readMessage(page, mock, COFFEE);
    await until(async () => (await savedMail(page)).kinds.message === 1);
    await open(OFFLINE_CARD);
    await page.waitForSelector('#offlineToggle:checked:not([disabled])');
    await page.locator('#offlineToggle').click();
    await waitForToast(page, 'Offline reading is off and saved mail was erased.');
    await page.waitForFunction(() => document.querySelector('#offlineToggle:not([disabled])')?.checked === false && document.querySelector('#offlineLock') === null);
    const erased = await savedMail(page);
    assert.deepEqual([erased.records, erased.keys], [0, 0]);
    assert.deepEqual(await offlineChoice(page), { last: null, choice: { enabled: false, lockMinutes: 30, maxMessages: 25 }, users: 1 });
    assert.equal(await page.evaluate(() => localStorage.getItem('astral.offline.wipe-pending')), null, 'the erase finished');
  });

  scenario('when the connection drops the Offline banner appears, a message opened before can still be read, changes and Compose are refused, and the banner clears by itself when the connection returns', async ({ page, guard, mock, open, checkLayout }) => {
    guard.allow(OFFLINE_FAILURES);
    await turnOnOfflineReading(page, open);
    await open('#/mail/INBOX');
    const coffee = await readMessage(page, mock, COFFEE);
    const launch = await inboxMessage(mock, LAUNCH);
    await until(async () => (await savedMail(page)).kinds.message === 1);
    await shellSaved(page, guard);
    assert.equal(await page.$eval('.offline-banner', (banner) => banner.hidden), true);

    const network = await connection(page);
    await network.set(true);
    assert.equal(await bannerText(page), BANNER_WITH_SAVED_MAIL);
    assert.equal(await page.$eval('.offline-banner', (banner) => banner.getAttribute('role')), 'status');
    assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-offline')), true);
    await checkLayout();

    // A message that was never opened is not on this device, and the pane says why.
    await page.locator(mailRow(launch.uid)).click();
    await page.waitForSelector('#mailPreview .state-block.error');
    assert.match(await text(page, '#mailPreview .state-block.error'), new RegExp(OFFLINE_MESSAGE.replaceAll('.', '\\.')));
    // The one that was opened is read from the saved copy.
    await readMessage(page, mock, COFFEE);
    await expectReadOnly(page, mock, coffee);
    await checkLayout();

    await network.set(false);
    await bannerGone(page);
    await waitForToast(page, 'Back online.');
    assert.equal(await text(page, '.offline-banner'), '');
    await expectWritable(page, mock, coffee);
    await page.locator(mailRow(launch.uid)).click();
    await page.waitForFunction((subject) => document.querySelector('#mailPreview .md-subject')?.textContent === subject, {}, LAUNCH.subject);
  });

  scenario('a page reloaded without a connection is served by the service worker and starts from the saved sign-in answer, read-only; when the connection returns it signs in again by itself', async ({ page, guard, mock, open, checkLayout }) => {
    guard.allow(OFFLINE_FAILURES);
    await turnOnOfflineReading(page, open);
    await open('#/mail/INBOX');
    const coffee = await readMessage(page, mock, COFFEE);
    await until(async () => (await savedMail(page)).kinds.message === 1);
    await shellSaved(page, guard);

    const network = await connection(page);
    await network.set(true);
    assert.equal(await network.workerReaches(), false, 'the service worker has no connection either');
    const response = await page.reload({ waitUntil: 'load' });
    assert.equal(response.fromServiceWorker(), true, 'the page came from the service worker');
    assert.equal(response.status(), 200);
    await appReady(page);

    assert.equal(await bannerText(page), BANNER_WITH_SAVED_MAIL);
    assert.equal(await page.$eval('[data-user-email]', (node) => node.textContent), DEMO_USER, 'started from the saved sign-in answer');
    await page.waitForFunction(() => document.querySelector('#serverStatus')?.dataset.state !== 'ready');
    assert.match(await text(page, '#serverStatusText'), /unreachable/i);
    await page.waitForSelector(mailRow(coffee.uid));
    assert.ok((await page.$$(`#mailList .mail-row`)).length > 10, 'the inbox list is drawn from the saved copy');
    await checkLayout();
    await readMessage(page, mock, COFFEE);
    await expectReadOnly(page, mock, coffee);
    await checkLayout();

    // A page that started this way has no live session: it reloads when the connection is back.
    const reloaded = page.waitForNavigation({ waitUntil: 'load' });
    await network.set(false);
    await reloaded;
    await appReady(page);
    await bannerGone(page);
    await page.waitForFunction(() => document.querySelector('#serverStatus')?.dataset.state === 'ready');
    await readMessage(page, mock, COFFEE);
    await expectWritable(page, mock, coffee);
  });

  scenario('without offline reading the banner says mail cannot be opened, and a reload offline opens the app shell with an honest message until the connection returns', async ({ page, guard, mock, checkLayout }) => {
    guard.allow(OFFLINE_FAILURES);
    const coffee = await inboxMessage(mock, COFFEE);
    await page.waitForSelector(mailRow(coffee.uid));
    await shellSaved(page, guard);
    const network = await connection(page);
    await network.set(true);
    assert.equal(await bannerText(page), BANNER_PLAIN);
    await checkLayout();

    await page.locator(mailRow(coffee.uid)).click();
    await page.waitForSelector('#mailPreview .state-block.error');
    assert.match(await text(page, '#mailPreview .state-block.error'), new RegExp(OFFLINE_MESSAGE.replaceAll('.', '\\.')));
    const route = await hash(page);
    await page.locator('a.sidebar-compose').click();
    await waitForToast(page, 'Compose needs a connection.');
    assert.equal(await hash(page), route);
    assert.equal((await savedMail(page)).records, 0, 'nothing was saved without the opt-in');

    const response = await page.reload({ waitUntil: 'load' });
    assert.equal(response.fromServiceWorker(), true);
    await page.waitForSelector('#view .state-block.error [data-retry]');
    assert.match(await text(page, '#view .state-block.error'), /The webmail server is not reachable\./);
    assert.equal(await exists(page, '#mailList .mail-row'), false, 'no mail is shown');
    await checkLayout();

    await network.set(false);
    const reloaded = page.waitForNavigation({ waitUntil: 'load' });
    await page.locator('#view .state-block.error [data-retry]').click();
    await reloaded;
    await appReady(page);
    await bannerGone(page);
    await readMessage(page, mock, COFFEE);
  });

  scenario('signing out erases the mail saved for offline reading', { signedIn: false }, async ({ page, mock, stack, open }) => {
    await signIn(page, stack.baseUrl);
    const before = await signedIn(mock);
    await turnOnOfflineReading(page, open);
    await open('#/mail/INBOX');
    await readMessage(page, mock, COFFEE);
    const saved = await until(async () => {
      const now = await savedMail(page);
      return now.kinds.message === 1 && now;
    });
    assert.ok(saved.records > 1 && saved.keys === 1);
    assert.equal((await offlineChoice(page)).last !== null, true, 'this browser could start offline as this person');

    await page.locator('.topbar [data-profile-menu]').click();
    await page.waitForSelector('#profileMenu [data-sign-out]');
    await page.locator('#profileMenu [data-sign-out]').click();
    await onLoginPage(page);
    assert.equal(await signedIn(mock), before - 1);
    const left = await savedMail(page);
    assert.deepEqual([left.records, left.keys], [0, 0], 'no saved mail and no key are left in this browser');
    assert.equal((await offlineChoice(page)).last, null, 'and no saved sign-in answer to start from');
    assert.equal(await page.evaluate(() => localStorage.getItem('astral.offline.wipe-pending')), null, 'the erase finished');
    assert.equal(await page.$eval('#loginError', (node) => node.textContent.trim()), '');
  });
});

/* ---------- Sharing and delegation ---------- */

const SHARING_ROUTE = '#/settings/sharing';
const ALICE = 'alice@example.test';
const BOB = 'bob@example.test';
const TEAM_FOLDER = `Other Users/${ALICE}/Team`;

/** Opens the page and waits until its four sources have answered. */
async function openSharing(page, open) {
  await open(SHARING_ROUTE);
  await page.waitForFunction(() => document.querySelector('.shr [data-act="scan-start"]:not([disabled])') !== null && document.querySelector('.shr .state-inline[role="status"]') === null);
}

const part = (page, name) => text(page, `.shr [data-part="${name}"]`);

const tiles = (page) => page.$$eval('.shr .shr-tile', (nodes) => Object.fromEntries(nodes.map((node) => [node.querySelector('.shr-tile-label').textContent, { value: node.querySelector('b').textContent, detail: node.querySelector('small').textContent }])));

/** The folders shared with the user, by person: label, chips and the buttons each row offers. */
const sharedMail = (page) =>
  page.$$eval('.shr [data-part="mail"] .shr-group', (groups) =>
    Object.fromEntries(
      groups.map((group) => [
        group.querySelector('.shr-group-head b').textContent,
        {
          summary: group.querySelector('.shr-group-head small').textContent,
          more: group.querySelector('[data-act="show-more"]')?.textContent ?? null,
          rows: [...group.querySelectorAll('.shr-row')].map((row) => ({
            label: row.querySelector('.shr-main b').textContent,
            chips: [...row.querySelectorAll('.shr-chip')].map((chip) => chip.textContent),
            tooltips: [...row.querySelectorAll('.shr-chip')].every((chip) => chip.title.length > 10),
            actions: [...row.querySelectorAll('.shr-actions .btn')].map((button) => button.textContent),
          })),
        },
      ]),
    ),
  );

/** What the scan found: each shared folder with the people on it and their chips. */
const scanCards = (page) =>
  page.$$eval('.shr [data-part="scan-results"] .shr-folder', (cards) =>
    Object.fromEntries(
      cards.map((card) => [
        card.dataset.key,
        {
          name: card.querySelector('.shr-folder-head b').textContent,
          with: card.querySelector('.shr-folder-head small').textContent,
          entries: [...card.querySelectorAll('.shr-entry')].map((entry) => ({
            name: entry.querySelector('.shr-main b').textContent,
            chips: [...entry.querySelectorAll('.shr-chip')].map((chip) => chip.textContent),
            risk: entry.classList.contains('is-risk'),
          })),
        },
      ]),
    ),
  );

const subscribed = async (mock, path) => (await mock.state('mail')).folders.find((folder) => folder.path === path).subscribed;
const delegates = async (mock) => (await mock.state('preferences')).defaults.AuxiliaryMailAccounts[0].delegates.map((delegate) => delegate.uid);

/** Starts the scan and resolves, once it is under way, to how many items it will check. */
async function startScan(page) {
  const announced = Number(/^Checks (\d+) items one after another/.exec(await part(page, 'scan-status'))?.[1]);
  assert.ok(announced > 0, 'the page says how many items the scan will check');
  await page.locator('.shr [data-act="scan-start"]').click();
  // Progress moves: some folders are done, the line names the one being checked and the scan can be stopped.
  const running = await page.waitForFunction(() => {
    const bar = document.querySelector('.shr [role="progressbar"][aria-label="Folders checked"]');
    if (bar === null || Number(bar.getAttribute('aria-valuenow')) < 2) return false;
    return {
      total: Number(bar.getAttribute('aria-valuemax')),
      line: document.querySelector('.shr [data-progress-text]').textContent,
      width: Number.parseInt(document.querySelector('.shr [data-progress-bar]').style.width, 10),
      stop: document.querySelector('.shr [data-act="scan-stop"]')?.textContent ?? '',
    };
  });
  const progress = await running.jsonValue();
  assert.equal(progress.total, announced);
  assert.match(progress.line, new RegExp(`^Checking .+ \\(\\d+ of ${announced}\\)$`));
  assert.ok(progress.width > 0, 'the bar has grown');
  assert.equal(progress.stop, 'Stop');
  return announced;
}

const scanFinished = (page) => page.waitForFunction(() => document.querySelector('.shr [data-act="scan-start"]')?.textContent === 'Scan again', { timeout: 30_000 });

suite('Sharing and delegation', { env: { MOCK_SHARING: '1' } }, (scenario) => {
  scenario('Shared with me lists the people, their folders and what each one is, with a status guide', async ({ page, open, checkLayout }) => {
    await openSharing(page, open);
    assert.equal(await text(page, '#settingsPanel h2'), 'Sharing and delegation');
    const glance = await tiles(page);
    assert.deepEqual(glance['Shared with me'], { value: '17 mail folders, 1 calendar, 0 address books', detail: '10 folders waiting for you to subscribe' });
    assert.deepEqual(glance['Shared by me'], { value: 'Not scanned', detail: 'Press Scan my folders to find out.' });
    assert.deepEqual(glance['Delegates'], { value: '1 can send as you', detail: 'You can send as 1 person.' });
    assert.deepEqual(glance['Open to many people'], { value: 'Not scanned', detail: 'Needs the scan.' });

    const mail = await sharedMail(page);
    assert.deepEqual(Object.keys(mail), ['Alice Martin', 'Bob Keller', 'Shared folders']);
    assert.equal(mail['Alice Martin'].summary, '5 folders, 1 subscribed, 2 pending');
    assert.deepEqual(
      mail['Alice Martin'].rows.map((row) => [row.label, row.chips.join('+'), row.actions.join('+')]),
      [
        ['Drop', 'Add only', ''],
        ['Hidden', 'No read access', ''],
        ['INBOX', 'Active', 'Unsubscribe+Open'],
        ['Team', 'Pending subscription', 'Subscribe+Open'],
        ['Team / Plans', 'Pending subscription', 'Subscribe+Open'],
      ],
    );
    assert.ok(Object.values(mail).every((group) => group.rows.every((row) => row.tooltips)), 'every chip explains itself in a tooltip');
    assert.equal(mail['Bob Keller'].summary, '11 folders, 3 subscribed, 8 pending');
    assert.equal(mail['Bob Keller'].rows.length, 6, 'a long list is cut');
    assert.equal(mail['Bob Keller'].more, 'Show all 11 folders');
    assert.deepEqual(mail['Shared folders'].rows.map((row) => [row.label, row.chips.join('+')]), [['Helpdesk', 'Active']]);
    assert.match(await part(page, 'mail'), /^Accounts in your sidebar: demo@example\.test\./);

    await page.locator('.shr [data-act="show-more"]').click();
    await page.waitForFunction(() => document.querySelector('.shr [data-act="show-more"]')?.textContent === 'Show fewer');
    const expanded = (await sharedMail(page))['Bob Keller'].rows;
    assert.equal(expanded.length, 11);
    assert.equal(expanded.filter((row) => row.chips.includes('Active')).length, 3);
    assert.equal(expanded.filter((row) => row.chips.includes('Pending subscription')).length, 8);
    await checkLayout();

    const calendars = await page.$$eval('.shr [data-part="calendars"] .shr-row', (rows) => rows.map((row) => [row.querySelector('b').textContent, row.querySelector('small').textContent, [...row.querySelectorAll('.shr-chip')].map((chip) => chip.textContent).join('+'), [...row.querySelectorAll('.btn')].map((button) => button.textContent).join('+')]));
    assert.deepEqual(calendars, [['Personal Calendar', `Shared by ${ALICE}`, 'Active+Read only', 'Unsubscribe+Open']]);
    assert.match(await part(page, 'books'), /^No address books shared with you yet\.$/);
    assert.deepEqual(await page.$$eval('.shr [data-act="find-calendar"], .shr [data-act="find-book"]', (buttons) => buttons.map((button) => button.textContent)), ['Subscribe to a shared calendar', 'Subscribe to a shared address book']);

    const guide = await page.$$eval('.shr .shr-guide > div', (rows) => rows.map((row) => [row.querySelector('dt .shr-chip').textContent, row.querySelector('dd').textContent]));
    assert.deepEqual(guide.map(([chip]) => chip), ['Active', 'Pending subscription', 'Read only', 'Can edit', 'Can delete']);
    assert.ok(guide.every(([, help]) => help.length > 15), 'every status is explained in words');
    assert.equal(guide[1][1], 'Shared with you, but you have not subscribed. Subscribe to add it to your folder list.');
    assert.equal((await page.$$('.shr .shr-limits li')).length, 5);
    assert.match(await text(page, '.shr .shr-compare'), /Delegate\s+Can send mail as you.+Shared folder\s+Lets a person read/s);
    await checkLayout();
  });

  scenario('Subscribe and Unsubscribe change the folder at the mail server, and Open goes to the folder', async ({ page, mock, open }) => {
    await openSharing(page, open);
    const button = (act) => `.shr [data-act="${act}"][data-path="${TEAM_FOLDER}"]`;
    const teamRow = async () => (await sharedMail(page))['Alice Martin'].rows.find((row) => row.label === 'Team');
    assert.equal(await subscribed(mock, TEAM_FOLDER), false);
    const pendingBefore = (await tiles(page))['Shared with me'].detail;

    await page.locator(button('mail-sub')).click();
    await waitForToast(page, 'Subscribed. The folder is in your folder list.');
    await page.waitForSelector(`${button('mail-unsub')}:not([disabled])`);
    assert.equal(await subscribed(mock, TEAM_FOLDER), true);
    assert.deepEqual(await teamRow(), { label: 'Team', chips: ['Active'], tooltips: true, actions: ['Unsubscribe', 'Open'] });
    assert.equal((await sharedMail(page))['Alice Martin'].summary, '5 folders, 2 subscribed, 1 pending');
    assert.equal((await tiles(page))['Shared with me'].detail, '9 folders waiting for you to subscribe');
    assert.equal(await subscribed(mock, `${TEAM_FOLDER}/Plans`), false, 'only that folder');

    await page.locator(button('mail-unsub')).click();
    await waitForToast(page, 'Unsubscribed.');
    await page.waitForSelector(`${button('mail-sub')}:not([disabled])`);
    assert.equal(await subscribed(mock, TEAM_FOLDER), false);
    assert.deepEqual((await teamRow()).chips, ['Pending subscription']);
    assert.equal((await tiles(page))['Shared with me'].detail, pendingBefore);

    assert.equal(await page.$eval('.shr a[aria-label="Open Helpdesk"]', (link) => link.getAttribute('href')), '#/mail/Shared/Helpdesk');
    await page.locator('.shr a[aria-label="Open Helpdesk"]').click();
    await page.waitForSelector('.mail-workspace[aria-label="Helpdesk messages"]');
    assert.equal(await hash(page), '#/mail/Shared/Helpdesk');
  });

  scenario('Scan my folders runs to the end with progress and lists what is shared, who can read the mailbox, the folder it could not read and the open-to-everyone warning; Stop sharing closes that grant', async ({ page, guard, mock, open, checkLayout }) => {
    // The mock refuses to tell who Newsletters is shared with: the page must report that folder, not fail.
    guard.allow(/^GET \/api\/sogo\/me\/Mail\/0\/folderNewsletters\/acls -> 403$/);
    await openSharing(page, open);
    const total = await startScan(page);
    await scanFinished(page);
    await waitForToast(page, `Scan finished: ${total} checked.`);
    const status = await part(page, 'scan-status');
    const requests = Number(new RegExp(`^Last scan just now: ${total} items checked with (\\d+) requests\\. It does not update by itself\\.`).exec(status)?.[1]);
    assert.ok(requests > total, status);

    const cards = await scanCards(page);
    const { acls } = await mock.state('mail');
    assert.deepEqual(Object.keys(cards).filter((key) => key.startsWith('mail:')).sort(), Object.keys(acls).map((path) => `mail:${path}`).sort(), 'every folder the mock shares is listed, and no other');
    assert.deepEqual(cards['mail:Archive'], { name: 'Archive', with: 'Shared with all users', entries: [{ name: 'All users of this server', chips: ['Read only', 'Open to all users'], risk: true }] });
    assert.deepEqual(cards['mail:Projects'].entries, [
      { name: 'Alice Martin', chips: ['Read only'], risk: false },
      { name: 'Bob Keller', chips: ['Can edit', 'Can delete'], risk: false },
    ]);
    assert.equal(cards['mail:Projects'].with, 'Shared with 2 people');
    assert.deepEqual(cards['mail:Projects/Clients'], { name: 'Projects / Clients', with: 'Shared with 1 person', entries: [{ name: 'Alice Martin', chips: ['Read only'], risk: false }] });
    assert.deepEqual(cards['contact:work'], { name: 'Work contacts', with: 'Shared with 1 person', entries: [{ name: 'Alice Martin', chips: ['Read only'], risk: false }] });

    assert.equal(await text(page, '.shr [aria-label="Grants to review"]'), '1 grant to review\nArchive (folder): Every user of this server can read this folder.');
    assert.match(await text(page, '.shr [aria-label="Folders that could not be read"]'), /^1 folder could not be read\nNewsletters: .+ Try again$/);
    const glance = await tiles(page);
    assert.deepEqual(glance['Shared by me'], { value: `${Object.keys(cards).length} folders`, detail: 'With 2 people.' });
    assert.deepEqual(glance['Open to many people'], { value: '1 grant', detail: 'Review these under Shared by me.' });
    assert.equal(await page.$eval('.shr .shr-tile.is-risk .shr-tile-label', (node) => node.textContent), 'Open to many people');
    const visibility = await part(page, 'visibility');
    assert.match(visibility, /^Can read your mail: Alice Martin \(2 folders\), Bob Keller \(1 folder\)$/m);
    assert.match(visibility, /^Open to many people: All users of this server can read Archive$/m);
    assert.match(visibility, /^Can send as you, not read your mail: Alice Martin$/m);
    await checkLayout();

    // Closing the grant to all users asks first, then empties it at the mail server.
    await page.locator('.shr [data-key="mail:Archive"] [data-act="stop-sharing"]').click();
    const asked = await answerDialog(page);
    assert.equal(asked.title, 'Close "Archive" to all users?');
    await waitForToast(page, 'Stopped sharing "Archive" with All users of this server.');
    await page.waitForFunction(() => document.querySelector('.shr [data-key="mail:Archive"]') === null);
    const everyone = (await mock.state('mail')).acls.Archive.find((entry) => entry.uid === 'anyone');
    assert.ok(Object.values(everyone.rights).every((right) => right === 0), 'no right is left for all users');
    assert.equal(await exists(page, '.shr [aria-label="Grants to review"]'), false);
    assert.deepEqual((await tiles(page))['Open to many people'], { value: 'Nothing found', detail: 'No folder is open to all users or the internet.' });
    assert.doesNotMatch(await part(page, 'visibility'), /Open to many people/);
  });

  scenario('a scan can be stopped, says how much it left out, and can be run again', async ({ page, guard, open }) => {
    guard.allow(/^GET \/api\/sogo\/me\/Mail\/0\/folderNewsletters\/acls -> 403$/);
    await openSharing(page, open);
    const total = await startScan(page);
    await page.locator('.shr [data-act="scan-stop"]').click();
    await scanFinished(page);
    const stopped = Number(/^Scan stopped after (\d+) checked\.$/.exec(await waitForToast(page, 'Scan stopped after'))?.[1]);
    assert.ok(stopped >= 2 && stopped < total, `stopped after ${stopped} of ${total}`);
    const left = total - stopped;
    assert.equal(await text(page, '.shr [data-part="scan-results"] .notice'), `You stopped the scan. ${left} ${left === 1 ? 'item was' : 'items were'} not checked.`);
    assert.match(await part(page, 'scan-status'), new RegExp(`^Last scan just now: ${stopped} items checked with \\d+ requests\\.`));

    await page.locator('.shr [data-act="scan-start"]').click();
    await page.waitForSelector('.shr [role="progressbar"]');
    await scanFinished(page);
    await waitForToast(page, `Scan finished: ${total} checked.`);
    assert.equal(await exists(page, '.shr [data-part="scan-results"] > .notice:not(.warn)'), false, 'the note about the stopped scan is gone');
  });

  scenario('a delegate can be added through the search and removed again, and the people you can send as are listed', async ({ page, mock, open, checkLayout }) => {
    await openSharing(page, open);
    assert.deepEqual(await delegates(mock), [ALICE]);
    const people = (heading) =>
      page.$$eval(
        '.shr [data-part="delegation"] .shr-block',
        (blocks, title) => [...blocks.find((block) => block.querySelector('.shr-h').textContent.trim() === title).querySelectorAll('.shr-row')].map((row) => `${row.querySelector('.shr-main b').textContent} <${row.querySelector('.shr-main small')?.textContent ?? ''}>`),
        heading,
      );
    assert.deepEqual(await people('People who can send as you'), [`Alice Martin <${ALICE}>`]);
    // The login name is replaced by the name from the directory once the lookup answers.
    await page.waitForFunction((login) => [...document.querySelectorAll('.shr [data-part="delegation"] .shr-row')].some((row) => row.querySelector('.shr-main b').textContent === 'Bob Keller' && row.querySelector('.shr-main small')?.textContent === login), {}, BOB);
    assert.deepEqual(await people('People you can send as'), [`Bob Keller <${BOB}>`]);
    assert.match(await part(page, 'delegation'), new RegExp(`Only they can end this: SOGo gives a delegate no way to leave\\. Your From list also holds ${BOB.replaceAll('.', '\\.')}\\.`));

    // Someone who already is a delegate is not offered again.
    await page.type('#user-search-delegates', 'alice');
    await page.waitForSelector('#user-results-delegates .user-results-empty');
    assert.equal(await text(page, '#user-results-delegates'), 'No matching users.');
    await page.$eval('#user-search-delegates', (input) => {
      input.value = '';
    });
    await page.type('#user-search-delegates', 'bob');
    await page.waitForFunction(() => document.querySelector('#user-results-delegates [data-user-pick]')?.textContent.includes('Bob Keller'));
    assert.equal(await page.$eval('#user-search-delegates', (input) => input.getAttribute('aria-expanded')), 'true');
    await page.locator('#user-results-delegates [data-user-pick]').click();
    await waitForToast(page, 'Delegate added.');
    await page.waitForSelector(`.shr [data-act="delegate-remove"][data-uid="${BOB}"]`);
    assert.deepEqual(await delegates(mock), [ALICE, BOB]);
    assert.deepEqual(await people('People who can send as you'), [`Alice Martin <${ALICE}>`, `Bob Keller <${BOB}>`]);
    assert.equal((await tiles(page))['Delegates'].value, '2 can send as you');
    assert.equal(await page.$eval('#user-search-delegates', (input) => input.value), '');
    await checkLayout();

    await page.locator(`.shr [data-act="delegate-remove"][data-uid="${BOB}"]`).click();
    assert.deepEqual(await answerDialog(page, { confirm: false }), { title: 'Remove delegate?', message: 'Bob Keller will no longer be able to send mail as you. Messages they already sent stay sent.' });
    assert.deepEqual(await delegates(mock), [ALICE, BOB], 'Cancel removed nobody');
    await page.locator(`.shr [data-act="delegate-remove"][data-uid="${BOB}"]`).click();
    await answerDialog(page);
    await waitForToast(page, 'Delegate removed.');
    await page.waitForFunction((uid) => document.querySelector(`.shr [data-act="delegate-remove"][data-uid="${uid}"]`) === null, {}, BOB);
    assert.deepEqual(await delegates(mock), [ALICE]);
    assert.equal((await tiles(page))['Delegates'].value, '1 can send as you');
  });
});

/* ---------- Overview ---------- */

const OVERVIEW_CARDS = ['search', 'volume', 'highlights', 'unread', 'week', 'flagged', 'attachments', 'folders', 'senders', 'weekdays', 'storage', 'contacts', 'calendar', 'tasks'];
const DAYS = 30;

/** Waits until no card is loading and the Refresh button is free again. */
async function overviewLoaded(page) {
  await page.waitForFunction(
    () => {
      const refresh = document.querySelector('.ov-page [data-refresh]');
      return refresh !== null && !refresh.disabled && document.querySelector('.ov-card .ov-state[role="status"]') === null && document.querySelector('.ov-card .ov-chart') !== null;
    },
    { timeout: 30_000 },
  );
}

/** Everything the Overview shows, as data. */
function readOverview(page) {
  return page.evaluate(() => {
    const card = (key) => document.querySelector(`.ov-card[data-card="${key}"]`);
    const number = (node) => (node ? Number(node.textContent.replace(/[^\d.]/g, '')) : null);
    const figure = (key) => number(card(key).querySelector('.ov-figure'));
    const note = (key) => card(key).querySelector('.ov-note')?.textContent.trim() ?? '';
    const chart = card('volume').querySelector('.ov-chart');
    return {
      cards: [...document.querySelectorAll('.ov-card')].map((node) => node.dataset.card),
      labels: [...document.querySelectorAll('.ov-card')].map((node) => node.getAttribute('aria-label')),
      blank: [...document.querySelectorAll('.ov-card')].filter((node) => node.innerText.trim().length < 8).map((node) => node.dataset.card),
      failed: [...document.querySelectorAll('.ov-card .ov-state.error')].map((node) => `${node.closest('.ov-card').dataset.card}: ${node.textContent.trim()}`),
      subtitle: document.querySelector('[data-subtitle]').textContent,
      volume: {
        total: figure('volume'),
        note: note('volume'),
        legend: [...card('volume').querySelectorAll('.ov-legend li')].map((item) => item.textContent.trim()),
        summary: chart.getAttribute('aria-label'),
        width: Number(chart.getAttribute('width')),
        height: Number(chart.getAttribute('height')),
        hostWidth: card('volume').querySelector('[data-chart-host]').clientWidth,
        bars: chart.querySelectorAll('.ov-read, .ov-unread').length,
        axis: [...chart.querySelectorAll('text.ov-axis')].map((label) => label.textContent),
        days: [...chart.querySelectorAll('.ov-point')].map((point) => {
          const counted = /^(\d+) messages? received, (\d+) still unread$/.exec(point.dataset.tipBody);
          return { title: point.dataset.tipTitle, body: point.dataset.tipBody, label: point.getAttribute('aria-label'), total: counted ? Number(counted[1]) : 0, unread: counted ? Number(counted[2]) : 0, bars: point.querySelectorAll('.ov-read, .ov-unread').length, tab: point.getAttribute('tabindex') };
        }),
      },
      highlights: [...card('highlights').querySelectorAll('.ov-sentences li')].map((item) => item.textContent),
      unread: { figure: figure('unread'), note: note('unread'), href: card('unread').querySelector('a').getAttribute('href') },
      week: { figure: figure('week'), note: note('week') },
      flagged: figure('flagged'),
      attachments: { figure: card('attachments').querySelector('.ov-figure')?.textContent ?? '', note: note('attachments') },
      folders: [...card('folders').querySelectorAll('.ov-rank-row')].map((row) => ({ name: row.querySelector('.ov-rank-name').textContent.trim(), total: number(row.querySelector('.ov-rank-numbers > span')), unread: number(row.querySelector('.ov-unread-count')) ?? 0, href: row.getAttribute('href') })),
      senders: [...card('senders').querySelectorAll('.ov-rank-row')].map((row) => ({ email: row.dataset.sender, name: row.querySelector('.ov-rank-name .ov-clip').textContent, count: number(row.querySelector('.ov-rank-numbers > span')) })),
      sendersNote: card('senders').querySelector('.ov-card-head p')?.textContent ?? '',
      weekdays: { cells: [...card('weekdays').querySelectorAll('.ov-cell')].map((cell) => ({ day: cell.querySelector('.ov-cell-day').textContent, value: Number(cell.querySelector('.ov-cell-value').textContent), peak: cell.classList.contains('peak') })), note: note('weekdays') },
      storage: { label: card('storage').querySelector('.ov-card-head p')?.textContent ?? '', meter: Number(card('storage').querySelector('[role="meter"]')?.getAttribute('aria-valuenow')), figure: card('storage').querySelector('.ov-figure')?.textContent ?? '', sidebar: document.querySelector('#storagePanel .storage-label')?.textContent ?? '' },
      contacts: { figure: figure('contacts'), note: note('contacts'), books: [...card('contacts').querySelectorAll('.ov-list li')].map((row) => ({ name: row.querySelector('.ov-clip').textContent, value: row.querySelector('.ov-list-value').textContent })) },
      calendar: { subtitle: card('calendar').querySelector('.ov-card-head p')?.textContent ?? '', days: [...card('calendar').querySelectorAll('.ov-day h3')].map((heading) => heading.textContent), events: [...card('calendar').querySelectorAll('.ov-event')].map((event) => ({ time: event.querySelector('.ov-event-time').textContent, title: event.querySelector('.ov-event-main .ov-clip').textContent, href: event.getAttribute('href') })) },
      tasks: { subtitle: card('tasks').querySelector('.ov-card-head p')?.textContent ?? '', rows: [...card('tasks').querySelectorAll('.ov-task')].map((task) => task.querySelector('.ov-clip').textContent) },
    };
  });
}

/** The same facts worked out from what the mock holds. */
async function mockFacts(mock) {
  const [{ messages }, { components }, { books }] = await Promise.all([mock.state('mail'), mock.state('calendar'), mock.state('contacts')]);
  const inFolder = (folder) => messages.filter((message) => message.folder === folder);
  const inbox = inFolder('INBOX');
  return {
    inbox,
    count: (folder) => inFolder(folder).length,
    unread: inbox.filter((message) => !message.flags.includes('seen')).length,
    flagged: inbox.filter((message) => message.flags.includes('flagged')).length,
    from: (email) => inbox.filter((message) => message.from.email === email).length,
    openTasks: components.filter((component) => component.kind === 'vtodo' && !['completed', 'cancelled'].includes(component.status)).map((task) => task.summary),
    cards: (id) => books.find((book) => book.id === id).cards.filter((card) => card.component !== 'vlist').length,
  };
}

/** Checks that hold for any mailbox: every card drawn with content, and the numbers agreeing with each other and with the mock. */
async function assertOverview(page, mock) {
  const seen = await readOverview(page);
  const facts = await mockFacts(mock);
  assert.deepEqual(seen.cards, OVERVIEW_CARDS);
  assert.deepEqual(seen.failed, [], 'no card failed to load');
  assert.deepEqual(seen.blank, [], 'no card is empty');
  assert.ok(seen.labels.every((label) => label.length > 3));
  assert.match(seen.subtitle, /^.+ to .+\. Updated .+\.$/);

  // Inbox volume: one bar group per day for 30 days, adding up to the figure above the chart.
  const { volume } = seen;
  assert.equal(volume.days.length, DAYS);
  assert.equal(volume.days.reduce((sum, day) => sum + day.total, 0), volume.total, 'the days add up to the total');
  assert.match(volume.note, new RegExp(`^${volume.days.reduce((sum, day) => sum + day.unread, 0)} still unread, [\\d.,]+ a day on average$`));
  assert.ok(volume.total > 0 && volume.total <= facts.inbox.length);
  assert.ok(volume.bars >= volume.days.filter((day) => day.total > 0).length && volume.bars > 0, 'days with mail have bars');
  assert.ok(volume.days.every((day) => (day.total > 0) === (day.bars > 0)), 'a bar for every day with mail and none for an empty day');
  assert.ok(volume.days.every((day) => day.label.startsWith(`${day.title}: `)), 'every day has a description');
  assert.deepEqual(volume.days.map((day) => day.tab).filter((tab) => tab === '0').length, 1, 'one tab stop for the chart');
  assert.match(volume.summary, /^Messages received per day in your inbox, .+ to .+\. \d+ messages in total, \d+ still unread\. The busiest day was .+ with \d+ messages?\.$/);
  assert.deepEqual(volume.legend, ['Still unread', 'Read']);
  assert.ok(volume.axis.length >= 5, 'axis labels');
  assert.ok(volume.width <= volume.hostWidth, `the chart (${volume.width}px) fits its card (${volume.hostWidth}px)`);

  // Unread, flagged and attachments.
  assert.equal(seen.unread.figure, facts.unread, 'unread count agrees with the mock');
  assert.equal(seen.unread.note, `of ${facts.inbox.length.toLocaleString('en-US')} messages`);
  assert.equal(seen.unread.href, '#/mail/INBOX');
  assert.equal(seen.flagged, facts.flagged, 'flagged count agrees with the mock');
  const latest = Math.min(200, facts.inbox.length);
  assert.match(seen.attachments.figure, /^\d+%$/);
  assert.match(seen.attachments.note, new RegExp(`^\\d+ of your latest ${latest} messages$`));
  assert.equal(seen.week.figure, volume.days.slice(-7).reduce((sum, day) => sum + day.total, 0), 'the last seven days of the chart');
  assert.match(seen.week.note, /^(Same as|\d+ (more|fewer) than) the 7 days before$/);
  assert.equal(seen.highlights[0], facts.unread === 0 ? 'Your inbox has no unread messages.' : `${facts.unread} ${facts.unread === 1 ? 'message is' : 'messages are'} unread in your inbox.`);
  assert.ok(seen.highlights.length >= 2 && seen.highlights.length <= 5);

  // Messages per folder, largest first.
  const folder = (name) => seen.folders.find((row) => row.name === name);
  assert.deepEqual([folder('Inbox').total, folder('Inbox').unread, folder('Inbox').href], [facts.inbox.length, facts.unread, '#/mail/INBOX']);
  for (const [name, path] of [['Sent', 'Sent'], ['Archive', 'Archive'], ['Trash', 'Trash'], ['Drafts', 'Drafts']]) assert.equal(folder(name).total, facts.count(path), `${name} count agrees with the mock`);
  assert.deepEqual(seen.folders.map((row) => row.total), seen.folders.map((row) => row.total).sort((a, b) => b - a), 'folders are ranked by size');

  // Top senders.
  assert.ok(seen.senders.length >= 3 && seen.senders.length <= 5);
  assert.deepEqual(seen.senders.map((row) => row.count), seen.senders.map((row) => row.count).sort((a, b) => b - a));
  assert.ok(seen.senders.every((row) => row.email.includes('@') && row.name.length > 0 && row.count > 0));
  assert.equal(seen.sendersNote, `Among your latest ${latest} inbox messages`);

  // Busiest weekday.
  assert.equal(seen.weekdays.cells.length, 7);
  assert.equal(new Set(seen.weekdays.cells.map((cell) => cell.day)).size, 7);
  const [peak] = seen.weekdays.cells.filter((cell) => cell.peak);
  assert.equal(peak.value, Math.max(...seen.weekdays.cells.map((cell) => cell.value)));
  assert.match(seen.weekdays.note, /^\w+day is the busiest, with [\d.]+ messages on average\.$/);

  // Storage, as in the sidebar.
  assert.equal(seen.storage.label, seen.storage.sidebar);
  assert.match(seen.storage.label, /^[\d.]+ MB of [\d.]+ MB used$/);
  assert.ok(seen.storage.meter > 0 && seen.storage.meter <= 100);
  assert.equal(seen.storage.figure, `${seen.storage.meter}%`);

  // Address books.
  const book = (name) => seen.contacts.books.find((row) => row.name === name);
  assert.equal(Number(book('Personal Address Book').value), facts.cards('personal'));
  assert.equal(Number(book('Work contacts').value), facts.cards('work'));
  const counted = seen.contacts.books.filter((row) => /^\d+$/.test(row.value));
  assert.equal(seen.contacts.figure, counted.reduce((sum, row) => sum + Number(row.value), 0));
  assert.equal(seen.contacts.note, `contacts in ${counted.length} address books`);

  // The next 14 days and open tasks.
  const events = Number(/^(\d+) events? in the next 14 days$/.exec(seen.calendar.subtitle)?.[1]);
  assert.ok(events >= seen.calendar.events.length && seen.calendar.events.length > 0, seen.calendar.subtitle);
  assert.ok(seen.calendar.days.length > 0 && seen.calendar.days.length <= 14);
  assert.ok(seen.calendar.events.every((event) => event.title.length > 0 && /^(All day|\d{1,2}:\d{2}( [AP]M)?)$/.test(event.time) && /^#\/calendar\/day\/\d{8}$/.test(event.href)), JSON.stringify(seen.calendar.events));
  assert.equal(seen.tasks.subtitle, `${facts.openTasks.length} open tasks`, 'open tasks agree with the mock');
  assert.ok(seen.tasks.rows.length > 0 && seen.tasks.rows.every((title) => facts.openTasks.includes(title)), JSON.stringify(seen.tasks.rows));
  return { seen, facts };
}

suite('Overview of a large mailbox', { env: { MOCK_BIGMAILBOX: '1' } }, (scenario) => {
  scenario('every card is drawn from what the mail server holds, the chart explains each day on hover and with the keyboard, and Refresh picks up new mail', { route: '#/overview' }, async ({ page, guard, mock, checkLayout }) => {
    await overviewLoaded(page);
    const { seen, facts } = await assertOverview(page, mock);
    assert.ok(facts.inbox.length > 200, 'a dense mailbox');
    assert.equal(seen.volume.height, 264);
    await checkLayout();
    assert.deepEqual(await sidewaysScroll(page, '.ov-page'), []);

    // Hovering a day shows what happened that day, inside the chart.
    const busiest = seen.volume.days.reduce((best, day, index) => (day.total > seen.volume.days[best].total ? index : best), 0);
    const hit = await page.$(`.ov-chart .ov-point:nth-of-type(${busiest + 1}) .ov-hit`);
    await hit.hover();
    await page.waitForFunction(() => document.querySelector('.ov-tip')?.hidden === false);
    assert.deepEqual(await page.$eval('.ov-tip', (tip) => [tip.querySelector('b').textContent, tip.querySelector('span').textContent]), [seen.volume.days[busiest].title, seen.volume.days[busiest].body]);
    const tip = await page.$eval('.ov-tip', (node) => {
      const box = node.getBoundingClientRect();
      const host = node.closest('[data-chart-host]').getBoundingClientRect();
      return { inside: box.left >= host.left - 1 && box.right <= host.right + 1, role: node.getAttribute('role') };
    });
    assert.deepEqual(tip, { inside: true, role: 'status' });
    await checkLayout();
    await page.mouse.move(5, 5);
    await page.waitForFunction(() => document.querySelector('.ov-tip')?.hidden === true);

    // The chart is one tab stop; the arrow keys walk the days.
    await page.$eval('.ov-chart .ov-point[tabindex="0"]', (point) => point.focus());
    await page.waitForFunction(() => document.querySelector('.ov-tip')?.hidden === false);
    assert.equal(await page.$eval('.ov-tip b', (node) => node.textContent), seen.volume.days.at(-1).title);
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction((title) => document.querySelector('.ov-tip b')?.textContent === title, {}, seen.volume.days.at(-2).title);
    await page.keyboard.press('Home');
    await page.waitForFunction((title) => document.querySelector('.ov-tip b')?.textContent === title, {}, seen.volume.days[0].title);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('.ov-tip')?.hidden === true);

    // New mail arrives; the page keeps what it has until Refresh.
    await mock.action('deliver', { count: 3, name: 'Overview Probe', subject: 'Refresh should count this' });
    const asked = guard.requests().length;
    await page.locator('.ov-page [data-refresh]').click();
    await page.waitForFunction((expected) => Number(document.querySelector('.ov-card[data-card="unread"] .ov-figure')?.textContent) === expected, {}, facts.unread + 3);
    await overviewLoaded(page);
    assert.ok(guard.requests().slice(asked).filter((line) => line === 'POST /api/sogo/me/Mail/0/folderINBOX/view').length >= DAYS, 'Refresh asked the mail server again for every day');
    const after = await assertOverview(page, mock);
    assert.equal(after.seen.volume.total, seen.volume.total + 3);
    assert.equal(after.seen.volume.days.at(-1).total, seen.volume.days.at(-1).total + 3, 'the new mail is on today');
    assert.equal(after.seen.week.figure, seen.week.figure + 3);
    assert.equal(after.seen.folders.find((row) => row.name === 'Inbox').total, facts.inbox.length + 3);
    await checkLayout();

    // A folder row opens that folder.
    await page.locator('.ov-card[data-card="folders"] .ov-rank-row[href="#/mail/Archive"]').click();
    await page.waitForSelector('.mail-workspace[aria-label="Archive messages"]');
  });

  scenario('on a phone the Overview fits the screen without sideways scrolling', { viewport: PHONE, route: '#/overview' }, async ({ page, mock, checkLayout }) => {
    await overviewLoaded(page);
    const { seen } = await assertOverview(page, mock);
    assert.equal(seen.volume.height, 208, 'the chart is drawn at its small size');
    await checkLayout();
    assert.deepEqual(await sidewaysScroll(page, '.ov-page'), []);
    await page.$eval('.ov-card[data-card="tasks"]', (card) => card.scrollIntoView());
    await checkLayout();
  });
});

suite('A plain mailbox', {}, (scenario) => {
  scenario('the Overview draws every card for the seeded mailbox, and its numbers agree with the mail server', { route: '#/overview' }, async ({ page, mock, checkLayout }) => {
    await overviewLoaded(page);
    const { seen, facts } = await assertOverview(page, mock);
    // Fewer than 200 messages: every inbox message is counted, so each sender's number can be checked.
    assert.ok(facts.inbox.length < 200);
    for (const sender of seen.senders) assert.equal(sender.count, facts.from(sender.email), `messages from ${sender.email}`);
    assert.equal(seen.volume.total, facts.inbox.length, 'the whole seeded inbox arrived in the last 30 days');
    await checkLayout();
    assert.deepEqual(await sidewaysScroll(page, '.ov-page'), []);
  });

  scenario('Sharing and delegation says so when nothing is shared, before and after the scan', async ({ page, mock, open, checkLayout }) => {
    await openSharing(page, open);
    const glance = await tiles(page);
    assert.deepEqual(glance['Shared with me'], { value: '0 mail folders, 1 calendar, 0 address books', detail: 'Shared with you by other people.' });
    assert.deepEqual(glance['Delegates'], { value: '1 can send as you', detail: 'You are not a delegate for anyone.' });
    assert.match(await part(page, 'mail'), /Nobody has shared a mailbox or folder with you\. When someone does, it appears here\./);
    assert.equal(await exists(page, '.shr [data-part="mail"] .shr-group'), false);
    assert.equal(await part(page, 'books'), 'No address books shared with you yet.');
    assert.match(await part(page, 'delegation'), /People you can send as\s+Nobody has made you a delegate\./);
    assert.match(await part(page, 'visibility'), /^Press Scan my folders under Shared by me to see who can read your mail folders\./);
    assert.equal(await part(page, 'scan-results'), '');
    await checkLayout();

    const total = await startScan(page);
    await scanFinished(page);
    await waitForToast(page, `Scan finished: ${total} checked.`);
    assert.deepEqual(Object.keys((await mock.state('mail')).acls), [], 'the mock shares no mail folder');
    const cards = await scanCards(page);
    assert.deepEqual(Object.keys(cards).filter((key) => key.startsWith('mail:')), []);
    assert.equal(await exists(page, '.shr [aria-label="Grants to review"], .shr [aria-label="Folders that could not be read"]'), false);
    const after = await tiles(page);
    assert.deepEqual(after['Open to many people'], { value: 'Nothing found', detail: 'No folder is open to all users or the internet.' });
    assert.equal(await page.$eval('.shr .shr-tile.is-ok .shr-tile-label', (node) => node.textContent), 'Open to many people');
    assert.match(await part(page, 'visibility'), /^No other person can read your mail folders\.$/m);
    assert.match(await part(page, 'scan-results'), new RegExp(`${total - Object.keys(cards).length} other items are not shared with anyone\\.`));
    await checkLayout();
  });
});
