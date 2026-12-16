import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SAMPLE_CSV, sampleXlsx, serialOf } from '../../dev/mock/sheet-samples.ts';
import { buildZip } from '../../dev/mock/zip-build.ts';
import { parseCsvTable, parseDelimited, sniffDelimiter } from '../../web/js/views/mail/csv-parse.js';
import {
  CSV_PREVIEW_LIMIT,
  PreviewError,
  TABLE_MAX_CELL_CHARS,
  XLSX_MAX_BYTES,
  capCell,
  columnIndex,
  columnLetters,
  columnWidths,
  limitNote,
  parseCellRef,
} from '../../web/js/views/mail/table-model.js';
import { tableFromResponse } from '../../web/js/views/mail/table-source.js';
import { decodeEntities, decodeEscapes, walkXml } from '../../web/js/views/mail/xml-lite.js';
import { formatKind, openWorkbook, serialToText } from '../../web/js/views/mail/xlsx-read.js';
import { ZIP_LIMITS, openZip } from '../../web/js/views/mail/zip-read.js';

const MB = 1024 * 1024;
const text = (value) => Buffer.from(value);
const bytes = (buffer) => new Uint8Array(buffer);
const zipOf = (files, method) => bytes(buildZip(Object.entries(files).map(([name, data]) => ({ name, data: Buffer.isBuffer(data) ? data : text(data), ...(method ? { method } : {}) }))));
const rejects = (promiseOrFn, pattern) => assert.rejects(async () => (typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn), (error) => error instanceof PreviewError && (pattern === undefined || pattern.test(error.message)), String(pattern));
const throwsPreview = (fn, pattern) => assert.throws(fn, (error) => error instanceof PreviewError && (pattern === undefined || pattern.test(error.message)), String(pattern));

/** Every central directory entry's offset in a zip, to patch what a file declares about a part. */
function centralEntries(zip) {
  const found = [];
  for (let index = 0; index + 4 <= zip.length; index += 1) if (zip[index] === 0x50 && zip[index + 1] === 0x4b && zip[index + 2] === 1 && zip[index + 3] === 2) found.push(index);
  return found;
}
const patchCentral = (zip, entry, offset, size, value) => {
  const copy = Uint8Array.from(zip);
  const view = new DataView(copy.buffer);
  const at = centralEntries(copy)[entry] + offset;
  if (size === 2) view.setUint16(at, value, true);
  else view.setUint32(at, value, true);
  return copy;
};

const SHEET_NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const WORKBOOK_NS = `${SHEET_NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
const RELS = (targets) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${targets.map((target, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${target}"/>`).join('')}</Relationships>`;

/** A workbook whose sheets hold the given <sheetData> XML. */
function workbookOf(sheets, extra = {}) {
  const names = Object.keys(sheets);
  const files = {
    'xl/workbook.xml': `<workbook ${WORKBOOK_NS}>${extra.workbookPr ?? ''}<sheets>${names.map((name, index) => `<sheet name="${name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': RELS(names.map((_name, index) => `worksheets/sheet${index + 1}.xml`)),
    ...Object.fromEntries(names.map((name, index) => [`xl/worksheets/sheet${index + 1}.xml`, `<worksheet ${SHEET_NS}><sheetData>${sheets[name]}</sheetData></worksheet>`])),
    ...(extra.files ?? {}),
  };
  return zipOf(files);
}
const cell = (ref, value, attributes = '') => `<c r="${ref}"${attributes}><v>${value}</v></c>`;
const inline = (ref, value) => `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
const firstSheet = async (zip, limits) => (await (await openWorkbook(zip, limits)).readSheet(0));

describe('column letters and cell references', () => {
  it('counts columns the way a spreadsheet does', () => {
    const cases = [[0, 'A'], [1, 'B'], [25, 'Z'], [26, 'AA'], [27, 'AB'], [51, 'AZ'], [52, 'BA'], [99, 'CV'], [701, 'ZZ'], [702, 'AAA'], [16383, 'XFD']];
    for (const [index, letters] of cases) {
      assert.equal(columnLetters(index), letters);
      assert.equal(columnIndex(letters), index);
    }
    assert.equal(columnLetters(-5), 'A');
    assert.equal(columnLetters(2.9), 'C');
  });

  it('refuses anything that is not capital letters', () => {
    for (const bad of ['', 'a', 'A1', 'AAAA', '1', ' A', 'Ä', 'A-B']) assert.equal(columnIndex(bad), -1, JSON.stringify(bad));
  });

  it('reads cell addresses', () => {
    assert.deepEqual(parseCellRef('A1'), { column: 0, row: 0 });
    assert.deepEqual(parseCellRef('B12'), { column: 1, row: 11 });
    assert.deepEqual(parseCellRef('XFD1048576'), { column: 16383, row: 1048575 });
    for (const bad of ['', 'A0', 'a1', 'A1:B2', '$A$1', 'AAAA1', 'A', '12', 'A01', undefined, null, 'A99999999']) assert.equal(parseCellRef(bad), null, String(bad));
  });
});

describe('capCell and columnWidths', () => {
  it('keeps short text and cuts long text with an ellipsis', () => {
    assert.equal(capCell('hello'), 'hello');
    const exact = 'x'.repeat(TABLE_MAX_CELL_CHARS);
    assert.equal(capCell(exact), exact);
    const cut = capCell('y'.repeat(TABLE_MAX_CELL_CHARS + 5000));
    assert.equal(cut.length, TABLE_MAX_CELL_CHARS + 1);
    assert.ok(cut.endsWith('\u2026'));
  });

  it('never leaves half of a surrogate pair at the cut', () => {
    const shifted = capCell(`a${'😀'.repeat(TABLE_MAX_CELL_CHARS)}`);
    const lastBeforeEllipsis = shifted.charCodeAt(shifted.length - 2);
    assert.ok(!(lastBeforeEllipsis >= 0xd800 && lastBeforeEllipsis <= 0xdbff), 'no lone high surrogate');
    assert.equal(shifted.length, TABLE_MAX_CELL_CHARS);
    assert.equal(capCell('😀'.repeat(TABLE_MAX_CELL_CHARS)).length, TABLE_MAX_CELL_CHARS + 1, 'a cut between two pairs loses nothing');
  });

  it('keeps every width between the minimum and the maximum', () => {
    const widths = columnWidths([['a', 'x'.repeat(500), ''], ['bb', 'y', '']], 4);
    assert.equal(widths.length, 4);
    assert.equal(widths[0], 64);
    assert.equal(widths[1], 320);
    assert.equal(widths[3], 64, 'a column nobody wrote in is still the minimum');
    assert.ok(columnWidths([['x'.repeat(30)]], 1)[0] > 64);
    assert.equal(columnWidths([['a']], 1, 90)[0], 90, 'the floor can be raised');
    assert.deepEqual(columnWidths([], 0), []);
  });

  it('judges width from the first rows only', () => {
    const rows = Array.from({ length: 400 }, (_unused, index) => [index === 399 ? 'z'.repeat(60) : 'a']);
    assert.equal(columnWidths(rows, 1)[0], 64);
  });
});

describe('limitNote', () => {
  it('says what was left out, or nothing', () => {
    assert.equal(limitNote({ rows: 2000, columns: 100 }), '');
    assert.equal(limitNote({ rowsCut: true, rows: 2000, columns: 100 }), 'Showing first 2,000 rows');
    assert.equal(limitNote({ columnsCut: true, rows: 2000, columns: 100 }), 'Showing first 100 columns');
    assert.equal(limitNote({ rowsCut: true, columnsCut: true, bytesCut: 5 * MB, rows: 2000, columns: 100 }), 'Showing first 2,000 rows. Showing first 100 columns. Showing the first 5 MB of the file');
  });
});

describe('parseDelimited (RFC 4180)', () => {
  const parse = (input, delimiter = ',', limits) => parseDelimited(input, delimiter, limits);

  it('reads plain rows with LF, CRLF and CR line ends', () => {
    for (const end of ['\n', '\r\n', '\r']) assert.deepEqual(parse(`a,b${end}c,d${end}`).rows, [['a', 'b'], ['c', 'd']], JSON.stringify(end));
  });

  it('does not make a row of the line break at the end, or miss a last row without one', () => {
    assert.deepEqual(parse('a,b\nc,d').rows, [['a', 'b'], ['c', 'd']]);
    assert.deepEqual(parse('a,b\n').rows, [['a', 'b']]);
    assert.deepEqual(parse('').rows, []);
    assert.deepEqual(parse('\n').rows, [['']]);
    assert.deepEqual(parse('a,b\n\n').rows, [['a', 'b'], ['']], 'a blank line inside the file is a row');
  });

  it('reads quoted fields with delimiters, doubled quotes and line breaks inside', () => {
    const { rows } = parse('"a,b","say ""hi""","line one\r\nline two",x\n"",y');
    assert.deepEqual(rows, [['a,b', 'say "hi"', 'line one\r\nline two', 'x'], ['', 'y']]);
  });

  it('keeps empty fields, including at the ends', () => {
    assert.deepEqual(parse(',a,,b,').rows, [['', 'a', '', 'b', '']]);
    assert.deepEqual(parse('a,b\n,').rows, [['a', 'b'], ['', '']]);
    assert.deepEqual(parse('""').rows, [['']]);
  });

  it('is forgiving about sloppy quoting', () => {
    assert.deepEqual(parse('5" pipe,ok').rows, [['5" pipe', 'ok']], 'a quote inside a field is a character');
    assert.deepEqual(parse('"abc"def,x').rows, [['abcdef', 'x']], 'text after the closing quote is kept');
    assert.deepEqual(parse('"never closed,a\nb').rows, [['never closed,a\nb']], 'an open quote runs to the end');
    assert.deepEqual(parse('a,b\nc').rows, [['a', 'b'], ['c']], 'rows may be ragged');
  });

  it('works with any of the three delimiters', () => {
    assert.deepEqual(parse('a;b;"c;d"', ';').rows, [['a', 'b', 'c;d']]);
    assert.deepEqual(parse('a\tb\t"c\td"', '\t').rows, [['a', 'b', 'c\td']]);
    assert.deepEqual(parse('a,b;c', ';').rows, [['a,b', 'c']]);
  });

  it('keeps unicode, emoji and markup as plain text', () => {
    assert.deepEqual(parse('Zoë,東京,😀\n<b>x</b>,&amp;,"<script>alert(1)</script>"').rows, [['Zoë', '東京', '😀'], ['<b>x</b>', '&amp;', '<script>alert(1)</script>']]);
  });

  it('stops after the row limit and says rows were left out, but not for blank lines or the exact limit', () => {
    const lines = Array.from({ length: 2001 }, (_unused, index) => `r${index},x`);
    const over = parse(lines.join('\n'));
    assert.equal(over.rows.length, 2000);
    assert.equal(over.rowsCut, true);
    assert.equal(over.rows.at(-1)[0], 'r1999');
    const exact = parse(`${lines.slice(0, 2000).join('\n')}\n`);
    assert.equal(exact.rows.length, 2000);
    assert.equal(exact.rowsCut, false);
    const padded = parse(`${lines.slice(0, 2000).join('\n')}\n\n\n`);
    assert.equal(padded.rowsCut, false, 'trailing blank lines are not data');
    assert.equal(parse('a\nb\nc', ',', { maxRows: 2 }).rowsCut, true);
    assert.equal(parse('a\nb\nc', ',', { maxRows: 3 }).rowsCut, false);
    assert.equal(parse('a\nb', ',', { maxRows: 1 }).rowsCut, true, 'the last row without a line break counts too');
  });

  it('keeps the first 100 columns and says so', () => {
    const wide = Array.from({ length: 150 }, (_unused, index) => `c${index}`).join(',');
    const result = parse(`${wide}\n${wide}`);
    assert.equal(result.rows[0].length, 100);
    assert.equal(result.rows[1].at(-1), 'c99');
    assert.equal(result.columnsCut, true);
    assert.equal(parse('a,b').columnsCut, false);
    assert.equal(parse('a,b,c', ',', { maxColumns: 3 }).columnsCut, false);
  });

  it('keeps parsing quotes correctly past the column limit', () => {
    const { rows } = parse('a,b,"c,d\ne",f\ng,h', ',', { maxColumns: 2 });
    assert.deepEqual(rows, [['a', 'b'], ['g', 'h']]);
  });

  it('cuts a huge cell instead of holding all of it', () => {
    const huge = 'q'.repeat(3 * MB);
    const quoted = parse(`"${huge}",small\nnext,row`);
    assert.equal(quoted.rows[0][0].length, TABLE_MAX_CELL_CHARS + 1);
    assert.ok(quoted.rows[0][0].endsWith('\u2026'));
    assert.deepEqual(quoted.rows[1], ['next', 'row']);
    const plain = parse(`${huge},small`);
    assert.equal(plain.rows[0][0].length, TABLE_MAX_CELL_CHARS + 1);
    assert.equal(plain.rows[0][1], 'small');
  });

  it('reads a large file quickly', () => {
    const big = Array.from({ length: 100_000 }, (_unused, index) => `${index},"name ${index}",x`).join('\n');
    const started = performance.now();
    const result = parse(big);
    assert.equal(result.rows.length, 2000);
    assert.ok(performance.now() - started < 1000);
  });
});

describe('sniffDelimiter', () => {
  it('finds comma, semicolon and tab', () => {
    assert.equal(sniffDelimiter('a,b,c\n1,2,3\n4,5,6'), ',');
    assert.equal(sniffDelimiter('a;b;c\n1;2;3\n4;5;6'), ';');
    assert.equal(sniffDelimiter('a\tb\tc\n1\t2\t3\n4\t5\t6'), '\t');
  });

  it('is not fooled by the other characters appearing in the data', () => {
    assert.equal(sniffDelimiter('name;amount\nAcme, Inc;1,5\nBob;2,75\nEve;3,10'), ';', 'decimal commas');
    assert.equal(sniffDelimiter('a,b\n"x;y;z","q;r"\n"1;2","3;4"'), ',', 'semicolons inside quotes');
    assert.equal(sniffDelimiter('a\tb\nhello, world\tx, y\nfoo, bar\tz'), '\t');
  });

  it('falls back to comma for one column, no text or no pattern, and honours the preferred delimiter in a tie', () => {
    assert.equal(sniffDelimiter('just\nsome\nlines'), ',');
    assert.equal(sniffDelimiter(''), ',');
    assert.equal(sniffDelimiter('a,b\tc'), ',');
    assert.equal(sniffDelimiter('a,b\tc', '\t'), '\t');
  });

  it('prefers the delimiter with the most rows of the same width', () => {
    assert.equal(sniffDelimiter('a;b\nc;d\ne;f\n1,2,3'), ';');
  });
});

describe('parseCsvTable', () => {
  it('reads the sample with a byte order mark, quotes, a line break in a cell and semicolons', () => {
    const table = parseCsvTable(SAMPLE_CSV);
    assert.equal(table.delimiter, ';');
    assert.equal(table.columnCount, 4);
    assert.deepEqual(table.rows[0], ['Name', 'Company', 'Notes', 'Amount']);
    assert.deepEqual(table.rows[1], ['Zoë Müller', 'Müller; Söhne & Co', 'Said "yes"\r\nthen called back', '1234,50']);
    assert.deepEqual(table.rows[3], ['東京 Taro', 'Tōkyō Ltd', '', '7']);
    assert.equal(table.rows.length, 4);
  });

  it('drops a byte order mark and honours Excel\'s sep= line', () => {
    assert.deepEqual(parseCsvTable('\uFEFFa,b\n1,2').rows[0], ['a', 'b']);
    const hinted = parseCsvTable('sep=;\na,b;c\n1;2');
    assert.equal(hinted.delimiter, ';');
    assert.deepEqual(hinted.rows, [['a,b', 'c'], ['1', '2']]);
    const comma = parseCsvTable('sep=,\r\na;b\n1;2');
    assert.equal(comma.delimiter, ',', 'the hint wins over a guess');
    assert.deepEqual(comma.rows[0], ['a;b'], 'and the line is not data');
    assert.deepEqual(parseCsvTable('sep=x\na,b').rows[0], ['sep=x'], 'an unknown hint is just text');
  });

  it('uses tab first for a .tsv file', () => {
    assert.equal(parseCsvTable('a,b\tc\n1,2\t3', { extension: 'tsv' }).delimiter, '\t');
    assert.equal(parseCsvTable('a,b\tc\n1,2\t3').delimiter, ',');
  });

  it('copes with nothing, one cell and ragged rows', () => {
    assert.deepEqual(parseCsvTable(''), { rows: [], delimiter: ',', columnCount: 0, rowsCut: false, columnsCut: false });
    assert.equal(parseCsvTable('hello').columnCount, 1);
    assert.equal(parseCsvTable('a,b,c\n1\n1,2,3,4').columnCount, 4);
  });

  it('passes the limits through', () => {
    const rows = Array.from({ length: 2500 }, (_unused, index) => `${index},${index}`).join('\n');
    const table = parseCsvTable(rows);
    assert.equal(table.rows.length, 2000);
    assert.equal(table.rowsCut, true);
  });
});

describe('xml-lite', () => {
  const collect = (xml) => {
    const events = [];
    walkXml(xml, {
      open: (name, attributes) => void events.push(['open', name, attributes]),
      close: (name) => void events.push(['close', name]),
      text: (value) => void events.push(['text', value]),
    });
    return events;
  };

  it('reports elements, attributes and text, with namespace prefixes dropped', () => {
    const events = collect('<?xml version="1.0"?><x:a xmlns:x="u" xmlns="d" x:id="1" b=\'two\'><x:b>hi &amp; bye</x:b><c/></x:a>');
    assert.deepEqual(events, [
      ['open', 'a', { id: '1', b: 'two' }], ['open', 'b', {}], ['text', 'hi & bye'], ['close', 'b'], ['open', 'c', {}], ['close', 'c'], ['close', 'a'],
    ]);
  });

  it('allows > inside an attribute value, comments, processing instructions, CDATA and a byte order mark', () => {
    const events = collect('\uFEFF<a t="x>y"><!-- <b> --><?pi?><![CDATA[<raw> & text]]></a>');
    assert.deepEqual(events, [['open', 'a', { t: 'x>y' }], ['text', '<raw> & text'], ['close', 'a']]);
  });

  it('decodes the predefined entities and numeric references, and nothing else', () => {
    assert.equal(decodeEntities('&lt;&gt;&amp;&quot;&apos;'), '<>&"\'');
    assert.equal(decodeEntities('&#65;&#x42;&#x1F600;'), 'AB😀');
    assert.equal(decodeEntities('&#0;&#xD800;&#x110000;'), '\ufffd\ufffd\ufffd');
    assert.equal(decodeEntities('&nbsp;&custom;&amp'), '&nbsp;&custom;&amp', 'unknown entities stay as written');
    assert.equal(decodeEntities('&amp;lt;'), '&lt;', 'no second round of decoding');
    assert.equal(decodeEntities('plain'), 'plain');
  });

  it('turns Office\'s _x000D_ escapes back into characters', () => {
    assert.equal(decodeEscapes('a_x000D__x000A_b'), 'a\r\nb');
    assert.equal(decodeEscapes('_x005F_x0041_'), '_x0041_', 'one pass only');
    assert.equal(decodeEscapes('plain_x'), 'plain_x');
  });

  it('refuses a document type declaration, and with it every entity bomb', () => {
    const bomb = '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]><lolz>&lol2;</lolz>';
    throwsPreview(() => walkXml(bomb, {}), /document type/);
    throwsPreview(() => walkXml('<!DOCTYPE a><a/>', {}), /document type/);
    throwsPreview(() => walkXml('<a><!ENTITY x "y"></a>', {}), /document type/);
    assert.equal(decodeEntities('&lol2;'), '&lol2;', 'an entity is never expanded');
  });

  it('refuses malformed documents', () => {
    for (const bad of ['<a>', '<a></b>', '<a><b></a></b>', '</a>', '<a b></a>', '<a b=1></a>', '<a b="1></a>', '<a', '<>', '<a><!-- x</a>', '<a><![CDATA[x</a>', '<?pi', '<a / >']) {
      throwsPreview(() => walkXml(bad, {}), /XML/);
    }
  });

  it('limits nesting', () => {
    throwsPreview(() => walkXml('<a>'.repeat(100) + '</a>'.repeat(100), {}), /nested/);
    walkXml('<a>'.repeat(60) + '</a>'.repeat(60), {});
  });

  it('stops when a visitor says so', () => {
    const seen = [];
    walkXml('<a><b/><c/><d/></a>', { open: (name) => { seen.push(name); return name === 'c' ? false : undefined; } });
    assert.deepEqual(seen, ['a', 'b', 'c']);
    const text = [];
    walkXml('<a>one<b>two</b>three</a>', { text: (value) => { text.push(value); return false; } });
    assert.deepEqual(text, ['one']);
  });

  it('is linear on hostile input', () => {
    const started = performance.now();
    assert.throws(() => walkXml(`<a${' '.repeat(2_000_000)}`, {}));
    assert.throws(() => walkXml(`<a ${'b="1" '.repeat(200_000)}`, {}));
    walkXml(`<a>${'<b>x</b>'.repeat(200_000)}</a>`, {});
    assert.ok(performance.now() - started < 3000);
  });
});

describe('openZip', () => {
  it('reads stored and deflated parts', async () => {
    const zip = openZip(zipOf({ 'a.txt': 'deflated text '.repeat(50) }));
    assert.deepEqual(zip.names, ['a.txt']);
    assert.equal(await zip.readText('a.txt'), 'deflated text '.repeat(50));
    const stored = openZip(zipOf({ 'dir/b.txt': 'plain', 'c.bin': Buffer.from([0, 1, 2]) }, 'store'));
    assert.equal(await stored.readText('dir/b.txt'), 'plain');
    assert.deepEqual([...(await stored.read('c.bin'))], [0, 1, 2]);
    assert.equal(stored.has('dir/b.txt'), true);
    assert.equal(stored.has('nope'), false);
  });

  it('reads a real workbook and unicode names and content', async () => {
    const zip = openZip(bytes(sampleXlsx()));
    assert.ok(zip.has('xl/workbook.xml'));
    assert.match(await zip.readText('xl/sharedStrings.xml'), /Zoë Müller/);
    const unicode = openZip(zipOf({ 'données/été.txt': 'ça va 😀' }));
    assert.equal(await unicode.readText('données/été.txt'), 'ça va 😀');
  });

  it('opens an archive with no parts, and skips directory entries', () => {
    assert.deepEqual(openZip(zipOf({})).names, []);
    assert.deepEqual(openZip(zipOf({ 'folder/': '', 'folder/x.txt': 'x' })).names, ['folder/x.txt']);
  });

  it('refuses what is not a zip, is cut short or has bytes missing', () => {
    throwsPreview(() => openZip(new Uint8Array(0)), /damaged/);
    throwsPreview(() => openZip(text('this is not a zip file at all, just text, more than 22 bytes')), /damaged/);
    const good = zipOf({ 'a.txt': 'hello world '.repeat(40) });
    throwsPreview(() => openZip(good.subarray(0, good.length - 5)), /damaged/);
    throwsPreview(() => openZip(good.subarray(0, 30)), /damaged/);
    throwsPreview(() => openZip(good.subarray(10)), /damaged/);
  });

  it('refuses a file over the size limit', () => {
    throwsPreview(() => openZip(new Uint8Array(XLSX_MAX_BYTES + 1)), /larger than the 10 MB/);
    throwsPreview(() => openZip(zipOf({ 'a.txt': 'x'.repeat(100) }), { ...ZIP_LIMITS, maxFileBytes: 50 }), /larger/);
  });

  it('refuses more parts than the limit', () => {
    const many = Object.fromEntries(Array.from({ length: 201 }, (_unused, index) => [`p${index}.txt`, 'x']));
    throwsPreview(() => openZip(zipOf(many)), /more than 200 parts/);
    assert.equal(openZip(zipOf(Object.fromEntries(Array.from({ length: 200 }, (_unused, index) => [`p${index}.txt`, 'x'])))).names.length, 200);
  });

  it('refuses unsafe part names', () => {
    for (const name of ['../evil.txt', 'a/../../evil.txt', 'a/../b.txt', '/etc/passwd', 'C:/windows/x', 'c:\\x', 'a\\b.txt', 'nul\0.txt']) {
      throwsPreview(() => openZip(zipOf({ [name]: 'x' })), /unsafe name/);
    }
    openZip(zipOf({ 'a/b..c/d.txt': 'x', '..hidden': 'x' }));
  });

  it('refuses a part listed twice', () => {
    const twice = bytes(buildZip([{ name: 'a.txt', data: text('1') }, { name: 'b.txt', data: text('2') }]));
    const patched = Uint8Array.from(twice);
    const entries = centralEntries(patched);
    const second = entries[1] + 46;
    patched.set(text('a'), second);
    throwsPreview(() => openZip(patched), /twice/);
  });

  it('refuses a zip bomb by what it declares: a part, or all parts together, that unpack to more than 50 MB', () => {
    const bomb = zipOf({ 'xl/worksheets/sheet1.xml': Buffer.alloc(60 * MB) });
    assert.ok(bomb.length < XLSX_MAX_BYTES, 'the file itself is small');
    throwsPreview(() => openZip(bomb), /more than 50 MB/);
    const together = zipOf({ 'a.xml': Buffer.alloc(30 * MB), 'b.xml': Buffer.alloc(30 * MB) });
    throwsPreview(() => openZip(together), /more than 50 MB/);
    assert.equal(openZip(zipOf({ 'a.xml': Buffer.alloc(20 * MB), 'b.xml': Buffer.alloc(20 * MB) })).names.length, 2);
  });

  it('refuses a zip bomb by what comes out when the declared size lies', async () => {
    const real = zipOf({ 'big.xml': Buffer.alloc(8 * MB, 97) });
    const lying = patchCentral(real, 0, 24, 4, 1000);
    const zip = openZip(lying);
    await rejects(zip.read('big.xml'), /more data than it says/);
    const stored = zipOf({ 'a.txt': 'x'.repeat(100) }, 'store');
    await rejects(openZip(patchCentral(stored, 0, 24, 4, 10)).read('a.txt'), /damaged/);
    const short = patchCentral(real, 0, 24, 4, 9 * MB);
    await rejects(openZip(short).read('big.xml'), /damaged/);
  });

  it('counts every unpack against one total', async () => {
    const zip = openZip(zipOf({ 'a.xml': Buffer.alloc(20 * MB, 98) }));
    await zip.read('a.xml');
    await zip.read('a.xml');
    await rejects(zip.read('a.xml'), /too much data/);
  });

  it('refuses damaged deflate data and unusual features', async () => {
    const good = zipOf({ 'a.txt': 'some text that compresses well '.repeat(100) });
    const damaged = Uint8Array.from(good);
    for (let index = 40; index < 80; index += 1) damaged[index] = 0xff;
    await rejects(openZip(damaged).read('a.txt'), /damaged/);
    const encrypted = patchCentral(good, 0, 8, 2, 1);
    await rejects(openZip(encrypted).read('a.txt'), /password/);
    await rejects(openZip(patchCentral(good, 0, 10, 2, 12)).read('a.txt'), /compression method/);
    await rejects(openZip(good).read('missing.txt'), /missing a part/);
    throwsPreview(() => openZip(patchCentral(good, 0, 20, 4, 0xffffffff)), /ZIP64/);
    const eocd = good.length - 22;
    const zip64 = Uint8Array.from(good);
    new DataView(zip64.buffer).setUint32(eocd + 16, 0xffffffff, true);
    throwsPreview(() => openZip(zip64), /ZIP64/);
    const parts = Uint8Array.from(good);
    new DataView(parts.buffer).setUint16(eocd + 4, 1, true);
    throwsPreview(() => openZip(parts), /several parts/);
    const header = Uint8Array.from(good);
    header[0] = 0;
    await rejects(openZip(header).read('a.txt'), /damaged/);
  });

  it('refuses a directory that points outside the file', () => {
    const good = zipOf({ 'a.txt': 'hello' });
    const eocd = good.length - 22;
    const wild = Uint8Array.from(good);
    new DataView(wild.buffer).setUint32(eocd + 16, good.length + 1000, true);
    throwsPreview(() => openZip(wild), /damaged/);
    const long = Uint8Array.from(good);
    new DataView(long.buffer).setUint16(centralEntries(long)[0] + 28, 60000, true);
    throwsPreview(() => openZip(long), /damaged/);
  });
});

describe('serialToText and formatKind', () => {
  it('turns serials into ISO dates around the 1900 leap year bug', () => {
    assert.equal(serialToText(1, 'date'), '1900-01-01');
    assert.equal(serialToText(59, 'date'), '1900-02-28');
    assert.equal(serialToText(60, 'date'), '1900-02-29');
    assert.equal(serialToText(61, 'date'), '1900-03-01');
    assert.equal(serialToText(25569, 'date'), '1970-01-01');
    assert.equal(serialToText(serialOf(2026, 11, 14), 'date'), '2026-11-14');
    assert.equal(serialToText(serialOf(2024, 2, 29), 'date'), '2024-02-29');
    assert.equal(serialToText(2958465, 'date'), '9999-12-31');
  });

  it('shows times, and only adds the time to a date when there is one', () => {
    assert.equal(serialToText(0.5, 'time'), '12:00');
    assert.equal(serialToText(0.75, 'datetime'), '18:00', 'serial 0 has no date, so only the time is shown');
    assert.equal(serialToText(45000.5, 'datetime'), '2023-03-15 12:00');
    assert.equal(serialToText(45000.5, 'date'), '2023-03-15');
    assert.equal(serialToText(45000 + 1 / 86400, 'datetime'), '2023-03-15 00:00:01');
    assert.equal(serialToText(45000.99999999, 'datetime'), '2023-03-16');
    assert.equal(serialToText(0.25, 'time'), '06:00');
    assert.equal(serialToText(1.5, 'time'), '12:00');
  });

  it('counts from 1904 when the workbook says so', () => {
    assert.equal(serialToText(0, 'date', true), '1904-01-01');
    assert.equal(serialToText(1462, 'date', true), '1908-01-02');
  });

  it('gives up on values that are not plausible dates', () => {
    for (const value of [-1, Number.NaN, Number.POSITIVE_INFINITY, 2958466, 1e12]) assert.equal(serialToText(value, 'date'), null, String(value));
    assert.equal(serialToText(0, 'date'), null);
  });

  it('knows which format codes are dates or times', () => {
    const dates = ['yyyy-mm-dd', 'dd/mm/yyyy', 'd-mmm-yy', 'mmmm', 'm/d/yy', '[$-409]dddd, mmmm dd, yyyy', 'yyyy\\-mm\\-dd', '[$-F800]dddd\\,\\ mmmm\\ dd\\,\\ yyyy', 'mmm-yy'];
    const times = ['h:mm', 'h:mm:ss AM/PM', '[h]:mm:ss', '[mm]:ss', 'mm:ss', 'h:mm;@', '[Red]hh:mm'];
    const both = ['yyyy-mm-dd hh:mm:ss', 'm/d/yy h:mm', 'dd.mm.yyyy hh:mm'];
    const neither = ['General', '0', '0.00', '#,##0.00', '0%', '0.00E+00', '@', '"day "0', '#,##0.00" EUR"', '"year"0', '[Red]0.00', '0.00_);(0.00)', '[$€-407] #,##0.00', '\\d0'];
    for (const code of dates) assert.equal(formatKind(code), 'date', code);
    for (const code of times) assert.equal(formatKind(code), 'time', code);
    for (const code of both) assert.equal(formatKind(code), 'datetime', code);
    for (const code of neither) assert.equal(formatKind(code), null, code);
  });
});

describe('openWorkbook', () => {
  it('reads the sample: sheet names in order, hidden sheets left out', async () => {
    const workbook = await openWorkbook(bytes(sampleXlsx()));
    assert.deepEqual(workbook.sheets, [{ name: 'Sales' }, { name: 'People' }]);
  });

  it('reads cells of every type, dates, shared strings and unicode', async () => {
    const workbook = await openWorkbook(bytes(sampleXlsx()));
    const sales = await workbook.readSheet(0);
    assert.equal(sales.columnCount, 6);
    assert.equal(sales.rowsCut, false);
    assert.deepEqual(sales.rows[0], ['Date', 'Region', 'Units', 'Revenue', 'Paid', '']);
    assert.deepEqual(sales.rows[1], ['2026-01-05', 'Lisbon', '40', '500', 'FALSE', '']);
    assert.equal(sales.rows[2][0], '2026-02-05', 'a custom date format');
    assert.equal(sales.rows[2][4], 'TRUE');
    assert.equal(sales.rows[2][3], '587.5', 'a number with a non date format is shown as stored');
    assert.deepEqual(sales.rows[12], ['2026-12-05', 'Faro', '117', '1462.5', 'TRUE', '']);
    assert.deepEqual(sales.rows[13], ['', '', '', '', '', ''], 'a row nobody wrote in is empty');
    assert.deepEqual(sales.rows[14], ['Total (inline string)', '', '1326', '#DIV/0!', '', '0.1']);
    assert.equal(sales.rows.length, 15);
    const people = await workbook.readSheet(1);
    assert.deepEqual(people.rows[1], ['Zoë Müller', 'Line one\nLine two']);
    assert.deepEqual(people.rows[2], ['東京 launch', '<b>not bold</b> & "quoted"']);
    assert.equal(people.rows[4][1], '2026-11-14', 'the day, the time is not in that format');
    assert.equal(people.columnCount, 2);
  });

  it('refuses a sheet number that does not exist, and keeps working afterwards', async () => {
    const workbook = await openWorkbook(bytes(sampleXlsx()));
    await rejects(workbook.readSheet(5), /not in the file/);
    await rejects(workbook.readSheet(-1), /not in the file/);
    assert.equal((await workbook.readSheet(0)).columnCount, 6);
    assert.equal(await workbook.readSheet(0), await workbook.readSheet(0), 'a sheet is read once');
  });

  it('shows all sheets when every one is hidden', async () => {
    const zip = bytes(buildZip([
      { name: 'xl/workbook.xml', data: text(`<workbook ${WORKBOOK_NS}><sheets><sheet name="Only" sheetId="1" state="veryHidden" r:id="rId1"/></sheets></workbook>`) },
      { name: 'xl/_rels/workbook.xml.rels', data: text(RELS(['worksheets/sheet1.xml'])) },
      { name: 'xl/worksheets/sheet1.xml', data: text(`<worksheet ${SHEET_NS}><sheetData>${inline('A1', 'visible after all')}</sheetData></worksheet>`) },
    ]));
    const workbook = await openWorkbook(zip);
    assert.deepEqual(workbook.sheets, [{ name: 'Only' }]);
    assert.equal((await workbook.readSheet(0)).rows[0][0], 'visible after all');
  });

  it('reads the cell types: shared, number, formula string, boolean, inline, error and plain date strings', async () => {
    const sheet = await firstSheet(workbookOf({
      S: `<row r="1">${cell('A1', 0, ' t="s"')}${cell('B1', '3.14159')}${cell('C1', 'result', ' t="str"')}${cell('D1', 1, ' t="b"')}${cell('E1', 0, ' t="b"')}${inline('F1', 'inline')}${cell('G1', '#N/A', ' t="e"')}${cell('H1', '2026-11-14T10:00:00Z', ' t="d"')}</row>`,
    }, { files: { 'xl/sharedStrings.xml': `<sst ${SHEET_NS}><si><t>shared</t></si></sst>` } }));
    assert.deepEqual(sheet.rows[0], ['shared', '3.14159', 'result', 'TRUE', 'FALSE', 'inline', '#N/A', '2026-11-14T10:00:00Z']);
  });

  it('uses the date format of the cell, with built-in and custom ids, the 1904 system and time of day', async () => {
    const styles = `<styleSheet ${SHEET_NS}><numFmts count="3"><numFmt numFmtId="170" formatCode="dd/mm/yyyy"/><numFmt numFmtId="171" formatCode="hh:mm"/><numFmt numFmtId="172" formatCode="0.0"/></numFmts><cellStyleXfs count="1"><xf numFmtId="14"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/><xf numFmtId="171"/><xf numFmtId="172"/><xf numFmtId="22"/></cellXfs></styleSheet>`;
    const rows = `<row r="1">${cell('A1', 45000, ' s="1"')}${cell('B1', 45000, ' s="2"')}${cell('C1', 0.5, ' s="3"')}${cell('D1', 45000, ' s="4"')}${cell('E1', 45000, ' s="0"')}${cell('F1', 45000.25, ' s="5"')}${cell('G1', 45000, ' s="99"')}${cell('H1', 'abc', ' s="1"')}${cell('I1', 45000, ' s="1" t="n"')}</row>`;
    const sheet = await firstSheet(workbookOf({ S: rows }, { files: { 'xl/styles.xml': styles } }));
    assert.deepEqual(sheet.rows[0], ['2023-03-15', '2023-03-15', '12:00', '45000', '45000', '2023-03-15 06:00', '45000', 'abc', '2023-03-15']);
    const books = await firstSheet(workbookOf({ S: `<row r="1">${cell('A1', 0, ' s="1"')}</row>` }, { workbookPr: '<workbookPr date1904="1"/>', files: { 'xl/styles.xml': styles } }));
    assert.equal(books.rows[0][0], '1904-01-01');
  });

  it('shows a number as stored when a cell has no usable format part or no styles file', async () => {
    const sheet = await firstSheet(workbookOf({ S: `<row r="1">${cell('A1', 45000, ' s="1"')}${cell('B1', '', '')}</row>` }));
    assert.deepEqual(sheet.rows[0], ['45000']);
  });

  it('ignores merged cells and positions cells by their address, whatever the order', async () => {
    const sheet = await firstSheet(workbookOf({ S: `<row r="3">${inline('C3', 'late')}${inline('A3', 'early')}</row><row r="1">${inline('B1', 'top')}</row>` }));
    assert.equal(sheet.columnCount, 3);
    assert.deepEqual(sheet.rows, [['', 'top', ''], ['', '', ''], ['early', '', 'late']]);
  });

  it('copes with cells and rows that have no address', async () => {
    const sheet = await firstSheet(workbookOf({ S: '<row><c t="inlineStr"><is><t>a</t></is></c><c t="inlineStr"><is><t>b</t></is></c></row><row><c t="inlineStr"><is><t>c</t></is></c></row><row r="5"><c><v>7</v></c></row>' }));
    assert.deepEqual(sheet.rows, [['a', 'b'], ['c', ''], ['', ''], ['', ''], ['7', '']]);
  });

  it('copes with bad shared string indexes, a missing shared strings file and bad cell addresses', async () => {
    const sheet = await firstSheet(workbookOf({ S: `<row r="1">${cell('A1', 5, ' t="s"')}${cell('B1', 'x', ' t="s"')}${cell('C1', '-1', ' t="s"')}${cell('A$1', 'junk')}</row>` }));
    assert.equal(sheet.rows.flat().filter(Boolean).length, 1, 'only the cell with a bad address, placed next to the others, has any text');
    assert.deepEqual(sheet.rows[0], ['', '', '', 'junk']);
  });

  it('joins rich text runs, skips phonetic hints and decodes escapes in shared strings', async () => {
    const strings = `<sst ${SHEET_NS}><si><r><t>Hel</t></r><r><rPr><b/></rPr><t xml:space="preserve">lo </t></r><r><t>world</t></r><rPh sb="0" eb="1"><t>ハロー</t></rPh></si><si><t>line_x000D__x000A_break &amp; &lt;tag&gt;</t></si><si/></sst>`;
    const sheet = await firstSheet(workbookOf({ S: `<row r="1">${cell('A1', 0, ' t="s"')}${cell('B1', 1, ' t="s"')}${cell('C1', 2, ' t="s"')}</row>` }, { files: { 'xl/sharedStrings.xml': strings } }));
    assert.deepEqual(sheet.rows[0], ['Hello world', 'line\r\nbreak & <tag>'], 'an empty string leaves its cell empty');
  });

  it('joins runs of an inline string and skips its phonetic hints', async () => {
    const sheet = await firstSheet(workbookOf({ S: '<row r="1"><c r="A1" t="inlineStr"><is><r><t>ab</t></r><r><t>cd</t></r><rPh><t>zz</t></rPh></is></c></row>' }));
    assert.equal(sheet.rows[0][0], 'abcd');
  });

  it('understands namespace prefixes on every element', async () => {
    const prefixed = bytes(buildZip([
      { name: 'xl/workbook.xml', data: text('<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><x:sheets><x:sheet name="P" sheetId="1" r:id="rId1"/></x:sheets></x:workbook>') },
      { name: 'xl/_rels/workbook.xml.rels', data: text(RELS(['worksheets/sheet1.xml'])) },
      { name: 'xl/worksheets/sheet1.xml', data: text('<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData><x:row r="1"><x:c r="A1" t="inlineStr"><x:is><x:t>prefixed</x:t></x:is></x:c></x:row></x:sheetData></x:worksheet>') },
    ]));
    assert.equal((await firstSheet(prefixed)).rows[0][0], 'prefixed');
  });

  it('keeps the first 2000 rows and says so, but not for empty rows after them', async () => {
    const rows = Array.from({ length: 2005 }, (_unused, index) => `<row r="${index + 1}">${inline(`A${index + 1}`, `r${index + 1}`)}</row>`).join('');
    const sheet = await firstSheet(workbookOf({ S: rows }));
    assert.equal(sheet.rows.length, 2000);
    assert.equal(sheet.rows.at(-1)[0], 'r2000');
    assert.equal(sheet.rowsCut, true);
    const exact = await firstSheet(workbookOf({ S: `${rows.split('<row r="2001">')[0]}<row r="2001"/><row r="2002"><c r="A2002" s="1"/></row>` }));
    assert.equal(exact.rows.length, 2000);
    assert.equal(exact.rowsCut, false);
    const small = await firstSheet(workbookOf({ S: '<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>b</t></is></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>c</t></is></c></row>' }), { maxRows: 2, maxColumns: 100 });
    assert.equal(small.rows.length, 2);
    assert.equal(small.rowsCut, true);
  });

  it('does not read on past the row limit once it has found more data', async () => {
    const real = Array.from({ length: 2001 }, (_unused, index) => `<row r="${index + 1}">${inline(`A${index + 1}`, 'x')}</row>`).join('');
    const sheet = await firstSheet(workbookOf({ S: `${real}<row r="2002"><c r="A2002" t="inlineStr"><is><t>never read</t>` }));
    assert.equal(sheet.rowsCut, true, 'the broken tail after the cut is not even looked at');
  });

  it('keeps the first 100 columns and says so', async () => {
    const cells = Array.from({ length: 150 }, (_unused, index) => inline(`${columnLetters(index)}1`, `c${index}`)).join('');
    const sheet = await firstSheet(workbookOf({ S: `<row r="1">${cells}</row>` }));
    assert.equal(sheet.columnCount, 100);
    assert.equal(sheet.rows[0].at(-1), 'c99');
    assert.equal(sheet.columnsCut, true);
    assert.equal((await firstSheet(workbookOf({ S: `<row r="1">${inline('CV1', 'last')}</row>` }))).columnsCut, false);
  });

  it('cuts a huge cell, in a sheet and in the shared strings', async () => {
    const huge = 'h'.repeat(2 * MB);
    const sheet = await firstSheet(workbookOf({ S: `<row r="1">${inline('A1', huge)}${cell('B1', 0, ' t="s"')}${cell('C1', 'v'.repeat(500_000), ' t="str"')}</row>` }, { files: { 'xl/sharedStrings.xml': `<sst ${SHEET_NS}><si><t>${huge}</t></si></sst>` } }));
    for (const value of sheet.rows[0]) {
      assert.ok(value.length <= TABLE_MAX_CELL_CHARS + 1);
      assert.ok(value.endsWith('\u2026'));
    }
  });

  it('refuses a workbook that is not one', async () => {
    await rejects(openWorkbook(new Uint8Array(0)), /not a valid \.xlsx/);
    await rejects(openWorkbook(text('Name,Amount\nBob,1\n')), /not a valid \.xlsx/);
    await rejects(openWorkbook(bytes(buildZip([{ name: 'hello.txt', data: text('hi') }]))), /not a valid \.xlsx/);
    await rejects(openWorkbook(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])), /older Excel file|password/);
    await rejects(openWorkbook(bytes(buildZip([{ name: 'xl/workbook.xml', data: text(`<workbook ${WORKBOOK_NS}><sheets/></workbook>`) }]))), /no sheets/);
  });

  it('refuses a truncated or damaged file', async () => {
    const good = bytes(sampleXlsx());
    await rejects(openWorkbook(good.subarray(0, good.length - 30)), /damaged/);
    await rejects(openWorkbook(good.subarray(0, 100)), /damaged/);
    const flipped = Uint8Array.from(good);
    for (let index = 30; index < good.length - 300; index += 7) flipped[index] = flipped[index] ^ 0xaa;
    await rejects(async () => {
      const workbook = await openWorkbook(flipped);
      await Promise.all(workbook.sheets.map((_sheet, index) => workbook.readSheet(index)));
    });
  });

  it('refuses XML with a document type declaration, in the workbook and in a sheet', async () => {
    const evil = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]>';
    await rejects(openWorkbook(zipOf({ 'xl/workbook.xml': `${evil}<workbook/>` })), /document type/);
    const sheetBomb = bytes(buildZip([
      { name: 'xl/workbook.xml', data: text(`<workbook ${WORKBOOK_NS}><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`) },
      { name: 'xl/_rels/workbook.xml.rels', data: text(RELS(['worksheets/sheet1.xml'])) },
      { name: 'xl/worksheets/sheet1.xml', data: text(`${evil}<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>&b;</t></is></c></row></sheetData></worksheet>`) },
    ]));
    const workbook = await openWorkbook(sheetBomb);
    await rejects(workbook.readSheet(0), /document type/);
  });

  it('refuses malformed sheet XML, and tries again the next time', async () => {
    const broken = bytes(buildZip([
      { name: 'xl/workbook.xml', data: text(`<workbook ${WORKBOOK_NS}><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`) },
      { name: 'xl/_rels/workbook.xml.rels', data: text(RELS(['worksheets/sheet1.xml'])) },
      { name: 'xl/worksheets/sheet1.xml', data: text('<worksheet><sheetData><row r="1"><c r="A1"><v>1</row></sheetData></worksheet>') },
    ]));
    const workbook = await openWorkbook(broken);
    await rejects(workbook.readSheet(0), /XML/);
    await rejects(workbook.readSheet(0), /XML/);
  });

  it('never follows a sheet address out of the archive', async () => {
    const zip = bytes(buildZip([
      { name: 'xl/workbook.xml', data: text(`<workbook ${WORKBOOK_NS}><sheets><sheet name="Out" sheetId="1" r:id="rId1"/><sheet name="Missing" sheetId="2" r:id="rId2"/><sheet name="Ext" sheetId="3" r:id="rId3"/></sheets></workbook>`) },
      { name: 'xl/_rels/workbook.xml.rels', data: text(`<Relationships>${['../../../etc/passwd', 'worksheets/none.xml'].map((target, index) => `<Relationship Id="rId${index + 1}" Type="x/worksheet" Target="${target}"/>`).join('')}<Relationship Id="rId3" Type="x/worksheet" TargetMode="External" Target="http://evil.example/s.xml"/></Relationships>`) },
    ]));
    await rejects(openWorkbook(zip), /no sheets/);
  });

  it('allows an absolute target and a .. that stays inside the archive', async () => {
    const zip = bytes(buildZip([
      { name: 'xl/workbook.xml', data: text(`<workbook ${WORKBOOK_NS}><sheets><sheet name="A" sheetId="1" r:id="rId1"/><sheet name="B" sheetId="2" r:id="rId2"/></sheets></workbook>`) },
      { name: 'xl/_rels/workbook.xml.rels', data: text(RELS(['/xl/worksheets/a.xml', 'sub/../worksheets/./b.xml'])) },
      { name: 'xl/worksheets/a.xml', data: text(`<worksheet><sheetData>${inline('A1', 'one')}</sheetData></worksheet>`.replace('<sheetData>', '<sheetData><row r="1">').replace('</sheetData>', '</row></sheetData>')) },
      { name: 'xl/worksheets/b.xml', data: text(`<worksheet><sheetData><row r="1">${inline('A1', 'two')}</row></sheetData></worksheet>`) },
    ]));
    const workbook = await openWorkbook(zip);
    assert.equal((await workbook.readSheet(0)).rows[0][0], 'one');
    assert.equal((await workbook.readSheet(1)).rows[0][0], 'two');
  });

  it('refuses a zip bomb inside a workbook', async () => {
    const bomb = bytes(buildZip([
      { name: 'xl/workbook.xml', data: text(`<workbook ${WORKBOOK_NS}><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`) },
      { name: 'xl/_rels/workbook.xml.rels', data: text(RELS(['worksheets/sheet1.xml'])) },
      { name: 'xl/worksheets/sheet1.xml', data: Buffer.concat([text('<worksheet><sheetData>'), Buffer.alloc(70 * MB, 32), text('</sheetData></worksheet>')]) },
    ]));
    assert.ok(bomb.length < XLSX_MAX_BYTES);
    await rejects(openWorkbook(bomb), /more than 50 MB/);
  });

  it('reads many cells quickly', async () => {
    const rows = Array.from({ length: 2000 }, (_unused, row) => `<row r="${row + 1}">${Array.from({ length: 100 }, (_cell, column) => cell(`${columnLetters(column)}${row + 1}`, row * column)).join('')}</row>`).join('');
    const started = performance.now();
    const sheet = await firstSheet(workbookOf({ S: rows }));
    assert.equal(sheet.rows.length, 2000);
    assert.equal(sheet.columnCount, 100);
    assert.equal(sheet.rows[1999][99], String(1999 * 99));
    assert.ok(performance.now() - started < 3000);
  });
});

describe('tableFromResponse', () => {
  const responseOf = (body, headers = {}) => new Response(body, { headers });

  it('reads a CSV with a byte order mark into one sheet with a header row', async () => {
    const source = await tableFromResponse('table', responseOf(SAMPLE_CSV), { extension: 'csv' });
    assert.deepEqual(source.sheets, [{ name: '' }]);
    assert.equal(source.firstRowHeader, true);
    assert.equal(source.bytesCut, 0);
    const data = await source.loadSheet(0);
    assert.equal(data.rows[1][1], 'Müller; Söhne & Co');
    assert.equal(data.columnCount, 4);
  });

  it('refuses an empty or binary CSV', async () => {
    await rejects(tableFromResponse('table', responseOf('')), /empty/);
    await rejects(tableFromResponse('table', responseOf(new Uint8Array([97, 44, 0, 1, 2]))), /does not look like text/);
  });

  it('drops the half line at the byte limit and says how much was read', async () => {
    const line = `${'x'.repeat(98)},1\n`;
    const body = line.repeat(Math.ceil((CSV_PREVIEW_LIMIT + 500) / line.length));
    const source = await tableFromResponse('table', responseOf(body));
    assert.equal(source.bytesCut, CSV_PREVIEW_LIMIT);
    const data = await source.loadSheet(0);
    assert.ok(data.rowsCut, 'far more than 2000 rows');
    assert.equal(data.rows.length, 2000);
    const tail = await tableFromResponse('table', responseOf(`${'a,b\n'.repeat(3)}x`));
    assert.equal((await tail.loadSheet(0)).rows.length, 4, 'a file that fits is not trimmed');
  });

  it('reads an xlsx with its sheets', async () => {
    const source = await tableFromResponse('xlsx', responseOf(sampleXlsx()));
    assert.deepEqual(source.sheets.map((sheet) => sheet.name), ['Sales', 'People']);
    assert.equal(source.firstRowHeader, false);
    assert.equal((await source.loadSheet(1)).rows[0][0], 'Name');
  });

  it('refuses an xlsx over 10 MB, by the header or by the bytes, without reading it all', async () => {
    await rejects(tableFromResponse('xlsx', responseOf('x', { 'content-length': String(XLSX_MAX_BYTES + 1) })), /larger than the 10 MB/);
    let pulled = 0;
    const endless = new ReadableStream({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(MB));
      },
    }, { highWaterMark: 0 });
    await rejects(tableFromResponse('xlsx', responseOf(endless)), /larger than the 10 MB/);
    assert.ok(pulled <= 12, `pulled ${pulled} chunks`);
  });

  it('refuses an empty, a non xlsx and a legacy xls body', async () => {
    await rejects(tableFromResponse('xlsx', responseOf('')), /empty/);
    await rejects(tableFromResponse('xlsx', responseOf('a,b\n1,2')), /not a valid \.xlsx/);
    await rejects(tableFromResponse('xlsx', responseOf(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]))), /older Excel/);
  });
});
