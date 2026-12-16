/**
 * Mail labels (UIxPreferences.wox mailerPreferences.html, Labels tab). SOGo keeps them in the user defaults as
 * SOGoMailLabelsColors, an object {key: [name, color]}. The key is the IMAP keyword set on a message, so the labels show
 * up in every other mail app too. The Settings labels page, the label menu of the mail list and the "Create new label"
 * form all build their change with this model and save it through buildSavePayload (model/save.js), so a label change
 * never touches anything else in the preferences.
 */
import { LABEL_PALETTE, nextPaletteColor } from '../../../core/label-colors.js';
import { encodeImapName, is7bitSafe } from './imap-utf7.js';

const DEFAULT_LABEL_COLOR = LABEL_PALETTE[0]?.hex ?? '#7d8794';
export const MAX_LABEL_NAME = 60;
const MAX_KEY_LENGTH = 40;
/** A key cut to whole words keeps at least this much, otherwise it is cut in the middle of a word. */
const MIN_WORDS_LENGTH = 12;
/**
 * From PreferencesController.js: keys may not start with "_$" or contain ( ) { } space % * " \. The key is an IMAP keyword, which
 * cannot hold a "]" or a control character either.
 */
const LABEL_KEY_PATTERN = /^(?!_\$)[^(){} %*"\\\]\p{Cc}]+$/u;
/** Keywords a mail server uses for its own flags; a label with one of these keys would change the message itself. */
const RESERVED_KEYS = new Set(['seen', 'answered', 'flagged', 'deleted', 'draft', 'recent', 'junk', 'nonjunk', 'notjunk', 'not_junk', 'forwarded', 'mdnsent']);

/** Whether a normalized key is one of the server's flag names, with or without the "$" some of them are written with. */
const isServerFlag = (key) => RESERVED_KEYS.has(key.replace(/^\$/, ''));

/** Label keys: lowercase and, if not 7-bit, IMAP encoded, exactly as the server stores them. */
export function normalizeLabelKey(key) {
  const text = key.trim();
  return (is7bitSafe(text) ? text : encodeImapName(text)).toLowerCase();
}

/**
 * A key for a new label named `name`: its letters and digits in lowercase (accents dropped), unique among `taken`.
 * A long name is cut at a word. A name with no Latin letters gets "label", "label2" and so on. The key has no underscore, which SOGo's request
 * decoding (fromCSSIdentifier) would treat as an escape.
 * @param {string} name
 * @param {Iterable<string>} taken keys in use
 */
export function labelKeyFor(name, taken) {
  const used = new Set([...taken].map((key) => normalizeLabelKey(key)));
  const full = String(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const cut = full.slice(0, MAX_KEY_LENGTH);
  const wholeWords = full.length > MAX_KEY_LENGTH && full[MAX_KEY_LENGTH] !== '-' ? cut.slice(0, Math.max(0, cut.lastIndexOf('-'))) : cut;
  const slug = (wholeWords.length >= MIN_WORDS_LENGTH ? wholeWords : cut).replace(/-+$/, '');
  const base = slug === '' ? 'label' : RESERVED_KEYS.has(slug) ? `${slug}-label` : slug;
  if (!used.has(base)) return base;
  let index = 2;
  while (used.has(`${base}${index}`)) index += 1;
  return `${base}${index}`;
}

/** @returns the editable labels model: {labels: [{key, name, color}]} in the order SOGo stores them */
export function buildLabelsModel(defaults) {
  return {
    labels: Object.entries(defaults.SOGoMailLabelsColors ?? {}).map(([key, value]) => ({
      key,
      name: Array.isArray(value) ? String(value[0] ?? '') : '',
      color: Array.isArray(value) && typeof value[1] === 'string' ? value[1] : DEFAULT_LABEL_COLOR,
    })),
  };
}

/** Writes the labels model into a copy of the defaults. */
export function applyLabels(defaults, model) {
  defaults.SOGoMailLabelsColors = Object.fromEntries(model.labels.map((label) => [normalizeLabelKey(label.key), [label.name.trim(), label.color]]));
}

/** A new label for the model: a key made from the name and the next unused palette color (or `color`). */
export function newLabel(model, name, color) {
  return { key: labelKeyFor(name, model.labels.map((label) => label.key)), name: name.trim(), color: color ?? nextPaletteColor(model.labels.map((label) => label.color)) };
}

/**
 * Adds a label to a copy of the defaults (the edit callback of buildSavePayload) and returns it as {key, name, color}.
 * Nothing but SOGoMailLabelsColors changes.
 */
export function addLabelTo(defaults, { name, color }) {
  const model = buildLabelsModel(defaults);
  const created = newLabel(model, name, color);
  model.labels.push(created);
  applyLabels(defaults, model);
  return created;
}

/**
 * @param {{labels: {key: string, name: string}[]}} model
 * @param {Iterable<string>} [stored] the keys the server has now: one of them is not refused for being a server flag name,
 *   so labels made elsewhere can still be saved; a new or changed key is
 * @returns {Record<string,string>} path to message
 */
export function validateLabels(model, stored = []) {
  const errors = {};
  const kept = new Set([...stored].map((key) => normalizeLabelKey(key)));
  const keys = new Set();
  const names = new Set();
  model.labels.forEach((label, index) => {
    const key = label.key.trim();
    const normalized = normalizeLabelKey(key);
    const name = label.name.trim();
    if (name === '') errors[`labels.${index}.name`] = 'Enter a label name.';
    else if (name.length > MAX_LABEL_NAME) errors[`labels.${index}.name`] = `Use ${MAX_LABEL_NAME} characters or fewer.`;
    else if (names.has(name.toLowerCase())) errors[`labels.${index}.name`] = 'Another label has this name.';
    names.add(name.toLowerCase());
    if (key === '' || !LABEL_KEY_PATTERN.test(key)) errors[`labels.${index}.key`] = 'Invalid label key.';
    else if (keys.has(normalized)) errors[`labels.${index}.key`] = 'Duplicate label key.';
    else if (isServerFlag(normalized) && !kept.has(normalized)) errors[`labels.${index}.key`] = 'This key is one of the mail server\'s own flags. Use another one.';
    keys.add(normalized);
  });
  return errors;
}
