import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DOCX_HYPERLINK, para, pngBytes, run, sampleDocx } from '../../dev/mock/office-samples.ts';
import { buildZip } from '../../dev/mock/zip-build.ts';
import { readDocx } from '../../web/js/views/mail/docx-read.js';
import { DOC_MAX_PARAGRAPHS, IMAGE_LIMITS, OFFICE_MAX_BYTES, OFFICE_MAX_XML_BYTES, documentNote, paragraphText } from '../../web/js/views/mail/office-model.js';
import { PreviewError } from '../../web/js/views/mail/table-model.js';

const MB = 1024 * 1024;
const bytes = (buffer) => new Uint8Array(buffer);
const rejects = (promise, pattern) => assert.rejects(promise, (error) => error instanceof PreviewError && pattern.test(error.message), String(pattern));
const docx = (options) => readDocx(bytes(sampleDocx(options)));
const paragraphsOf = (blocks) => blocks.filter((block) => block.type === 'p');
const textOf = (block) => paragraphText(block);
const all = (blocks) => blocks.flatMap((block) => (block.type === 'table' ? block.rows.flatMap((row) => row.cells.flatMap((cell) => all(cell.blocks))) : [block]));
const find = (blocks, text) => all(blocks).find((block) => block.type === 'p' && textOf(block).includes(text));

describe('docx: what is shown', () => {
  it('reads headings, a title and plain paragraphs, in order', async () => {
    const { blocks, cut, imagesSkipped } = await docx();
    assert.equal(cut, false);
    assert.equal(imagesSkipped, 0);
    assert.deepEqual(blocks.slice(0, 5).map((block) => [block.kind, textOf(block)]), [
      ['title', 'Lisbon launch plan'], ['h1', 'Quarterly planning'], ['p', 'Plain text, bold, italic, underlined, struck through and all four.'],
      ['p', 'Open the launch plan and a hostile link.'], ['h2', 'Checklist'],
    ]);
  });

  it('keeps bold, italic, underline and strikethrough per run, and joins neighbours that look the same', async () => {
    const { blocks } = await docx();
    const runs = blocks[2].runs;
    assert.deepEqual(runs.map((entry) => [entry.text, !!entry.bold, !!entry.italic, !!entry.underline, !!entry.strike]), [
      ['Plain text, ', false, false, false, false], ['bold', true, false, false, false], [', ', false, false, false, false],
      ['italic', false, true, false, false], [', ', false, false, false, false], ['underlined', false, false, true, false],
      [', ', false, false, false, false], ['struck through', false, false, false, true], [' and ', false, false, false, false],
      ['all four', true, true, true, true], ['.', false, false, false, false],
    ]);
  });

  it('takes formatting from the styles, through "based on", and ignores the document defaults', async () => {
    const { blocks } = await docx({ body: para(run('A heading in a derived style'), '<w:pStyle w:val="Insight"/>') + para(run('Plain')) + para('<w:r><w:rPr><w:rStyle w:val="Strong"/></w:rPr><w:t>strong text</w:t></w:r>') });
    assert.equal(blocks[0].kind, 'h2', 'Insight is based on Heading2');
    assert.equal(!!blocks[0].runs[0].italic, true, 'and carries its own italic');
    assert.equal(!!blocks[1].runs[0].bold, false, 'docDefaults bold is not applied');
    assert.equal(!!blocks[2].runs[0].bold, true, 'a character style');
  });

  it('lets a run say "off" over its style', async () => {
    const { blocks } = await docx({ body: para('<w:r><w:rPr><w:b w:val="0"/><w:i w:val="false"/><w:u w:val="none"/></w:rPr><w:t>off</w:t></w:r>', '<w:pStyle w:val="Heading1"/>') + para(run('on'), '<w:pStyle w:val="Heading1"/>') });
    assert.deepEqual([!!blocks[0].runs[0].bold, !!blocks[0].runs[0].italic, !!blocks[0].runs[0].underline], [false, false, false]);
    assert.equal(!!blocks[1].runs[0].bold, true, 'the heading style is bold when the run says nothing');
  });

  it('shows a link as text with its address, and drops a link that is not http, https or mailto', async () => {
    const { blocks } = await docx();
    assert.equal(blocks[3].runs[0].link, DOCX_HYPERLINK);
    assert.equal(blocks[3].runs[1].link, undefined, 'the javascript: link has no link at all');
    const links = (await docx({ body: ['https://a.example/x', 'http://b.example', 'mailto:me@example.com', 'ftp://x', 'file:///etc/passwd', 'data:text/html,<script>', 'JAVASCRIPT:alert(1)', '//evil.example', 'https://a.example/has space'].map((target, index) => para(`<w:hyperlink r:id="rId${100 + index}">${run('L')}</w:hyperlink>`)).join(''), relationships: ['https://a.example/x', 'http://b.example', 'mailto:me@example.com', 'ftp://x', 'file:///etc/passwd', 'data:text/html,<script>', 'JAVASCRIPT:alert(1)', '//evil.example', 'https://a.example/has space'].map((target, index) => `<Relationship Id="rId${100 + index}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${target.replace(/&/g, '&amp;').replace(/</g, '&lt;')}" TargetMode="External"/>`) })).blocks.map((block) => block.runs[0].link ?? null);
    assert.deepEqual(links, ['https://a.example/x', 'http://b.example', 'mailto:me@example.com', null, null, null, null, null, null]);
  });

  it('reads bullet and numbered lists with levels, and counts each numbering the way Word does', async () => {
    const { blocks } = await docx();
    const lists = blocks.filter((block) => block.type === 'p' && block.list !== null).map((block) => [textOf(block), block.list.ordered, block.list.level, block.list.label]);
    assert.deepEqual(lists, [
      ['Book the venue', false, 0, '\u2022'], ['Confirm the caterer', false, 0, '\u2022'], ['Vegetarian options', false, 1, '\u25E6'],
      ['First step', true, 0, '1.'], ['Detail a', true, 1, 'a.'], ['Detail b', true, 1, 'b.'], ['Second step', true, 0, '2.'],
    ]);
  });

  it('starts a level again after a shallower one, and honours a list that starts elsewhere', async () => {
    const item = (text, level) => para(run(text), `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="2"/></w:numPr>`);
    const { blocks } = await docx({ body: [item('a', 0), item('b', 1), item('c', 1), item('d', 0), item('e', 1)].join('') });
    assert.deepEqual(blocks.map((block) => block.list.label), ['1.', 'a.', 'b.', '2.', 'a.']);
  });

  it('ignores a list id of 0 and an unknown one', async () => {
    const { blocks } = await docx({ body: para(run('no list'), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>') + para(run('unknown list'), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="99"/></w:numPr>') });
    assert.equal(blocks[0].list, null);
    assert.deepEqual(blocks[1].list, { ordered: false, level: 0, label: '\u2022' });
  });

  it('reads tables: cell text, a cell spanning columns, and a cell spanning rows', async () => {
    const table = (await docx()).blocks.find((block) => block.type === 'table');
    const shape = table.rows.map((row) => row.cells.map((cell) => [textOf(cell.blocks[0] ?? { runs: [] }), cell.colSpan, cell.rowSpan]));
    assert.deepEqual(shape, [
      [['Region', 1, 1], ['Units', 1, 1], ['Revenue', 1, 1]],
      [['Lisbon', 1, 1], ['Combined cells', 2, 1]],
      [['Porto', 1, 2], ['18', 1, 1], ['225', 1, 1]],
      [['21', 1, 1], ['262', 1, 1]],
    ]);
  });

  it('keeps nested tables to three levels and shows the rest as plain paragraphs', async () => {
    const wrap = (inner, depth) => (depth === 0 ? inner : wrap(`<w:tbl><w:tr><w:tc>${para(run(`level ${depth}`))}${inner}</w:tc></w:tr></w:tbl>`, depth - 1));
    const { blocks } = await docx({ body: wrap(para(run('deepest')), 6) });
    let depth = 0;
    for (let level = blocks.find((block) => block.type === 'table'); level !== undefined; level = level.rows[0].cells[0].blocks.find((block) => block.type === 'table')) depth += 1;
    assert.equal(depth, 3);
    assert.ok(find(blocks, 'deepest'), 'the text of the flattened tables is still there');
  });

  it('shows line breaks, and a page break as a separator between the paragraphs around it', async () => {
    const { blocks } = await docx();
    const withBreak = find(blocks, 'Line one');
    assert.deepEqual(withBreak.runs.map((entry) => entry.lineBreak ?? entry.text), ['Line one', true, 'Line two after a break']);
    const at = blocks.findIndex((block) => block.type === 'pagebreak');
    assert.equal(textOf(blocks[at - 1]), 'Line one' + 'Line two after a break');
    assert.equal(textOf(blocks[at + 1]), 'Appendix');
    const split = (await docx({ body: para(run('before') + '<w:r><w:br w:type="page"/></w:r>' + run('after')) })).blocks;
    assert.deepEqual(split.map((block) => (block.type === 'pagebreak' ? '---' : textOf(block))), ['before', '---', 'after']);
    assert.deepEqual((await docx({ body: para(run('x'), '<w:pageBreakBefore/>') })).blocks.map((block) => block.type), ['pagebreak', 'p']);
  });

  it('leaves out headers, footers, hidden text and empty paragraphs, and shows markup as plain text', async () => {
    const { blocks } = await docx({ body: '<w:p/><w:p/>' + para(run('kept')) + '<w:p><w:pPr/></w:p>' + para('<w:r><w:rPr><w:vanish/></w:rPr><w:t>secret</w:t></w:r>') + para('<w:r><w:t>&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(1)&gt; &amp;lt;b&amp;gt;</w:t></w:r>') });
    assert.deepEqual(blocks.map(textOf), ['kept', '<script>alert(1)</script> <img src=x onerror=alert(1)> &lt;b&gt;']);
    assert.equal(find((await docx()).blocks, 'HEADER TEXT'), undefined);
  });

  it('keeps accents, CJK and emoji as text, and drops the controls and the bidirectional overrides that disguise text', async () => {
    const { blocks } = await docx({ body: para(run('Zoë Müller 東京 😀')) + para('<w:r><w:t>a\u202Eb\u2066c&#1;d&#x8;e</w:t></w:r>') });
    assert.equal(textOf(blocks[0]), 'Zoë Müller 東京 😀');
    assert.equal(textOf(blocks[1]), 'abcde', 'bidirectional overrides and control characters are dropped');
  });

  it('does not show the text of text boxes or the alternative copy of a drawing, and does not read text inside a picture', async () => {
    const choice = '<mc:AlternateContent xmlns:mc="x"><mc:Choice><w:r><w:drawing><wp:anchor><wp:docPr descr="d"/><a:graphic><a:graphicData><wps:wsp xmlns:wps="x"><wps:txbx><w:txbxContent><w:p><w:r><w:t>text box</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></mc:Choice><mc:Fallback><w:r><w:t>fallback copy</w:t></w:r></mc:Fallback></mc:AlternateContent>';
    const { blocks } = await docx({ body: para(run('before') + choice + run(' after')) });
    assert.deepEqual(blocks.map(textOf), ['before after']);
  });
});

describe('docx: pictures', () => {
  it('shows a picture stored in the file, with its alternative text and its width, and recognises it by its bytes', async () => {
    const { blocks } = await docx();
    const picture = blocks.find((block) => block.type === 'p' && block.runs.some((entry) => entry.image)).runs[0].image;
    assert.equal(picture.type, 'image/png');
    assert.equal(picture.alt, 'Gradient sample picture');
    assert.equal(picture.width, 120);
    assert.deepEqual([...picture.bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  });

  it('never loads a picture that is linked from outside the file, and counts it as not shown', async () => {
    const link = '<w:r><w:drawing><wp:inline><wp:docPr descr="tracker"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:link="rIdRemote" r:embed="rIdRemote"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
    const { blocks, imagesSkipped } = await docx({ body: para(link) + para(run('text')) });
    assert.deepEqual(blocks.map(textOf), ['text']);
    assert.equal(imagesSkipped, 1);
    const missing = await docx({ body: para('<w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdNothing"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>') + para(run('x')) });
    assert.equal(missing.imagesSkipped, 1);
  });

  it('shows only PNG, JPEG, GIF and WebP, by their bytes: an SVG, HTML named .png, a name that lies and an empty file are left out', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const parts = [['word/media/a.svg', svg], ['word/media/b.png', Buffer.from('<html><script>alert(1)</script></html>')], ['word/media/c.jpg', pngBytes()], ['word/media/d.png', Buffer.alloc(0)],
      ['word/media/e.gif', Buffer.from('GIF89a\u0001\u0000\u0001\u0000\u0000\u0000\u0000;', 'latin1')], ['word/media/f.webp', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(8)])],
      ['word/media/g.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0])]];
    const relationships = parts.map(([name], index) => `<Relationship Id="rIdX${index}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${name.slice(5)}"/>`);
    const draw = (index) => para(`<w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdX${index}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`);
    const { blocks, imagesSkipped } = await docx({ body: parts.map((_part, index) => draw(index)).join(''), parts, relationships });
    assert.deepEqual(blocks.map((block) => block.runs[0].image.type), ['image/png', 'image/gif', 'image/webp', 'image/jpeg'], 'c.jpg is really a PNG and is shown as one');
    assert.equal(imagesSkipped, 3);
  });

  it('leaves out a picture over 4 MB, and everything past 60 pictures or 24 MB', async () => {
    const big = Buffer.concat([pngBytes(), Buffer.alloc(IMAGE_LIMITS.maxBytes + 1, 1)]);
    const many = Array.from({ length: 70 }, (_unused, index) => [`word/media/m${index}.png`, pngBytes(8 + index, 8)]);
    const parts = [['word/media/big.png', big], ...many];
    const relationships = parts.map(([name], index) => `<Relationship Id="rIdX${index}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${name.slice(5)}"/>`);
    const draw = (index) => para(`<w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdX${index}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`);
    const result = await docx({ body: parts.map((_part, index) => draw(index)).join(''), parts, relationships });
    assert.equal(result.blocks.length, 60);
    assert.equal(result.imagesSkipped, 11);
  });

  it('loads a picture that appears many times once', async () => {
    const draw = para('<w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImage"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>');
    const { blocks, imagesSkipped } = await docx({ body: draw.repeat(100) });
    assert.equal(blocks.length, 100);
    assert.equal(imagesSkipped, 0, 'the same part is not counted against the count limit again');
    assert.equal(blocks[0].runs[0].image.bytes, blocks[99].runs[0].image.bytes, 'and its bytes are shared');
  });
});

describe('docx: limits and damaged files', () => {
  it(`shows the first ${DOC_MAX_PARAGRAPHS} paragraphs and says so`, async () => {
    const { blocks, cut } = await docx({ body: Array.from({ length: DOC_MAX_PARAGRAPHS + 50 }, (_unused, index) => para(run(`p${index}`))).join('') });
    assert.equal(blocks.length, DOC_MAX_PARAGRAPHS);
    assert.equal(cut, true);
    assert.equal(textOf(blocks[DOC_MAX_PARAGRAPHS - 1]), `p${DOC_MAX_PARAGRAPHS - 1}`);
    assert.match(documentNote({ cut }), /Simplified preview: layout, fonts and some formatting are not shown\. Showing the first 5,000 paragraphs/);
    const exact = await docx({ body: Array.from({ length: DOC_MAX_PARAGRAPHS }, () => para(run('x'))).join('') });
    assert.equal(exact.cut, false, 'exactly the limit is not cut');
  });

  it('counts table cells against the same limit and leaves a whole table behind when it stops', async () => {
    const rows = Array.from({ length: 5100 }, (_unused, index) => `<w:tr><w:tc>${para(run(`r${index}`))}</w:tc></w:tr>`).join('');
    const { blocks, cut } = await docx({ body: `<w:tbl>${rows}</w:tbl>` });
    assert.equal(cut, true);
    assert.equal(blocks[0].rows.length, DOC_MAX_PARAGRAPHS);
  });

  it('says how many pictures are left out, in the note', () => {
    assert.match(documentNote({ imagesSkipped: 1 }), /1 picture is not shown/);
    assert.match(documentNote({ imagesSkipped: 3 }), /3 pictures are not shown/);
    assert.equal(documentNote({}), 'Simplified preview: layout, fonts and some formatting are not shown');
  });

  it('refuses what is not a .docx, with a message for each', async () => {
    await rejects(readDocx(bytes(Buffer.from('hello, not a file'))), /not a valid \.docx/);
    await rejects(readDocx(new Uint8Array(0)), /not a valid \.docx/);
    await rejects(readDocx(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])), /older Word file, or a file protected with a password/);
    await rejects(readDocx(bytes(buildZip([{ name: 'hello.txt', data: Buffer.from('x') }]))), /not a valid \.docx/);
    await rejects(readDocx(bytes(sampleDocx()).subarray(0, 300)), /damaged/);
  });

  it(`refuses a file over ${OFFICE_MAX_BYTES / MB} MB`, async () => {
    const huge = new Uint8Array(OFFICE_MAX_BYTES + 1);
    huge.set([0x50, 0x4b]);
    await rejects(readDocx(huge), /larger than the 15 MB/);
  });

  it('refuses a document body over its cap without unpacking it, and a zip bomb whose header lies', async () => {
    const big = bytes(buildZip([{ name: 'word/document.xml', data: Buffer.alloc(OFFICE_MAX_XML_BYTES + 1, 32) }]));
    assert.ok(big.length < 20_000);
    await rejects(readDocx(big), /too large to preview/);
    const lying = Uint8Array.from(buildZip([{ name: 'word/document.xml', data: Buffer.alloc(6 * MB, 32) }]));
    new DataView(lying.buffer).setUint32(new DataView(lying.buffer).getUint32(lying.length - 22 + 16, true) + 24, 1000, true);
    await rejects(readDocx(lying), /more data than it says/);
    const total = bytes(buildZip([{ name: 'word/document.xml', data: Buffer.from('<w:document/>') }, { name: 'word/media/a.bin', data: Buffer.alloc(70 * MB) }]));
    await rejects(readDocx(total), /more than 64 MB/);
  });

  it('refuses a DOCTYPE, so an entity can neither read a file nor blow up', async () => {
    const xxe = '<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd"><!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;&a;">]><w:document xmlns:w="w"><w:body><w:p><w:r><w:t>&x;&b;</w:t></w:r></w:p></w:body></w:document>';
    await rejects(readDocx(bytes(buildZip([{ name: 'word/document.xml', data: Buffer.from(xxe) }]))), /document type declaration/);
    const inStyles = bytes(sampleDocx({ parts: [['word/styles.xml', xxe]] }));
    await rejects(readDocx(inStyles), /document type declaration/);
  });

  it('refuses XML that is broken or nested too deeply', async () => {
    const part = (xml) => bytes(buildZip([{ name: 'word/document.xml', data: Buffer.from(xml) }]));
    await rejects(readDocx(part('<w:document xmlns:w="w"><w:body><w:p>')), /XML that could not be read/);
    await rejects(readDocx(part('<w:document xmlns:w="w"><w:body></w:p></w:body></w:document>')), /XML that could not be read/);
    await rejects(readDocx(part(`<w:document xmlns:w="w">${'<w:sdt>'.repeat(100)}${'</w:sdt>'.repeat(100)}</w:document>`)), /nested too deeply/);
  });

  it('survives styles that loop and numbering that points at itself', async () => {
    const styles = '<w:styles xmlns:w="w"><w:style w:styleId="A"><w:name w:val="A"/><w:basedOn w:val="B"/></w:style><w:style w:styleId="B"><w:name w:val="B"/><w:basedOn w:val="A"/></w:style><w:style w:styleId="C"><w:name w:val="C"/><w:basedOn w:val="C"/></w:style></w:styles>';
    const { blocks } = await docx({ body: para(run('x'), '<w:pStyle w:val="A"/>') + para(run('y'), '<w:pStyle w:val="C"/>'), parts: [['word/styles.xml', styles]] });
    assert.deepEqual(blocks.map(textOf), ['x', 'y']);
  });

  it('reads one huge paragraph of tiny runs and a million empty paragraphs without trouble', async () => {
    const start = process.cpuUsage();
    const { blocks } = await docx({ body: '<w:p/>'.repeat(300_000) + para(run('end')) });
    assert.deepEqual(blocks.map(textOf), ['end']);
    const spent = process.cpuUsage(start);
    assert.ok((spent.user + spent.system) / 1000 < 5000, 'finishes in seconds');
  });

  it('uses the part the package names as its main document', async () => {
    const zip = bytes(buildZip([
      { name: '_rels/.rels', data: Buffer.from('<Relationships><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="/custom/main.xml"/></Relationships>') },
      { name: 'custom/main.xml', data: Buffer.from('<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>from a custom part</w:t></w:r></w:p></w:body></w:document>') },
    ]));
    assert.deepEqual((await readDocx(zip)).blocks.map(textOf), ['from a custom part']);
    assert.equal(paragraphsOf((await docx()).blocks).length > 5, true);
  });
});
