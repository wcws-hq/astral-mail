import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { pngBytes, sampleDocx, sampleOdp, sampleOds, sampleOdt, samplePptx, sampleXls } from '../../dev/mock/office-samples.ts';
import { sampleXlsx } from '../../dev/mock/sheet-samples.ts';
import { buildZip } from '../../dev/mock/zip-build.ts';
import { readWholeFile } from '../../web/js/views/mail/file-load.js';
import { CALL_TIMEOUT_MS, openInWorker } from '../../web/js/views/mail/office-client.js';
import {
  IMAGE_LIMITS,
  addText,
  cleanAlt,
  cleanText,
  createImageLoader,
  imageTypeOf,
  isLegacyContainer,
  listLabel,
  newParagraph,
  numberText,
  paragraphText,
  resolvePart,
  safeLink,
  spanOf,
} from '../../web/js/views/mail/office-model.js';
import { openOffice } from '../../web/js/views/mail/office-open.js';
import { PreviewError } from '../../web/js/views/mail/table-model.js';
import { openZip } from '../../web/js/views/mail/zip-read.js';

const bytes = (buffer) => new Uint8Array(buffer);
const rejects = (promise, pattern) => assert.rejects(promise, (error) => error instanceof PreviewError && pattern.test(error.message), String(pattern));

describe('links, text and pictures', () => {
  it('keeps only http, https and mailto links, and nothing with a space, a control character or a huge length', () => {
    for (const good of ['https://example.com/a?b=c#d', 'http://example.com', 'mailto:me@example.com', ' https://example.com ', 'HTTPS://EXAMPLE.COM']) assert.ok(safeLink(good) !== '', good);
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'data:text/html,<script>', 'vbscript:x', 'file:///etc/passwd', 'ftp://x', '//example.com', '/relative', 'https://a b', 'https://a\u0000b', 'https://a\nb', 'https://', '', null, undefined, `https://example.com/${'a'.repeat(2000)}`]) assert.equal(safeLink(bad), '', String(bad));
  });

  it('removes controls and bidirectional overrides but keeps a tab, accents, CJK and emoji', () => {
    assert.equal(cleanText('a\u0000b\u0007c\u202Ed\u202Ae\u2066f\u2069g\th é 東京 😀\u200Dx'), 'abcdefg\th é 東京 😀\u200Dx');
    assert.equal(cleanAlt(`x\u202E${'y'.repeat(500)}`).length, 200);
    assert.equal(cleanAlt(null), '');
  });

  it('knows a picture by its first bytes', () => {
    assert.equal(imageTypeOf(pngBytes()), 'image/png');
    assert.equal(imageTypeOf(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
    assert.equal(imageTypeOf(Buffer.from('GIF89a....')), 'image/gif');
    assert.equal(imageTypeOf(Buffer.from('GIF87a....')), 'image/gif');
    assert.equal(imageTypeOf(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')])), 'image/webp');
    for (const other of ['<svg xmlns="http://www.w3.org/2000/svg"/>', '<html>', 'BM....', 'RIFF....WAVEfmt ', '%PDF-1.4', '', 'GIF']) assert.equal(imageTypeOf(Buffer.from(other)), null, other);
    assert.equal(imageTypeOf(Uint8Array.from([0x89, 0x50, 0x4e, 0x47])), null, 'a PNG that is cut inside its signature');
  });

  it('joins neighbouring runs that look the same, and only those', () => {
    const paragraph = newParagraph();
    addText(paragraph, 'a');
    addText(paragraph, 'b', {});
    addText(paragraph, 'c', { bold: true });
    addText(paragraph, 'd', { bold: true });
    addText(paragraph, 'e', { bold: true, link: 'https://x.example' });
    addText(paragraph, '', { italic: true });
    addText(paragraph, '\u0000', { italic: true });
    assert.deepEqual(paragraph.runs, [{ text: 'ab' }, { text: 'cd', bold: true }, { text: 'e', bold: true, link: 'https://x.example' }]);
    assert.equal(paragraphText(paragraph), 'abcde');
  });

  it('writes numbers as letters, roman numerals and decimals, and lists with a bullet that changes with depth', () => {
    assert.deepEqual([1, 2, 26, 27, 28, 52, 53, 702, 703].map((n) => numberText(n, 'lowerLetter')), ['a', 'b', 'z', 'aa', 'ab', 'az', 'ba', 'zz', 'aaa']);
    assert.equal(numberText(3, 'upperLetter'), 'C');
    assert.deepEqual([1, 4, 9, 14, 40, 90, 400, 1994, 3999].map((n) => numberText(n, 'lowerRoman')), ['i', 'iv', 'ix', 'xiv', 'xl', 'xc', 'cd', 'mcmxciv', 'mmmcmxcix']);
    assert.equal(numberText(12, 'upperRoman'), 'XII');
    assert.equal(numberText(4000, 'lowerRoman'), '4000');
    assert.equal(numberText(7, 'chineseCounting'), '7');
    assert.equal(numberText(-3), '1');
    assert.equal(listLabel(true, 0, 3), '3.');
    assert.deepEqual([0, 1, 2, 3, 9].map((level) => listLabel(false, level, 1)), ['\u2022', '\u25E6', '\u25AA', '\u25AA', '\u25AA']);
  });

  it('reads table spans as whole numbers from 1 to 64', () => {
    assert.deepEqual([undefined, '', '0', '-3', 'x', '1', '2', '2.9', '64', '65', '1000000'].map(spanOf), [1, 1, 1, 1, 1, 1, 2, 2, 64, 64, 64]);
  });

  it('resolves part names inside the zip and refuses to leave it', () => {
    assert.equal(resolvePart('word/', 'media/a.png'), 'word/media/a.png');
    assert.equal(resolvePart('ppt/slides/', '../media/a.png'), 'ppt/media/a.png');
    assert.equal(resolvePart('word/', '/custom/a.png'), 'custom/a.png');
    assert.equal(resolvePart('word/', './x//y.png'), 'word/x/y.png');
    assert.equal(resolvePart('word/', '../../a.png'), null);
    assert.equal(resolvePart('', '../a.png'), null);
    assert.equal(resolvePart('word/', 'a/../../../b.png'), null);
  });

  it('recognises an old Office container by its first bytes', () => {
    assert.equal(isLegacyContainer(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])), true);
    assert.equal(isLegacyContainer(Uint8Array.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0])), false);
    assert.equal(isLegacyContainer(new Uint8Array(3)), false);
  });
});

describe('the picture loader', () => {
  const zipWith = (parts) => openZip(bytes(buildZip(Object.entries(parts).map(([name, data]) => ({ name, data })))));
  const png = pngBytes(8, 8);

  it('loads each picture once, shares its bytes, and counts what it left out', async () => {
    const loader = createImageLoader(zipWith({ 'a.png': png, 'b.txt': Buffer.from('not a picture at all'), 'tiny.png': Buffer.from('x') }));
    const first = await loader.load('a.png', 'one', 10);
    const again = await loader.load('a.png', 'two', 20);
    assert.deepEqual([first.alt, first.width, again.alt, again.width], ['one', 10, 'two', 20]);
    assert.equal(first.bytes, again.bytes);
    assert.equal(await loader.load('b.txt', '', 0), null);
    assert.equal(await loader.load('b.txt', '', 0), null);
    assert.equal(await loader.load('tiny.png', '', 0), null);
    assert.equal(await loader.load('missing.png', '', 0), null);
    assert.equal(await loader.load(null, '', 0), null);
    assert.equal(await loader.load(undefined, '', 0), null);
    assert.equal(loader.skipped, 6);
  });

  it('keeps within the count, size and total budgets', async () => {
    const parts = {};
    for (let index = 0; index < 5; index += 1) parts[`p${index}.png`] = Buffer.concat([png, Buffer.alloc(1000 * (index + 1), 1)]);
    const loader = createImageLoader(zipWith(parts), { maxBytes: 3500, maxCount: 3, maxTotal: 6000 });
    const results = [];
    for (let index = 0; index < 5; index += 1) results.push(await loader.load(`p${index}.png`, '', 0));
    assert.deepEqual(results.map((entry) => entry !== null), [true, true, false, false, false], 'a total of 6000 is passed by the third, and the count ends it anyway');
    assert.equal(IMAGE_LIMITS.maxCount, 60);
  });
});

describe('reading a whole file', () => {
  const responseOf = (body, headers = {}) => new Response(body, { headers });

  it('returns the bytes, and refuses an empty file and one that is too big, by the header or by the bytes', async () => {
    assert.deepEqual([...await readWholeFile(responseOf(Uint8Array.from([1, 2, 3])), 10)], [1, 2, 3]);
    await rejects(readWholeFile(responseOf(''), 10), /empty/);
    await rejects(readWholeFile(responseOf('x', { 'content-length': '11' }), 10), /larger than the 0 MB|larger than the/);
    await rejects(readWholeFile(responseOf(new Uint8Array(11)), 10), /larger than the/);
    assert.equal((await readWholeFile(responseOf(new Uint8Array(10)), 10)).length, 10);
    await rejects(readWholeFile(responseOf(new Uint8Array(3 * 1024 * 1024)), 2 * 1024 * 1024), /larger than the 2 MB/);
  });
});

describe('openOffice', () => {
  it('gives each kind the shape it is drawn with', async () => {
    const sheets = await Promise.all([['xlsx', sampleXlsx()], ['xls', sampleXls()], ['ods', sampleOds()]].map(async ([kind, file]) => [kind, await openOffice(kind, bytes(file))]));
    for (const [kind, book] of sheets) assert.deepEqual([kind, book.type, book.sheets.length, (await book.readSheet(0)).rows.length > 2], [kind, 'sheets', 2, true]);
    for (const [kind, file] of [['docx', sampleDocx()], ['odt', sampleOdt()]]) {
      const document = await openOffice(kind, bytes(file));
      assert.deepEqual([kind, document.type, document.blocks.length > 5, document.cut], [kind, 'document', true, false]);
    }
    for (const [kind, file, count] of [['pptx', samplePptx(), 3], ['odp', sampleOdp(), 2]]) {
      const deck = await openOffice(kind, bytes(file));
      assert.deepEqual([kind, deck.type, deck.count], [kind, 'slides', count]);
      assert.ok((await deck.readSlide(0)).blocks.length > 0);
    }
  });

  it('refuses a kind it does not know, and a file that is not the kind it was opened as', async () => {
    await rejects(openOffice('doc', new Uint8Array(10)), /cannot be previewed here/);
    await rejects(openOffice('docx', bytes(sampleOds())), /not a valid \.docx|document\.xml|missing a part|not a valid/);
    await rejects(openOffice('pptx', bytes(sampleDocx())), /no slides/);
    await rejects(openOffice('ods', bytes(sampleOdt())), /not a valid \.ods/);
  });
});

/** A stand-in for the browser's Worker that runs the real worker module (office-worker.js) in this process, one message at a time. */
describe('the worker client', () => {
  const originalWorker = globalThis.Worker;
  const originalSelf = globalThis.self;
  let workerListener = null;
  let current = null;

  class FakeWorker {
    constructor(url, options) {
      this.url = String(url);
      this.options = options;
      this.listeners = { message: [], error: [] };
      this.terminated = false;
      current = this;
      FakeWorker.created.push(this);
      if (FakeWorker.mode === 'fail') queueMicrotask(() => this.emit('error', { preventDefault() {} }));
    }

    addEventListener(type, listener) {
      this.listeners[type].push(listener);
    }

    emit(type, event) {
      for (const listener of this.listeners[type]) listener(event);
    }

    postMessage(data) {
      if (this.terminated || FakeWorker.mode === 'silent' || FakeWorker.mode === 'fail') return;
      queueMicrotask(() => workerListener({ data }));
    }

    terminate() {
      this.terminated = true;
    }
  }
  FakeWorker.created = [];
  FakeWorker.mode = 'real';

  beforeEach(async () => {
    FakeWorker.created = [];
    FakeWorker.mode = 'real';
    globalThis.Worker = FakeWorker;
    globalThis.self = {
      addEventListener(type, listener) {
        if (type === 'message') workerListener = listener;
      },
      postMessage(message) {
        const worker = current;
        if (worker !== null && !worker.terminated) queueMicrotask(() => worker.emit('message', { data: message }));
      },
    };
    await import(`../../web/js/views/mail/office-worker.js?run=${Math.random()}`);
  });

  afterEach(() => {
    globalThis.Worker = originalWorker;
    globalThis.self = originalSelf;
    mock.timers.reset();
  });

  it('starts a module worker next to the client and reads a workbook, one sheet at a time', async () => {
    const book = await openInWorker('xlsx', bytes(sampleXlsx()));
    assert.match(FakeWorker.created[0].url, /\/office-worker\.js$/);
    assert.deepEqual(FakeWorker.created[0].options, { type: 'module' });
    assert.equal(book.type, 'sheets');
    assert.deepEqual(book.sheets, [{ name: 'Sales' }, { name: 'People' }]);
    assert.equal((await book.readSheet(1)).rows[0][0], 'Name');
    await rejects(book.readSheet(9), /not in the file/);
    book.destroy();
    assert.equal(FakeWorker.created[0].terminated, true);
  });

  it('reads a document whole and a presentation slide by slide, with pictures coming back as bytes', async () => {
    const document = await openInWorker('docx', bytes(sampleDocx()));
    assert.equal(document.type, 'document');
    const picture = document.blocks.find((block) => block.type === 'p' && block.runs.some((entry) => entry.image)).runs[0].image;
    assert.ok(picture.bytes instanceof Uint8Array);
    assert.equal(picture.type, 'image/png');
    const deck = await openInWorker('pptx', bytes(samplePptx()));
    assert.deepEqual([deck.type, deck.count], ['slides', 3]);
    assert.equal((await deck.readSlide(1)).title, 'Goals');
    deck.destroy();
  });

  it('turns a file it refuses into a PreviewError with the same message, and any other failure into a plain Error', async () => {
    await rejects(openInWorker('docx', bytes(Buffer.from('not a zip'))), /not a valid \.docx/);
    assert.equal(FakeWorker.created[0].terminated, true, 'a file that cannot be opened does not keep its worker');
    await assert.rejects(openInWorker('xlsx', undefined), (error) => !(error instanceof PreviewError) && error instanceof Error);
    assert.equal(FakeWorker.created[1].terminated, true);
    const book = await openInWorker('xlsx', bytes(sampleXlsx()));
    await assert.rejects(book.readSlide(0), (error) => error instanceof PreviewError && /not something this file has/.test(error.message));
  });

  it('stops the worker and says the file took too long when it does not answer', async () => {
    FakeWorker.mode = 'silent';
    mock.timers.enable({ apis: ['setTimeout'] });
    const opening = openInWorker('docx', bytes(sampleDocx()));
    mock.timers.tick(CALL_TIMEOUT_MS + 1);
    await rejects(opening, /took too long/);
    assert.equal(FakeWorker.created[0].terminated, true);
  });

  it('fails every later call once the worker is stopped, and nothing reaches it any more', async () => {
    const book = await openInWorker('ods', bytes(sampleOds()));
    book.destroy();
    await rejects(book.readSheet(0), /closed/);
    await rejects(book.readSheet(1), /closed/);
  });

  it('reads the file in the page itself when the worker cannot be started', async () => {
    FakeWorker.mode = 'fail';
    const book = await openInWorker('xls', bytes(sampleXls()));
    assert.deepEqual(book.sheets, [{ name: 'Sales' }, { name: 'People' }]);
    assert.equal((await book.readSheet(0)).rows[0][0], 'Date');
    book.destroy();
    delete globalThis.Worker;
    const without = await openInWorker('odt', bytes(sampleOdt()));
    assert.equal(without.type, 'document');
    class Throwing {
      constructor() {
        throw new Error('blocked by policy');
      }
    }
    globalThis.Worker = Throwing;
    assert.equal((await openInWorker('odt', bytes(sampleOdt()))).type, 'document');
  });
});
