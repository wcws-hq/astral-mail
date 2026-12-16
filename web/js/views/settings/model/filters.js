/**
 * Sieve filters (SOGoSieveFilters). Derived from FiltersDialogController.js, UIxFilterEditor.wox and
 * SoObjects/SOGo/SOGoSieveManager.m (_extractRuleField, _extractRuleOperator, _extractSieveAction).
 * A filter is {name, active: 0|1, match: 'all'|'any'|'allmessages', rules: [{field, operator, value, custom_header?}],
 * actions: [{method, argument?}]}.
 */
import { clone, flag, isEmail, truthy } from './util.js';
import { validateForwardAddress } from './forward.js';

export const MATCH_MODES = [
  { value: 'all', label: 'match all of the following rules' },
  { value: 'any', label: 'match any of the following rules' },
  { value: 'allmessages', label: 'match all messages' },
];
const BASE_FIELDS = [
  { value: 'subject', label: 'Subject' },
  { value: 'from', label: 'From' },
  { value: 'to', label: 'To' },
  { value: 'cc', label: 'Cc' },
  { value: 'to_or_cc', label: 'To or Cc' },
  { value: 'size', label: 'Size (Kb)' },
  { value: 'header', label: 'Header' },
];
const NUMBER_OPERATORS = [
  { value: 'under', label: 'is under' },
  { value: 'over', label: 'is over' },
];
const TEXT_OPERATORS = [
  { value: 'is', label: 'is' },
  { value: 'is_not', label: 'is not' },
  { value: 'contains', label: 'contains' },
  { value: 'contains_not', label: 'does not contain' },
  { value: 'matches', label: 'matches' },
  { value: 'matches_not', label: 'does not match' },
];
const REGEX_OPERATORS = [
  { value: 'regex', label: 'matches regex' },
  { value: 'regex_not', label: 'does not match regex' },
];
export const FLAG_CHOICES = [
  { value: 'seen', label: 'Seen' },
  { value: 'deleted', label: 'Deleted' },
  { value: 'answered', label: 'Answered' },
  { value: 'flagged', label: 'Flagged' },
  { value: 'junk', label: 'Junk' },
  { value: 'not_junk', label: 'Not junk' },
];
const METHOD_ORDER = ['fileinto', 'addflag', 'stop', 'keep', 'discard', 'redirect', 'notify', 'reject'];
const METHOD_LABELS = {
  fileinto: 'File the message in',
  addflag: 'Flag the message with',
  stop: 'Stop processing filter rules',
  keep: 'Keep the message',
  discard: 'Discard the message',
  redirect: 'Forward the message to',
  notify: 'Notify the message to',
  reject: 'Send a reject message',
};
export const ARGUMENT_FREE_METHODS = new Set(['stop', 'keep', 'discard']);
/** Control characters (line breaks, NUL and the rest) and the Unicode line separators: none belongs in a filter's name, values or arguments. */
const CONTROL_RUN = /[\p{Cc}\u2028\u2029]+/gu;
/** The same, except the tab and the line breaks a reject message may have. */
const CONTROL_IN_LINES = /(?![\t\n\r])[\p{Cc}\u2028\u2029]/gu;
/** What an IMAP keyword cannot hold. A flag action naming one of these would set several flags, or one of the server's own, instead of a label. */
const NOT_KEYWORD = /[\s(){%*"\\\]\p{Cc}]/u;

/** `text` on one line: every run of control characters and line separators becomes one space. */
export const singleLine = (text) => String(text ?? '').replace(CONTROL_RUN, ' ');

/** A copy of a rule, an action or a filter with its string fields named in `keys` put through `tidy`. Anything that is not such a record is left as it is. */
function tidied(record, keys, tidy = singleLine) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return record;
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, keys.includes(key) && typeof value === 'string' ? tidy(value) : value]));
}

/**
 * A filter as it is saved. SOGo writes the name, the values and the arguments into the Sieve script as quoted strings and
 * escapes only quotes and backslashes, so none of them keeps a control character or a line break here (a reject message keeps
 * its lines).
 */
function savedFilter(filter) {
  const saved = { ...tidied(filter, ['name']), active: flag(truthy(filter.active)) };
  if (Array.isArray(filter.rules)) saved.rules = filter.rules.map((rule) => tidied(rule, ['value', 'custom_header']));
  if (Array.isArray(filter.actions)) saved.actions = filter.actions.map((action) => tidied(action, ['argument'], action?.method === 'reject' ? (text) => text.replace(CONTROL_IN_LINES, '') : singleLine));
  return saved;
}

/** Fields offered for the Sieve server's capabilities ("body" needs the body extension). */
export function fieldChoices(capabilities) {
  return capabilities.includes('body') ? [...BASE_FIELDS, { value: 'body', label: 'Body' }] : BASE_FIELDS;
}

export function operatorChoices(field, capabilities) {
  if (field === 'size') return NUMBER_OPERATORS;
  return capabilities.includes('regex') ? [...TEXT_OPERATORS, ...REGEX_OPERATORS] : TEXT_OPERATORS;
}

/** Actions the server supports: forward and notify only when enabled, others by Sieve capability. */
export function methodChoices(capabilities, features) {
  const allowed = new Set(['discard', 'keep', 'stop']);
  if (features.forward) allowed.add('redirect');
  if (features.notification) allowed.add('notify');
  if (capabilities.includes('reject')) allowed.add('reject');
  if (capabilities.includes('fileinto')) allowed.add('fileinto');
  if (capabilities.includes('imapflags') || capabilities.includes('imap4flags')) allowed.add('addflag');
  return METHOD_ORDER.filter((method) => allowed.has(method)).map((value) => ({ value, label: METHOD_LABELS[value] }));
}

function methodLabel(method) {
  return METHOD_LABELS[method] ?? method;
}

/** A new filter as PreferencesController.addMailFilter creates it. */
export function newFilter() {
  return { name: '', match: 'all', active: 1, rules: [{ field: 'subject', operator: 'contains', value: '' }], actions: [{ method: 'fileinto', argument: '' }] };
}

export function buildFiltersModel(defaults) {
  return { filters: clone(Array.isArray(defaults.SOGoSieveFilters) ? defaults.SOGoSieveFilters : []) };
}

export function applyFilters(defaults, model) {
  defaults.SOGoSieveFilters = model.filters.map(savedFilter);
}

/** Rule keeps a valid operator when its field changes between text and size. */
export function coerceRule(rule, capabilities) {
  const operators = operatorChoices(rule.field, capabilities);
  if (!operators.some((operator) => operator.value === rule.operator)) rule.operator = operators[0]?.value ?? 'contains';
  if (rule.field !== 'header') delete rule.custom_header;
}

/** Changing an action's method resets its argument unless the new method takes one of the same kind. */
export function coerceAction(action) {
  if (ARGUMENT_FREE_METHODS.has(action.method)) delete action.argument;
  else if (action.argument === undefined) action.argument = '';
}

/** One line describing what a filter does, for the list. */
export function describeFilter(filter, capabilities, features) {
  const methods = methodChoices(capabilities, features);
  const labelFor = (method) => methods.find((item) => item.value === method)?.label ?? methodLabel(method);
  const actions = (filter.actions ?? []).map((action) => (action.argument ? `${labelFor(action.method)} ${action.argument}` : labelFor(action.method)));
  const when = filter.match === 'allmessages' ? 'All messages' : `${(filter.rules ?? []).length} ${(filter.rules ?? []).length === 1 ? 'rule' : 'rules'}`;
  return actions.length > 0 ? `${when}: ${actions.join(', ')}` : when;
}

/**
 * Rules of FiltersDialogController (rules and actions required, every field filled in, forward and notify
 * addresses must satisfy the server's forward constraints).
 * @returns {{filter: string[], rules: Record<number,Record<string,string>>, actions: Record<number,string>}}
 */
export function validateFilter(filter, context) {
  const errors = { name: '', rules: {}, actions: {}, general: '' };
  if ((filter.name ?? '').trim() === '') errors.name = 'Enter a name for the filter.';
  if (filter.match !== 'allmessages') {
    if (!filter.rules || filter.rules.length === 0) errors.general = 'Add at least one condition.';
    (filter.rules ?? []).forEach((rule, index) => {
      const problems = {};
      if (String(rule.value ?? '').trim() === '') problems.value = 'Enter a value.';
      else if (rule.field === 'size' && !/^\d+$/.test(String(rule.value).trim())) problems.value = 'Enter a whole number of kilobytes.';
      if (rule.field === 'header' && String(rule.custom_header ?? '').trim() === '') problems.custom_header = 'Enter a header name.';
      if (Object.keys(problems).length > 0) errors.rules[index] = problems;
    });
  }
  if (!filter.actions || filter.actions.length === 0) errors.general = errors.general || 'Add at least one action.';
  (filter.actions ?? []).forEach((action, index) => {
    if (ARGUMENT_FREE_METHODS.has(action.method)) return;
    const argument = String(action.argument ?? '').trim();
    if (argument === '') {
      errors.actions[index] = 'Fill in this action.';
    } else if (action.method === 'redirect' || action.method === 'notify') {
      errors.actions[index] = !isEmail(argument) ? 'Enter a valid email address.' : (validateForwardAddress(argument, context) ?? '');
      if (errors.actions[index] === '') delete errors.actions[index];
    } else if (action.method === 'addflag' && NOT_KEYWORD.test(argument)) {
      errors.actions[index] = 'This flag or label has a key that cannot be used in a filter.';
    }
  });
  return errors;
}

export function filterHasErrors(errors) {
  return errors.name !== '' || errors.general !== '' || Object.keys(errors.rules).length > 0 || Object.keys(errors.actions).length > 0;
}

/** Moves an item inside an array (drag and drop, up and down buttons). */
export function moveItem(list, from, to) {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item);
  return list;
}

/**
 * Flat, indented list of mailboxes for the "File the message in" action. SOGo's viewAll response is a tree
 * {path, name, sievePath, children: [...]}; the Sieve script uses sievePath (Account.$flattenMailboxes({all: true})).
 * @returns {{value: string, label: string}[]}
 */
export function flattenMailboxes(tree, level = 0) {
  const out = [];
  for (const mailbox of tree ?? []) {
    const value = mailbox.sievePath ?? mailbox.path;
    if (typeof value === 'string' && value !== '') out.push({ value, label: `${'\u00a0\u00a0\u00a0'.repeat(level)}${mailbox.name ?? value}` });
    out.push(...flattenMailboxes(mailbox.children, level + 1));
  }
  return out;
}
