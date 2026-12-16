import { must } from './test-support';
import { makeFormatter } from './format';
import {
  REMINDER_FILTERS,
  canChangeTime,
  canDismiss,
  canUnsnooze,
  folderLabel,
  orderedJobs,
  reminderActions,
  reminderDetail,
  reminderRemoveLabel,
  reminderRow,
  reminderTone,
  remindersTitle,
} from './reminders-model';
import type { ReminderJob } from './reminders-model';

const ZONE = 'America/New_York';
const formatter = makeFormatter({ SOGoLanguage: 'English', SOGoTimeZone: ZONE });
const NOW = Date.UTC(2030, 0, 9, 15, 30);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (offset: number) => new Date(NOW + offset).toISOString();
const env = { now: NOW, formatter, timeZone: ZONE, background: { ready: false, reason: 'no_credential' } };

const snooze = (overrides: Partial<ReminderJob> = {}): ReminderJob => ({
  id: 's1',
  origin: 'server',
  kind: 'snooze',
  status: 'waiting',
  dueAt: iso(3 * HOUR),
  createdAt: iso(-HOUR),
  subject: 'Quarterly numbers',
  from: 'Dana Whitfield',
  folder: 'INBOX',
  snoozed: { path: 'Snoozed', uid: 7 },
  flag: false,
  ...overrides,
});
const followUp = (overrides: Partial<ReminderJob> = {}): ReminderJob => ({
  id: 'f1',
  origin: 'server',
  kind: 'followup',
  status: 'waiting',
  dueAt: iso(2 * DAY),
  createdAt: iso(-DAY),
  subject: 'Contract draft',
  to: ['bob@example.test'],
  sentAt: iso(-DAY),
  days: 3,
  sent: { path: 'Sent', uid: 12 },
  ...overrides,
});

describe('chip colors', () => {
  it('snoozed purple, follow-up waiting blue, no reply amber, anything that failed red', () => {
    expect(reminderTone(snooze())).toBe('purple');
    expect(reminderTone(snooze({ status: 'working' }))).toBe('purple');
    expect(reminderTone(followUp())).toBe('blue');
    expect(reminderTone(followUp({ status: 'due' }))).toBe('amber');
    expect(reminderTone(followUp({ status: 'due', possibleReplyFrom: 'bob@example.test' }))).toBe('amber');
    expect(reminderTone(followUp({ status: 'attention' }))).toBe('red');
    expect(reminderTone(snooze({ status: 'attention' }))).toBe('red');
  });
});

describe('a row', () => {
  it('shows the sender of a snoozed message, then the subject, a purple chip, the time and what is left', () => {
    const row = reminderRow(snooze(), env);
    expect(row.sender).toBe('Dana Whitfield');
    expect(row.subject).toBe('Quarterly numbers');
    expect(row.label).toBe('Snoozed');
    expect(row.tone).toBe('purple');
    expect(row.time).toBe('1:30 PM');
    expect(row.hint).toBe('in 3 hours');
    expect(row.urgent).toBe(false);
    expect(row.key).toBe('s1');
  });

  it('shows the recipients of a follow-up', () => {
    const row = reminderRow(followUp({ to: ['a@x.test', 'b@x.test', 'c@x.test'] }), env);
    expect(row.sender).toBe('To: a@x.test, b@x.test and 1 other');
    expect(row.label).toBe('Waiting for a reply');
    expect(row.tone).toBe('blue');
    expect(row.hint).toBe('in 2 days');
  });

  it('flags what needs action and says what a reminder past its time is waiting for', () => {
    expect(reminderRow(followUp({ status: 'due', dueAt: iso(-HOUR) }), env).urgent).toBe(true);
    expect(reminderRow(followUp({ status: 'due', dueAt: iso(-HOUR) }), env).label).toBe('No reply');
    expect(reminderRow(followUp({ status: 'due', possibleReplyFrom: 'bob@example.test' }), env).label).toBe(
      'Possible reply',
    );
    expect(reminderRow(snooze({ status: 'attention' }), env).urgent).toBe(true);
    expect(reminderRow(snooze({ dueAt: iso(-HOUR) }), env).hint).toBe('any moment now');
    expect(
      reminderRow(snooze({ dueAt: iso(-HOUR), origin: 'server' }), {
        ...env,
        background: { ready: true, reason: 'ready' },
      }).hint,
    ).toBe('being handled');
    expect(reminderRow(followUp({ status: 'due' }), env).hint).toBe('');
  });

  it('has a quick action that fits: unsnooze for a snoozed message, dismiss for the rest', () => {
    expect(reminderRow(snooze(), env).quick).toStrictEqual({ id: 'unsnooze', label: 'Unsnooze', icon: 'bell-off' });
    expect(reminderRow(followUp({ status: 'due' }), env).quick).toStrictEqual({
      id: 'remove',
      label: 'Dismiss',
      icon: 'trash',
    });
    expect(reminderRow(followUp(), env).quick).toStrictEqual({ id: 'remove', label: 'Cancel reminder', icon: 'trash' });
    expect(reminderRow(snooze({ status: 'attention' }), env).quick).toStrictEqual({
      id: 'remove',
      label: 'Remove',
      icon: 'trash',
    });
  });
});

describe('filters and order', () => {
  const all = [
    snooze({ id: 'later', dueAt: iso(9 * HOUR) }),
    followUp({ id: 'wait' }),
    followUp({ id: 'due', status: 'due', dueAt: iso(-HOUR) }),
    snooze({ id: 'soon' }),
    snooze({ id: 'bad', status: 'attention', dueAt: iso(HOUR) }),
    snooze({ id: 'back', status: 'returned' }),
  ];
  const ids = (filterId: string) =>
    all.filter(must(REMINDER_FILTERS.find((filter) => filter.id === filterId)).test).map((job) => job.id);

  it('has All, Needs attention, Snoozed and Waiting for a reply', () => {
    expect(REMINDER_FILTERS.map((filter) => filter.label)).toStrictEqual([
      'All',
      'Needs attention',
      'Snoozed',
      'Waiting for a reply',
    ]);
    expect(ids('attention')).toStrictEqual(['due', 'bad']);
    expect(ids('snoozed')).toStrictEqual(['later', 'soon', 'back']);
    expect(ids('waiting')).toStrictEqual(['wait']);
  });

  it('lists what needs action first, then snoozed messages, then follow-ups, each soonest first, and drops what came back', () => {
    expect(orderedJobs(all).map((job) => job.id)).toStrictEqual(['due', 'bad', 'soon', 'later', 'wait']);
  });

  it('puts the number that needs action in the title', () => {
    expect(remindersTitle(all)).toBe('Reminders (2)');
    expect(remindersTitle([snooze()])).toBe('Reminders');
    expect(remindersTitle([])).toBe('Reminders');
  });
});

describe('actions', () => {
  const ids = (job: ReminderJob) => reminderActions(job).map((action) => action.id);
  const labels = (job: ReminderJob) => reminderActions(job).map((action) => action.label);

  it('a snoozed message can be unsnoozed, moved to another time and opened', () => {
    expect(labels(snooze())).toStrictEqual(['Unsnooze', 'Change time', 'Open message']);
    expect(ids(snooze({ snoozed: { path: 'Snoozed' } }))).toStrictEqual(['unsnooze', 'change-time']);
    expect(reminderActions(snooze())[0]?.primary).toBe(true);
  });

  it('a snoozed message that could not come back can be tried again, found in its folder or removed', () => {
    expect(labels(snooze({ status: 'attention' }))).toStrictEqual(['Try again', 'Open Snoozed', 'Remove']);
  });

  it('a follow-up nobody answered can be nudged, set again, marked as replied or dismissed', () => {
    expect(labels(followUp({ status: 'due' }))).toStrictEqual([
      'Send a nudge',
      'Remind me again',
      'Mark as replied',
      'Open sent message',
      'Dismiss',
    ]);
    expect(ids(followUp({ status: 'due', sent: undefined }))).toStrictEqual([
      'nudge',
      'snooze-again',
      'replied',
      'remove',
    ]);
  });

  it('a waiting follow-up can be opened or cancelled, and a failed one tried again', () => {
    expect(labels(followUp())).toStrictEqual(['Open sent message', 'Cancel reminder']);
    expect(labels(followUp({ status: 'attention' }))).toStrictEqual(['Try again', 'Open sent message', 'Remove']);
  });

  it('tells the toolbar what it can do for a job', () => {
    expect(canUnsnooze(snooze())).toBe(true);
    expect(canUnsnooze(snooze({ status: 'attention' }))).toBe(false);
    expect(canUnsnooze(followUp())).toBe(false);
    expect(canChangeTime(snooze())).toBe(true);
    expect(canChangeTime(followUp({ status: 'due' }))).toBe(true);
    expect(canChangeTime(followUp())).toBe(false);
    expect(canChangeTime(snooze({ status: 'attention' }))).toBe(false);
    expect(canDismiss(snooze())).toBe(false);
    expect(canDismiss(snooze({ status: 'attention' }))).toBe(true);
    expect(canDismiss(followUp())).toBe(true);
  });

  it('names the dismiss button for what is picked', () => {
    expect(reminderRemoveLabel([followUp()])).toBe('Cancel reminder');
    expect(reminderRemoveLabel([followUp({ status: 'due' }), followUp({ id: 'g', status: 'due' })])).toBe('Dismiss');
    expect(reminderRemoveLabel([followUp(), followUp({ status: 'due' })])).toBe('Dismiss');
    expect(reminderRemoveLabel([])).toBe('Dismiss');
  });
});

describe('the reading pane', () => {
  it('describes a snoozed message: where it came from, when and where it returns', () => {
    const detail = reminderDetail(snooze({ flag: true }), env);
    expect(detail.eyebrow).toBe('Snoozed message');
    expect(detail.title).toBe('Quarterly numbers');
    expect(detail.chips).toStrictEqual([{ label: 'Snoozed', tone: 'purple' }]);
    const facts = Object.fromEntries(detail.facts.map((fact) => [fact.label, fact]));
    expect(facts['From']?.text).toBe('Dana Whitfield');
    expect(facts['Returns']?.text).toBe('Wednesday, January 9, 2030 at 1:30 PM EST (America/New_York)');
    expect(facts['Returns']?.hint).toBe('in 3 hours');
    expect(facts['Returns to']?.text).toBe('Inbox, starred');
    expect(facts['State']?.text ?? '').toMatch(
      /Waiting in the Snoozed folder\. It returns to Inbox, starred, as unread/,
    );
    expect(detail.actions.map((action) => action.id)).toStrictEqual(['unsnooze', 'change-time', 'open']);
  });

  it('describes a follow-up that nobody answered, and warns about a reply that only looks like one', () => {
    const due = reminderDetail(
      followUp({ status: 'due', dueAt: iso(-HOUR), possibleReplyFrom: 'bob@example.test' }),
      env,
    );
    expect(due.eyebrow).toBe('Follow-up');
    expect(due.chips).toStrictEqual([{ label: 'Possible reply', tone: 'amber' }]);
    const facts = Object.fromEntries(due.facts.map((fact) => [fact.label, fact]));
    expect(facts['To']?.chips).toStrictEqual(['bob@example.test']);
    expect(facts['Wait']?.text).toBe('3 days for a reply');
    expect(facts['State']?.text ?? '').toMatch(/^A reply that looks like it came from bob@example\.test arrived/);
    expect(due.notes.length).toBe(1);
    expect(due.notes[0]?.text ?? '').toMatch(/Mark it as replied/);
  });

  it('shows the error of a reminder that needs attention', () => {
    const detail = reminderDetail(snooze({ status: 'attention', error: 'The Snoozed folder no longer exists.' }), env);
    expect(detail.notes).toStrictEqual([{ tone: 'error', text: 'The Snoozed folder no longer exists.' }]);
    expect(detail.chips).toStrictEqual([{ label: 'Needs attention', tone: 'red' }]);
  });

  it('is free of dashes in every state', () => {
    const jobs = [
      snooze(),
      snooze({ status: 'attention', error: 'No folder.' }),
      followUp(),
      followUp({ status: 'due' }),
      followUp({ status: 'due', possibleReplyFrom: 'bob@example.test' }),
      followUp({ status: 'attention' }),
    ];
    for (const job of jobs) {
      const detail = reminderDetail(job, env);
      const row = reminderRow(job, env);
      const text = [
        row.sender,
        row.subject,
        row.label,
        row.hint,
        detail.title,
        ...detail.facts.map((fact) => `${fact.label}${fact.text ?? ''}${fact.hint ?? ''}`),
        ...detail.notes.map((note) => note.text),
        ...detail.actions.map((action) => action.label),
      ].join(' ');
      expect(text).not.toMatch(/[\u2014\u2013]/);
    }
  });
});

describe('folderLabel', () => {
  it('names the inbox and the last part of any other folder', () => {
    expect(folderLabel('INBOX')).toBe('Inbox');
    expect(folderLabel('Projects/Astral')).toBe('Astral');
  });
});
