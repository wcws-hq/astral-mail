import { must } from './test-support';
import { makeFormatter } from './format';
import {
  PREVIEW_NOTE,
  SCHEDULED_FILTERS,
  STATUS_LABELS,
  STATUS_TONES,
  canRemove,
  orderedScheduled,
  recipientLabels,
  recipientsText,
  removeAction,
  scheduledActions,
  scheduledDetail,
  scheduledRow,
  scheduledTitle,
  waitingCount,
} from './scheduled-model';
import type { ScheduledJob } from './scheduled-model';

const ZONE = 'Europe/Paris';
const formatter = makeFormatter({ SOGoLanguage: 'English', SOGoTimeZone: ZONE });
const NOW = Date.UTC(2030, 0, 9, 9, 0);
const env = { now: NOW, formatter, timeZone: ZONE };
const HOUR = 3_600_000;

const job = (overrides: Partial<ScheduledJob> = {}): ScheduledJob => ({
  id: 'j1',
  sendAt: new Date(NOW + 2 * HOUR).toISOString(),
  status: 'pending',
  summary: { to: ['Dana Whitfield <dana@example.test>', 'bob@example.test'], subject: 'Quarterly numbers' },
  draft: { accountId: '0', folder: 'Drafts', uid: 4 },
  ...overrides,
});

describe('recipients', () => {
  it('uses the name when there is one and the address otherwise', () => {
    expect(recipientLabels(['Dana Whitfield <dana@example.test>', 'bob@example.test', ''])).toStrictEqual([
      'Dana Whitfield',
      'bob@example.test',
    ]);
  });

  it('lists the first three and counts the rest', () => {
    expect(recipientsText(['a@x.test'])).toBe('To: a@x.test');
    expect(recipientsText(['a@x.test', 'b@x.test', 'c@x.test'])).toBe('To: a@x.test, b@x.test, c@x.test');
    expect(recipientsText(Array.from({ length: 40 }, (_, index) => `p${index}@x.test`))).toBe(
      'To: p0@x.test, p1@x.test, p2@x.test and 37 more',
    );
    expect(recipientsText([])).toBe('');
  });
});

describe('a row', () => {
  it('reads like a message row: recipients first, then the subject, a chip, the time and the countdown', () => {
    const row = scheduledRow(job(), env);
    expect(row.key).toBe('j1');
    expect(row.sender).toBe('To: Dana Whitfield, bob@example.test');
    expect(row.subject).toBe('Quarterly numbers');
    expect(row.label).toBe('Scheduled');
    expect(row.tone).toBe('blue');
    expect(row.time).toBe('12:00 PM');
    expect(row.hint).toBe('in 2 hours');
    expect(row.urgent).toBe(false);
    expect(row.seed).toBe('Dana Whitfield');
    expect(row.aria).toMatch(/Quarterly numbers\. Scheduled, in 2 hours/);
  });

  it('colors each state: scheduled blue, sending amber, sent green, failed red', () => {
    const tones = Object.fromEntries(
      ['pending', 'sending', 'sent', 'failed', 'attention'].map((status) => [
        status,
        scheduledRow(job({ status }), env).tone,
      ]),
    );
    expect(tones).toStrictEqual({ pending: 'blue', sending: 'amber', sent: 'green', failed: 'red', attention: 'red' });
    expect(Object.keys(STATUS_TONES).sort()).toStrictEqual(Object.keys(STATUS_LABELS).sort());
  });

  it('flags only what was not sent as needing a look, and counts down only while it is waiting', () => {
    const states: [string, boolean, boolean][] = [
      ['pending', false, true],
      ['sending', false, false],
      ['sent', false, false],
      ['failed', true, false],
      ['attention', true, false],
    ];
    for (const [status, urgent, hint] of states) {
      const row = scheduledRow(job({ status }), env);
      expect(row.urgent).toBe(urgent);
      expect(row.hint !== '').toBe(hint);
    }
  });

  it('says so for a message without subject or recipients, and for one that cannot be read', () => {
    const plain = scheduledRow(job({ summary: { to: [], subject: '' } }), env);
    expect(plain.sender).toBe('No recipients');
    expect(plain.subject).toBe('(no subject)');
    const sealed = scheduledRow(job({ status: 'attention', summary: { to: [], subject: '' } }), env);
    expect(sealed.sender).toBe('Message that cannot be read');
    expect(sealed.subject).toBe('The stored message cannot be read');
  });

  it('offers one quick action, except for a message being sent right now', () => {
    expect(scheduledRow(job(), env).quick).toStrictEqual({ id: 'remove', label: 'Cancel scheduled send', icon: 'ban' });
    expect(scheduledRow(job({ status: 'sent' }), env).quick).toStrictEqual({
      id: 'remove',
      label: 'Dismiss',
      icon: 'check',
    });
    expect(scheduledRow(job({ status: 'sending' }), env).quick).toBe(null);
  });

  it('keeps every word of the row free of dashes', () => {
    for (const status of Object.keys(STATUS_LABELS)) {
      const row = scheduledRow(job({ status }), env);
      expect(`${row.sender}${row.subject}${row.label}${row.hint}`).not.toMatch(/[\u2014\u2013]/);
    }
  });
});

describe('filters and order', () => {
  const all = [
    job({ id: 'p' }),
    job({ id: 's', status: 'sent' }),
    job({ id: 'f', status: 'failed' }),
    job({ id: 'a', status: 'attention' }),
    job({ id: 'g', status: 'sending' }),
  ];
  const ids = (id: string) =>
    all.filter(must(SCHEDULED_FILTERS.find((filter) => filter.id === id)).test).map((entry) => entry.id);

  it('has All, Waiting to be sent, Sent and Not sent', () => {
    expect(SCHEDULED_FILTERS.map((filter) => filter.label)).toStrictEqual([
      'All',
      'Waiting to be sent',
      'Sent',
      'Not sent',
    ]);
    expect(ids('all')).toStrictEqual(['p', 's', 'f', 'a', 'g']);
    expect(ids('waiting')).toStrictEqual(['p', 'g']);
    expect(ids('sent')).toStrictEqual(['s']);
    expect(ids('problem')).toStrictEqual(['f', 'a']);
  });

  it('lists what was not sent first, then what is waiting soonest first, then what was sent latest first', () => {
    const at = (hours: number) => new Date(NOW + hours * HOUR).toISOString();
    const list = [
      job({ id: 'late', sendAt: at(9) }),
      job({ id: 'old-sent', status: 'sent', sendAt: at(-9) }),
      job({ id: 'soon', sendAt: at(1) }),
      job({ id: 'new-sent', status: 'sent', sendAt: at(-1) }),
      job({ id: 'failed', status: 'failed', sendAt: at(-3) }),
    ];
    expect(orderedScheduled(list).map((entry) => entry.id)).toStrictEqual([
      'failed',
      'soon',
      'late',
      'new-sent',
      'old-sent',
    ]);
    expect(list[0]?.id).toBe('late');
  });

  it('counts what is waiting for the title', () => {
    expect(waitingCount(all)).toBe(2);
    expect(scheduledTitle(all)).toBe('Scheduled (2)');
    expect(scheduledTitle([job({ status: 'sent' })])).toBe('Scheduled');
    expect(scheduledTitle([])).toBe('Scheduled');
  });
});

describe('actions', () => {
  const labels = (status: string, extra: Partial<ScheduledJob> = {}) =>
    scheduledActions(job({ status, ...extra })).map((action) => `${action.id}:${action.label}`);

  it('opens the draft, cancels or dismisses, depending on the state', () => {
    expect(labels('pending')).toStrictEqual(['open-draft:Open draft', 'remove:Cancel scheduled send']);
    expect(labels('failed')).toStrictEqual(['open-draft:Open draft', 'remove:Dismiss']);
    expect(labels('sent')).toStrictEqual(['remove:Dismiss']);
    expect(labels('attention')).toStrictEqual(['remove:Remove']);
    expect(labels('sending')).toStrictEqual([]);
  });

  it('does not offer the draft when it is not known', () => {
    expect(labels('pending', { draft: undefined })).toStrictEqual(['remove:Cancel scheduled send']);
  });

  it('lets the server take everything except a message being sent', () => {
    expect(canRemove(job({ status: 'sending' }))).toBe(false);
    for (const status of ['pending', 'sent', 'failed', 'attention']) expect(canRemove(job({ status }))).toBe(true);
  });

  it('names the toolbar button for what is picked', () => {
    expect(removeAction([job(), job({ id: 'b' })])).toStrictEqual({ label: 'Cancel scheduled send', icon: 'ban' });
    expect(removeAction([job({ status: 'sent' }), job({ status: 'failed' })])).toStrictEqual({
      label: 'Dismiss',
      icon: 'check',
    });
    expect(removeAction([job(), job({ status: 'sent' })])).toStrictEqual({ label: 'Cancel or dismiss', icon: 'trash' });
    expect(removeAction([])).toStrictEqual({ label: 'Cancel or dismiss', icon: 'trash' });
    expect(removeAction([job({ status: 'sending' })])).toStrictEqual({ label: 'Cancel or dismiss', icon: 'trash' });
  });
});

describe('the reading pane', () => {
  it('shows who it goes to, the send time with its zone and the time left, and the state', () => {
    const detail = scheduledDetail(job(), env);
    expect(detail.title).toBe('Quarterly numbers');
    expect(detail.chips).toStrictEqual([{ label: 'Scheduled', tone: 'blue' }]);
    expect(detail.facts[0]).toStrictEqual({ label: 'To (2)', chips: ['Dana Whitfield', 'bob@example.test'] });
    expect(detail.facts[1]?.label).toBe('Send time');
    expect(detail.facts[1]?.text ?? '').toMatch(/Wednesday, January 9, 2030 at 12:00 PM (GMT\+1|CET)/);
    expect(detail.facts[1]?.text ?? '').toMatch(/Europe\/Paris/);
    expect(detail.facts[1]?.hint).toBe('in 2 hours');
    expect(detail.facts[2]?.text ?? '').toMatch(/^Waiting for its time/);
    expect(detail.actions.map((action) => action.id)).toStrictEqual(['open-draft', 'remove']);
  });

  it('never claims to show the text of the message', () => {
    const detail = scheduledDetail(job(), env);
    expect(detail.footnote).toBe(PREVIEW_NOTE);
    expect(detail.footnote).toMatch(/cannot be shown here/);
    expect(Object.keys(detail).sort()).toStrictEqual([
      'actions',
      'chips',
      'eyebrow',
      'facts',
      'footnote',
      'notes',
      'title',
    ]);
  });

  it('puts the error of a message that was not sent and a note about a sent one in the pane, with the copy in Sent', () => {
    const failed = scheduledDetail(job({ status: 'failed', error: 'The mail server could not be reached.' }), env);
    expect(failed.notes).toStrictEqual([{ tone: 'error', text: 'The mail server could not be reached.' }]);
    expect(failed.chips[0]?.tone).toBe('red');
    const sent = scheduledDetail(job({ status: 'sent', note: 'One recipient was refused.', copy: 'filed' }), env);
    expect(sent.notes).toStrictEqual([
      { tone: 'info', text: 'One recipient was refused.' },
      { tone: 'info', text: 'A copy is in Sent.' },
    ]);
    expect(sent.facts[1]?.label).toBe('Scheduled for');
    expect(sent.facts[1]?.hint).toBe('');
  });

  it('says what is wrong with a message that cannot be read, without recipients or a preview note', () => {
    const detail = scheduledDetail(job({ status: 'attention', summary: { to: [], subject: '' } }), env);
    expect(detail.title).toBe('Message that cannot be read');
    expect(detail.facts.some((fact) => fact.chips)).toBe(false);
    expect(detail.footnote).toBe('');
    expect(detail.facts.at(-1)?.text ?? '').toMatch(/cannot be read/);
    expect(detail.actions.map((action) => action.label)).toStrictEqual(['Remove']);
  });

  it('lists all forty recipients of a long list', () => {
    const to = Array.from({ length: 40 }, (_, index) => `person${index}@example.test`);
    const detail = scheduledDetail(job({ summary: { to, subject: 'Newsletter' } }), env);
    expect(detail.facts[0]?.label).toBe('To (40)');
    expect(detail.facts[0]?.chips?.length).toBe(40);
  });

  it('is free of dashes in every state', () => {
    for (const status of Object.keys(STATUS_LABELS)) {
      const detail = scheduledDetail(job({ status, error: status === 'failed' ? 'It failed.' : undefined }), env);
      const text = [
        detail.title,
        detail.footnote,
        ...detail.facts.map((fact) => `${fact.label}${fact.text ?? ''}${fact.hint ?? ''}`),
        ...detail.notes.map((note) => note.text),
        ...detail.actions.map((action) => action.label),
      ].join(' ');
      expect(text).not.toMatch(/[\u2014\u2013]/);
    }
  });
});
