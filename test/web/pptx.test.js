import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pptxParagraph, pptxShape, pngBytes, samplePptx } from '../../dev/mock/office-samples.ts';
import { buildZip } from '../../dev/mock/zip-build.ts';
import { SLIDE_MAX_COUNT, SLIDE_MAX_PARAGRAPHS, paragraphText, slidesNote } from '../../web/js/views/mail/office-model.js';
import { openPresentation } from '../../web/js/views/mail/pptx-read.js';
import { PreviewError } from '../../web/js/views/mail/table-model.js';

const MB = 1024 * 1024;
const bytes = (buffer) => new Uint8Array(buffer);
const rejects = (promise, pattern) => assert.rejects(promise, (error) => error instanceof PreviewError && pattern.test(error.message), String(pattern));
const open = (options) => openPresentation(bytes(samplePptx(options)));
const texts = (blocks) => blocks.map((block) => (block.type === 'p' ? paragraphText(block) : `[${block.type}]`));
const slide = async (index, options) => (await open(options)).readSlide(index);
const title = (text) => pptxShape('<p:ph type="title"/>', pptxParagraph(text));
const body = (...lines) => pptxShape('<p:ph type="body" idx="1"/>', lines.map((line) => pptxParagraph(line)).join(''));

describe('pptx: slides', () => {
  it('lists the slides in the order the presentation gives, and says how many', async () => {
    const deck = await open();
    assert.equal(deck.count, 3);
    assert.equal(deck.slidesCut, false);
    assert.deepEqual(await Promise.all([0, 1, 2].map(async (index) => (await deck.readSlide(index)).title)), ['Lisbon launch', 'Goals', 'Budget']);
  });

  it('puts the title first and keeps the rest in the order of the file, and leaves out the slide number', async () => {
    const goals = await slide(1);
    // The last paragraph is the one that holds the picture, so it has no text.
    assert.deepEqual(texts(goals.blocks), ['Goals', 'Goals for the quarter', 'Open the second studio', 'Hire two designers', 'Ship the new site', 'Review prices', '']);
    assert.equal(goals.blocks[0].kind, 'title');
    assert.equal(texts(goals.blocks).includes('2'), false, 'the slide number placeholder is not content');
    const first = await slide(0);
    assert.deepEqual(texts(first.blocks), ['Lisbon launch', 'Plan for the autumn season']);
  });

  it('reads bullets by level, numbered paragraphs counted on their own, and no bullets for a subtitle', async () => {
    const goals = await slide(1);
    const lists = goals.blocks.filter((block) => block.list !== null).map((block) => [paragraphText(block), block.list.ordered, block.list.level, block.list.label]);
    assert.deepEqual(lists, [
      ['Goals for the quarter', false, 0, '\u2022'], ['Open the second studio', false, 1, '\u25E6'], ['Hire two designers', false, 1, '\u25E6'],
      ['Ship the new site', true, 0, '1.'], ['Review prices', true, 0, '2.'],
    ]);
    assert.equal(goals.blocks[1].runs[0].bold, true);
    assert.equal((await slide(0)).blocks[1].list, null);
  });

  it('shows a loose text box as plain paragraphs and a table with its spans, and drops the cells a span covers', async () => {
    const budget = await slide(2);
    assert.deepEqual(texts(budget.blocks), ['Budget', '[table]', 'A loose text box with <script>alert(1)</script> as text']);
    const table = budget.blocks[1];
    assert.deepEqual(table.rows.map((row) => row.cells.map((cell) => [paragraphText(cell.blocks[0]), cell.colSpan, cell.rowSpan])), [[['Item', 1, 1], ['Cost', 1, 1]], [['Studio fit-out and equipment', 2, 1]]]);
  });

  it('reads the speaker notes without bullets, and without the slide image or number', async () => {
    const first = await slide(0);
    assert.deepEqual(texts(first.notes), ['Remember to thank the venue team.', 'Second note line']);
    assert.equal(first.notes[0].list, null);
    assert.deepEqual((await slide(1)).notes, []);
  });

  it('shows a picture stored in the file, with its description, and never one linked from outside', async () => {
    const goals = await slide(1);
    const picture = goals.blocks.at(-1).runs[0].image;
    assert.equal(picture.type, 'image/png');
    assert.equal(picture.alt, 'Gradient on a slide');
    assert.equal(goals.imagesSkipped, 0);
    const remote = '<p:pic><p:nvPicPr><p:cNvPr id="3" name="tracker" descr="x"/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdRemote" r:link="rIdRemote"/></p:blipFill></p:pic>';
    const result = await slide(0, { slides: [title('T') + remote] });
    assert.deepEqual(texts(result.blocks), ['T']);
    assert.equal(result.imagesSkipped, 1);
  });

  it('leaves out a picture that is not a PNG, JPEG, GIF or WebP by its bytes', async () => {
    const pic = (id) => `<p:pic><p:nvPicPr><p:cNvPr id="3" name="p"/></p:nvPicPr><p:blipFill><a:blip r:embed="${id}"/></p:blipFill></p:pic>`;
    const result = await slide(0, {
      slides: [title('T') + pic('rIdSvg') + pic('rIdImage')],
      parts: [['ppt/media/x.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')]],
      slideRelationships: { 1: ['<Relationship Id="rIdSvg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/x.svg"/>'] },
    });
    assert.equal(result.blocks.length, 2);
    assert.equal(result.imagesSkipped, 1);
  });

  it('shows a link as text with its address and never keeps one that is not http, https or mailto', async () => {
    const link = (id, text) => `<a:p><a:r><a:rPr><a:hlinkClick r:id="${id}"/></a:rPr><a:t>${text}</a:t></a:r></a:p>`;
    const relationship = (id, target) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${target}" TargetMode="External"/>`;
    const result = await slide(0, { slides: [pptxShape('', link('a', 'good') + link('b', 'bad'))], slideRelationships: { 1: [relationship('a', 'https://example.com/x'), relationship('b', 'javascript:alert(1)')] } });
    assert.deepEqual(result.blocks.map((block) => block.runs[0].link ?? null), ['https://example.com/x', null]);
  });

  it('reads a slide again with the same result, so a viewer can let go of it and come back', async () => {
    const deck = await open();
    const again = [await deck.readSlide(1), await deck.readSlide(1), await deck.readSlide(1)];
    assert.deepEqual(again[0].blocks.map((block) => block.kind), again[2].blocks.map((block) => block.kind));
    for (let at = 0; at < 80; at += 1) await deck.readSlide(1);
    assert.equal((await deck.readSlide(1)).title, 'Goals', 'the unpacking budget is for one slide at a time, not for everything looked at');
  });
});

describe('pptx: limits and damaged files', () => {
  it(`shows ${SLIDE_MAX_COUNT} slides and says there are more`, async () => {
    const deck = await open({ slides: Array.from({ length: SLIDE_MAX_COUNT + 30 }, (_unused, index) => title(`Slide ${index + 1}`)) });
    assert.equal(deck.count, SLIDE_MAX_COUNT);
    assert.equal(deck.slidesCut, true);
    assert.equal((await deck.readSlide(SLIDE_MAX_COUNT - 1)).title, `Slide ${SLIDE_MAX_COUNT}`);
    assert.match(slidesNote({ slidesCut: true }), /Showing the first 200 slides/);
    assert.equal((await open({ slides: Array.from({ length: SLIDE_MAX_COUNT }, () => title('x')) })).slidesCut, false);
  });

  it('shows the first paragraphs of a slide that has too many, and says so', async () => {
    const lines = Array.from({ length: SLIDE_MAX_PARAGRAPHS + 20 }, (_unused, index) => `line ${index}`);
    const result = await slide(0, { slides: [body(...lines)] });
    assert.equal(result.blocks.length, SLIDE_MAX_PARAGRAPHS);
    assert.equal(result.cut, true);
    assert.match(slidesNote({ cut: true }), /first 400 paragraphs of this slide/);
    assert.match(slidesNote({ imagesSkipped: 2 }), /2 pictures are not shown on this slide/);
  });

  it('skips a slide the presentation names but the file does not hold, and refuses a deck with none', async () => {
    const zip = bytes(buildZip([
      { name: 'ppt/presentation.xml', data: Buffer.from('<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="1" r:id="rId1"/><p:sldId id="2" r:id="rId2"/></p:sldIdLst></p:presentation>') },
      { name: 'ppt/_rels/presentation.xml.rels', data: Buffer.from('<Relationships><Relationship Id="rId1" Type="x/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="x/slide" Target="slides/gone.xml"/></Relationships>') },
      { name: 'ppt/slides/slide1.xml', data: Buffer.from('<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree/></p:cSld></p:sld>') },
    ]));
    assert.equal((await openPresentation(zip)).count, 1);
    await rejects(openPresentation(bytes(buildZip([{ name: 'ppt/presentation.xml', data: Buffer.from('<p:presentation xmlns:p="p"/>') }]))), /no slides/);
  });

  it('refuses what is not a .pptx, with a message for each', async () => {
    await rejects(openPresentation(bytes(Buffer.from('nope'))), /not a valid \.pptx/);
    await rejects(openPresentation(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])), /older PowerPoint file, or a file protected with a password/);
    await rejects(openPresentation(bytes(buildZip([{ name: 'a.txt', data: Buffer.from('x') }]))), /not a valid \.pptx/);
    await rejects(openPresentation(bytes(samplePptx()).subarray(0, 200)), /damaged/);
    const huge = new Uint8Array(15 * MB + 1);
    huge.set([0x50, 0x4b]);
    await rejects(openPresentation(huge), /larger than the 15 MB/);
  });

  it('refuses a DOCTYPE in a slide and in the presentation, and a slide that is too big or that unpacks to more than it says', async () => {
    const xxe = '<?xml version="1.0"?><!DOCTYPE s [<!ENTITY x SYSTEM "file:///etc/passwd">]><p:sld xmlns:p="p"><p:cSld>&x;</p:cSld></p:sld>';
    const deck = await openPresentation(bytes(samplePptx({ parts: [['ppt/slides/slide1.xml', xxe]] })));
    await rejects(deck.readSlide(0), /document type declaration/);
    await rejects(openPresentation(bytes(samplePptx({ parts: [['ppt/presentation.xml', xxe]] }))), /document type declaration/);
    const big = await openPresentation(bytes(samplePptx({ parts: [['ppt/slides/slide1.xml', Buffer.alloc(9 * MB, 32)]] })));
    await rejects(big.readSlide(0), /too large/);
    await rejects(big.readSlide(9), /not in the file/);
  });

  it('reads every kind of oddity in a slide without a crash', async () => {
    const odd = '<p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:pPr lvl="99"/><a:r><a:t>deep</a:t></a:r></a:p><a:p><a:pPr lvl="-5"/><a:r><a:t>shallow</a:t></a:r></a:p><a:p><a:r><a:t>a</a:t></a:r><a:br/><a:r><a:t>b</a:t></a:r></a:p></p:txBody></p:sp>';
    const result = await slide(0, { slides: [odd] });
    assert.deepEqual(result.blocks.map((block) => [paragraphText(block), block.list.level]), [['deep', 8], ['shallow', 0], ['ab', 0]]);
  });

  it('keeps accents, CJK and emoji', async () => {
    const result = await slide(0, { slides: [title('Zoë Müller 東京 😀')] });
    assert.equal(result.title, 'Zoë Müller 東京 😀');
    assert.ok(pngBytes().length > 0);
  });
});
