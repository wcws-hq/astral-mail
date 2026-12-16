import type { Label } from '../messages';
import type { HeaderAddresses } from '../parts';
import {
  SOURCE_PREVIEW_LIMIT,
  attachmentCountText,
  dateText,
  messageLabels,
  personText,
  readerTags,
  recipientLines,
  recipientName,
  recipientSummary,
  senderName,
  senderOf,
  sourcePreview,
  subjectOf,
} from './header-model';

const dana = { name: 'Dana Reyes', email: 'dana@example.test' };
const me = { name: 'Demo', email: 'Demo@Example.test' };
const kim = { name: '', email: 'kim@example.test' };

describe('recipientSummary', () => {
  it('says "to me" for the reader and names the others', () => {
    expect(recipientSummary([me], 'demo@example.test')).toBe('to me');
    expect(recipientSummary([me, dana], 'demo@example.test')).toBe('to me and Dana Reyes');
    expect(recipientSummary([dana, kim, me], 'demo@example.test')).toBe('to Dana Reyes, kim@example.test and me');
  });

  it('counts the recipients that are not named', () => {
    const many = [dana, kim, me, { name: 'A', email: 'a@x.test' }, { name: 'B', email: 'b@x.test' }];
    expect(recipientSummary(many, 'demo@example.test')).toBe('to Dana Reyes, kim@example.test, me and 2 more');
  });

  it('does not invent a recipient', () => {
    expect(recipientSummary([], 'demo@example.test')).toBe('to undisclosed recipients');
  });

  it('keeps a name for an address that is not the reader', () => {
    expect(recipientName(dana, 'demo@example.test')).toBe('Dana Reyes');
    expect(recipientName(dana, '')).toBe('Dana Reyes');
  });
});

describe('recipientLines', () => {
  it('lists the people of each field and skips empty fields', () => {
    const addresses: HeaderAddresses = { from: [dana], to: [me], cc: [kim], bcc: [], replyTo: [dana] };
    expect(recipientLines(addresses).map((line) => [line.label, line.people.length])).toEqual([
      ['To', 1],
      ['Cc', 1],
      ['Reply-to', 1],
    ]);
  });
});

describe('people', () => {
  it('takes the first sender and always has something to show', () => {
    expect(senderOf({ from: [dana, kim], to: [], cc: [], bcc: [], replyTo: [] })).toEqual(dana);
    const none = senderOf({ from: [], to: [], cc: [], bcc: [], replyTo: [] });
    expect(senderName(none)).toBe('Unknown sender');
    expect(senderName(kim)).toBe('kim@example.test');
  });

  it('writes a person as name and address when both are known', () => {
    expect(personText(dana)).toBe('Dana Reyes <dana@example.test>');
    expect(personText(kim)).toBe('kim@example.test');
  });
});

describe('labels and tags', () => {
  const labels: Label[] = [
    { id: '$label1', name: 'Important', color: '#ff0000' },
    { id: '$label2', name: 'Work', color: '#00ff00' },
  ];

  it('picks the label definitions among the flags of the message', () => {
    expect(messageLabels(['seen', '$label2'], labels).map((label) => label.name)).toEqual(['Work']);
    expect(messageLabels([], labels)).toEqual([]);
  });

  it('tags attachments, high priority and drafts', () => {
    expect(readerTags({ attachmentCount: 2, priorityLevel: 1, isDraft: true }).map((tag) => tag.text)).toEqual([
      '2 attachments',
      'High priority',
      'Draft',
    ]);
    expect(readerTags({ attachmentCount: 1, priorityLevel: 3, isDraft: false })).toEqual([
      { id: 'attachments', text: '1 attachment' },
    ]);
    expect(readerTags({ attachmentCount: 0, priorityLevel: undefined, isDraft: false })).toEqual([]);
    expect(attachmentCountText(0)).toBe('0 attachments');
  });
});

describe('subject and date', () => {
  it('has a subject even when the message has none', () => {
    expect(subjectOf({ subject: '  Invoice 12 ' })).toBe('Invoice 12');
    expect(subjectOf({ subject: '' })).toBe('(no subject)');
    expect(subjectOf({})).toBe('(no subject)');
  });

  it('adds how long ago the message came when the date can be read', () => {
    const now = Date.parse('2026-11-15T12:00:00Z');
    expect(dateText({ date: '2026-11-13T12:00:00Z' }, now)).toBe('2026-11-13T12:00:00Z (2 days ago)');
    expect(dateText({ date: 'last Tuesday-ish' }, now)).toBe('last Tuesday-ish');
    expect(dateText({}, now)).toBe('');
  });
});

describe('sourcePreview', () => {
  it('cuts a long source and says so', () => {
    expect(sourcePreview('short')).toEqual({ text: 'short', truncated: false });
    const cut = sourcePreview('x'.repeat(SOURCE_PREVIEW_LIMIT + 5));
    expect(cut.truncated).toBe(true);
    expect(cut.text).toHaveLength(SOURCE_PREVIEW_LIMIT);
  });
});
