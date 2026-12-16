import { must } from './test-support';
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
  DOCUMENT_KINDS,
  SHEET_KINDS,
  SLIDE_KINDS,
} from './attachment-model';
import { collectParts } from './parts';

const OWN = 'demo@example.test';
const PART = 'https://mail.example.com/SOGo/so/demo%40example.test/Mail/0/folderINBOX/12';

const part = (filename: string, contentType: string, extra: Record<string, unknown> = {}) => ({
  type: contentType.startsWith('image/') ? 'UIxMailPartImageViewer' : 'UIxMailPartLinkViewer',
  contentType,
  filename,
  extension: filename.split('.').pop(),
  size: '12 KB',
  viewURL: `${PART}/2/${encodeURIComponent(filename)}`,
  downloadURL: `${PART}/2/${encodeURIComponent(filename)}?asAttachment=1`,
  ...extra,
});

const attachments = (...parts: unknown[]) =>
  collectParts({ type: 'UIxMailPartMixedViewer', content: parts }).attachments;
const describe1 = (filename: string, contentType: string) =>
  must(describeAttachments(attachments(part(filename, contentType)), OWN)[0], filename);

describe('previewKind', () => {
  it('previews what the browser can show, when the media type and the extension agree', () => {
    const cases = [
      ['image/png', 'a.png', 'image'],
      ['image/jpeg', 'a.JPG', 'image'],
      ['image/jpeg', 'a.jpeg', 'image'],
      ['image/gif', 'a.gif', 'image'],
      ['image/webp', 'a.webp', 'image'],
      ['image/svg+xml', 'logo.svg', 'image'],
      ['application/pdf', 'a.pdf', 'pdf'],
      ['Application/PDF; name="a.pdf"', 'A.PDF', 'pdf'],
      ['text/plain', 'a.txt', 'text'],
      ['application/json', 'a.json', 'text'],
      ['text/csv', 'a.csv', 'table'],
      ['text/csv; charset=utf-8', 'Data.CSV', 'table'],
      ['text/tab-separated-values', 'a.tsv', 'table'],
      ['application/csv', 'a.csv', 'table'],
      ['text/comma-separated-values', 'a.csv', 'table'],
      ['text/plain', 'export.csv', 'table'],
      ['text/plain', 'export.tsv', 'table'],
      ['text/csv', 'notes.txt', 'text'],
      ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Budget.xlsx', 'xlsx'],
      ['application/vnd.ms-excel.sheet.macroEnabled.12', 'Macros.xlsm', 'xlsx'],
      ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Budget.XLSX', 'xlsx'],
      ['text/markdown', 'README.md', 'text'],
      ['text/plain', 'server.log', 'text'],
      ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Plan.docx', 'docx'],
      ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'Deck.pptx', 'pptx'],
      ['application/vnd.oasis.opendocument.spreadsheet', 'a.ods', 'ods'],
      ['application/vnd.oasis.opendocument.text', 'a.odt', 'odt'],
      ['application/vnd.oasis.opendocument.presentation', 'a.odp', 'odp'],
      ['application/vnd.ms-excel', 'old.xls', 'xls'],
      ['audio/mpeg', 'a.mp3', 'audio'],
      ['audio/wav', 'a.wav', 'audio'],
      ['video/mp4', 'a.mp4', 'video'],
      ['video/webm', 'a.webm', 'video'],
      ['video/quicktime', 'a.mov', 'video'],
    ];
    for (const [contentType = '', filename = '', kind] of cases)
      expect(previewKind({ contentType, filename })).toBe(kind);
  });

  it('refuses a media type and an extension that disagree', () => {
    for (const [contentType = '', filename = ''] of [
      ['application/pdf', 'invoice.png'],
      ['image/png', 'invoice.pdf'],
      ['text/csv', 'data.png'],
      ['video/mp4', 'a.mp3'],
      ['audio/mpeg', 'a.mp4'],
      ['text/plain', 'photo.png'],
      ['text/plain', 'photo.pdf'],
      ['application/json', 'a.png'],
      ['image/png', 'a.txt'],
      ['text/csv', 'a.xlsx'],
      ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'a.csv'],
      ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'a.xls'],
      ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'a.docx'],
      ['application/vnd.ms-excel.sheet.macroEnabled.12', 'a.xlsx.exe'],
    ])
      expect(previewKind({ contentType, filename })).toBe('none');
  });

  it('never previews HTML, scripts, archives, the older Office formats or an unknown type, whatever the name says', () => {
    for (const [contentType = '', filename = ''] of [
      ['text/html', 'page.html'],
      ['text/html', 'page.txt'],
      ['text/javascript', 'a.js'],
      ['application/javascript', 'a.txt'],
      ['application/xhtml+xml', 'a.xml'],
      ['application/zip', 'a.zip'],
      ['text/calendar', 'invite.ics'],
      ['application/octet-stream', 'a.png'],
      ['application/octet-stream', 'a.pdf'],
      ['', 'a.png'],
      ['application/msword', 'a.doc'],
      ['application/vnd.ms-powerpoint', 'a.ppt'],
      ['application/rtf', 'a.rtf'],
      ['application/vnd.apple.numbers', 'a.numbers'],
      ['application/vnd.ms-excel.sheet.binary.macroenabled.12', 'a.xlsb'],
    ])
      expect(previewKind({ contentType, filename })).toBe('none');
  });

  it('previews an Office file that a mail program labelled with a generic type, because the page itself reads and checks it', () => {
    for (const [contentType = '', filename = '', kind] of [
      ['application/octet-stream', 'AMA Sept.xlsx', 'xlsx'],
      ['', 'book.xlsx', 'xlsx'],
      ['application/x-zip-compressed', 'a.xlsx', 'xlsx'],
      ['application/vnd.ms-excel', 'a.xlsx', 'xlsx'],
      ['application/octet-stream', 'macro.xlsm', 'xlsx'],
      ['application/x-msexcel', 'BOA #4413 Bank Reconciliation.xlsx', 'xlsx'],
      ['application/excel', 'a.xlsx', 'xlsx'],
      ['application/x-excel', 'a.xlsx', 'xlsx'],
      ['application/octet-stream', 'data.csv', 'table'],
      ['application/vnd.ms-excel', 'export.csv', 'table'],
      ['application/octet-stream', 'old.xls', 'xls'],
      ['application/vnd.ms-excel', 'old.xls', 'xls'],
      ['application/x-msexcel', 'old.XLS', 'xls'],
      ['', 'old.xls', 'xls'],
      ['application/octet-stream', 'Plan.docx', 'docx'],
      ['application/zip', 'Plan.docx', 'docx'],
      ['application/msword', 'Plan.docx', 'docx'],
      ['', 'plan.DOCX', 'docx'],
      ['application/octet-stream', 'Deck.pptx', 'pptx'],
      ['application/vnd.ms-powerpoint', 'Deck.pptx', 'pptx'],
      ['application/octet-stream', 'a.ods', 'ods'],
      ['application/octet-stream', 'a.odt', 'odt'],
      ['application/octet-stream', 'a.odp', 'odp'],
      ['application/octet-stream', 'a.pdf', 'none'],
      ['application/octet-stream', 'a.png', 'none'],
      ['application/zip', 'a.zip', 'none'],
      ['application/octet-stream', 'old.doc', 'none'],
      ['application/octet-stream', 'old.ppt', 'none'],
      ['application/octet-stream', 'a.rtf', 'none'],
      ['application/octet-stream', 'a.pages', 'none'],
      ['application/octet-stream', 'a.numbers', 'none'],
      ['application/octet-stream', 'a.key', 'none'],
      ['application/octet-stream', 'a.xlsb', 'none'],
    ])
      expect(previewKind({ contentType, filename })).toBe(kind);
  });

  it('does not let the extension override a media type that is known as another kind', () => {
    for (const [contentType = '', filename = ''] of [
      ['application/pdf', 'a.docx'],
      ['image/png', 'a.pptx'],
      ['text/plain', 'a.docx'],
      ['text/csv', 'a.xls'],
      ['application/json', 'a.ods'],
      ['audio/mpeg', 'a.odt'],
      ['video/mp4', 'a.xls'],
      ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a.pptx'],
      ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'a.docx'],
      ['application/vnd.oasis.opendocument.text', 'a.ods'],
      ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a.doc'],
    ])
      expect(previewKind({ contentType, filename })).toBe('none');
  });

  it('takes plain text with an extension nobody listed as text, but needs an extension for everything else', () => {
    expect(previewKind({ contentType: 'text/plain', filename: 'README' })).toBe('text');
    expect(previewKind({ contentType: 'text/plain', filename: 'app.conf' })).toBe('text');
    expect(previewKind({ contentType: 'image/png', filename: 'photo' })).toBe('none');
    expect(previewKind({ contentType: 'image/png', filename: '.png' })).toBe('none');
    expect(previewKind({ contentType: 'application/pdf', filename: '', extension: 'pdf' })).toBe('pdf');
  });
});

describe('extensionOf', () => {
  it('lower-cases the last extension and ignores dotfiles and trailing dots', () => {
    expect(extensionOf('Report.Final.PDF')).toBe('pdf');
    expect(extensionOf('archive.tar.gz')).toBe('gz');
    expect(extensionOf('README')).toBe('');
    expect(extensionOf('.hidden')).toBe('');
    expect(extensionOf('trailing.')).toBe('');
    expect(extensionOf('', 'PNG')).toBe('png');
  });
});

describe('describeAttachments', () => {
  it('builds same-origin proxy addresses for names with spaces, accents and symbols', () => {
    const entry = must(
      describeAttachments(attachments(part('Rapport trimestriel été (v2) #1.pdf', 'application/pdf')), OWN)[0],
    );
    expect(entry.viewUrl).toBe(
      '/api/sogo/me/Mail/0/folderINBOX/12/2/Rapport%20trimestriel%20%C3%A9t%C3%A9%20(v2)%20%231.pdf',
    );
    expect(entry.downloadUrl).toBe(`${entry.viewUrl}?asAttachment=1`);
    expect(entry.kind).toBe('pdf');
    expect(entry.label).toBe('Rapport trimestriel été (v2) #1.pdf');
  });

  it('encodes a name SOGo left raw, and follows nested part numbers', () => {
    const entry = must(
      describeAttachments(
        attachments(
          part('写真 copy.png', 'image/png', {
            viewURL:
              'https://mail.example.com/SOGo/so/demo@example.test/Mail/0/folderINBOX%2FSub/12/3.2.1/写真 copy.png',
            downloadURL: '',
          }),
        ),
        OWN,
      )[0],
    );
    expect(entry.viewUrl).toBe('/api/sogo/me/Mail/0/folderINBOX%2FSub/12/3.2.1/%E5%86%99%E7%9C%9F%20copy.png');
    expect(entry.downloadUrl).toBe(entry.viewUrl);
  });

  it('refuses addresses that are not a message part of this mailbox', () => {
    for (const viewURL of [
      'https://elsewhere.example/a.png',
      `${PART}/markMessageRead`,
      'https://mail.example.com/SOGo/so/demo%40example.test/Calendar/personal/x.ics',
      'javascript:alert(1)',
      '',
    ]) {
      const entry = must(
        describeAttachments(attachments(part('a.png', 'image/png', { viewURL, downloadURL: '' })), OWN)[0],
      );
      expect(entry.viewUrl).toBe(null);
      expect(entry.kind).toBe('none');
      expect(entry.canOpenInTab).toBe(false);
    }
  });

  it('keeps the order SOGo lists the files in, with an icon, label and size line for each', () => {
    const entries = describeAttachments(
      attachments(
        part('b.pdf', 'application/pdf'),
        part('a.png', 'image/png'),
        part('c.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
        part('d.zip', 'application/zip'),
        part('e.mp3', 'audio/mpeg'),
        part('f.ics', 'text/calendar'),
        part('g.xlsx', 'application/vnd.ms-excel'),
        part('h', ''),
      ),
      OWN,
    );
    expect(entries.map((entry) => entry.filename)).toStrictEqual([
      'b.pdf',
      'a.png',
      'c.docx',
      'd.zip',
      'e.mp3',
      'f.ics',
      'g.xlsx',
      'h',
    ]);
    expect(entries.map((entry) => entry.index)).toStrictEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(entries.map((entry) => entry.category)).toStrictEqual([
      'pdf',
      'image',
      'document',
      'archive',
      'audio',
      'calendar',
      'sheet',
      'file',
    ]);
    expect(entries.map((entry) => entry.icon)).toStrictEqual([
      'file-text',
      'image',
      'file-text',
      'archive',
      'music',
      'calendar',
      'file-sheet',
      'file-text',
    ]);
    expect(describeFile(must(entries[0]))).toBe('PDF · 12 KB');
    expect(entries[7]?.label).toBe('h');
    expect(must(describeAttachments(attachments(part('', 'application/zip')), OWN)[0]).label).toBe('Attachment');
  });

  it('marks the Office files that are not read here as unpreviewable on purpose', () => {
    const word = describe1('Memo.doc', 'application/msword');
    expect(word.kind).toBe('none');
    expect(word.office).toBe(true);
    expect(word.canOpenInTab).toBe(false);
    expect(describe1('Report.pdf', 'application/pdf').office).toBe(false);
    expect(
      describe1('Contract.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document').office,
    ).toBe(false);
  });

  it('previews spreadsheets, Word, PowerPoint and OpenDocument files, with the right label and icon on the cards', () => {
    const csv = describe1('a.csv', 'text/csv');
    expect([csv.kind, csv.category, csv.categoryLabel, csv.office]).toStrictEqual([
      'table',
      'sheet',
      'Spreadsheet',
      false,
    ]);
    const cases = [
      [
        'a.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'xlsx',
        'sheet',
        'Spreadsheet',
        'file-sheet',
      ],
      ['a.xls', 'application/vnd.ms-excel', 'xls', 'sheet', 'Spreadsheet', 'file-sheet'],
      ['a.ods', 'application/vnd.oasis.opendocument.spreadsheet', 'ods', 'sheet', 'Spreadsheet', 'file-sheet'],
      [
        'a.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'docx',
        'document',
        'Document',
        'file-text',
      ],
      ['a.odt', 'application/vnd.oasis.opendocument.text', 'odt', 'document', 'Document', 'file-text'],
      [
        'a.pptx',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'pptx',
        'slides',
        'Presentation',
        'file-slides',
      ],
      ['a.odp', 'application/vnd.oasis.opendocument.presentation', 'odp', 'slides', 'Presentation', 'file-slides'],
    ];
    for (const [filename = '', type = '', kind, category, label, icon] of cases) {
      const entry = describe1(filename, type);
      expect([
        entry.kind,
        entry.category,
        entry.categoryLabel,
        entry.icon,
        entry.office,
        entry.canOpenInTab,
      ]).toStrictEqual([kind, category, label, icon, false, false]);
    }
    const entries = describeAttachments(
      attachments(
        part('a.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
        part('b.doc', 'application/msword'),
        part('c.csv', 'text/csv'),
      ),
      OWN,
    );
    expect(viewerItems(entries, 2).items.map((entry) => entry.filename)).toStrictEqual(['a.xlsx', 'c.csv']);
  });

  it('says why a file has no preview, by format', () => {
    const note = (filename: string, type: string) => noPreviewNote(describe1(filename, type));
    expect(note('Old.doc', 'application/msword')).toBe(
      'Older .doc files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.',
    );
    expect(note('Old.doc', 'application/octet-stream')).toBe(
      'Older .doc files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.',
    );
    expect(note('noextension', 'application/msword')).toBe(
      'Older .doc files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.',
    );
    expect(note('Old.ppt', 'application/vnd.ms-powerpoint')).toMatch(
      /Older \.ppt files cannot be previewed here.*\.pptx or PDF/,
    );
    expect(note('Letter.rtf', 'application/rtf')).toMatch(/RTF files.*\.docx or PDF/);
    expect(note('a.pages', 'application/vnd.apple.pages')).toMatch(/Apple Pages.*\.docx or PDF/);
    expect(note('a.numbers', 'application/x-iwork-numbers-sffnumbers')).toMatch(/Apple Numbers.*\.xlsx or CSV/);
    expect(note('a.key', 'application/vnd.apple.keynote')).toMatch(/Apple Keynote.*\.pptx or PDF/);
    expect(note('a.xlsb', 'application/vnd.ms-excel.sheet.binary.macroenabled.12')).toMatch(/\.xlsb.*\.xlsx or CSV/);
    expect(note('a.docx', 'application/pdf')).toMatch(
      /cannot be previewed here, and it is never sent to another service/,
    );
    expect(note('a.zip', 'application/zip')).toBe('Download the file to open it in another app.');
    expect(note('constructor', 'application/octet-stream')).toBe('Download the file to open it in another app.');
  });

  it('offers "open in new tab" only for what the server serves inline', () => {
    expect(describe1('a.png', 'image/png').canOpenInTab).toBe(true);
    expect(describe1('a.pdf', 'application/pdf').canOpenInTab).toBe(true);
    expect(describe1('a.mp3', 'audio/mpeg').canOpenInTab).toBe(true);
    expect(describe1('a.txt', 'text/plain').canOpenInTab).toBe(true);
    expect(describe1('a.csv', 'text/csv').canOpenInTab).toBe(false);
    expect(describe1('a.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').canOpenInTab).toBe(
      false,
    );
    expect(describe1('a.json', 'application/json').canOpenInTab).toBe(false);
    expect(describe1('a.zip', 'application/zip').canOpenInTab).toBe(false);
  });

  it('shows a picture whose name and type disagree through no previewer at all', () => {
    const entry = describe1('invoice.png', 'application/pdf');
    expect(entry.kind).toBe('none');
    expect(entry.canOpenInTab).toBe(false);
  });
});

describe('viewerItems', () => {
  const entries = describeAttachments(
    attachments(
      part('a.doc', 'application/msword'),
      part('b.png', 'image/png'),
      part('c.zip', 'application/zip'),
      part('d.pdf', 'application/pdf'),
      part('e.txt', 'text/plain'),
    ),
    OWN,
  );

  it('steps through the previewable files in the order listed, starting at the one opened', () => {
    const { items, start } = viewerItems(entries, 3);
    expect(items.map((entry) => entry.filename)).toStrictEqual(['b.png', 'd.pdf', 'e.txt']);
    expect(items[start]?.filename).toBe('d.pdf');
    expect(viewerItems(entries, 1).start).toBe(0);
    expect(viewerItems(entries, 4).start).toBe(2);
  });

  it('shows a file with no preview on its own', () => {
    const { items, start } = viewerItems(entries, 2);
    expect(items.map((entry) => entry.filename)).toStrictEqual(['c.zip']);
    expect(start).toBe(0);
  });

  it('has nothing to show for an index that is not there', () => {
    expect(viewerItems(entries, 9)).toStrictEqual({ items: [], start: 0 });
    expect(viewerItems([], 0)).toStrictEqual({ items: [], start: 0 });
  });
});

describe('stepIndex', () => {
  it('wraps round at both ends', () => {
    expect(stepIndex(0, 3, 1)).toBe(1);
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 3, -1)).toBe(2);
    expect(stepIndex(1, 3, -1)).toBe(0);
    expect(stepIndex(0, 1, 1)).toBe(0);
    expect(stepIndex(0, 0, 1)).toBe(0);
  });
});

describe('clampZoom', () => {
  it('keeps a zoom between a tenth and eight times', () => {
    expect(clampZoom(0.01)).toBe(0.1);
    expect(clampZoom(1.5)).toBe(1.5);
    expect(clampZoom(40)).toBe(8);
  });
});

describe('size and count text', () => {
  it('names the text limit the way people read it', () => {
    expect(TEXT_PREVIEW_LIMIT).toBe(1_048_576);
    expect(truncationNote()).toBe('Showing the first 1 MB');
    expect(truncationNote(512 * 1024)).toBe('Showing the first 512 KB');
    expect(truncationNote(1500)).toBe('Showing the first 1.5 KB');
  });
});

describe('readBytesPreview', () => {
  it('reads a small body whole and cuts a large one at the limit', async () => {
    expect([...(await readBytesPreview(new Response(new Uint8Array([1, 2, 3])), 10)).bytes]).toStrictEqual([1, 2, 3]);
    const cut = await readBytesPreview(new Response(new Uint8Array(1000).fill(7)), 400);
    expect(cut.bytes.length).toBe(400);
    expect(cut.truncated).toBe(true);
    expect((await readBytesPreview(new Response(new Uint8Array(400)), 400)).truncated).toBe(false);
    expect(await readBytesPreview({ body: null } as Response, 5)).toStrictEqual({
      bytes: new Uint8Array(0),
      truncated: false,
    });
  });
});

describe('readTextPreview', () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  const streamOf = (...chunks: Uint8Array[]) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      }),
    );

  it('reads a small file whole, across chunks', async () => {
    const result = await readTextPreview(streamOf(bytes('Hello, '), bytes('wörld\n')));
    expect(result).toStrictEqual({ text: 'Hello, wörld\n', truncated: false, binary: false });
  });

  it('stops at the limit and says so, without cutting a character in half', async () => {
    const result = await readTextPreview(streamOf(bytes('aaaa'), bytes('é'), bytes('bbbb')), 5);
    expect(result.truncated).toBe(true);
    expect(result.text).toBe('aaaa');
    const exact = await readTextPreview(streamOf(bytes('aaaa'), bytes('é')), 6);
    expect(exact).toStrictEqual({ text: 'aaaaé', truncated: false, binary: false });
  });

  it('does not keep downloading once the limit is reached', async () => {
    let pulled = 0;
    const body = new ReadableStream(
      {
        pull(controller) {
          pulled += 1;
          controller.enqueue(new Uint8Array(1000).fill(97));
        },
      },
      { highWaterMark: 0 },
    );
    const result = await readTextPreview(new Response(body), 2500);
    expect(result.text.length).toBe(2500);
    expect(result.truncated).toBe(true);
    expect(pulled <= 4).toBeTruthy();
  });

  it('recognises a file that is not text by its zero bytes, and shows none of it', async () => {
    const result = await readTextPreview(streamOf(new Uint8Array([80, 75, 3, 4, 0, 0, 1, 2])));
    expect(result).toStrictEqual({ text: '', truncated: false, binary: true });
  });

  it('copes with an empty body', async () => {
    expect(await readTextPreview(new Response(''))).toStrictEqual({ text: '', truncated: false, binary: false });
    expect(await readTextPreview({ body: null } as Response)).toStrictEqual({
      text: '',
      truncated: false,
      binary: false,
    });
  });

  it('leaves markup as it is: the caller shows it with textContent', async () => {
    const result = await readTextPreview(streamOf(bytes('<script>alert(1)</script> & <b>bold</b>')));
    expect(result.text).toBe('<script>alert(1)</script> & <b>bold</b>');
  });
});

describe('viewer kind groups', () => {
  it('groups the kinds the viewer draws itself', () => {
    expect([...SHEET_KINDS]).toStrictEqual(['table', 'xlsx', 'xls', 'ods']);
    expect([...DOCUMENT_KINDS]).toStrictEqual(['docx', 'odt']);
    expect([...SLIDE_KINDS]).toStrictEqual(['pptx', 'odp']);
  });
});
