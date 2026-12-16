/**
 * Hostile spreadsheets against the preview readers (zip-read.js, xml-lite.js, xlsx-read.js): each test here is a file that
 * froze the page or filled its memory before the reader was hardened. Costs are measured in processor time, so a busy
 * machine does not change the verdict.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { randomBytes } from 'node:crypto';
import { buildZip } from '../../dev/mock/zip-build.ts';
import { PreviewError } from '../../web/js/views/mail/table-model.js';
import { walkXml } from '../../web/js/views/mail/xml-lite.js';
import { formatKind, openWorkbook, serialToText } from '../../web/js/views/mail/xlsx-read.js';
import { openZip } from '../../web/js/views/mail/zip-read.js';

const MB = 1024 * 1024;
const SHEET_NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const WORKBOOK_NS = `${SHEET_NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
const SHEET_REL = '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>';

const zipOf = (files) => new Uint8Array(buildZip(Object.entries(files).map(([name, data]) => ({ name, data: Buffer.from(data) }))));

/** A one-sheet workbook; `sheets` replaces the sheet list, `sheetData` fills the sheet and `files` adds or replaces parts. */
const workbook = ({ sheets = '<sheet name="S" sheetId="1" r:id="rId1"/>', sheetData = '', files = {} } = {}) => zipOf({
  'xl/workbook.xml': `<workbook ${WORKBOOK_NS}><sheets>${sheets}</sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': `<Relationships>${SHEET_REL}</Relationships>`,
  'xl/worksheets/sheet1.xml': `<worksheet ${SHEET_NS}><sheetData>${sheetData}</sheetData></worksheet>`,
  ...files,
});

/** Processor time `run` took, in milliseconds. */
async function cpuMs(run) {
  const start = process.cpuUsage();
  await run();
  const spent = process.cpuUsage(start);
  return (spent.user + spent.system) / 1000;
}

/** A zip with one deflated part of `actual` zero bytes whose directory entry says it unpacks to `declared`. */
function lyingZip(name, actual, declared) {
  const zip = Uint8Array.from(buildZip([{ name, data: Buffer.alloc(actual) }]));
  const view = new DataView(zip.buffer);
  const directory = view.getUint32(zip.length - 22 + 16, true);
  view.setUint32(directory + 24, declared, true);
  return zip;
}

/** Puts a counter in front of DecompressionStream: the size of every chunk the reader hands it, until `restore` is called. */
function watchUnpacker() {
  const Real = globalThis.DecompressionStream;
  const fed = [];
  globalThis.DecompressionStream = class {
    constructor(format) {
      const tap = new TransformStream({
        transform(chunk, controller) {
          fed.push(chunk.length);
          controller.enqueue(chunk);
        },
      });
      this.writable = tap.writable;
      this.readable = tap.readable.pipeThrough(new Real(format));
    }
  };
  return {
    fed,
    restore() {
      globalThis.DecompressionStream = Real;
    },
  };
}

describe('zip bomb whose header lies', () => {
  it('is handed to the unpacker in small slices, and no further once it has unpacked too much', async () => {
    // 256 MB of zeros pack into about 256 KB. A browser unpacks all of a chunk it is handed before the reader sees any of it,
    // so the whole part in one chunk meant 256 MB (or, in a 10 MB file, 10 GB) in memory before the limit was looked at.
    const zip = lyingZip('xl/workbook.xml', 256 * MB, 1000);
    const watch = watchUnpacker();
    try {
      await assert.rejects(openZip(zip).read('xl/workbook.xml'), (error) => error instanceof PreviewError && /more data than it says/.test(error.message));
    } finally {
      watch.restore();
    }
    const total = watch.fed.reduce((sum, size) => sum + size, 0);
    assert.ok(watch.fed.length > 0);
    assert.ok(Math.max(...watch.fed) <= 64 * 1024, `largest chunk ${Math.max(...watch.fed)}`);
    assert.ok(total < zip.length / 2, `fed ${total} of ${zip.length} packed bytes`);
  });

  it('still reads an honest part that spans many slices', async () => {
    const data = randomBytes(300 * 1024);
    const watch = watchUnpacker();
    let out;
    try {
      out = await openZip(new Uint8Array(buildZip([{ name: 'a.bin', data }]))).read('a.bin');
    } finally {
      watch.restore();
    }
    assert.ok(watch.fed.length > 4);
    assert.equal(Buffer.compare(Buffer.from(out), data), 0);
  });

  it('reads an empty deflated part', async () => {
    assert.equal((await openZip(new Uint8Array(buildZip([{ name: 'empty', data: Buffer.alloc(0) }]))).read('empty')).length, 0);
  });
});

describe('number format codes', () => {
  it('judges a hostile code at once', async () => {
    const codes = ['['.repeat(60_000), '[h'.repeat(30_000), `[${'h'.repeat(60_000)}`, '"'.repeat(60_001), '['.repeat(255), '[h'.repeat(127), `${'[$-409]'.repeat(36)}`];
    const spent = await cpuMs(() => {
      for (let round = 0; round < 200; round += 1) for (const code of codes) formatKind(code);
    });
    assert.ok(spent < 2000, `${spent} ms`);
    for (const code of codes.filter((entry) => entry.length > 255)) assert.equal(formatKind(code), null);
  });

  it('still knows dates and times, up to the 255 characters a code may have', () => {
    assert.equal(formatKind('[$-409]d\\-mmm\\-yy;@'), 'date');
    assert.equal(formatKind('[h]:mm:ss'), 'time');
    assert.equal(formatKind('[[x]yyyy'), 'date');
    assert.equal(formatKind(`yyyy-mm-dd${'"x"'.repeat(81)}`), 'date');
    assert.equal(formatKind(`yyyy-mm-dd${'"x"'.repeat(82)}`), null);
  });

  it('opens a workbook whose styles carry a huge code and very many cell formats', async () => {
    const styles = `<styleSheet ${SHEET_NS}><numFmts><numFmt numFmtId="200" formatCode="${'['.repeat(100_000)}"/><numFmt numFmtId="201" formatCode="yyyy\\-mm\\-dd"/></numFmts><cellXfs><xf numFmtId="200"/><xf numFmtId="201"/>${'<xf numFmtId="14"/>'.repeat(70_000)}</cellXfs></styleSheet>`;
    const zip = workbook({ sheetData: '<row r="1"><c r="A1" s="0"><v>46340</v></c><c r="B1" s="1"><v>46340</v></c><c r="C1" s="100"><v>46340</v></c><c r="D1" s="70001"><v>46340</v></c></row>', files: { 'xl/styles.xml': styles } });
    let sheet;
    const spent = await cpuMs(async () => {
      sheet = await (await openWorkbook(zip)).readSheet(0);
    });
    // The code that is too long is not a date; a format past the 65,536 a workbook can have is not looked up.
    assert.deepEqual(sheet.rows, [['46340', '2026-11-14', '2026-11-14', '46340']]);
    assert.ok(spent < 3000, `${spent} ms`);
  });
});

describe('workbooks that name too much', () => {
  it('keeps at most as many sheets as a file may hold parts', async () => {
    const sheets = Array.from({ length: 5000 }, (_unused, index) => `<sheet name="s${index}" sheetId="${index + 1}" r:id="rId1"/>`).join('');
    const opened = await openWorkbook(workbook({ sheets, sheetData: '<row r="1"><c r="A1"><v>1</v></c></row>' }));
    assert.equal(opened.sheets.length, 200);
    assert.equal(opened.sheets[199].name, 's199');
    assert.deepEqual((await opened.readSheet(199)).rows, [['1']]);
  });

  it('cuts a sheet name that no spreadsheet would have', async () => {
    const opened = await openWorkbook(workbook({ sheets: `<sheet name="${'N'.repeat(5000)}" sheetId="1" r:id="rId1"/><sheet name="Short" sheetId="2" r:id="rId1"/>` }));
    assert.deepEqual(opened.sheets.map((sheet) => sheet.name.length), [100, 5]);
  });
});

describe('very long runs of XML text', () => {
  it('decodes and reports only the start of a huge text or attribute value, and reads on after it', () => {
    const seen = { attribute: '', text: [], after: '' };
    walkXml(`<a b="${'&amp;'.repeat(100_000)}"><t>${'&lt;'.repeat(100_000)}</t><u>after</u></a>`, {
      open(name, attributes) {
        if (name === 'a') seen.attribute = attributes.b;
      },
      text(text) {
        seen.text.push(text);
      },
    });
    // 65,536 characters of the value are read: 13,107 whole "&amp;" and the "&" that starts the next one.
    assert.equal(seen.attribute, '&'.repeat(13_108));
    assert.equal(seen.text[0].length, 65_536 / 4);
    assert.match(seen.text[0], /^<+$/);
    assert.equal(seen.text[1], 'after');
  });

  it('reads a sheet with one enormous cell without holding its decoded text', async () => {
    const zip = workbook({ sheetData: `<row r="1"><c r="A1" t="str"><v>${'&amp;'.repeat(2_000_000)}</v></c><c r="B1"><v>2</v></c></row>` });
    const before = process.memoryUsage().heapUsed;
    const sheet = await (await openWorkbook(zip)).readSheet(0);
    assert.equal(sheet.rows[0][0].length, 1001);
    assert.equal(sheet.rows[0][1], '2');
    assert.ok(process.memoryUsage().heapUsed - before < 150 * MB);
  });
});

describe('dates at the end of the calendar', () => {
  it('shows nothing past 31 December 9999 in either date system', () => {
    assert.equal(serialToText(2_958_465, 'date'), '9999-12-31');
    assert.equal(serialToText(2_958_465.5, 'datetime'), '9999-12-31 12:00');
    assert.equal(serialToText(2_958_465.999999, 'datetime'), null);
    assert.equal(serialToText(2_958_466, 'date'), null);
    assert.equal(serialToText(2_957_003, 'date', true), '9999-12-31');
    assert.equal(serialToText(2_957_004, 'date', true), null);
    assert.equal(serialToText(2_958_465, 'datetime', true), null);
    for (const serial of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e308, -1]) {
      for (const kind of ['date', 'time', 'datetime']) assert.equal(serialToText(serial, kind), null);
    }
  });
});
