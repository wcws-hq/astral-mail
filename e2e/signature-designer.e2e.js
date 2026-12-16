/**
 * Signature designs: made in the designer (a logo is uploaded and shrunk in the browser, hosted by the server), picked in
 * the composer for one message, sent, and listed in Settings. What is checked is what a mail program receives: tables
 * with inline styles survive the composer, the pictures are plain https addresses anyone can fetch (never data: URLs,
 * which Gmail and others refuse), and the sent message holds no script or style sheet.
 *
 * Not covered: how Gmail, Outlook or Apple Mail draw the result. No test here can open them.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { waitForToast } from './lib/app.js';
import { suite } from './lib/harness.js';

const SIGNATURE_HTML = '--&nbsp;<br>Best,<br>Demo User<br><b>Astral Studio</b>';

/** A PNG of `width` x `height` pixels in one colour, made here so the test needs no picture file. */
function png(width, height, [red, green, blue]) {
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) row.set([red, green, blue], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const press = (page, selector) => page.locator(selector).click();
const editorHtml = (page) => page.$eval('#composeEditor', (editor) => editor.innerHTML);

suite('Signature designs', {}, (scenario) => {
  scenario('a design with an uploaded logo is picked in the composer, sent, and listed in Settings', async ({ page, guard, mock, stack, open }) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'astral-signature-'));
    try {
      const logo = path.join(directory, 'logo.png');
      await writeFile(logo, png(600, 300, [200, 30, 60]));

      await open('#/compose');
      await page.waitForSelector('#composeEditor');
      assert.ok((await editorHtml(page)).includes(SIGNATURE_HTML), 'the identity signature starts in the message');

      // ---- design one, from the composer ----
      await press(page, '#signatureButton');
      await press(page, '#signaturePopover [data-new-design]');
      await page.waitForSelector('.sig-designer');
      assert.equal(await page.$eval('#sig-person', (input) => input.value), 'Demo User', 'it starts from the sender\'s name');
      await page.type('#sig-title', 'Founder');
      await page.type('#sig-company', 'Astral Studio');
      await page.type('#sig-website', 'astral.example');
      await page.type('#sig-phone', '+1 709 555 0100');
      await page.type('[data-social="linkedin"]', 'linkedin.com/company/astral');
      await (await page.$('[data-file="logo"]')).uploadFile(logo);
      await page.waitForSelector('[data-picture="logo"] img');
      await page.locator('.sig-card:has(input[value="signoff"])').click();
      await page.waitForFunction(() => document.querySelector('[data-preview] img[src*="/sig/i/"]')?.complete === true && document.querySelector('[data-preview] img[src*="/sig/i/"]').naturalWidth > 0);
      const previewImages = await page.$$eval('[data-preview] img', (images) => images.map((image) => ({ src: image.src, loaded: image.naturalWidth > 0 })));
      assert.ok(previewImages.length >= 2, 'the logo and the network icon');
      assert.ok(previewImages.every((image) => image.loaded), `every picture of the preview loads: ${JSON.stringify(previewImages)}`);
      assert.ok(previewImages.every((image) => image.src.startsWith(`${stack.baseUrl}/sig/`)));
      await press(page, '.modal-panel .form-actions .primary');
      await page.waitForFunction(() => document.querySelector('.sig-designer') === null);

      // ---- the message now carries the design, laid out, with its pictures ----
      const designed = await editorHtml(page);
      assert.ok(!designed.includes('Best,'), 'the identity signature was replaced');
      assert.match(designed, /<table[^>]*style="border-collapse:collapse/, 'the layout survives the composer');
      assert.match(designed, /<img[^>]*src="[^"]*\/sig\/i\/[0-9a-f]{32}\.png"/);
      assert.ok(designed.includes('Astral Studio'));
      const loaded = await page.$$eval('#composeEditor img', (images) => images.map((image) => image.naturalWidth > 0));
      assert.ok(loaded.length > 0 && loaded.every(Boolean), 'the editor shows the pictures instead of placeholders');

      // ---- switch back and forth ----
      await press(page, '#signatureButton');
      await press(page, '#signaturePopover [data-pick="identity"]');
      await page.waitForFunction((html) => document.querySelector('#composeEditor').innerHTML.includes(html), {}, SIGNATURE_HTML);
      assert.ok(!(await editorHtml(page)).includes('<table'), 'the design is gone');
      await press(page, '#signatureButton');
      await press(page, '#signaturePopover .sig-choice');
      await page.waitForFunction(() => document.querySelector('#composeEditor table') !== null);
      assert.ok(!(await editorHtml(page)).includes('Best,'));
      await press(page, '#signatureButton');
      await press(page, '#signaturePopover [data-pick="none"]');
      await page.waitForFunction(() => document.querySelector('#composeEditor table') === null);
      assert.ok(!(await editorHtml(page)).includes('Demo User<br>'), 'no signature at all');
      await press(page, '#signatureButton');
      await press(page, '#signaturePopover .sig-choice');
      await page.waitForFunction(() => document.querySelector('#composeEditor table') !== null);

      // ---- send it ----
      const subject = 'Signature check';
      await page.type('#composeSubject', subject);
      await page.locator('#composeTo').fill('olivia@layers.test');
      await page.keyboard.press('Enter');
      await page.select('#composeUndo', '0');
      await press(page, '#sendButton');
      await waitForToast(page, 'Message sent');
      const sent = await mock.waitFor('mail', (state) => state.messages.find((message) => message.folder === 'Sent' && message.subject === subject));
      assert.match(sent.html, /<table[^>]*style="border-collapse:collapse/);
      assert.doesNotMatch(sent.html, /data:|<script|<style|<svg|position\s*:/i);
      const address = /<img[^>]*src="([^"]*\/sig\/i\/[0-9a-f]{32}\.png)"/.exec(sent.html)?.[1];
      assert.ok(address, 'the sent message points at the hosted logo');

      // ---- anyone can fetch the picture, with no session ----
      const picture = await fetch(address);
      assert.equal(picture.status, 200);
      assert.equal(picture.headers.get('content-type'), 'image/png');
      assert.equal(picture.headers.get('cross-origin-resource-policy'), 'cross-origin');
      assert.equal(picture.headers.get('set-cookie'), null);
      const icon = await fetch(`${stack.baseUrl}/sig/icons/sq-linkedin.png`);
      assert.equal(icon.status, 200);

      // ---- the Sent folder shows the same message: a table with its pictures sized and described (the reader holds remote pictures back until the person allows them) ----
      await open(`#/mail/Sent/${sent.uid}`);
      await page.waitForFunction(() => document.querySelector('#view iframe.mail-frame')?.srcdoc.includes('<table'));
      const drawn = await page.$eval('#view iframe.mail-frame', (frame) => {
        const document = new DOMParser().parseFromString(frame.srcdoc, 'text/html');
        return { tables: document.querySelectorAll('table').length, images: [...document.querySelectorAll('img')].map((image) => ({ width: image.getAttribute('width'), height: image.getAttribute('height'), alt: image.getAttribute('alt') })) };
      });
      assert.ok(drawn.tables > 0, 'the layout is a table');
      assert.ok(drawn.images.length >= 2 && drawn.images.every((image) => image.width && image.height && image.alt), `every picture has a size and a description: ${JSON.stringify(drawn.images)}`);

      // ---- and Settings lists the design ----
      await open('#/settings/accounts');
      await page.waitForSelector('[data-part="designs"] .row-item');
      const rows = await page.$$eval('[data-part="designs"] .row-item .row-main', (nodes) => nodes.map((node) => node.textContent.trim().replace(/\s+/g, ' ')));
      assert.deepEqual(rows, ['My signatureSign-off · Demo User']);

      // ---- the picture is listed with the design that uses it, and deleting it removes it for good ----
      await page.waitForSelector('[data-part="pictures"] .row-item');
      assert.match(await page.$eval('[data-part="pictures"] .row-main', (node) => node.textContent), /Used in My signature/);
      await press(page, '[data-action="deletePicture"]');
      await page.waitForSelector('#modalRoot .modal-panel .form-actions .danger');
      await press(page, '#modalRoot .modal-panel .form-actions .danger');
      await page.waitForSelector('[data-part="pictures"] .row-item', { hidden: true });
      assert.equal((await fetch(address)).status, 404, 'the public address stops working');
      assert.equal((await fetch(`${stack.baseUrl}/sig/icons/sq-linkedin.png`)).status, 200, 'the fixed icons are not the person\'s to delete');
      assert.deepEqual(guard.problems(), []);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
