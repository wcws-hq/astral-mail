import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildActions, buildFilter, buildRules, cleanSubject, defaultName, emptyForm, formProblem, seedForm, settleForm, summarize } from '../../web/js/views/mail/quick-filter.js';

const constraints = { defaultEmailAddresses: ['me@example.test'], forwardConstraints: 0, forwardConstraintsDomains: [] };

test('subjects lose reply and forward prefixes', () => {
  assert.equal(cleanSubject('Re: Fwd: RE: Invoice 42'), 'Invoice 42');
  assert.equal(cleanSubject('Regarding the report'), 'Regarding the report');
  assert.equal(cleanSubject(undefined), '');
});

test('seedForm prefills from the message, or only the sender', () => {
  const message = { from: 'shop@store.test', subject: 'Re: Your order' };
  assert.deepEqual({ ...seedForm(message), name: '' }, { ...emptyForm(), from: 'shop@store.test', subject: 'Your order' });
  assert.deepEqual(seedForm(message, { only: 'from' }), { ...emptyForm(), from: 'shop@store.test' });
});

test('the filter has the shape the Settings editor saves', () => {
  const form = { ...emptyForm(), from: 'shop@store.test', subject: 'order', attachment: true, move: 'INBOX/Orders', markRead: true, star: true, label: '$label1', forward: 'a@b.co', stop: true };
  assert.deepEqual(buildFilter(form), {
    name: 'From shop@store.test',
    match: 'all',
    active: 1,
    rules: [
      { field: 'from', operator: 'contains', value: 'shop@store.test' },
      { field: 'subject', operator: 'contains', value: 'order' },
      { field: 'header', custom_header: 'Content-Type', operator: 'contains', value: 'multipart/mixed' },
    ],
    actions: [
      { method: 'addflag', argument: 'seen' },
      { method: 'addflag', argument: 'flagged' },
      { method: 'addflag', argument: '$label1' },
      { method: 'fileinto', argument: 'INBOX/Orders' },
      { method: 'redirect', argument: 'a@b.co' },
      { method: 'stop' },
    ],
  });
  assert.equal(buildFilter({ ...form, name: ' Mine ' }).name, 'Mine');
});

test('blank fields make no rules and no actions', () => {
  assert.deepEqual(buildRules(emptyForm()), []);
  assert.deepEqual(buildActions(emptyForm()), []);
  assert.equal(defaultName(emptyForm()), 'New filter');
  assert.equal(defaultName({ ...emptyForm(), subject: 'Hi' }), 'Subject Hi');
});

test('discarding clears the actions that cannot go with it', () => {
  const settled = settleForm({ ...emptyForm(), from: 'a@b.co', move: 'X', markRead: true, discard: true });
  assert.equal(settled.move, '');
  assert.equal(settled.markRead, false);
  assert.deepEqual(buildActions(settled), [{ method: 'discard' }]);
  const open = { ...emptyForm(), move: 'X' };
  assert.equal(settleForm(open), open);
});

test('the summary reads as a sentence', () => {
  const form = { ...emptyForm(), from: 'a@b.co', subject: 'Invoice', move: 'INBOX/Receipts', markRead: true };
  assert.equal(summarize(form, { folderName: 'Receipts' }), 'When a message is from a@b.co and has a subject containing "Invoice", mark it as read and move it to Receipts.');
  assert.equal(summarize({ ...emptyForm(), to: 'me@x.co', attachment: true, discard: true }), 'When a message is sent to me@x.co and has an attachment, delete it.');
  assert.equal(summarize({ ...emptyForm(), from: 'a@b.co' }), 'When a message is from a@b.co, choose what to do with it.');
  assert.match(summarize(emptyForm()), /at least one condition/);
  assert.match(summarize({ ...emptyForm(), from: 'a@b.co', label: '$label2', star: true }, { labelName: 'Work' }), /star it and label it Work\.$/);
});

test('formProblem uses the Settings validation', () => {
  assert.equal(formProblem(emptyForm(), constraints), 'Fill in at least one condition.');
  assert.equal(formProblem({ ...emptyForm(), from: 'a@b.co' }, constraints), 'Choose at least one action.');
  assert.equal(formProblem({ ...emptyForm(), from: 'a@b.co', forward: 'not an address' }, constraints), 'Enter a valid email address.');
  assert.equal(formProblem({ ...emptyForm(), from: 'a@b.co', forward: 'x@other.test' }, { ...constraints, forwardConstraints: 1 }), 'You are not allowed to forward your messages to an external email address.');
  assert.equal(formProblem({ ...emptyForm(), from: 'a@b.co', markRead: true }, constraints), '');
});
