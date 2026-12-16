import { must } from '../test-support';
import { labelsOf, recipientsText, rowModel, type RowContext } from './message-row-model';
import { row } from './fixtures';

const LABELS = [
  { id: '$label1', name: 'Important', color: '#f00' },
  { id: '$label2', name: 'Work', color: '#0f0' },
  { id: '$label3', name: 'Home', color: '#00f' },
];
const context = (patch: Partial<RowContext> = {}): RowContext => ({
  showRecipient: false,
  labels: LABELS,
  threads: false,
  collapsed: new Set(),
  ...patch,
});

describe('rowModel', () => {
  it('shows sender, subject and the date SOGo gives', () => {
    const model = rowModel(row(7), context());
    expect(model).toMatchObject({
      loaded: true,
      unread: false,
      primary: 'Ada Lovelace',
      avatarEmail: 'ada@example.com',
      subject: 'Subject 7',
      date: '14:32',
    });
  });

  it('marks unread, starred and attachments, and says so to a screen reader', () => {
    const model = rowModel(row(1, { read: false, flagged: true, hasAttachment: true }), context());
    expect(model).toMatchObject({ unread: true, flagged: true, hasAttachment: true });
    expect(model.accessibilityLabel).toBe('Unread. Starred. From Ada Lovelace. Subject 1. 14:32. Has an attachment.');
  });

  it('shows the recipients in Sent and Drafts', () => {
    const model = rowModel(row(1), context({ showRecipient: true }));
    expect(model.primary).toBe('To: Grace Hopper');
    expect(model.avatarName).toBe('Grace Hopper');
    expect(rowModel(row(2, { to: [] }), context({ showRecipient: true })).primary).toBe('To: No recipient');
    expect(
      recipientsText([
        { name: '', email: 'a@x.org' },
        { name: 'B', email: 'b@x.org' },
      ]),
    ).toBe('a@x.org, B');
  });

  it('falls back for a missing sender or subject', () => {
    const model = rowModel(row(3, { from: [], subject: '  ' }), context());
    expect(model.primary).toBe('Unknown sender');
    expect(model.subject).toBe('(no subject)');
  });

  it('shows at most two labels and counts the rest', () => {
    const model = rowModel(row(4, { labels: ['seen', '$label3', '$label1', '$label2'] }), context());
    expect(model.labels.map((label) => label.name)).toEqual(['Important', 'Work']);
    expect(model.moreLabels).toBe(1);
    expect(labelsOf(['$label2'], LABELS).map((label) => label.id)).toEqual(['$label2']);
  });

  it('reports threads only when the list is threaded and the person wants them', () => {
    const root = row(5, {}, { first: true, count: 3 });
    expect(rowModel(root, context({ threads: true })).thread).toEqual({ count: 3, collapsed: false });
    expect(rowModel(root, context({ threads: true, collapsed: new Set(['5']) })).thread).toEqual({
      count: 3,
      collapsed: true,
    });
    expect(rowModel(root, context({ threads: false })).thread).toBeNull();
    expect(rowModel(root, context({ threads: true })).accessibilityLabel).toContain('Conversation of 3 messages');
  });

  it('indents replies of a thread, up to a limit', () => {
    const reply = row(6, {}, { level: 7 });
    expect(rowModel(reply, context({ threads: true })).level).toBe(3);
    expect(rowModel(reply, context({ threads: false })).level).toBe(0);
  });

  it('gives a row whose header has not arrived a quiet placeholder', () => {
    const pending = { ...row(8), message: undefined };
    const model = rowModel(pending, context());
    expect(model.loaded).toBe(false);
    expect(model.accessibilityLabel).toBe('Loading message');
    expect(must(model).uid).toBe(8);
  });
});
