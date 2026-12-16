/**
 * "Create filter from this message": the pure part. A form of plain values is turned into one entry of
 * SOGoSieveFilters in exactly the shape the Settings filter editor writes (settings/model/filters.js:
 * {name, active: 1, match: 'all', rules: [{field, operator, value, custom_header?}], actions: [{method, argument?}]}).
 * SOGo's Sieve has no attachment test, so "has an attachment" is the usual header test: Content-Type contains
 * multipart/mixed.
 */
import { singleLine, validateFilter } from '../settings/model/filters.js';

const SUBJECT_PREFIX = /\s*(?:re|fwd?|aw|wg|tr|sv)\s*:\s*/iy;
const ATTACHMENT_RULE = { field: 'header', custom_header: 'Content-Type', operator: 'contains', value: 'multipart/mixed' };
const SEEN = 'seen';
const FLAGGED = 'flagged';

/** A value as it goes into a filter: on one line, without control characters, trimmed. What a message says is only ever data. */
const clean = (value) => singleLine(value).trim();

/** Subject without reply and forward prefixes ("Re: Fwd: Invoice" becomes "Invoice"), on one line. */
export function cleanSubject(subject) {
  const text = clean(subject);
  // Sticky: each test continues where the last prefix ended, so a long run of prefixes is read once.
  let start = 0;
  SUBJECT_PREFIX.lastIndex = 0;
  while (SUBJECT_PREFIX.test(text)) start = SUBJECT_PREFIX.lastIndex;
  return text.slice(start).trim();
}

/** An empty form. */
export function emptyForm() {
  return { name: '', from: '', to: '', subject: '', attachment: false, move: '', markRead: false, star: false, label: '', forward: '', discard: false, stop: false };
}

/**
 * Form prefilled from a message: the sender and the subject without its Re:/Fwd: prefixes. `only: 'from'` fills just the
 * sender (the "filter messages like this" shortcut) and `only: 'subject'` just the subject; `label` selects the label to add.
 * @param {{from?: string, subject?: string}} message
 * @param {{only?: 'from'|'subject', label?: string}} [options]
 */
export function seedForm(message, { only, label } = {}) {
  const form = { ...emptyForm(), from: only === 'subject' ? '' : clean(message.from) };
  if (only !== 'from') form.subject = cleanSubject(message.subject);
  if (label) form.label = label;
  return form;
}

/** Keeps the form consistent: discarding a message cannot also file, flag or forward it. */
export function settleForm(form) {
  if (!form.discard) return form;
  return { ...form, move: '', markRead: false, star: false, label: '', forward: '' };
}

/** The rules the form asks for, in the order From, To, Subject, attachment. */
export function buildRules(form) {
  const rules = [];
  for (const field of ['from', 'to', 'subject']) {
    if (clean(form[field]) !== '') rules.push({ field, operator: 'contains', value: clean(form[field]) });
  }
  if (form.attachment) rules.push({ ...ATTACHMENT_RULE });
  return rules;
}

/** The actions the form asks for: flags first, then file or forward, then discard or stop. */
export function buildActions(form) {
  const actions = [];
  if (form.markRead) actions.push({ method: 'addflag', argument: SEEN });
  if (form.star) actions.push({ method: 'addflag', argument: FLAGGED });
  if (clean(form.label) !== '') actions.push({ method: 'addflag', argument: clean(form.label) });
  if (clean(form.move) !== '') actions.push({ method: 'fileinto', argument: clean(form.move) });
  if (clean(form.forward) !== '') actions.push({ method: 'redirect', argument: clean(form.forward) });
  if (form.discard) actions.push({ method: 'discard' });
  if (form.stop) actions.push({ method: 'stop' });
  return actions;
}

/** Name used when the person leaves the name blank. */
export function defaultName(form) {
  const part = clean(form.from) !== '' ? `From ${clean(form.from)}` : clean(form.to) !== '' ? `To ${clean(form.to)}` : clean(form.subject) !== '' ? `Subject ${clean(form.subject)}` : 'New filter';
  return part.slice(0, 80);
}

/** The filter object to append to SOGoSieveFilters. */
export function buildFilter(form) {
  const name = clean(form.name) || defaultName(form);
  return { name, match: 'all', active: 1, rules: buildRules(form), actions: buildActions(form) };
}

function joinAnd(parts) {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/**
 * Plain-language description of what the filter will do, e.g.
 * 'When a message is from a@b.co and has a subject containing "Invoice", move it to Receipts.'
 * @param {{folderName?: string, labelName?: string}} names display names for the chosen folder and label
 */
export function summarize(form, { folderName = '', labelName = '' } = {}) {
  const when = [];
  if (clean(form.from) !== '') when.push(`is from ${clean(form.from)}`);
  if (clean(form.to) !== '') when.push(`is sent to ${clean(form.to)}`);
  if (clean(form.subject) !== '') when.push(`has a subject containing "${clean(form.subject)}"`);
  if (form.attachment) when.push('has an attachment');
  if (when.length === 0) return 'Add at least one condition to see what this filter will do.';
  const then = [];
  if (form.markRead) then.push('mark it as read');
  if (form.star) then.push('star it');
  if (clean(form.label) !== '') then.push(`label it ${labelName || clean(form.label)}`);
  if (clean(form.move) !== '') then.push(`move it to ${folderName || clean(form.move)}`);
  if (clean(form.forward) !== '') then.push(`forward it to ${clean(form.forward)}`);
  if (form.discard) then.push('delete it');
  if (form.stop) then.push('skip the filters after this one');
  if (then.length === 0) return `When a message ${joinAnd(when)}, choose what to do with it.`;
  return `When a message ${joinAnd(when)}, ${joinAnd(then)}.`;
}

/**
 * Problems to show before saving. Uses the Settings filter validation (forward address constraints and usable label keys included).
 * @returns {string} first problem, or '' when the filter is valid
 */
export function formProblem(form, constraints) {
  if (buildRules(form).length === 0) return 'Fill in at least one condition.';
  if (buildActions(form).length === 0) return 'Choose at least one action.';
  const errors = validateFilter(buildFilter(form), constraints);
  const action = Object.values(errors.actions)[0];
  return errors.general || action || '';
}
