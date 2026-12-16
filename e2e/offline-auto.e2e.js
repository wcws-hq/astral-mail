/**
 * Offline reading turned on for a person who never chose (OFFLINE_AUTO_ENABLE=true, set for this file only). Not covered: a second browser profile or a shared computer.
 */
import assert from 'node:assert/strict';
import { waitForToast } from './lib/app.js';
import { suite } from './lib/harness.js';
import { until } from './lib/wait.js';

const OFFLINE_CARD = '#/settings/offline';
const SETTINGS_KEY = 'astral.offline.v1';

suite('Offline reading by default', { env: { OFFLINE_AUTO_ENABLE: 'true' } }, (scenario) => {
  scenario('the first sign-in turns offline reading and Open mail faster on and says so; a later off stays off', async ({ page, open }) => {
    await waitForToast(page, 'Recent mail is kept encrypted on this device so it opens faster, even after you sign out. Turn it off in Settings, Offline, if this is a shared computer.');
    await open(OFFLINE_CARD);
    await page.waitForSelector('#offlineToggle:checked:not([disabled])');
    assert.equal(await page.$eval('#offlineFast', (input) => input.checked), true);
    const choice = await page.evaluate((key) => Object.values(JSON.parse(localStorage.getItem(key) ?? '{}').users ?? {})[0], SETTINGS_KEY);
    assert.deepEqual(choice, { enabled: true, fast: true });

    await page.locator('#offlineToggle').click();
    await waitForToast(page, 'Offline reading is off and saved mail was erased.');
    await page.reload({ waitUntil: 'load' });
    await open(OFFLINE_CARD);
    await page.waitForSelector('#offlineToggle:not(:checked):not([disabled])');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.toast')].some((toast) => toast.textContent.includes('kept encrypted'))), false, 'no second notice');
  });

  scenario('with Open mail faster on, read messages of the folder are saved ahead of time and unread ones are left alone, because the mail server marks a message read as it serves it', async ({ page, open }) => {
    await open('#/mail/INBOX');
    await page.waitForSelector('#mailList .mail-row');
    const rows = () => page.$$eval('#mailList .mail-row', (nodes) => nodes.slice(0, 8).map((node) => node.classList.contains('unread')));
    const before = await rows();
    const readFirst = before.filter((unread) => !unread).length;
    const messagesSaved = () =>
      page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
          const request = indexedDB.open('astral-offline');
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        try {
          const meta = await new Promise((resolve, reject) => {
            const request = db.transaction('meta').objectStore('meta').getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          return meta.flat().filter((entry) => entry.kind === 'message').length;
        } finally {
          db.close();
        }
      });
    // Eight messages, 400 ms apart: give the background saving time to finish before looking.
    await until(async () => (await messagesSaved()) === readFirst, { message: `${readFirst} read messages should be saved ahead, found ${await messagesSaved()}` });
    await new Promise((resolve) => setTimeout(resolve, 4000));
    assert.equal(await messagesSaved(), readFirst, 'only the read ones were saved ahead');
    assert.deepEqual(await rows(), before, 'no unread message was marked read by saving ahead');
  });
});
