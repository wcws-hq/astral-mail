import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { makeFormatter } from '../../web/js/core/format.js';
import {
  PREVIEW_NOTE,
  SCHEDULED_FILTERS,
  isDoneQuietly,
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
} from '../../web/js/views/mail/scheduled-model.js';

const ZONE = 'Europe/Paris';
const formatter = makeFormatter({ SOGoLanguage: 'English', SOGoTimeZone: ZONE });
const NOW = Date.UTC(2030, 0, 9, 9, 0);
const env = { now: NOW, formatter, timeZone: ZONE };
const HOUR = 3_600_000;

const job = (overrides = {}) => ({
  id: 'j1',
  sendAt: new Date(NOW + 2 * HOUR).toISOString(),
  status: 'pending',
  summary: { to: ['Dana Whitfield <dana@example.test>', 'bob@example.test'], subject: 'Quarterly numbers' },
  draft: { accountId: '0', folder: 'Drafts', uid: 4 },
  ...overrides,
});

describe('recipients', () => {
  it('uses the name when there is one and the address otherwise', () => {
    assert.deepEqual(recipientLabels(['Dana Whitfield <dana@example.test>', 'bob@example.test', '']), ['Dana Whitfield', 'bob@example.test']);
  });

  it('lists the first three and counts the rest', () => {
    assert.equal(recipientsText(['a@x.test']), 'To: a@x.test');
    assert.equal(recipientsText(['a@x.test', 'b@x.test', 'c@x.test']), 'To: a@x.test, b@x.test, c@x.test');
    assert.equal(recipientsText(Array.from({ length: 40 }, (_, index) => `p${index}@x.test`)), 'To: p0@x.test, p1@x.test, p2@x.test and 37 more');
    assert.equal(recipientsText([]), '');
  });
});

describe('a row', () => {
  it('reads like a message row: recipients first, then the subject, a chip, the time and the countdown', () => {
    const row = scheduledRow(job(), env);
    assert.equal(row.key, 'j1');
    assert.equal(row.sender, 'To: Dana Whitfield, bob@example.test');
    assert.equal(row.subject, 'Quarterly numbers');
    assert.equal(row.label, 'Scheduled');
    assert.equal(row.tone, 'blue');
    assert.equal(row.time, '12:00 PM');
    assert.equal(row.hint, 'in 2 hours');
    assert.equal(row.urgent, false);
    assert.equal(row.seed, 'Dana Whitfield');
    assert.match(row.aria, /Quarterly numbers\. Scheduled, in 2 hours/);
  });

  it('colors each state: scheduled blue, sending amber, sent green, failed red', () => {
    const tones = Object.fromEntries(['pending', 'sending', 'sent', 'failed', 'attention'].map((status) => [status, scheduledRow(job({ status }), env).tone]));
    assert.deepEqual(tones, { pending: 'blue', sending: 'amber', sent: 'green', failed: 'red', attention: 'red' });
    assert.deepEqual(Object.keys(STATUS_TONES).sort(), Object.keys(STATUS_LABELS).sort());
  });

  it('flags only what was not sent as needing a look, and counts down only while it is waiting', () => {
    for (const [status, urgent, hint] of [['pending', false, true], ['sending', false, false], ['sent', false, false], ['failed', true, false], ['attention', true, false]]) {
      const row = scheduledRow(job({ status }), env);
      assert.equal(row.urgent, urgent, status);
      assert.equal(row.hint !== '', hint, status);
    }
  });

  it('says so for a message without subject or recipients, and for one that cannot be read', () => {
    const plain = scheduledRow(job({ summary: { to: [], subject: '' } }), env);
    assert.equal(plain.sender, 'No recipients');
    assert.equal(plain.subject, '(no subject)');
    const sealed = scheduledRow(job({ status: 'attention', summary: { to: [], subject: '' } }), env);
    assert.equal(sealed.sender, 'Message that cannot be read');
    assert.equal(sealed.subject, 'The stored message cannot be read');
  });

  it('offers one quick action, except for a message being sent right now', () => {
    assert.deepEqual(scheduledRow(job(), env).quick, { id: 'remove', label: 'Cancel scheduled send', icon: 'ban' });
    assert.deepEqual(scheduledRow(job({ status: 'sent' }), env).quick, { id: 'remove', label: 'Dismiss', icon: 'check' });
    assert.equal(scheduledRow(job({ status: 'sending' }), env).quick, null);
  });

  it('keeps every word of the row free of dashes', () => {
    for (const status of Object.keys(STATUS_LABELS)) {
      const row = scheduledRow(job({ status }), env);
      assert.doesNotMatch(`${row.sender}${row.subject}${row.label}${row.hint}`, /[\u2014\u2013]/);
    }
  });
});

describe('filters and order', () => {
  const all = [job({ id: 'p' }), job({ id: 's', status: 'sent' }), job({ id: 'f', status: 'failed' }), job({ id: 'a', status: 'attention' }), job({ id: 'g', status: 'sending' })];
  const ids = (id) => all.filter(SCHEDULED_FILTERS.find((filter) => filter.id === id).test).map((entry) => entry.id);

  it('has All, Waiting to be sent, Sent and Not sent', () => {
    assert.deepEqual(SCHEDULED_FILTERS.map((filter) => filter.label), ['All', 'Waiting to be sent', 'Sent', 'Not sent']);
    assert.deepEqual(ids('all'), ['p', 's', 'f', 'a', 'g']);
    assert.deepEqual(ids('waiting'), ['p', 'g']);
    assert.deepEqual(ids('sent'), ['s']);
    assert.deepEqual(ids('problem'), ['f', 'a']);
  });

  it('leaves a message that went out and was filed in Sent with nothing to report out of the list, and keeps the rest', () => {
    assert.equal(isDoneQuietly(job({ status: 'sent', copy: 'filed' })), true);
    assert.equal(isDoneQuietly(job({ status: 'sent', copy: 'filed', note: 'The server refused one recipient: a@example.test.' })), false);
    for (const copy of ['not_filed', 'skipped']) assert.equal(isDoneQuietly(job({ status: 'sent', copy })), false, copy);
    for (const status of ['pending', 'sending', 'failed', 'attention']) assert.equal(isDoneQuietly(job({ status, copy: 'filed' })), false, status);
  });

  it('lists what was not sent first, then what is waiting soonest first, then what was sent latest first', () => {
    const at = (hours) => new Date(NOW + hours * HOUR).toISOString();
    const list = [
      job({ id: 'late', sendAt: at(9) }),
      job({ id: 'old-sent', status: 'sent', sendAt: at(-9) }),
      job({ id: 'soon', sendAt: at(1) }),
      job({ id: 'new-sent', status: 'sent', sendAt: at(-1) }),
      job({ id: 'failed', status: 'failed', sendAt: at(-3) }),
    ];
    assert.deepEqual(orderedScheduled(list).map((entry) => entry.id), ['failed', 'soon', 'late', 'new-sent', 'old-sent']);
    assert.equal(list[0].id, 'late', 'the store list is not reordered');
  });

  it('counts what is waiting for the title', () => {
    assert.equal(waitingCount(all), 2);
    assert.equal(scheduledTitle(all), 'Scheduled (2)');
    assert.equal(scheduledTitle([job({ status: 'sent' })]), 'Scheduled');
    assert.equal(scheduledTitle([]), 'Scheduled');
  });
});

describe('actions', () => {
  const labels = (status, extra) => scheduledActions(job({ status, ...extra })).map((action) => `${action.id}:${action.label}`);

  it('opens the draft, cancels or dismisses, depending on the state', () => {
    assert.deepEqual(labels('pending'), ['open-draft:Open draft', 'remove:Cancel scheduled send']);
    assert.deepEqual(labels('failed'), ['open-draft:Open draft', 'remove:Dismiss']);
    assert.deepEqual(labels('sent'), ['remove:Dismiss']);
    assert.deepEqual(labels('attention'), ['remove:Remove']);
    assert.deepEqual(labels('sending'), []);
  });

  it('does not offer the draft when it is not known', () => {
    assert.deepEqual(labels('pending', { draft: undefined }), ['remove:Cancel scheduled send']);
  });

  it('lets the server take everything except a message being sent', () => {
    assert.equal(canRemove(job({ status: 'sending' })), false);
    for (const status of ['pending', 'sent', 'failed', 'attention']) assert.equal(canRemove(job({ status })), true, status);
  });

  it('names the toolbar button for what is picked', () => {
    assert.deepEqual(removeAction([job(), job({ id: 'b' })]), { label: 'Cancel scheduled send', icon: 'ban' });
    assert.deepEqual(removeAction([job({ status: 'sent' }), job({ status: 'failed' })]), { label: 'Dismiss', icon: 'check' });
    assert.deepEqual(removeAction([job(), job({ status: 'sent' })]), { label: 'Cancel or dismiss', icon: 'trash' });
    assert.deepEqual(removeAction([]), { label: 'Cancel or dismiss', icon: 'trash' });
    assert.deepEqual(removeAction([job({ status: 'sending' })]), { label: 'Cancel or dismiss', icon: 'trash' });
  });
});

describe('the reading pane', () => {
  it('shows who it goes to, the send time with its zone and the time left, and the state', () => {
    const detail = scheduledDetail(job(), env);
    assert.equal(detail.title, 'Quarterly numbers');
    assert.deepEqual(detail.chips, [{ label: 'Scheduled', tone: 'blue' }]);
    assert.deepEqual(detail.facts[0], { label: 'To (2)', chips: ['Dana Whitfield', 'bob@example.test'] });
    assert.equal(detail.facts[1]?.label, 'Send time');
    assert.match(detail.facts[1]?.text ?? '', /Wednesday, January 9, 2030 at 12:00 PM (GMT\+1|CET)/);
    assert.match(detail.facts[1]?.text ?? '', /Europe\/Paris/);
    assert.equal(detail.facts[1]?.hint, 'in 2 hours');
    assert.match(detail.facts[2]?.text ?? '', /^Waiting for its time/);
    assert.deepEqual(detail.actions.map((action) => action.id), ['open-draft', 'remove']);
  });

  it('never claims to show the text of the message', () => {
    const detail = scheduledDetail(job(), env);
    assert.equal(detail.footnote, PREVIEW_NOTE);
    assert.match(detail.footnote, /cannot be shown here/);
    assert.deepEqual(Object.keys(detail).sort(), ['actions', 'chips', 'eyebrow', 'facts', 'footnote', 'notes', 'title']);
  });

  it('puts the error of a message that was not sent and a note about a sent one in the pane, with the copy in Sent', () => {
    const failed = scheduledDetail(job({ status: 'failed', error: 'The mail server could not be reached.' }), env);
    assert.deepEqual(failed.notes, [{ tone: 'error', text: 'The mail server could not be reached.' }]);
    assert.equal(failed.chips[0]?.tone, 'red');
    const sent = scheduledDetail(job({ status: 'sent', note: 'One recipient was refused.', copy: 'filed' }), env);
    assert.deepEqual(sent.notes, [{ tone: 'info', text: 'One recipient was refused.' }, { tone: 'info', text: 'A copy is in Sent.' }]);
    assert.equal(sent.facts[1]?.label, 'Scheduled for');
    assert.equal(sent.facts[1]?.hint, '');
  });

  it('says what is wrong with a message that cannot be read, without recipients or a preview note', () => {
    const detail = scheduledDetail(job({ status: 'attention', summary: { to: [], subject: '' } }), env);
    assert.equal(detail.title, 'Message that cannot be read');
    assert.equal(detail.facts.some((fact) => fact.chips), false);
    assert.equal(detail.footnote, '');
    assert.match(detail.facts.at(-1)?.text ?? '', /cannot be read/);
    assert.deepEqual(detail.actions.map((action) => action.label), ['Remove']);
  });

  it('lists all forty recipients of a long list', () => {
    const to = Array.from({ length: 40 }, (_, index) => `person${index}@example.test`);
    const detail = scheduledDetail(job({ summary: { to, subject: 'Newsletter' } }), env);
    assert.equal(detail.facts[0]?.label, 'To (40)');
    assert.equal(detail.facts[0]?.chips?.length, 40);
  });

  it('is free of dashes in every state', () => {
    for (const status of Object.keys(STATUS_LABELS)) {
      const detail = scheduledDetail(job({ status, error: status === 'failed' ? 'It failed.' : undefined }), env);
      const text = [detail.title, detail.footnote, ...detail.facts.map((fact) => `${fact.label}${fact.text ?? ''}${fact.hint ?? ''}`), ...detail.notes.map((note) => note.text), ...detail.actions.map((action) => action.label)].join(' ');
      assert.doesNotMatch(text, /[\u2014\u2013]/, status);
    }
  });
});
