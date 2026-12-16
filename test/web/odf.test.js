import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ODF_MIME, odfZip, odsCell, odsContent, odsRow, pngBytes, sampleOdp, sampleOds, sampleOdt } from '../../dev/mock/office-samples.ts';
import { buildZip } from '../../dev/mock/zip-build.ts';
import { openOds, openOdp, readOdt } from '../../web/js/views/mail/odf-read.js';
import { DOC_MAX_PARAGRAPHS, SLIDE_MAX_COUNT, SLIDE_MAX_PARAGRAPHS, paragraphText } from '../../web/js/views/mail/office-model.js';
import { PreviewError, TABLE_MAX_COLUMNS, TABLE_MAX_ROWS } from '../../web/js/views/mail/table-model.js';

const MB = 1024 * 1024;
const bytes = (buffer) => new Uint8Array(buffer);
const rejects = (promise, pattern) => assert.rejects(promise, (error) => error instanceof PreviewError && pattern.test(error.message), String(pattern));
const NS = 'xmlns:office="o" xmlns:text="t" xmlns:table="b" xmlns:style="s" xmlns:fo="f" xmlns:draw="d" xmlns:xlink="x" xmlns:svg="v" xmlns:presentation="p"';
const odt = (body, styles = '') => bytes(odfZip('odt', `<office:document-content ${NS}>${styles}<office:body><office:text>${body}</office:text></office:body></office:document-content>`, [['Pictures/image1.png', pngBytes()]]));
const odp = (slides) => bytes(odfZip('odp', `<office:document-content ${NS}><office:body><office:presentation>${slides}</office:presentation></office:body></office:document-content>`, [['Pictures/image1.png', pngBytes()]]));
const textOf = (block) => (block.type === 'p' ? paragraphText(block) : `[${block.type}]`);
const flat = (blocks) => blocks.flatMap((block) => (block.type === 'table' ? block.rows.flatMap((row) => row.cells.flatMap((cell) => flat(cell.blocks))) : [block]));

describe('.ods', () => {
  it('reads the sample: sheet names in order, the hidden sheet left out, cell text as it is displayed', async () => {
    const book = await openOds(bytes(sampleOds()));
    assert.deepEqual(book.sheets, [{ name: 'Sales' }, { name: 'Notes' }]);
    const sales = await book.readSheet(0);
    assert.deepEqual(sales.rows.slice(0, 4), [
      ['Date', 'Region', 'Units', 'Revenue', 'Paid'], ['05/01/2026', 'Lisbon', '40', '€500.00', 'TRUE'], ['05/02/2026', 'Porto', '47', '€587.50', 'FALSE'],
      ['Total', '', '87', '', ''],
    ]);
    assert.deepEqual(sales.rows.slice(4), [['x', 'x', 'x', '', ''], ['x', 'x', 'x', '', ''], ['x', 'x', 'x', '', '']], 'a repeated row and repeated cells');
    assert.deepEqual([sales.rowsCut, sales.columnsCut, sales.columnCount], [false, false, 5]);
    assert.equal(JSON.stringify(sales).includes('comment text'), false, 'a comment is not a cell');
    const notes = await book.readSheet(1);
    assert.deepEqual(notes.rows, [['Name', 'Note'], ['Zoë Müller', 'Two   spaces'], ['東京 launch', '<b>not bold</b> & <script>alert(1)</script>']]);
    await rejects(book.readSheet(5), /not in the file/);
  });

  it(`shows ${TABLE_MAX_ROWS} rows and ${TABLE_MAX_COLUMNS} columns at most, however the repeats are written`, async () => {
    const cellsOf = (count) => `<table:table-cell table:number-columns-repeated="${count}" office:value-type="string"><text:p>c</text:p></table:table-cell>`;
    const tall = await (await openOds(bytes(odfZip('ods', odsContent(`<table:table table:name="T">${odsRow(cellsOf(1), 1_048_576)}</table:table>`))))).readSheet(0);
    assert.equal(tall.rows.length, TABLE_MAX_ROWS);
    assert.equal(tall.rowsCut, true);
    const wide = await (await openOds(bytes(odfZip('ods', odsContent(`<table:table table:name="T">${odsRow(cellsOf(1_048_576), 2)}</table:table>`))))).readSheet(0);
    assert.deepEqual([wide.columnCount, wide.columnsCut, wide.rowsCut, wide.rows.length], [TABLE_MAX_COLUMNS, true, false, 2]);
    const late = await (await openOds(bytes(odfZip('ods', odsContent(`<table:table table:name="T">${odsRow('<table:table-cell/>', 5000)}${odsRow(cellsOf(1))}</table:table>`))))).readSheet(0);
    assert.equal(late.rowsCut, true, 'data after the limit is not shown');
    assert.deepEqual(late.rows, []);
    const exact = await (await openOds(bytes(odfZip('ods', odsContent(`<table:table table:name="T">${odsRow(cellsOf(1), TABLE_MAX_ROWS)}${odsRow('<table:table-cell/>', 1_000_000)}</table:table>`))))).readSheet(0);
    assert.deepEqual([exact.rows.length, exact.rowsCut], [TABLE_MAX_ROWS, false], 'empty rows after the limit are not data');
  });

  it('shows a stored value when the cell has no text, and nothing for a cell with neither', async () => {
    const cells = '<table:table-cell office:value-type="float" office:value="12.5"/><table:table-cell office:value-type="boolean" office:boolean-value="true"/><table:table-cell office:value-type="boolean" office:boolean-value="false"/>'
      + '<table:table-cell office:value-type="date" office:date-value="2026-11-14T09:30:00"/><table:table-cell office:value-type="time" office:time-value="PT09H05M30S"/><table:table-cell office:value-type="string" office:string-value="stored"/><table:table-cell office:value-type="percentage" office:value="0.5"/><table:table-cell/>';
    const sheet = await (await openOds(bytes(odfZip('ods', odsContent(`<table:table table:name="T">${odsRow(cells)}</table:table>`))))).readSheet(0);
    assert.deepEqual(sheet.rows[0], ['12.5', 'TRUE', 'FALSE', '2026-11-14 09:30:00', '09:05:30', 'stored', '0.5']);
  });

  it('ignores a table inside a cell and keeps several paragraphs of one cell on separate lines', async () => {
    const nested = '<table:table-cell office:value-type="string"><text:p>outer</text:p><table:table table:name="in"><table:table-row><table:table-cell><text:p>inner</text:p></table:table-cell></table:table-row></table:table></table:table-cell>';
    const lines = '<table:table-cell office:value-type="string"><text:p>one</text:p><text:p>two<text:line-break/>three<text:tab/>four</text:p></table:table-cell>';
    const sheet = await (await openOds(bytes(odfZip('ods', odsContent(`<table:table table:name="T">${odsRow(nested)}${odsRow(lines)}</table:table>`))))).readSheet(0);
    assert.deepEqual(sheet.rows, [['outer'], ['one\ntwo\nthree\tfour']]);
  });

  it('cuts a very long cell, caps the sheets, and shows all of them when every one is hidden', async () => {
    const sheet = await (await openOds(bytes(odfZip('ods', odsContent(`<table:table table:name="T">${odsRow(odsCell.string('y'.repeat(5000)))}</table:table>`))))).readSheet(0);
    assert.equal(sheet.rows[0][0].length, 1001);
    const many = Array.from({ length: 230 }, (_unused, index) => `<table:table table:name="S${index}">${odsRow(odsCell.string('x'))}</table:table>`).join('');
    assert.equal((await openOds(bytes(odfZip('ods', odsContent(many))))).sheets.length, 200);
    const hidden = '<table:table table:name="A" table:display="false"><table:table-row><table:table-cell office:value-type="string"><text:p>a</text:p></table:table-cell></table:table-row></table:table>';
    assert.deepEqual((await openOds(bytes(odfZip('ods', odsContent(hidden))))).sheets, [{ name: 'A' }]);
    await rejects(openOds(bytes(odfZip('ods', odsContent('')))), /no sheets/);
  });

  it('reads a million-row, thousand-column file written the way LibreOffice writes empty space, in no time', async () => {
    const start = process.cpuUsage();
    const book = await openOds(bytes(odfZip('ods', odsContent(`<table:table table:name="T">${odsRow(odsCell.string('a'))}${odsRow('<table:table-cell table:number-columns-repeated="1024"/>', 1_048_575)}</table:table>`))));
    assert.deepEqual((await book.readSheet(0)).rows, [['a']]);
    const spent = process.cpuUsage(start);
    assert.ok((spent.user + spent.system) / 1000 < 2000);
  });
});

describe('.odt', () => {
  it('reads the sample: a title, headings, formatting, a link, a line break, lists, a table, a picture, a page break', async () => {
    const { blocks, cut, imagesSkipped } = await readOdt(bytes(sampleOdt()));
    assert.equal(cut, false);
    assert.equal(imagesSkipped, 1, 'the remote picture is counted as not shown');
    assert.deepEqual(blocks.slice(0, 2).map((block) => [block.kind, textOf(block)]), [['title', 'Lisbon launch plan'], ['h1', 'Quarterly planning']]);
    const formatted = blocks[2].runs.map((entry) => [entry.text, !!entry.bold, !!entry.italic, !!entry.underline, !!entry.strike, entry.link ?? null]);
    assert.deepEqual(formatted, [
      ['Plain, ', false, false, false, false, null], ['bold', true, false, false, false, null], [', ', false, false, false, false, null], ['italic and underlined', false, true, true, false, null],
      [', ', false, false, false, false, null], ['struck', false, false, false, true, null], [' and ', false, false, false, false, null], ['a link', false, false, false, false, 'https://example.com/odt-plan'],
      [' and a hostile link.', false, false, false, false, null],
    ]);
    assert.deepEqual(blocks[3].runs.map((entry) => entry.lineBreak ?? entry.text), ['A bold paragraph', true, 'after a line break']);
    assert.equal(blocks[3].runs[0].bold, true, 'a bold paragraph style');
  });

  it('counts bullet and numbered lists, and nests them', async () => {
    const { blocks } = await readOdt(bytes(sampleOdt()));
    const lists = blocks.filter((block) => block.type === 'p' && block.list !== null).map((block) => [textOf(block), block.list.ordered, block.list.level, block.list.label]);
    assert.deepEqual(lists, [
      ['Book the venue', false, 0, '\u2022'], ['Confirm the caterer', false, 0, '\u2022'], ['Vegetarian options', false, 1, '\u25E6'], ['First step', true, 0, '1.'], ['Second step', true, 0, '2.'],
    ]);
  });

  it('reads a table with a cell across two columns, a picture with its text, a page break, and shows markup as text', async () => {
    const { blocks } = await readOdt(bytes(sampleOdt()));
    const table = blocks.find((block) => block.type === 'table');
    assert.deepEqual(table.rows.map((row) => row.cells.map((cell) => [textOf(cell.blocks[0]), cell.colSpan])), [[['Region', 1], ['Units', 1]], [['Combined cells', 2]]]);
    const picture = blocks.find((block) => block.type === 'p' && block.runs.some((entry) => entry.image)).runs.find((entry) => entry.image).image;
    assert.deepEqual([picture.type, picture.alt], ['image/png', 'Gradient sample picture']);
    const at = blocks.findIndex((block) => block.type === 'pagebreak');
    assert.deepEqual([blocks[at + 1].kind, textOf(blocks[at + 1])], ['h2', 'Appendix']);
    assert.equal(textOf(blocks.at(-1)), '<b>not bold</b> & <script>alert(1)</script> are shown as text. Zoë Müller, 東京.');
  });

  it('leaves out comments, footnotes, tracked changes and text boxes', async () => {
    const { blocks } = await readOdt(odt('<text:p>kept<office:annotation><text:p>comment</text:p></office:annotation><text:note><text:note-body><text:p>footnote</text:p></text:note-body></text:note></text:p><text:tracked-changes><text:changed-region><text:deletion><text:p>deleted</text:p></text:deletion></text:changed-region></text:tracked-changes><text:p>a<draw:frame><draw:text-box><text:p>in a box</text:p></draw:text-box></draw:frame>b</text:p>'));
    assert.deepEqual(blocks.map(textOf), ['kept', 'ab']);
  });

  it(`shows the first ${DOC_MAX_PARAGRAPHS} paragraphs and says so`, async () => {
    const { blocks, cut } = await readOdt(odt(Array.from({ length: DOC_MAX_PARAGRAPHS + 40 }, (_unused, index) => `<text:p>p${index}</text:p>`).join('')));
    assert.equal(blocks.length, DOC_MAX_PARAGRAPHS);
    assert.equal(cut, true);
    assert.equal((await readOdt(odt(Array.from({ length: DOC_MAX_PARAGRAPHS }, () => '<text:p>x</text:p>').join('')))).cut, false);
  });

  it('keeps tables to three levels, collapses spaces the way OpenDocument does, and survives styles that loop', async () => {
    const wrap = (inner, depth) => (depth === 0 ? inner : wrap(`<table:table><table:table-row><table:table-cell><text:p>level ${depth}</text:p>${inner}</table:table-cell></table:table-row></table:table>`, depth - 1));
    const { blocks } = await readOdt(odt(wrap('<text:p>deepest</text:p>', 6) + '<text:p>a   b\n  c<text:s text:c="2"/>d</text:p><text:p text:style-name="L1">looped</text:p>', '<office:automatic-styles><style:style style:name="L1" style:parent-style-name="L2"/><style:style style:name="L2" style:parent-style-name="L1"/></office:automatic-styles>'));
    let depth = 0;
    for (let level = blocks.find((block) => block.type === 'table'); level !== undefined; level = level.rows[0].cells[0].blocks.find((block) => block.type === 'table')) depth += 1;
    assert.equal(depth, 3);
    assert.ok(flat(blocks).some((block) => textOf(block) === 'deepest'));
    assert.deepEqual(blocks.slice(-2).map(textOf), ['a b c  d', 'looped']);
  });

  it('never loads a picture linked from outside, and only shows pictures that are PNG, JPEG, GIF or WebP', async () => {
    const frame = (href) => `<text:p><draw:frame><draw:image xlink:href="${href}"/></draw:frame>x</text:p>`;
    const zip = bytes(odfZip('odt', `<office:document-content ${NS}><office:body><office:text>${frame('Pictures/image1.png')}${frame('https://tracker.example/p.png')}${frame('//tracker.example/p.png')}${frame('file:///etc/passwd')}${frame('../outside.png')}${frame('Pictures/page.svg')}${frame('Pictures/missing.png')}</office:text></office:body></office:document-content>`, [['Pictures/image1.png', pngBytes()], ['Pictures/page.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>']]));
    const { blocks, imagesSkipped } = await readOdt(zip);
    assert.equal(blocks.flatMap((block) => block.runs.filter((entry) => entry.image)).length, 1);
    assert.equal(imagesSkipped, 6, 'every one that is not a picture inside the file is counted, and none of them was fetched');
  });
});

describe('.odp', () => {
  it('reads the sample: slides, titles first, bullets, notes, and a picture with its description', async () => {
    const deck = await openOdp(bytes(sampleOdp()));
    assert.equal(deck.count, 2);
    assert.equal(deck.slidesCut, false);
    const first = await deck.readSlide(0);
    assert.deepEqual([first.title, first.blocks.map(textOf), first.notes.map(textOf)], ['Lisbon launch', ['Lisbon launch', 'Plan for the autumn season'], ['Remember to thank the venue team.']]);
    assert.equal(first.blocks[0].kind, 'title');
    const second = await deck.readSlide(1);
    assert.deepEqual(second.blocks.map(textOf), ['Goals', 'Open the second studio', 'Hire two designers', '']);
    assert.deepEqual(second.blocks.slice(1, 3).map((block) => block.list.label), ['\u2022', '\u2022']);
    assert.equal(second.blocks[3].runs[0].image.alt, 'Gradient on a slide');
    assert.deepEqual(second.notes, []);
  });

  it('gives every read its own copy, so a picture is not kept inside the presentation', async () => {
    const deck = await openOdp(bytes(sampleOdp()));
    const one = await deck.readSlide(1);
    one.blocks.length = 0;
    const two = await deck.readSlide(1);
    assert.equal(two.blocks.length, 4);
    assert.notEqual(two.blocks[3].runs[0].image.bytes, (await deck.readSlide(1)).blocks[3].runs[0].image.bytes);
    for (let at = 0; at < 100; at += 1) await deck.readSlide(1);
    await rejects(deck.readSlide(7), /not in the file/);
  });

  it(`shows ${SLIDE_MAX_COUNT} slides at most and ${SLIDE_MAX_PARAGRAPHS} paragraphs on one slide, and says so`, async () => {
    const deck = await openOdp(odp(Array.from({ length: SLIDE_MAX_COUNT + 20 }, (_unused, index) => `<draw:page draw:name="p${index}"><draw:frame presentation:class="title"><draw:text-box><text:p>S${index + 1}</text:p></draw:text-box></draw:frame></draw:page>`).join('')));
    assert.deepEqual([deck.count, deck.slidesCut], [SLIDE_MAX_COUNT, true]);
    assert.equal((await deck.readSlide(SLIDE_MAX_COUNT - 1)).title, `S${SLIDE_MAX_COUNT}`);
    const crowded = await openOdp(odp(`<draw:page><draw:frame><draw:text-box>${Array.from({ length: SLIDE_MAX_PARAGRAPHS + 30 }, (_unused, index) => `<text:p>l${index}</text:p>`).join('')}</draw:text-box></draw:frame></draw:page><draw:page><draw:frame><draw:text-box><text:p>next</text:p></draw:text-box></draw:frame></draw:page>`));
    const slide = await crowded.readSlide(0);
    assert.deepEqual([slide.blocks.length, slide.cut], [SLIDE_MAX_PARAGRAPHS, true]);
    assert.deepEqual([(await crowded.readSlide(1)).cut, (await crowded.readSlide(1)).blocks.length], [false, 1], 'the next slide starts again');
  });

  it('keeps notes with the slide they belong to, and leaves out frames of the notes page that are not notes', async () => {
    const deck = await openOdp(odp('<draw:page><draw:frame><draw:text-box><text:p>one</text:p></draw:text-box></draw:frame><presentation:notes><draw:frame presentation:class="page"><draw:text-box><text:p>thumbnail text</text:p></draw:text-box></draw:frame><draw:frame presentation:class="notes"><draw:text-box><text:p>note one</text:p></draw:text-box></draw:frame></presentation:notes></draw:page><draw:page><draw:frame><draw:text-box><text:p>two</text:p></draw:text-box></draw:frame></draw:page>'));
    const [one, two] = [await deck.readSlide(0), await deck.readSlide(1)];
    assert.deepEqual([one.blocks.map(textOf), one.notes.map(textOf), two.blocks.map(textOf), two.notes.map(textOf)], [['one'], ['note one'], ['two'], []]);
  });

  it('refuses a presentation with no slides', async () => {
    await rejects(openOdp(odp('')), /no slides/);
  });
});

describe('OpenDocument files that are refused', () => {
  const kinds = [['ods', openOds, sampleOds], ['odt', readOdt, sampleOdt], ['odp', openOdp, sampleOdp]];

  it('refuses what is not a zip, a zip of another kind, and a file of the wrong OpenDocument type', async () => {
    for (const [kind, open, sample] of kinds) {
      await rejects(open(bytes(Buffer.from('hello'))), new RegExp(`not a valid \\.${kind}`));
      await rejects(open(new Uint8Array(0)), new RegExp(`not a valid \\.${kind}`));
      await rejects(open(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])), /older Office file/);
      await rejects(open(bytes(buildZip([{ name: 'content.xml', data: Buffer.from('<x/>') }]))), new RegExp(`not a valid \\.${kind}`));
      await rejects(open(bytes(buildZip([{ name: 'mimetype', data: Buffer.from('text/plain') }, { name: 'content.xml', data: Buffer.from('<x/>') }]))), new RegExp(`not a valid \\.${kind}`));
      await rejects(open(bytes(sample()).subarray(0, 100)), /damaged|not a valid/);
      const other = kind === 'ods' ? 'odt' : 'ods';
      await rejects(open(bytes(odfZip(other, '<x/>'))), new RegExp(`not a valid \\.${kind}`));
    }
  });

  it('refuses an encrypted file, a DOCTYPE, broken XML, a content part that is too big and a file over 15 MB', async () => {
    for (const [kind, open] of kinds) {
      const encrypted = bytes(odfZip(kind, '<office:document-content xmlns:office="o"/>', [['META-INF/manifest.xml', '<manifest:manifest xmlns:manifest="m"><manifest:file-entry manifest:full-path="content.xml"><manifest:encryption-data manifest:checksum-type="SHA1"/></manifest:file-entry></manifest:manifest>']]));
      await rejects(open(encrypted), /protected with a password/);
      await rejects(open(bytes(odfZip(kind, '<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]><office:document-content xmlns:office="o">&x;</office:document-content>'))), /document type declaration/);
      await rejects(open(bytes(odfZip(kind, '<office:document-content xmlns:office="o"><office:body>'))), /XML that could not be read/);
      const huge = new Uint8Array(15 * MB + 1);
      huge.set([0x50, 0x4b]);
      await rejects(open(huge), /larger than the 15 MB/);
    }
    await rejects(readOdt(bytes(odfZip('odt', `<office:document-content ${NS}>${' '.repeat(9 * MB)}</office:document-content>`))), /too large/);
    await rejects(openOdp(bytes(odfZip('odp', `<office:document-content ${NS}>${' '.repeat(9 * MB)}</office:document-content>`))), /too large/);
  });

  it('accepts every OpenDocument type by its own media type only', () => {
    assert.deepEqual(Object.values(ODF_MIME).sort(), ['application/vnd.oasis.opendocument.presentation', 'application/vnd.oasis.opendocument.spreadsheet', 'application/vnd.oasis.opendocument.text']);
  });
});
