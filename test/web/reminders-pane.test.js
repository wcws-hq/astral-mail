import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { makeFormatter } from '../../web/js/core/format.js';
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
} from '../../web/js/views/mail/reminders-model.js';

const ZONE = 'America/New_York';
const formatter = makeFormatter({ SOGoLanguage: 'English', SOGoTimeZone: ZONE });
const NOW = Date.UTC(2030, 0, 9, 15, 30);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (offset) => new Date(NOW + offset).toISOString();
const env = { now: NOW, formatter, timeZone: ZONE, background: { ready: false, reason: 'no_credential' } };

const snooze = (overrides = {}) => ({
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
const followUp = (overrides = {}) => ({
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
    assert.equal(reminderTone(snooze()), 'purple');
    assert.equal(reminderTone(snooze({ status: 'working' })), 'purple');
    assert.equal(reminderTone(followUp()), 'blue');
    assert.equal(reminderTone(followUp({ status: 'due' })), 'amber');
    assert.equal(reminderTone(followUp({ status: 'due', possibleReplyFrom: 'bob@example.test' })), 'amber');
    assert.equal(reminderTone(followUp({ status: 'attention' })), 'red');
    assert.equal(reminderTone(snooze({ status: 'attention' })), 'red');
  });
});

describe('a row', () => {
  it('shows the sender of a snoozed message, then the subject, a purple chip, the time and what is left', () => {
    const row = reminderRow(snooze(), env);
    assert.equal(row.sender, 'Dana Whitfield');
    assert.equal(row.subject, 'Quarterly numbers');
    assert.equal(row.label, 'Snoozed');
    assert.equal(row.tone, 'purple');
    assert.equal(row.time, '1:30 PM');
    assert.equal(row.hint, 'in 3 hours');
    assert.equal(row.urgent, false);
    assert.equal(row.key, 's1');
  });

  it('shows the recipients of a follow-up', () => {
    const row = reminderRow(followUp({ to: ['a@x.test', 'b@x.test', 'c@x.test'] }), env);
    assert.equal(row.sender, 'To: a@x.test, b@x.test and 1 other');
    assert.equal(row.label, 'Waiting for a reply');
    assert.equal(row.tone, 'blue');
    assert.equal(row.hint, 'in 2 days');
  });

  it('flags what needs action and says what a reminder past its time is waiting for', () => {
    assert.equal(reminderRow(followUp({ status: 'due', dueAt: iso(-HOUR) }), env).urgent, true);
    assert.equal(reminderRow(followUp({ status: 'due', dueAt: iso(-HOUR) }), env).label, 'No reply');
    assert.equal(reminderRow(followUp({ status: 'due', possibleReplyFrom: 'bob@example.test' }), env).label, 'Possible reply');
    assert.equal(reminderRow(snooze({ status: 'attention' }), env).urgent, true);
    assert.equal(reminderRow(snooze({ dueAt: iso(-HOUR) }), env).hint, 'any moment now');
    assert.equal(reminderRow(snooze({ dueAt: iso(-HOUR), origin: 'server' }), { ...env, background: { ready: true, reason: 'ready' } }).hint, 'being handled');
    assert.equal(reminderRow(followUp({ status: 'due' }), env).hint, '');
  });

  it('has a quick action that fits: unsnooze for a snoozed message, dismiss for the rest', () => {
    assert.deepEqual(reminderRow(snooze(), env).quick, { id: 'unsnooze', label: 'Unsnooze', icon: 'bell-off' });
    assert.deepEqual(reminderRow(followUp({ status: 'due' }), env).quick, { id: 'remove', label: 'Dismiss', icon: 'trash' });
    assert.deepEqual(reminderRow(followUp(), env).quick, { id: 'remove', label: 'Cancel reminder', icon: 'trash' });
    assert.deepEqual(reminderRow(snooze({ status: 'attention' }), env).quick, { id: 'remove', label: 'Remove', icon: 'trash' });
  });
});

describe('filters and order', () => {
  const all = [snooze({ id: 'later', dueAt: iso(9 * HOUR) }), followUp({ id: 'wait' }), followUp({ id: 'due', status: 'due', dueAt: iso(-HOUR) }), snooze({ id: 'soon' }), snooze({ id: 'bad', status: 'attention', dueAt: iso(HOUR) }), snooze({ id: 'back', status: 'returned' })];
  const ids = (filterId) => all.filter(REMINDER_FILTERS.find((filter) => filter.id === filterId).test).map((job) => job.id);

  it('has All, Needs attention, Snoozed and Waiting for a reply', () => {
    assert.deepEqual(REMINDER_FILTERS.map((filter) => filter.label), ['All', 'Needs attention', 'Snoozed', 'Waiting for a reply']);
    assert.deepEqual(ids('attention'), ['due', 'bad']);
    assert.deepEqual(ids('snoozed'), ['later', 'soon', 'back']);
    assert.deepEqual(ids('waiting'), ['wait']);
  });

  it('lists what needs action first, then snoozed messages, then follow-ups, each soonest first, and drops what came back', () => {
    assert.deepEqual(orderedJobs(all).map((job) => job.id), ['due', 'bad', 'soon', 'later', 'wait']);
  });

  it('puts the number that needs action in the title', () => {
    assert.equal(remindersTitle(all), 'Reminders (2)');
    assert.equal(remindersTitle([snooze()]), 'Reminders');
    assert.equal(remindersTitle([]), 'Reminders');
  });
});

describe('actions', () => {
  const ids = (job) => reminderActions(job).map((action) => action.id);
  const labels = (job) => reminderActions(job).map((action) => action.label);

  it('a snoozed message can be unsnoozed, moved to another time and opened', () => {
    assert.deepEqual(labels(snooze()), ['Unsnooze', 'Change time', 'Open message']);
    assert.deepEqual(ids(snooze({ snoozed: { path: 'Snoozed' } })), ['unsnooze', 'change-time']);
    assert.equal(reminderActions(snooze())[0]?.primary, true);
  });

  it('a snoozed message that could not come back can be tried again, found in its folder or removed', () => {
    assert.deepEqual(labels(snooze({ status: 'attention' })), ['Try again', 'Open Snoozed', 'Remove']);
  });

  it('a follow-up nobody answered can be nudged, set again, marked as replied or dismissed', () => {
    assert.deepEqual(labels(followUp({ status: 'due' })), ['Send a nudge', 'Remind me again', 'Mark as replied', 'Open sent message', 'Dismiss']);
    assert.deepEqual(ids(followUp({ status: 'due', sent: undefined })), ['nudge', 'snooze-again', 'replied', 'remove']);
  });

  it('a waiting follow-up can be opened or cancelled, and a failed one tried again', () => {
    assert.deepEqual(labels(followUp()), ['Open sent message', 'Cancel reminder']);
    assert.deepEqual(labels(followUp({ status: 'attention' })), ['Try again', 'Open sent message', 'Remove']);
  });

  it('tells the toolbar what it can do for a job', () => {
    assert.equal(canUnsnooze(snooze()), true);
    assert.equal(canUnsnooze(snooze({ status: 'attention' })), false);
    assert.equal(canUnsnooze(followUp()), false);
    assert.equal(canChangeTime(snooze()), true);
    assert.equal(canChangeTime(followUp({ status: 'due' })), true);
    assert.equal(canChangeTime(followUp()), false);
    assert.equal(canChangeTime(snooze({ status: 'attention' })), false);
    assert.equal(canDismiss(snooze()), false, 'unsnoozing is what ends a snooze');
    assert.equal(canDismiss(snooze({ status: 'attention' })), true);
    assert.equal(canDismiss(followUp()), true);
  });

  it('names the dismiss button for what is picked', () => {
    assert.equal(reminderRemoveLabel([followUp()]), 'Cancel reminder');
    assert.equal(reminderRemoveLabel([followUp({ status: 'due' }), followUp({ id: 'g', status: 'due' })]), 'Dismiss');
    assert.equal(reminderRemoveLabel([followUp(), followUp({ status: 'due' })]), 'Dismiss');
    assert.equal(reminderRemoveLabel([]), 'Dismiss');
  });
});

describe('the reading pane', () => {
  it('describes a snoozed message: where it came from, when and where it returns', () => {
    const detail = reminderDetail(snooze({ flag: true }), env);
    assert.equal(detail.eyebrow, 'Snoozed message');
    assert.equal(detail.title, 'Quarterly numbers');
    assert.deepEqual(detail.chips, [{ label: 'Snoozed', tone: 'purple' }]);
    const facts = Object.fromEntries(detail.facts.map((fact) => [fact.label, fact]));
    assert.equal(facts['From']?.text, 'Dana Whitfield');
    assert.equal(facts['Returns']?.text, 'Wednesday, January 9, 2030 at 1:30 PM EST (America/New_York)');
    assert.equal(facts['Returns']?.hint, 'in 3 hours');
    assert.equal(facts['Returns to']?.text, 'Inbox, starred');
    assert.match(facts['State']?.text ?? '', /Waiting in the Snoozed folder\. It returns to Inbox, starred, as unread/);
    assert.deepEqual(detail.actions.map((action) => action.id), ['unsnooze', 'change-time', 'open']);
  });

  it('describes a follow-up that nobody answered, and warns about a reply that only looks like one', () => {
    const due = reminderDetail(followUp({ status: 'due', dueAt: iso(-HOUR), possibleReplyFrom: 'bob@example.test' }), env);
    assert.equal(due.eyebrow, 'Follow-up');
    assert.deepEqual(due.chips, [{ label: 'Possible reply', tone: 'amber' }]);
    const facts = Object.fromEntries(due.facts.map((fact) => [fact.label, fact]));
    assert.deepEqual(facts['To']?.chips, ['bob@example.test']);
    assert.equal(facts['Wait']?.text, '3 days for a reply');
    assert.match(facts['State']?.text ?? '', /^A reply that looks like it came from bob@example\.test arrived/);
    assert.equal(due.notes.length, 1);
    assert.match(due.notes[0]?.text ?? '', /Mark it as replied/);
  });

  it('shows the error of a reminder that needs attention', () => {
    const detail = reminderDetail(snooze({ status: 'attention', error: 'The Snoozed folder no longer exists.' }), env);
    assert.deepEqual(detail.notes, [{ tone: 'error', text: 'The Snoozed folder no longer exists.' }]);
    assert.deepEqual(detail.chips, [{ label: 'Needs attention', tone: 'red' }]);
  });

  it('is free of dashes in every state', () => {
    const jobs = [snooze(), snooze({ status: 'attention', error: 'No folder.' }), followUp(), followUp({ status: 'due' }), followUp({ status: 'due', possibleReplyFrom: 'bob@example.test' }), followUp({ status: 'attention' })];
    for (const job of jobs) {
      const detail = reminderDetail(job, env);
      const row = reminderRow(job, env);
      const text = [row.sender, row.subject, row.label, row.hint, detail.title, ...detail.facts.map((fact) => `${fact.label}${fact.text ?? ''}${fact.hint ?? ''}`), ...detail.notes.map((note) => note.text), ...detail.actions.map((action) => action.label)].join(' ');
      assert.doesNotMatch(text, /[\u2014\u2013]/, `${job.kind} ${job.status}`);
    }
  });
});

describe('folderLabel', () => {
  it('names the inbox and the last part of any other folder', () => {
    assert.equal(folderLabel('INBOX'), 'Inbox');
    assert.equal(folderLabel('Projects/Astral'), 'Astral');
  });
});
