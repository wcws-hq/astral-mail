import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { countLabel } from '../../web/js/views/mail/attachment-cards.js';
import {
  TEXT_PREVIEW_LIMIT,
  clampZoom,
  describeAttachments,
  describeFile,
  extensionOf,
  noPreviewNote,
  previewKind,
  readBytesPreview,
  readTextPreview,
  stepIndex,
  truncationNote,
  viewerItems,
} from '../../web/js/views/mail/attachment-model.js';
import { collectParts } from '../../web/js/views/mail/parts.js';

const OWN = 'demo@example.test';
const PART = 'https://mail.example.com/SOGo/so/demo%40example.test/Mail/0/folderINBOX/12';

const part = (filename, contentType, extra = {}) => ({
  type: contentType.startsWith('image/') ? 'UIxMailPartImageViewer' : 'UIxMailPartLinkViewer',
  contentType,
  filename,
  extension: filename.split('.').pop(),
  size: '12 KB',
  viewURL: `${PART}/2/${encodeURIComponent(filename)}`,
  downloadURL: `${PART}/2/${encodeURIComponent(filename)}?asAttachment=1`,
  ...extra,
});

const attachments = (...parts) => collectParts({ type: 'UIxMailPartMixedViewer', content: parts }).attachments;
const describe1 = (filename, contentType) => describeAttachments(attachments(part(filename, contentType)), OWN)[0];

describe('previewKind', () => {
  it('previews what the browser can show, when the media type and the extension agree', () => {
    const cases = [
      ['image/png', 'a.png', 'image'], ['image/jpeg', 'a.JPG', 'image'], ['image/jpeg', 'a.jpeg', 'image'], ['image/gif', 'a.gif', 'image'],
      ['image/webp', 'a.webp', 'image'], ['image/svg+xml', 'logo.svg', 'image'],
      ['application/pdf', 'a.pdf', 'pdf'], ['Application/PDF; name="a.pdf"', 'A.PDF', 'pdf'],
      ['text/plain', 'a.txt', 'text'], ['application/json', 'a.json', 'text'],
      ['text/csv', 'a.csv', 'table'], ['text/csv; charset=utf-8', 'Data.CSV', 'table'], ['text/tab-separated-values', 'a.tsv', 'table'], ['application/csv', 'a.csv', 'table'], ['text/comma-separated-values', 'a.csv', 'table'],
      ['text/plain', 'export.csv', 'table'], ['text/plain', 'export.tsv', 'table'], ['text/csv', 'notes.txt', 'text'],
      ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Budget.xlsx', 'xlsx'], ['application/vnd.ms-excel.sheet.macroEnabled.12', 'Macros.xlsm', 'xlsx'],
      ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Budget.XLSX', 'xlsx'], ['text/markdown', 'README.md', 'text'], ['text/plain', 'server.log', 'text'],
      ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Plan.docx', 'docx'], ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'Deck.pptx', 'pptx'],
      ['application/vnd.oasis.opendocument.spreadsheet', 'a.ods', 'ods'], ['application/vnd.oasis.opendocument.text', 'a.odt', 'odt'], ['application/vnd.oasis.opendocument.presentation', 'a.odp', 'odp'], ['application/vnd.ms-excel', 'old.xls', 'xls'],
      ['audio/mpeg', 'a.mp3', 'audio'], ['audio/wav', 'a.wav', 'audio'], ['video/mp4', 'a.mp4', 'video'], ['video/webm', 'a.webm', 'video'], ['video/quicktime', 'a.mov', 'video'],
    ];
    for (const [contentType, filename, kind] of cases) assert.equal(previewKind({ contentType, filename }), kind, `${contentType} ${filename}`);
  });

  it('refuses a media type and an extension that disagree', () => {
    for (const [contentType, filename] of [
      ['application/pdf', 'invoice.png'], ['image/png', 'invoice.pdf'], ['text/csv', 'data.png'], ['video/mp4', 'a.mp3'], ['audio/mpeg', 'a.mp4'],
      ['text/plain', 'photo.png'], ['text/plain', 'photo.pdf'], ['application/json', 'a.png'], ['image/png', 'a.txt'],
      ['text/csv', 'a.xlsx'], ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'a.csv'], ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'a.xls'],
      ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'a.docx'], ['application/vnd.ms-excel.sheet.macroEnabled.12', 'a.xlsx.exe'],
    ]) assert.equal(previewKind({ contentType, filename }), 'none', `${contentType} ${filename}`);
  });

  it('never previews HTML, scripts, archives, the older Office formats or an unknown type, whatever the name says', () => {
    for (const [contentType, filename] of [
      ['text/html', 'page.html'], ['text/html', 'page.txt'], ['text/javascript', 'a.js'], ['application/javascript', 'a.txt'], ['application/xhtml+xml', 'a.xml'],
      ['application/zip', 'a.zip'], ['text/calendar', 'invite.ics'],
      ['application/octet-stream', 'a.png'], ['application/octet-stream', 'a.pdf'], ['', 'a.png'],
      ['application/msword', 'a.doc'], ['application/vnd.ms-powerpoint', 'a.ppt'], ['application/rtf', 'a.rtf'], ['application/vnd.apple.numbers', 'a.numbers'],
      ['application/vnd.ms-excel.sheet.binary.macroenabled.12', 'a.xlsb'],
    ]) assert.equal(previewKind({ contentType, filename }), 'none', `${contentType} ${filename}`);
  });

  it('previews an Office file that a mail program labelled with a generic type, because the page itself reads and checks it', () => {
    for (const [contentType, filename, kind] of [
      ['application/octet-stream', 'AMA Sept.xlsx', 'xlsx'], ['', 'book.xlsx', 'xlsx'], ['application/x-zip-compressed', 'a.xlsx', 'xlsx'], ['application/vnd.ms-excel', 'a.xlsx', 'xlsx'],
      ['application/octet-stream', 'macro.xlsm', 'xlsx'], ['application/x-msexcel', 'BOA #4413 Bank Reconciliation.xlsx', 'xlsx'], ['application/excel', 'a.xlsx', 'xlsx'], ['application/x-excel', 'a.xlsx', 'xlsx'], ['application/octet-stream', 'data.csv', 'table'], ['application/vnd.ms-excel', 'export.csv', 'table'],
      ['application/octet-stream', 'old.xls', 'xls'], ['application/vnd.ms-excel', 'old.xls', 'xls'], ['application/x-msexcel', 'old.XLS', 'xls'], ['', 'old.xls', 'xls'],
      ['application/octet-stream', 'Plan.docx', 'docx'], ['application/zip', 'Plan.docx', 'docx'], ['application/msword', 'Plan.docx', 'docx'], ['', 'plan.DOCX', 'docx'],
      ['application/octet-stream', 'Deck.pptx', 'pptx'], ['application/vnd.ms-powerpoint', 'Deck.pptx', 'pptx'], ['application/octet-stream', 'a.ods', 'ods'], ['application/octet-stream', 'a.odt', 'odt'], ['application/octet-stream', 'a.odp', 'odp'],
      ['application/octet-stream', 'a.pdf', 'none'], ['application/octet-stream', 'a.png', 'none'], ['application/zip', 'a.zip', 'none'],
      ['application/octet-stream', 'old.doc', 'none'], ['application/octet-stream', 'old.ppt', 'none'], ['application/octet-stream', 'a.rtf', 'none'], ['application/octet-stream', 'a.pages', 'none'], ['application/octet-stream', 'a.numbers', 'none'], ['application/octet-stream', 'a.key', 'none'], ['application/octet-stream', 'a.xlsb', 'none'],
    ]) assert.equal(previewKind({ contentType, filename }), kind, `${contentType} ${filename}`);
  });

  it('does not let the extension override a media type that is known as another kind', () => {
    for (const [contentType, filename] of [
      ['application/pdf', 'a.docx'], ['image/png', 'a.pptx'], ['text/plain', 'a.docx'], ['text/csv', 'a.xls'], ['application/json', 'a.ods'], ['audio/mpeg', 'a.odt'], ['video/mp4', 'a.xls'],
      ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a.pptx'], ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'a.docx'],
      ['application/vnd.oasis.opendocument.text', 'a.ods'], ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a.doc'],
    ]) assert.equal(previewKind({ contentType, filename }), 'none', `${contentType} ${filename}`);
  });

  it('takes plain text with an extension nobody listed as text, but needs an extension for everything else', () => {
    assert.equal(previewKind({ contentType: 'text/plain', filename: 'README' }), 'text');
    assert.equal(previewKind({ contentType: 'text/plain', filename: 'app.conf' }), 'text');
    assert.equal(previewKind({ contentType: 'image/png', filename: 'photo' }), 'none');
    assert.equal(previewKind({ contentType: 'image/png', filename: '.png' }), 'none', 'a dotfile has no extension');
    assert.equal(previewKind({ contentType: 'application/pdf', filename: '', extension: 'pdf' }), 'pdf', 'SOGo\'s own extension is used when there is no name');
  });
});

describe('extensionOf', () => {
  it('lower-cases the last extension and ignores dotfiles and trailing dots', () => {
    assert.equal(extensionOf('Report.Final.PDF'), 'pdf');
    assert.equal(extensionOf('archive.tar.gz'), 'gz');
    assert.equal(extensionOf('README'), '');
    assert.equal(extensionOf('.hidden'), '');
    assert.equal(extensionOf('trailing.'), '');
    assert.equal(extensionOf('', 'PNG'), 'png');
  });
});

describe('describeAttachments', () => {
  it('builds same-origin proxy addresses for names with spaces, accents and symbols', () => {
    const [entry] = describeAttachments(attachments(part('Rapport trimestriel été (v2) #1.pdf', 'application/pdf')), OWN);
    assert.equal(entry.viewUrl, '/api/sogo/me/Mail/0/folderINBOX/12/2/Rapport%20trimestriel%20%C3%A9t%C3%A9%20(v2)%20%231.pdf');
    assert.equal(entry.downloadUrl, `${entry.viewUrl}?asAttachment=1`);
    assert.equal(entry.kind, 'pdf');
    assert.equal(entry.label, 'Rapport trimestriel été (v2) #1.pdf');
  });

  it('encodes a name SOGo left raw, and follows nested part numbers', () => {
    const [entry] = describeAttachments(attachments(part('写真 copy.png', 'image/png', {
      viewURL: 'https://mail.example.com/SOGo/so/demo@example.test/Mail/0/folderINBOX%2FSub/12/3.2.1/写真 copy.png',
      downloadURL: '',
    })), OWN);
    assert.equal(entry.viewUrl, '/api/sogo/me/Mail/0/folderINBOX%2FSub/12/3.2.1/%E5%86%99%E7%9C%9F%20copy.png');
    assert.equal(entry.downloadUrl, entry.viewUrl, 'the view address downloads too when SOGo gives no other');
  });

  it('reads the address and size from the card SOGo renders, which is all it sends for an Office file', () => {
    // UIxMailPartViewer.m renderedPart ends its list at the nil extension, so a spreadsheet part has no extension, size, viewURL or downloadURL.
    const name = 'Price Catalog Effective Oct 6,2025 in EXCEL.xlsx';
    const base = '/SOGo/so/demo@example.test/Mail/0/folderINBOX/12/2';
    const escaped = 'Price%20Catalog%20Effective%20Oct%206%2C2025%20in%20EXCEL.xlsx';
    const content = `<md-card><md-card-content><p class="md-caption sg-attachment-name" title="${name}">${name}</p></md-card-content>
      <md-dialog-actions layout="row" layout-align="end center"><div class="md-flex sg-attachment-size">2.8 MiB</div>
      <md-button class="sg-icon-button" href="${base}/${escaped}" target="_blank"><md-icon>open_in_new</md-icon></md-button>
      <md-button class="sg-icon-button" href="${base}/asAttachment/${escaped}"><md-icon>file_download</md-icon></md-button></md-dialog-actions>
      <!-- DEBUG <a href="/SOGo/so/demo@example.test/Mail/0/folderINBOX/12/9/other.xlsx">x</a> --></md-card>`;
    const sent = { type: 'UIxMailPartLinkViewer', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', content, filename: name };
    const [entry] = describeAttachments(attachments(sent), OWN);
    assert.equal(entry.kind, 'xlsx');
    assert.equal(entry.viewUrl, `/api/sogo/me/Mail/0/folderINBOX/12/2/${escaped}`);
    assert.equal(entry.downloadUrl, entry.viewUrl, 'SOGo\'s asAttachment address is not a part address, so the view address downloads');
    assert.equal(entry.size, '2.8 MiB');
    assert.equal(entry.extension, 'xlsx');

    const picture = { type: 'UIxMailPartImageViewer', contentType: 'image/webp', filename: 'a.webp', content: '<md-card><img src="/SOGo/so/demo@example.test/Mail/0/folderINBOX/12/3/a.webp" title="a.webp"><!-- image --></img><div class="md-flex sg-attachment-size">4 KiB</div></md-card>' };
    assert.equal(describeAttachments(attachments(picture), OWN)[0].kind, 'image');

    const elsewhere = { ...sent, content: '<md-card><md-button class="sg-icon-button" href="https://elsewhere.example/SOGo/so/demo@example.test/Calendar/personal/x.ics">x</md-button></md-card>' };
    assert.equal(describeAttachments(attachments(elsewhere), OWN)[0].viewUrl, null, 'an address from the card passes the same checks');
  });

  it('refuses addresses that are not a message part of this mailbox', () => {
    for (const viewURL of [
      'https://elsewhere.example/a.png',
      `${PART}/markMessageRead`,
      'https://mail.example.com/SOGo/so/demo%40example.test/Calendar/personal/x.ics',
      'javascript:alert(1)',
      '',
    ]) {
      const [entry] = describeAttachments(attachments(part('a.png', 'image/png', { viewURL, downloadURL: '' })), OWN);
      assert.equal(entry.viewUrl, null, viewURL);
      assert.equal(entry.kind, 'none', viewURL);
      assert.equal(entry.canOpenInTab, false, viewURL);
    }
  });

  it('keeps the order SOGo lists the files in, with an icon, label and size line for each', () => {
    const entries = describeAttachments(attachments(
      part('b.pdf', 'application/pdf'), part('a.png', 'image/png'), part('c.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
      part('d.zip', 'application/zip'), part('e.mp3', 'audio/mpeg'), part('f.ics', 'text/calendar'), part('g.xlsx', 'application/vnd.ms-excel'), part('h', ''),
    ), OWN);
    assert.deepEqual(entries.map((entry) => entry.filename), ['b.pdf', 'a.png', 'c.docx', 'd.zip', 'e.mp3', 'f.ics', 'g.xlsx', 'h']);
    assert.deepEqual(entries.map((entry) => entry.index), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(entries.map((entry) => entry.category), ['pdf', 'image', 'document', 'archive', 'audio', 'calendar', 'sheet', 'file']);
    assert.deepEqual(entries.map((entry) => entry.icon), ['file-text', 'image', 'file-text', 'archive', 'music', 'calendar', 'file-sheet', 'file-text']);
    assert.equal(describeFile(entries[0]), 'PDF · 12 KB');
    assert.equal(entries[7].label, 'h');
    assert.equal(describeAttachments(attachments(part('', 'application/zip')), OWN)[0].label, 'Attachment');
  });

  it('marks the Office files that are not read here as unpreviewable on purpose', () => {
    const word = describe1('Memo.doc', 'application/msword');
    assert.equal(word.kind, 'none');
    assert.equal(word.office, true);
    assert.equal(word.canOpenInTab, false);
    assert.equal(describe1('Report.pdf', 'application/pdf').office, false);
    assert.equal(describe1('Contract.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document').office, false);
  });

  it('previews spreadsheets, Word, PowerPoint and OpenDocument files, with the right label and icon on the cards', () => {
    const csv = describe1('a.csv', 'text/csv');
    assert.deepEqual([csv.kind, csv.category, csv.categoryLabel, csv.office], ['table', 'sheet', 'Spreadsheet', false]);
    const cases = [
      ['a.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx', 'sheet', 'Spreadsheet', 'file-sheet'],
      ['a.xls', 'application/vnd.ms-excel', 'xls', 'sheet', 'Spreadsheet', 'file-sheet'],
      ['a.ods', 'application/vnd.oasis.opendocument.spreadsheet', 'ods', 'sheet', 'Spreadsheet', 'file-sheet'],
      ['a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx', 'document', 'Document', 'file-text'],
      ['a.odt', 'application/vnd.oasis.opendocument.text', 'odt', 'document', 'Document', 'file-text'],
      ['a.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx', 'slides', 'Presentation', 'file-slides'],
      ['a.odp', 'application/vnd.oasis.opendocument.presentation', 'odp', 'slides', 'Presentation', 'file-slides'],
    ];
    for (const [filename, type, kind, category, label, icon] of cases) {
      const entry = describe1(filename, type);
      assert.deepEqual([entry.kind, entry.category, entry.categoryLabel, entry.icon, entry.office, entry.canOpenInTab], [kind, category, label, icon, false, false], filename);
    }
    const entries = describeAttachments(attachments(part('a.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), part('b.doc', 'application/msword'), part('c.csv', 'text/csv')), OWN);
    assert.deepEqual(viewerItems(entries, 2).items.map((entry) => entry.filename), ['a.xlsx', 'c.csv'], 'the viewer steps over the .doc');
  });

  it('says why a file has no preview, by format', () => {
    const note = (filename, type) => noPreviewNote(describe1(filename, type));
    assert.equal(note('Old.doc', 'application/msword'), 'Older .doc files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.');
    assert.equal(note('Old.doc', 'application/octet-stream'), 'Older .doc files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.');
    assert.equal(note('noextension', 'application/msword'), 'Older .doc files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.');
    assert.match(note('Old.ppt', 'application/vnd.ms-powerpoint'), /Older \.ppt files cannot be previewed here.*\.pptx or PDF/);
    assert.match(note('Letter.rtf', 'application/rtf'), /RTF files.*\.docx or PDF/);
    assert.match(note('a.pages', 'application/vnd.apple.pages'), /Apple Pages.*\.docx or PDF/);
    assert.match(note('a.numbers', 'application/x-iwork-numbers-sffnumbers'), /Apple Numbers.*\.xlsx or CSV/);
    assert.match(note('a.key', 'application/vnd.apple.keynote'), /Apple Keynote.*\.pptx or PDF/);
    assert.match(note('a.xlsb', 'application/vnd.ms-excel.sheet.binary.macroenabled.12'), /\.xlsb.*\.xlsx or CSV/);
    assert.match(note('a.docx', 'application/pdf'), /cannot be previewed here, and it is never sent to another service/, 'a name that disagrees with a known type');
    assert.equal(note('a.zip', 'application/zip'), 'Download the file to open it in another app.');
    assert.equal(note('constructor', 'application/octet-stream'), 'Download the file to open it in another app.', 'a name that is a property of Object is not a format');
  });

  it('offers "open in new tab" only for what the server serves inline', () => {
    assert.equal(describe1('a.png', 'image/png').canOpenInTab, true);
    assert.equal(describe1('a.pdf', 'application/pdf').canOpenInTab, true);
    assert.equal(describe1('a.mp3', 'audio/mpeg').canOpenInTab, true);
    assert.equal(describe1('a.txt', 'text/plain').canOpenInTab, true);
    assert.equal(describe1('a.csv', 'text/csv').canOpenInTab, false, 'the server turns CSV into a download');
    assert.equal(describe1('a.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').canOpenInTab, false);
    assert.equal(describe1('a.json', 'application/json').canOpenInTab, false);
    assert.equal(describe1('a.zip', 'application/zip').canOpenInTab, false);
  });

  it('shows a picture whose name and type disagree through no previewer at all', () => {
    const entry = describe1('invoice.png', 'application/pdf');
    assert.equal(entry.kind, 'none');
    assert.equal(entry.canOpenInTab, false);
  });
});

describe('viewerItems', () => {
  const entries = describeAttachments(attachments(
    part('a.doc', 'application/msword'), part('b.png', 'image/png'), part('c.zip', 'application/zip'), part('d.pdf', 'application/pdf'), part('e.txt', 'text/plain'),
  ), OWN);

  it('steps through the previewable files in the order listed, starting at the one opened', () => {
    const { items, start } = viewerItems(entries, 3);
    assert.deepEqual(items.map((entry) => entry.filename), ['b.png', 'd.pdf', 'e.txt']);
    assert.equal(items[start].filename, 'd.pdf');
    assert.equal(viewerItems(entries, 1).start, 0);
    assert.equal(viewerItems(entries, 4).start, 2);
  });

  it('shows a file with no preview on its own', () => {
    const { items, start } = viewerItems(entries, 2);
    assert.deepEqual(items.map((entry) => entry.filename), ['c.zip']);
    assert.equal(start, 0);
  });

  it('has nothing to show for an index that is not there', () => {
    assert.deepEqual(viewerItems(entries, 9), { items: [], start: 0 });
    assert.deepEqual(viewerItems([], 0), { items: [], start: 0 });
  });
});

describe('stepIndex', () => {
  it('wraps round at both ends', () => {
    assert.equal(stepIndex(0, 3, 1), 1);
    assert.equal(stepIndex(2, 3, 1), 0);
    assert.equal(stepIndex(0, 3, -1), 2);
    assert.equal(stepIndex(1, 3, -1), 0);
    assert.equal(stepIndex(0, 1, 1), 0);
    assert.equal(stepIndex(0, 0, 1), 0);
  });
});

describe('clampZoom', () => {
  it('keeps a zoom between a tenth and eight times', () => {
    assert.equal(clampZoom(0.01), 0.1);
    assert.equal(clampZoom(1.5), 1.5);
    assert.equal(clampZoom(40), 8);
  });
});

describe('size and count text', () => {
  it('names the text limit the way people read it', () => {
    assert.equal(TEXT_PREVIEW_LIMIT, 1_048_576);
    assert.equal(truncationNote(), 'Showing the first 1 MB');
    assert.equal(truncationNote(512 * 1024), 'Showing the first 512 KB');
    assert.equal(truncationNote(1500), 'Showing the first 1.5 KB');
  });

  it('counts attachments', () => {
    assert.equal(countLabel(1), '1 attachment');
    assert.equal(countLabel(3), '3 attachments');
  });
});

describe('readBytesPreview', () => {
  it('reads a small body whole and cuts a large one at the limit', async () => {
    assert.deepEqual([...(await readBytesPreview(new Response(new Uint8Array([1, 2, 3])), 10)).bytes], [1, 2, 3]);
    const cut = await readBytesPreview(new Response(new Uint8Array(1000).fill(7)), 400);
    assert.equal(cut.bytes.length, 400);
    assert.equal(cut.truncated, true);
    assert.equal((await readBytesPreview(new Response(new Uint8Array(400)), 400)).truncated, false);
    assert.deepEqual(await readBytesPreview({ body: null }, 5), { bytes: new Uint8Array(0), truncated: false });
  });
});

describe('readTextPreview', () => {
  const bytes = (text) => new TextEncoder().encode(text);
  const streamOf = (...chunks) => new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  }));

  it('reads a small file whole, across chunks', async () => {
    const result = await readTextPreview(streamOf(bytes('Hello, '), bytes('wörld\n')));
    assert.deepEqual(result, { text: 'Hello, wörld\n', truncated: false, binary: false });
  });

  it('stops at the limit and says so, without cutting a character in half', async () => {
    const result = await readTextPreview(streamOf(bytes('aaaa'), bytes('é'), bytes('bbbb')), 5);
    assert.equal(result.truncated, true);
    assert.equal(result.text, 'aaaa', 'the é needs two bytes and only one fits');
    const exact = await readTextPreview(streamOf(bytes('aaaa'), bytes('é')), 6);
    assert.deepEqual(exact, { text: 'aaaaé', truncated: false, binary: false });
  });

  it('does not keep downloading once the limit is reached', async () => {
    let pulled = 0;
    const body = new ReadableStream({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1000).fill(97));
      },
    }, { highWaterMark: 0 });
    const result = await readTextPreview(new Response(body), 2500);
    assert.equal(result.text.length, 2500);
    assert.equal(result.truncated, true);
    assert.ok(pulled <= 4, `pulled ${pulled} chunks`);
  });

  it('recognises a file that is not text by its zero bytes, and shows none of it', async () => {
    const result = await readTextPreview(streamOf(new Uint8Array([80, 75, 3, 4, 0, 0, 1, 2])));
    assert.deepEqual(result, { text: '', truncated: false, binary: true });
  });

  it('copes with an empty body', async () => {
    assert.deepEqual(await readTextPreview(new Response('')), { text: '', truncated: false, binary: false });
    assert.deepEqual(await readTextPreview({ body: null }), { text: '', truncated: false, binary: false });
  });

  it('leaves markup as it is: the caller shows it with textContent', async () => {
    const result = await readTextPreview(streamOf(bytes('<script>alert(1)</script> & <b>bold</b>')));
    assert.equal(result.text, '<script>alert(1)</script> & <b>bold</b>');
  });
});
