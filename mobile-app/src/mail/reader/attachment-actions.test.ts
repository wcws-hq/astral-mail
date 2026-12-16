import { describeAttachments } from '../attachment-model';
import { must } from '../test-support';
import { attachmentAction, downloadPath, iconForCategory, safeFileName, shareDetails } from './attachment-actions';

const OWN = 'demo@example.test';
const PART = 'https://mail.example.com/SOGo/so/demo%40example.test/Mail/0/folderINBOX/12';

const file = (filename: string, contentType: string, extra: Record<string, string> = {}) => ({
  filename,
  extension: filename.split('.').pop() ?? '',
  size: '12 KB',
  contentType,
  viewUrl: `${PART}/2/${encodeURIComponent(filename)}`,
  downloadUrl: `${PART}/2/${encodeURIComponent(filename)}?filename=${encodeURIComponent(filename)}`,
  ...extra,
});

const entryOf = (input: ReturnType<typeof file>) => must(describeAttachments([input], OWN)[0]);

describe('attachmentAction', () => {
  it('opens pictures in the app and other files in the system viewer', () => {
    expect(attachmentAction(entryOf(file('photo.png', 'image/png')))).toBe('view-image');
    expect(attachmentAction(entryOf(file('plan.pdf', 'application/pdf')))).toBe('open-file');
    expect(attachmentAction(entryOf(file('notes.docx', 'application/octet-stream')))).toBe('open-file');
  });

  it('does nothing for an attachment that has no address of this mailbox', () => {
    expect(attachmentAction(entryOf(file('a.png', 'image/png', { viewUrl: '', downloadUrl: '' })))).toBe('none');
    expect(
      attachmentAction(
        entryOf(
          file('a.png', 'image/png', { viewUrl: 'https://evil.test/a.png', downloadUrl: 'https://evil.test/a.png' }),
        ),
      ),
    ).toBe('none');
  });
});

describe('downloadPath', () => {
  it('uses the download address and falls back to the view address', () => {
    const entry = entryOf(file('plan.pdf', 'application/pdf'));
    expect(downloadPath(entry)).toBe(entry.downloadUrl);
    expect(downloadPath({ downloadUrl: null, viewUrl: entry.viewUrl })).toBe(entry.viewUrl);
  });

  it('never returns an address that is not a message part', () => {
    expect(
      downloadPath({ downloadUrl: '/api/sogo/me/Mail/0/folderINBOX/12/markMessageRead', viewUrl: null }),
    ).toBeNull();
    expect(downloadPath({ downloadUrl: '/api/sessions', viewUrl: null })).toBeNull();
    expect(downloadPath({ downloadUrl: null, viewUrl: null })).toBeNull();
  });
});

describe('safeFileName', () => {
  it('keeps ordinary names', () => {
    expect(safeFileName('Quarterly report (final).pdf')).toBe('Quarterly report (final).pdf');
  });

  it('removes path parts, control characters and leading dots', () => {
    expect(safeFileName('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(safeFileName('a\u0000b\nc.txt')).toBe('a_b_c.txt');
    expect(safeFileName('.hidden')).toBe('hidden');
    expect(safeFileName('   ')).toBe('attachment');
    expect(safeFileName('')).toBe('attachment');
  });

  it('shortens a long name and keeps its extension', () => {
    const name = safeFileName(`${'x'.repeat(300)}.pdf`);
    expect(name).toHaveLength(100);
    expect(name.endsWith('.pdf')).toBe(true);
  });
});

describe('shareDetails', () => {
  it('tells the share sheet the media type, the Apple type and a title', () => {
    expect(shareDetails(entryOf(file('plan.pdf', 'application/pdf')))).toEqual({
      mimeType: 'application/pdf',
      UTI: 'com.adobe.pdf',
      dialogTitle: 'plan.pdf',
    });
  });

  it('falls back to plain data', () => {
    expect(shareDetails({ contentType: '', extension: 'xyz', label: 'Attachment' })).toEqual({
      mimeType: 'application/octet-stream',
      UTI: 'public.data',
      dialogTitle: 'Attachment',
    });
  });
});

describe('iconForCategory', () => {
  it('has an icon for each kind of file', () => {
    expect(iconForCategory('image')).toBe('image');
    expect(iconForCategory('sheet')).toBe('file-sheet');
    expect(iconForCategory('file')).toBe('paperclip');
  });
});
