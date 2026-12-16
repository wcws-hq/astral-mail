/**
 * Pure rules for mail labels in the message list, the message view and the label menu: which labels a message has,
 * the state of a label across a selection (all, some or none), filtering and ordering the menu, the chips of a row with
 * their "+N" overflow, and which filters apply a label. A label is {id, name, color}; its id is the IMAP keyword SOGo
 * stores it under ("$label1", "work"), which is also what a filter's "flag the message with" action carries. IMAP keywords
 * are not case sensitive, so every comparison here ignores case. DOM-free and unit tested.
 */
import { truthy } from '../settings/model/util.js';
import { cleanSubject } from './quick-filter.js';

/** Where the Modern layout stacks a row's chips under its subject, and where it still has room for two chips beside it (widths of the list, in px). */
const STACKED_BELOW = 620;
const TWO_CHIPS_FROM = 780;
const MAX_TEXT = 28;

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/** The labels a message has, in the order the labels are defined. Flags that are not labels (and labels since deleted) are left out. */
export function messageLabels(flags, labels) {
  return labels.filter((label) => hasLabel(flags, label.id));
}

/** Whether a message with these flags has the label. */
export const hasLabel = (flags, labelId) => flags.some((flag) => same(flag, labelId));

/** The flags of a message after adding or removing a label. */
export function withLabel(flags, labelId, add) {
  const rest = flags.filter((flag) => !same(flag, labelId));
  return add ? [...rest, labelId] : rest;
}

/**
 * How much of a selection has each label.
 * @param {{id: string}[]} labels
 * @param {string[][]} perMessage the flags of each selected message
 * @returns {Map<string, 'all'|'some'|'none'>}
 */
export function labelStates(labels, perMessage) {
  const states = new Map();
  for (const label of labels) {
    const have = perMessage.filter((flags) => hasLabel(flags, label.id)).length;
    states.set(label.id, perMessage.length > 0 && have === perMessage.length ? 'all' : have > 0 ? 'some' : 'none');
  }
  return states;
}

/** What choosing a label does: take it off only when every message has it, otherwise put it on all of them (as Gmail does). */
export const nextOperation = (state) => (state === 'all' ? 'remove' : 'add');

/** Labels whose name contains `query`, names that start with it first; the order of the labels is kept otherwise. */
export function filterLabels(labels, query) {
  const text = String(query).trim().toLowerCase();
  if (text === '') return labels;
  const starts = [];
  const contains = [];
  for (const label of labels) {
    const name = label.name.toLowerCase();
    if (name.startsWith(text)) starts.push(label);
    else if (name.includes(text)) contains.push(label);
  }
  return [...starts, ...contains];
}

/** True when a label with this name (any case) exists. */
export const hasLabelNamed = (labels, name) => labels.some((label) => same(label.name.trim(), name.trim()));

/**
 * How many label chips a list row draws before "+N". The classic layout wraps them under the subject (three). The Modern
 * layout does the same in a narrow list and otherwise keeps one line per message: two chips beside the subject when the
 * list is wide, one when it is not, so the subject keeps its room.
 * @param {{modern: boolean, width: number}} list `width` is the width of the list in px
 */
export function rowChipLimit({ modern, width }) {
  if (!modern || width < STACKED_BELOW) return 3;
  return width < TWO_CHIPS_FROM ? 1 : 2;
}

/**
 * The chips of a row: the first `max` labels and the rest for the "+N" chip.
 * @template T
 * @param {T[]} list
 * @returns {{shown: T[], hidden: T[]}}
 */
export function splitChips(list, max) {
  return { shown: list.slice(0, max), hidden: list.slice(max) };
}

/**
 * Which filters (SOGoSieveFilters) put each label on mail.
 * @returns {Map<string, {index: number, name: string, active: boolean}[]>} label id to its filters, in filter order
 */
export function labelRules(filters, labels) {
  const rules = new Map(labels.map((label) => [label.id, []]));
  filters.forEach((filter, index) => {
    for (const action of Array.isArray(filter.actions) ? filter.actions : []) {
      if (action.method !== 'addflag') continue;
      const label = labels.find((candidate) => same(candidate.id, action.argument ?? ''));
      const list = label ? rules.get(label.id) : undefined;
      if (list && !list.some((entry) => entry.index === index)) list.push({ index, name: String(filter.name ?? ''), active: truthy(filter.active) });
    }
  });
  return rules;
}

const shorten = (text) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1).trimEnd()}\u2026` : text);

/**
 * The two "always label" entries for one message: by sender and by subject. With a label chosen they read as the rule
 * they create ("Always label mail from sam@x.com as Work"); without one they end in "as..." because the dialog asks for it.
 * @param {{sender?: string, subject?: string, labelName?: string}} source
 * @returns {{kind: 'from'|'subject', text: string}[]}
 */
export function ruleEntries({ sender = '', subject = '', labelName = '' }) {
  const entries = [];
  const tail = labelName === '' ? ' as...' : ` as ${labelName}`;
  const from = sender.trim();
  if (from !== '') entries.push({ kind: 'from', text: `Always label mail from ${shorten(from)}${tail}` });
  const words = cleanSubject(subject);
  if (words !== '') entries.push({ kind: 'subject', text: `Always label mail with subject containing "${shorten(words)}"${tail}` });
  return entries;
}

/** "Labeled 3 messages" or "Removed the label from 3 messages", for the undo toast. */
export function appliedText(count, add) {
  const noun = count === 1 ? 'message' : 'messages';
  return add ? `Labeled ${count} ${noun}` : `Removed the label from ${count} ${noun}`;
}

/** What is wrong with a label name typed in the menu, or ''. */
export function newLabelProblem(name, labels, maxLength) {
  const text = name.trim();
  if (text === '') return 'Enter a label name.';
  if (text.length > maxLength) return `Use ${maxLength} characters or fewer.`;
  if (hasLabelNamed(labels, text)) return 'A label with this name exists.';
  return '';
}
