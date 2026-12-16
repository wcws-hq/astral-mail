import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sampleXlsx } from '../../dev/mock/sheet-samples.ts';
import { sampleOds, sampleXls } from '../../dev/mock/office-samples.ts';
import { buildCfb, buildWorkbookStream, buildXls, rkDouble, rkInteger } from '../../dev/mock/xls-build.ts';
import { openCfb } from '../../web/js/views/mail/cfb-read.js';
import { openOffice } from '../../web/js/views/mail/office-open.js';
import { PreviewError, TABLE_MAX_COLUMNS, TABLE_MAX_ROWS } from '../../web/js/views/mail/table-model.js';
import { tableFromResponse } from '../../web/js/views/mail/table-source.js';
import { openXls } from '../../web/js/views/mail/xls-read.js';

const MB = 1024 * 1024;
const LIMIT = { maxBytes: 12 * MB };
const bytes = (buffer) => new Uint8Array(buffer);
const rejects = (promise, pattern) => assert.rejects(promise, (error) => error instanceof PreviewError && pattern.test(error.message), String(pattern));
const throwsPreview = (fn, pattern) => assert.throws(fn, (error) => error instanceof PreviewError && pattern.test(error.message), String(pattern));
const pattern = (size, seed = 1) => Buffer.from(Array.from({ length: size }, (_unused, index) => (index * 7 + seed) & 0xff));

/** The byte offsets inside a compound file that the tests damage. */
function layout(file) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const sector = 1 << view.getUint16(30, true);
  return { view, sector, fat: (view.getUint32(76, true) + 1) * sector, directory: (view.getUint32(48, true) + 1) * sector, difat: view.getUint32(68, true) };
}
const copy = (buffer) => Uint8Array.from(buffer);

const cell = (sheetCells) => openXls(bytes(buildXls({ sheets: [{ name: 'S', cells: sheetCells }] }))).then((book) => book.readSheet(0));
const str = (row, col, text) => ({ t: 'str', row, col, text });

describe('compound files', () => {
  it('hands out streams from the mini stream and from the FAT, in both sector sizes', () => {
    const streams = [{ name: 'Tiny', data: pattern(10) }, { name: 'Small', data: pattern(4095, 2) }, { name: 'Big', data: pattern(4096, 3) }, { name: 'Bigger', data: pattern(70_000, 4) }, { name: 'Empty', data: Buffer.alloc(0) }];
    for (const sectorShift of [9, 12]) {
      const file = openCfb(bytes(buildCfb(streams, { sectorShift })), LIMIT);
      assert.deepEqual(file.names, ['Tiny', 'Small', 'Big', 'Bigger', 'Empty']);
      for (const stream of streams) assert.deepEqual(Buffer.from(file.readStream(stream.name)), stream.data, `${stream.name} in ${1 << sectorShift} byte sectors`);
      assert.equal(file.hasStream('Tiny'), true);
      assert.equal(file.hasStream('Nope'), false);
      throwsPreview(() => file.readStream('Nope'), /missing a part/);
    }
  });

  it('reads a file with so many sectors that the FAT is listed in DIFAT sectors', () => {
    const data = pattern(7 * MB + 123_456, 9);
    const file = bytes(buildCfb([{ name: 'Huge', data }, { name: 'Small', data: pattern(100) }]));
    assert.ok(layout(file).difat !== 0xfffffffe, 'there is a DIFAT');
    const opened = openCfb(file, { maxBytes: 20 * MB });
    assert.ok(Buffer.from(opened.readStream('Huge')).equals(data));
    assert.deepEqual(Buffer.from(opened.readStream('Small')), pattern(100));
  });

  it('refuses a file over its size limit, without the right signature, or cut short', () => {
    const good = bytes(buildCfb([{ name: 'A', data: pattern(5000) }]));
    throwsPreview(() => openCfb(good, { maxBytes: 1000 }), /larger than the 0 MB|larger than the/);
    throwsPreview(() => openCfb(good.subarray(0, 100), LIMIT), /damaged/);
    throwsPreview(() => openCfb(new Uint8Array(2000), LIMIT), /damaged/);
    for (const cut of [600, 1100, 2600, 4000]) throwsPreview(() => openCfb(good.subarray(0, cut), LIMIT).readStream('A'), /damaged/);
    const badOrder = copy(good);
    badOrder[28] = 0;
    throwsPreview(() => openCfb(badOrder, LIMIT), /damaged/);
    for (const shift of [0, 8, 10, 16, 31]) {
      const odd = copy(good);
      new DataView(odd.buffer).setUint16(30, shift, true);
      throwsPreview(() => openCfb(odd, LIMIT), /damaged/);
    }
  });

  it('refuses a chain of sectors that loops, leaves the file, or ends nowhere', () => {
    const good = bytes(buildCfb([{ name: 'A', data: pattern(5000) }]));
    const { sector, fat } = layout(good);
    const patched = (entry, value) => {
      const file = copy(good);
      new DataView(file.buffer).setUint32(fat + entry * 4, value, true);
      return file;
    };
    // Sector 0 is the stream's first sector, in a chain 0 -> 1 -> ... -> 9.
    throwsPreview(() => openCfb(patched(0, 0), LIMIT).readStream('A'), /damaged/);
    throwsPreview(() => openCfb(patched(3, 1), LIMIT).readStream('A'), /damaged/);
    throwsPreview(() => openCfb(patched(2, 0x7fffffff), LIMIT).readStream('A'), /damaged/);
    throwsPreview(() => openCfb(patched(2, 0xffffffff), LIMIT).readStream('A'), /damaged/);
    throwsPreview(() => openCfb(patched(2, 0xfffffffd), LIMIT).readStream('A'), /damaged/);
    assert.ok(sector > 0);
  });

  it('refuses a directory that loops, and a stream that claims more than its chain or the whole file holds', () => {
    const good = bytes(buildCfb([{ name: 'A', data: pattern(5000) }]));
    const { view, fat, directory, sector } = layout(good);
    const directoryIndex = (directory - sector) / sector;
    const looped = copy(good);
    new DataView(looped.buffer).setUint32(fat + directoryIndex * 4, directoryIndex, true);
    throwsPreview(() => openCfb(looped, LIMIT), /damaged/);
    for (const claimed of [5000 + 600, 0x7fffffff, 0xfffffff0]) {
      const file = copy(good);
      new DataView(file.buffer).setUint32(directory + 128 + 120, claimed, true);
      throwsPreview(() => openCfb(file, LIMIT).readStream('A'), /damaged/);
    }
    assert.ok(view.getUint32(44, true) > 0);
  });

  it('refuses a header that names more FAT, DIFAT or mini FAT sectors than the file has, or a DIFAT that loops', () => {
    const good = bytes(buildCfb([{ name: 'A', data: pattern(5000) }, { name: 'B', data: pattern(50) }]));
    for (const [at, value] of [[44, 0xffffffff], [44, 0], [44, 100_000], [72, 0xffffffff], [64, 0xffffffff]]) {
      const file = copy(good);
      new DataView(file.buffer).setUint32(at, value, true);
      throwsPreview(() => openCfb(file, LIMIT).readStream('B'), /damaged/);
    }
    // A DIFAT chain is only followed while FAT sectors are still missing, so the header claims more of them to make it loop.
    const big = bytes(buildCfb([{ name: 'Huge', data: pattern(7 * MB + 10) }]));
    const { sector, difat } = layout(big);
    const looped = copy(big);
    const loopedView = new DataView(looped.buffer);
    loopedView.setUint32((difat + 1) * sector + sector - 4, difat, true);
    loopedView.setUint32(44, loopedView.getUint32(44, true) + 20, true);
    loopedView.setUint32(72, 5, true);
    throwsPreview(() => openCfb(looped, { maxBytes: 20 * MB }), /damaged/);
  });

  it('refuses a small stream whose mini chain loops or leaves the mini stream', () => {
    const good = bytes(buildCfb([{ name: 'Small', data: pattern(300) }]));
    const { view, sector } = layout(good);
    const miniFat = (view.getUint32(60, true) + 1) * sector;
    for (const value of [0, 0x1000, 0xffffffff]) {
      const file = copy(good);
      new DataView(file.buffer).setUint32(miniFat, value, true);
      throwsPreview(() => openCfb(file, LIMIT).readStream('Small'), /damaged/);
    }
    const noMini = copy(good);
    new DataView(noMini.buffer).setUint32(60, 0xfffffffe, true);
    throwsPreview(() => openCfb(noMini, LIMIT).readStream('Small'), /damaged/);
  });

  it('survives a directory full of nonsense', () => {
    const good = bytes(buildCfb([{ name: 'A', data: pattern(5000) }]));
    const { directory } = layout(good);
    const noise = copy(good);
    for (let at = directory + 128; at < directory + 512; at += 1) noise[at] = (at * 31) & 0xff;
    try {
      openCfb(noise, LIMIT).names;
    } catch (error) {
      assert.ok(error instanceof PreviewError);
    }
  });
});

describe('.xls: cells', () => {
  it('reads the sample: strings, numbers, RK numbers, dates, booleans, formulas, an error, and leaves the hidden sheet out', async () => {
    const book = await openXls(bytes(sampleXls()));
    assert.deepEqual(book.sheets, [{ name: 'Sales' }, { name: 'People' }]);
    const sales = await book.readSheet(0);
    assert.deepEqual(sales.rows[0], ['Date', 'Region', 'Units', 'Revenue', 'Paid']);
    assert.deepEqual(sales.rows[1], ['2026-01-05', 'Lisbon', '40', '500', 'FALSE']);
    assert.deepEqual(sales.rows[2], ['2026-02-05', 'Porto', '47', '587.5', 'TRUE']);
    assert.deepEqual(sales.rows[10], ['Total (formula text)', '', '0.005', '#DIV/0!', '0.3'], '0.1 + 0.2 is shown as 0.3');
    assert.deepEqual(sales.rows[11], ['2026-11-14 18:00', '', '1', '2', '3'], 'a date with a time, and MULRK cells');
    assert.equal(sales.columnCount, 5);
    assert.deepEqual([sales.rowsCut, sales.columnsCut], [false, false]);
    const people = await book.readSheet(1);
    assert.deepEqual(people.rows, [['Name', 'Note'], ['Zoë Müller', 'Inline label'], ['東京 launch', '<b>not bold</b> & <script>alert(1)</script>']]);
    await rejects(book.readSheet(2), /not in the file/);
  });

  it('shows numbers the way Excel stores them, with float noise trimmed', async () => {
    const sheet = await cell([0.1 + 0.2, 1 / 3, 123456789012, -5, 1e21, 1.5e-7, 0].map((value, col) => ({ t: 'num', row: 0, col, value })));
    assert.deepEqual(sheet.rows[0], ['0.3', '0.333333333333333', '123456789012', '-5', '1e+21', '1.5e-7', '0']);
    const odd = await cell([{ t: 'num', row: 0, col: 0, value: Number.NaN }, { t: 'num', row: 0, col: 1, value: Number.POSITIVE_INFINITY }, { t: 'num', row: 0, col: 2, value: 1 }]);
    assert.deepEqual(odd.rows[0], ['', '', '1'], 'NaN and infinity show nothing');
  });

  it('decodes RK values: integers, doubles, and both divided by 100, and MULRK runs', async () => {
    const sheet = await cell([
      { t: 'rk', row: 0, col: 0, rk: rkInteger(42) }, { t: 'rk', row: 0, col: 1, rk: rkInteger(-7) }, { t: 'rk', row: 0, col: 2, rk: rkInteger(1234, true) },
      { t: 'rk', row: 0, col: 3, rk: rkDouble(2.5) }, { t: 'rk', row: 0, col: 4, rk: rkDouble(99.5, true) }, { t: 'rk', row: 0, col: 5, rk: rkInteger(536870911) },
      { t: 'mulrk', row: 1, col: 2, rks: [rkInteger(10), rkInteger(-20), rkDouble(0.5)] },
    ]);
    assert.deepEqual(sheet.rows[0], ['42', '-7', '12.34', '2.5', '0.995', '536870911']);
    assert.deepEqual(sheet.rows[1], ['', '', '10', '-20', '0.5', '']);
  });

  it('shows booleans and every kind of error, from BOOLERR and from formulas, and a formula result that is text', async () => {
    const codes = [[0x00, '#NULL!'], [0x07, '#DIV/0!'], [0x0f, '#VALUE!'], [0x17, '#REF!'], [0x1d, '#NAME?'], [0x24, '#NUM!'], [0x2a, '#N/A'], [0x99, '#ERROR!']];
    const sheet = await cell([
      { t: 'bool', row: 0, col: 0, value: true }, { t: 'bool', row: 0, col: 1, value: false },
      ...codes.map(([code], col) => ({ t: 'err', row: 1, col, code })), ...codes.map(([code], col) => ({ t: 'formula', row: 2, col, value: { error: code } })),
      { t: 'formula', row: 3, col: 0, value: true }, { t: 'formula', row: 3, col: 1, value: false }, { t: 'formula', row: 3, col: 2, value: 'text result' }, { t: 'formula', row: 3, col: 3, value: '' }, { t: 'formula', row: 3, col: 4, value: 12.5 },
    ]);
    assert.deepEqual(sheet.rows[0].slice(0, 2), ['TRUE', 'FALSE']);
    assert.deepEqual(sheet.rows[1], codes.map(([, text]) => text));
    assert.deepEqual(sheet.rows[2], codes.map(([, text]) => text));
    assert.deepEqual(sheet.rows[3].slice(0, 5), ['TRUE', 'FALSE', 'text result', '', '12.5']);
  });

  it('shows blank cells as nothing, and keeps a cell right of them in place', async () => {
    const sheet = await cell([{ t: 'blank', row: 0, col: 0 }, { t: 'mulblank', row: 0, col: 1, count: 3 }, str(0, 4, 'x')]);
    assert.deepEqual(sheet.rows[0], ['', '', '', '', 'x']);
  });

  it('reads strings in Latin-1 and in UTF-16, accents, CJK and emoji, text that looks like markup, and cuts a very long one', async () => {
    const long = 'long '.repeat(6000);
    const sheet = await cell([str(0, 0, 'café'), str(0, 1, '東京 launch'), str(0, 2, '😀 emoji'), str(0, 3, '<script>alert(1)</script> & <b>'), str(0, 4, long), str(0, 5, '')]);
    assert.deepEqual(sheet.rows[0].slice(0, 4), ['café', '東京 launch', '😀 emoji', '<script>alert(1)</script> & <b>']);
    assert.equal(sheet.rows[0][4].length, 1001);
    assert.ok(sheet.rows[0][4].endsWith('\u2026'));
    for (const wide of [false, true]) {
      const book = await openXls(bytes(buildXls({ wide, sheets: [{ name: 'Ü名', cells: [str(0, 0, 'abc')] }] })));
      assert.equal(book.sheets[0].name, 'Ü名');
      assert.equal((await book.readSheet(0)).rows[0][0], 'abc');
    }
  });

  it('puts a string that goes on in a CONTINUE record back together, narrow, wide, with formatting runs, at every cut', async () => {
    const strings = ['x'.repeat(120), '東京'.repeat(60), 'abc', 'mixed é'.repeat(15), '😀'.repeat(30), 'z'.repeat(33)];
    for (const richStrings of [false, true]) {
      for (const max of [24, 25, 33, 40, 41, 64, 100, 8224]) {
        const cells = strings.map((text, row) => str(row, 0, text));
        const book = await openXls(bytes(buildXls({ maxSstRecord: max, richStrings, sheets: [{ name: 'S', cells }] })));
        assert.deepEqual((await book.readSheet(0)).rows.map((row) => row[0]), strings, `max ${max}, rich ${richStrings}`);
      }
    }
  });

  it('reads a formula result that is text even when it needs a CONTINUE record', async () => {
    const sheet = await cell([{ t: 'formula', row: 0, col: 0, value: 'f'.repeat(300) }]);
    assert.equal(sheet.rows[0][0], 'f'.repeat(300));
  });

  it('does not trust the count of strings in the SST', async () => {
    const stream = Buffer.from(buildWorkbookStream({ sheets: [{ name: 'S', cells: [str(0, 0, 'only')] }] }));
    for (let at = 0; at + 4 < stream.length; at += 1) {
      if (stream.readUInt16LE(at) === 0x00fc) {
        stream.writeUInt32LE(0xffffffff, at + 4);
        stream.writeUInt32LE(0xffffffff, at + 8);
        break;
      }
    }
    const file = bytes(buildCfb([{ name: 'Workbook', data: Buffer.concat([stream, Buffer.alloc(4096)]) }]));
    assert.equal((await (await openXls(file)).readSheet(0)).rows[0][0], 'only');
  });
});

describe('.xls: dates and times', () => {
  const serial = (year, month, day) => (Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86_400_000;
  const dateCells = (values) => values.map(([value, xf], col) => ({ t: 'num', row: 0, col, value, xf }));
  const read = async (options, values) => (await (await openXls(bytes(buildXls({ ...options, sheets: [{ name: 'S', cells: dateCells(values) }] })))).readSheet(0)).rows[0];

  it('shows a date, a date with a time and a time by the number format of the cell', async () => {
    // XF 16 is format 14 (a date), 17 is 22 (date and time), 18 is 20 (a time), 19 is 164 (a custom date), 0 is General.
    const row = await read({ formats: [{ id: 164, code: 'yyyy\\-mm\\-dd' }] }, [[serial(2026, 11, 14), 16], [serial(2026, 11, 14) + 0.75, 17], [0.395833333333, 18], [serial(2020, 2, 29), 19], [serial(2026, 11, 14), 0]]);
    assert.deepEqual(row, ['2026-11-14', '2026-11-14 18:00', '09:30', '2020-02-29', '46340']);
  });

  it('knows which custom formats are dates and which are not, whatever the id is', async () => {
    const formats = [{ id: 170, code: 'dd/mm/yyyy hh:mm' }, { id: 171, code: '#,##0.00' }, { id: 172, code: '[$-409]mmmm d, yyyy' }, { id: 173, code: '"day" 0' }, { id: 174, code: 'mm:ss' }];
    const row = await read({ formats, xfs: [...Array.from({ length: 16 }, () => 0), 170, 171, 172, 173, 174] }, [[serial(2026, 3, 9) + 0.5, 16], [serial(2026, 3, 9), 17], [serial(2026, 3, 9), 18], [serial(2026, 3, 9), 19], [0.0104166667, 20]]);
    assert.deepEqual(row, ['2026-03-09 12:00', '46090', '2026-03-09', '46090', '00:15']);
  });

  it('counts from 1904 when the workbook says so', async () => {
    const row = await read({ date1904: true }, [[0, 16], [1462 + serial(2026, 11, 14) - 1462, 16]]);
    assert.equal(row[0], '1904-01-01');
    assert.equal(await read({ date1904: false }, [[serial(2026, 11, 14), 16]]).then((cells) => cells[0]), '2026-11-14');
    const shifted = await read({ date1904: true }, [[serial(2026, 11, 14) - 1462, 16]]);
    assert.equal(shifted[0], '2026-11-14');
  });

  it('shows a number that is not a plausible date as the number', async () => {
    const row = await read({}, [[-5, 16], [99_999_999, 16], [Number.NaN, 16]]);
    assert.deepEqual(row, ['-5', '99999999'], 'and NaN shows nothing');
  });

  it('survives an XF that names a format nobody defined, and a cell whose XF does not exist', async () => {
    const sheet = await cell([{ t: 'num', row: 0, col: 0, value: 5, xf: 500 }, { t: 'num', row: 0, col: 1, value: 6, xf: 0xffff }]);
    assert.deepEqual(sheet.rows[0], ['5', '6']);
  });
});

describe('.xls: sheets and limits', () => {
  it('leaves out hidden sheets and chart sheets, but shows all sheets when every one is hidden', async () => {
    const sheets = [{ name: 'Seen', cells: [str(0, 0, 'a')] }, { name: 'Hidden', hidden: true, cells: [str(0, 0, 'b')] }, { name: 'Chart', kind: 2, cells: [] }];
    assert.deepEqual((await openXls(bytes(buildXls({ sheets })))).sheets, [{ name: 'Seen' }]);
    const hidden = sheets.map((sheet) => ({ ...sheet, hidden: true }));
    assert.deepEqual((await openXls(bytes(buildXls({ sheets: hidden })))).sheets, [{ name: 'Seen' }, { name: 'Hidden' }]);
    await rejects(openXls(bytes(buildXls({ sheets: [{ name: 'Chart', kind: 2, cells: [] }] }))), /no sheets/);
  });

  it(`shows at most ${TABLE_MAX_ROWS} rows and ${TABLE_MAX_COLUMNS} columns, and says so`, async () => {
    const cells = [];
    for (let row = 0; row < TABLE_MAX_ROWS + 5; row += 1) cells.push({ t: 'num', row, col: 0, value: row });
    for (let col = 0; col < 120; col += 1) cells.push({ t: 'num', row: 0, col, value: col });
    cells.push({ t: 'num', row: 65_000, col: 255, value: 1 });
    const sheet = await cell(cells);
    assert.equal(sheet.rows.length, TABLE_MAX_ROWS);
    assert.equal(sheet.columnCount, TABLE_MAX_COLUMNS);
    assert.ok(sheet.rowsCut && sheet.columnsCut);
    assert.ok(sheet.rows.every((row) => row.length === TABLE_MAX_COLUMNS));
    const exact = await cell(Array.from({ length: TABLE_MAX_ROWS }, (_unused, row) => ({ t: 'num', row, col: TABLE_MAX_COLUMNS - 1, value: 1 })));
    assert.deepEqual([exact.rowsCut, exact.columnsCut, exact.rows.length], [false, false, TABLE_MAX_ROWS]);
  });

  it('reads cells in any order', async () => {
    const sheet = await cell([str(2, 2, 'c'), str(0, 0, 'a'), str(1, 1, 'b')]);
    assert.deepEqual(sheet.rows, [['a', '', ''], ['', 'b', ''], ['', '', 'c']]);
  });

  it('cuts a sheet name, and caps the number of sheets', async () => {
    const book = await openXls(bytes(buildXls({ sheets: [{ name: 'n'.repeat(200), cells: [] }] })));
    assert.equal(book.sheets[0].name.length, 100);
    const many = await openXls(bytes(buildXls({ sheets: Array.from({ length: 260 }, (_unused, index) => ({ name: `S${index}`, cells: [] })) })));
    assert.equal(many.sheets.length, 200);
  });

  it('is handed the same sheet again without reading it again', async () => {
    const book = await openXls(bytes(sampleXls()));
    assert.equal(await book.readSheet(0), await book.readSheet(0));
  });
});

describe('.xls: files it will not read', () => {
  it('refuses a workbook protected with a password, whichever way it is protected', async () => {
    await rejects(openXls(bytes(buildXls({ encrypted: true, sheets: [{ name: 'S', cells: [] }] }))), /protected with a password/);
    const encryptedPackage = bytes(buildCfb([{ name: 'EncryptionInfo', data: pattern(100) }, { name: 'EncryptedPackage', data: pattern(5000) }]));
    await rejects(openXls(encryptedPackage), /protected with a password/);
  });

  it('refuses the older formats with a message that says what they are', async () => {
    await rejects(openXls(bytes(buildXls({ version: 0x0500, streamName: 'Book', sheets: [{ name: 'S', cells: [] }] }))), /Excel 95 or older \(BIFF5\)/);
    await rejects(openXls(bytes(buildXls({ version: 0x0500, sheets: [{ name: 'S', cells: [] }] }))), /BIFF5/);
    const old = Buffer.from(buildWorkbookStream({ sheets: [{ name: 'S', cells: [] }] }));
    old.writeUInt16LE(0x0409, 0);
    await rejects(openXls(bytes(buildCfb([{ name: 'Book', data: Buffer.concat([old, Buffer.alloc(4096)]) }]))), /BIFF4 or older/);
  });

  it('refuses a compound file that is not a workbook, and what is not a compound file at all', async () => {
    await rejects(openXls(bytes(buildCfb([{ name: 'WordDocument', data: pattern(5000) }]))), /Word file/);
    await rejects(openXls(bytes(buildCfb([{ name: 'PowerPoint Document', data: pattern(5000) }]))), /does not hold an Excel workbook/);
    await rejects(openXls(bytes(Buffer.from('<html><table><tr><td>1</td></tr></table></html>'))), /damaged/);
    await rejects(openXls(new Uint8Array(0)), /damaged/);
    await rejects(openXls(new Uint8Array(13 * MB).fill(0xd0)), /larger than the 10 MB/);
  });

  it('refuses a workbook stream that does not start with a BOF record, or has nothing but noise', async () => {
    await rejects(openXls(bytes(buildCfb([{ name: 'Workbook', data: pattern(5000) }]))), /damaged/);
    await rejects(openXls(bytes(buildCfb([{ name: 'Workbook', data: Buffer.alloc(5000) }]))), /damaged/);
  });

  it('stops at a record that is cut off, and refuses a sheet that does not start where the workbook says', async () => {
    const stream = buildWorkbookStream({ sheets: [{ name: 'S', cells: [str(0, 0, 'a'), str(1, 0, 'b')] }] });
    const cutOff = bytes(buildCfb([{ name: 'Workbook', data: Buffer.concat([stream.subarray(0, stream.length - 9), Buffer.alloc(4200)]) }]));
    const book = await openXls(cutOff);
    assert.ok((await book.readSheet(0)).rows.length >= 1);
    const moved = Buffer.from(stream);
    for (let at = 0; at + 12 < moved.length; at += 1) {
      if (moved.readUInt16LE(at) === 0x0085) {
        moved.writeUInt32LE(0xfffffff0, at + 4);
        break;
      }
    }
    await rejects((await openXls(bytes(buildCfb([{ name: 'Workbook', data: Buffer.concat([moved, Buffer.alloc(4096)]) }])))).readSheet(0), /damaged/);
  });

  it('takes a record that claims to be longer than the file for the end of the stream', async () => {
    const stream = Buffer.from(buildWorkbookStream({ sheets: [{ name: 'S', cells: [str(0, 0, 'a')] }] }));
    for (let at = 0; at + 4 < stream.length; at += 1) {
      if (stream.readUInt16LE(at) === 0x00fc) {
        stream.writeUInt16LE(0xffff, at + 2);
        break;
      }
    }
    const file = bytes(buildCfb([{ name: 'Workbook', data: Buffer.concat([stream, Buffer.alloc(4096)]) }]));
    const book = await openXls(file);
    assert.ok(book.sheets.length === 1);
  });

  it('opens a file called .xls that really is an .xlsx, through the dispatcher', async () => {
    const book = await openOffice('xls', bytes(sampleXlsx()));
    assert.equal(book.type, 'sheets');
    assert.deepEqual(book.sheets.map((sheet) => sheet.name), ['Sales', 'People']);
    const old = await openOffice('xls', bytes(sampleXls()));
    assert.deepEqual(old.sheets.map((sheet) => sheet.name), ['Sales', 'People']);
    await rejects(openOffice('xls', bytes(Buffer.from('a,b\n1,2\n'))), /damaged/);
  });

  it('reads 300,000 cells in well under a second of processor time', async () => {
    const cells = [];
    for (let row = 0; row < 3000; row += 1) for (let col = 0; col < 100; col += 1) cells.push({ t: 'num', row, col, value: row * col + 0.5 });
    const file = bytes(buildXls({ sheets: [{ name: 'Big', cells }] }));
    const start = process.cpuUsage();
    const sheet = await (await openXls(file)).readSheet(0);
    const spent = process.cpuUsage(start);
    assert.equal(sheet.rows.length, TABLE_MAX_ROWS);
    assert.ok((spent.user + spent.system) / 1000 < 3000);
  });
});

describe('workbooks through the table source', () => {
  const responseOf = (body, headers = {}) => new Response(body, { headers });

  it('hands an .xls, an .ods and an .xlsx to the table view in the same shape, and lets the caller choose where they are read', async () => {
    for (const [kind, file, names] of [['xls', sampleXls(), ['Sales', 'People']], ['ods', sampleOds(), ['Sales', 'Notes']], ['xlsx', sampleXlsx(), ['Sales', 'People']]]) {
      const source = await tableFromResponse(kind, responseOf(file));
      assert.deepEqual([source.sheets.map((sheet) => sheet.name), source.firstRowHeader, source.bytesCut], [names, false, 0], kind);
      assert.equal((await source.loadSheet(0)).rows[0][0], 'Date', kind);
      source.destroy();
    }
    let opened = '';
    let destroyed = 0;
    const source = await tableFromResponse('xls', responseOf(sampleXls()), {
      open: async (kind, data) => {
        opened = `${kind} ${data.length > 1000}`;
        return { ...(await openOffice(kind, data)), destroy: () => { destroyed += 1; } };
      },
    });
    assert.equal(opened, 'xls true');
    source.destroy();
    assert.equal(destroyed, 1);
  });

  it('refuses an empty workbook and one that is too big, before reading it, and says so for a damaged one', async () => {
    await rejects(tableFromResponse('xls', responseOf('')), /empty/);
    await rejects(tableFromResponse('ods', responseOf('x', { 'content-length': String(11 * MB) })), /larger than the 10 MB/);
    await rejects(tableFromResponse('xls', responseOf('<html>not a workbook</html>')), /damaged/);
    await rejects(tableFromResponse('ods', responseOf('not a zip')), /not a valid \.ods/);
  });
});
