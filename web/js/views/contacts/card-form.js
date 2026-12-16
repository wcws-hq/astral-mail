/**
 * DOM-free model of a contact card: parsing the card view response, the editor form, validation and the
 * save payload. Derived from SOGo 5.12.13 UI/Contacts/UIxContactView.m (dataAction), UIxContactEditor.m
 * (setAttributes, saveAction) and js/Contacts/Card.service.js (init, $omit, type lists).
 */
import { displayName, normalizeTyped, parseCategories, preferredEmail } from './cards.js';

/** Card.$EMAIL_TYPES, $TEL_TYPES, $URL_TYPES and $ADDRESS_TYPES. */
export const EMAIL_TYPES = ['work', 'home', 'pref'];
export const PHONE_TYPES = ['work', 'home', 'cell', 'fax', 'pager'];
export const URL_TYPES = ['work', 'home', 'pref'];
export const ADDRESS_TYPES = ['work', 'home'];

/** The editor offers custom fields 1 to 4 (UIxContactEditor.m customFields, CardController.addCustomField). */
export const CUSTOM_FIELD_KEYS = ['1', '2', '3', '4'];

const TYPE_LABELS = { work: 'Work', home: 'Home', pref: 'Preferred', cell: 'Mobile', fax: 'Fax', pager: 'Pager' };

const ADDRESS_FIELDS = ['postoffice', 'street2', 'street', 'locality', 'region', 'postalcode', 'country'];
const MAX_NAME_LENGTH = 255;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const SAFE_URL_SCHEMES = new Set(['http:', 'https:', 'ftp:']);

/** Label for a vCard type such as "cell". Unknown types are shown capitalised. */
export function typeLabel(type) {
  if (!type) return '';
  return TYPE_LABELS[type] ?? `${type[0].toUpperCase()}${type.slice(1)}`;
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

function normalizeAddress(entry) {
  const address = { type: str(entry.type).toLowerCase() };
  for (const field of ADDRESS_FIELDS) address[field] = str(entry[field]).trim();
  return address;
}

function hasAddressContent(address) {
  return ADDRESS_FIELDS.some((field) => address[field] !== '');
}

function normalizeNotes(notes) {
  const list = Array.isArray(notes) ? notes.map((note) => (typeof note === 'string' ? note : str(note?.value))) : [];
  return list.length > 0 ? list : [''];
}

function normalizeCustomFields(fields) {
  const result = {};
  for (const key of CUSTOM_FIELD_KEYS) result[key] = str(fields?.[key]);
  return result;
}

/**
 * Parses the response of GET Contacts/<book>/<card>/view for a vcard into the structure used by both the detail view
 * and the editor. Missing values become empty strings or arrays so nothing shows as "undefined".
 * @param {object} payload
 */
export function parseCard(payload) {
  const emails = normalizeTyped(payload.emails);
  const card = {
    id: str(payload.id),
    pid: str(payload.pid),
    component: 'vcard',
    fullName: str(payload.c_cn).trim(),
    givenName: str(payload.c_givenname).trim(),
    surname: str(payload.c_sn).trim(),
    nickname: str(payload.nickname).trim(),
    org: str(payload.org).trim(),
    orgUnits: Array.isArray(payload.orgs) ? payload.orgs.filter((unit) => typeof unit === 'string' && unit.trim() !== '') : [],
    title: str(payload.title).trim(),
    role: str(payload.role).trim(),
    screenName: str(payload.c_screenname).trim(),
    birthday: DATE_PATTERN.test(str(payload.birthday)) ? str(payload.birthday) : '',
    emails,
    phones: normalizeTyped(payload.phones),
    urls: normalizeTyped(payload.urls),
    addresses: (Array.isArray(payload.addresses) ? payload.addresses : []).map(normalizeAddress).filter(hasAddressContent),
    notes: normalizeNotes(payload.notes),
    categories: parseCategories(payload.categories),
    allCategories: parseCategories(payload.allCategories),
    customFields: normalizeCustomFields(payload.customFields),
    hasCertificate: Boolean(payload.hasCertificate),
    hasPhoto: Boolean(payload.photoURL),
  };
  card.name = displayName(card) || 'Unnamed contact';
  card.email = preferredEmail(emails);
  return card;
}

/**
 * A blank form for a new card.
 * @param {string} bookId
 */
export function emptyCard(bookId) {
  return {
    id: '',
    pid: bookId,
    component: 'vcard',
    fullName: '',
    givenName: '',
    surname: '',
    nickname: '',
    org: '',
    orgUnits: [],
    title: '',
    role: '',
    screenName: '',
    birthday: '',
    emails: [],
    phones: [],
    urls: [],
    addresses: [],
    notes: [''],
    categories: [],
    allCategories: [],
    customFields: normalizeCustomFields({}),
    hasCertificate: false,
    hasPhoto: false,
  };
}

/** An empty address with the first type. */
export function emptyAddress() {
  const address = { type: ADDRESS_TYPES[0] };
  for (const field of ADDRESS_FIELDS) address[field] = '';
  return address;
}

/** Postal address lines for display: street lines, then "postal code city", region, country. */
export function addressLines(address) {
  const cityLine = [address.postalcode, address.locality].filter(Boolean).join(' ');
  return [address.postoffice, address.street, address.street2, cityLine, address.region, address.country].filter(Boolean);
}

/** True when the value looks like an address (one @, no spaces, a dot in the domain). */
export function isValidEmail(value) {
  return EMAIL_PATTERN.test(value.trim());
}

/** True for a calendar date written as YYYY-MM-DD. */
export function isValidDate(value) {
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * Link target for a card URL. Like SOGo's view, a value without a scheme gets "http://". Anything that is not
 * http, https or ftp (for example javascript:) gives '' so it is shown as text without a link.
 */
export function safeHref(value) {
  const clean = value.trim();
  if (clean === '') return '';
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(clean) ? clean : `http://${clean}`;
  try {
    const url = new URL(candidate);
    return SAFE_URL_SCHEMES.has(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

/**
 * Checks a card form. Returns {valid, errors}; errors maps a field name ("emails.0", "birthday", "fullName") to a message.
 * SOGo only checks the email pattern and a 255 character limit on the names; a card with nothing identifying at all is
 * also rejected here because it could not be found or shown afterwards.
 * @param {ReturnType<typeof emptyCard>} form
 */
export function validateCard(form) {
  const errors = {};
  for (const field of ['fullName', 'givenName', 'surname']) {
    if (form[field].length > MAX_NAME_LENGTH) errors[field] = `Use at most ${MAX_NAME_LENGTH} characters.`;
  }
  form.emails.forEach((entry, index) => {
    if (entry.value.trim() !== '' && !isValidEmail(entry.value)) errors[`emails.${index}`] = 'Enter a valid email address.';
  });
  if (form.birthday !== '' && !isValidDate(form.birthday)) errors.birthday = 'Enter a valid date.';
  const identifying = [form.fullName, form.givenName, form.surname, form.nickname, form.org, ...form.emails.map((entry) => entry.value)];
  if (Object.keys(errors).length === 0 && identifying.every((value) => value.trim() === '')) {
    errors.fullName = 'Add a name, an organization or an email address.';
  }
  return { valid: Object.keys(errors).length === 0, errors };
}

function cleanTyped(list) {
  return list.map((entry) => ({ type: entry.type, value: entry.value.trim() })).filter((entry) => entry.value !== '');
}

/**
 * Body for POST Contacts/<book>/<card or _new_>/saveAsContact. Lists the attributes UIxContactEditor.m setAttributes
 * reads. Cleared optional values are sent as empty strings, because the server leaves an attribute untouched when
 * the key is missing (screen name and custom fields), and blank rows are dropped.
 * @param {ReturnType<typeof emptyCard>} form
 * @param {{ignoreDuplicate?: boolean}} [options]
 */
export function buildCardPayload(form, options = {}) {
  const payload = {
    pid: form.pid,
    id: form.id,
    c_component: 'vcard',
    c_cn: form.fullName.trim(),
    c_givenname: form.givenName.trim(),
    c_sn: form.surname.trim(),
    nickname: form.nickname.trim(),
    org: form.org.trim(),
    orgs: form.orgUnits.map((unit) => unit.trim()).filter(Boolean),
    title: form.title.trim(),
    role: form.role.trim(),
    c_screenname: form.screenName.trim(),
    birthday: form.birthday,
    emails: cleanTyped(form.emails),
    phones: cleanTyped(form.phones),
    urls: cleanTyped(form.urls),
    addresses: form.addresses.map(normalizeAddress).filter(hasAddressContent),
    notes: form.notes.map((note) => note.trim()).filter(Boolean),
    categories: form.categories.map((value) => ({ value })),
    customFields: Object.fromEntries(CUSTOM_FIELD_KEYS.map((key) => [key, form.customFields[key]?.trim() ?? ''])),
    hasCertificate: form.hasCertificate ? 1 : 0,
  };
  if (options.ignoreDuplicate) payload.ignoreDuplicate = 1;
  return payload;
}

/** Adds a category to the form's list unless it is blank or already there (case-insensitive). */
export function addCategory(categories, name) {
  const clean = name.trim();
  if (clean === '' || categories.some((entry) => entry.toLowerCase() === clean.toLowerCase())) return categories;
  return [...categories, clean];
}

/**
 * Category names to offer in the editor: the ones the user defined in preferences plus any the card or the server
 * lists, without duplicates, in a stable order.
 */
export function categoryChoices(preferenceCategories, card) {
  return parseCategories([...preferenceCategories, ...card.allCategories, ...card.categories]);
}

/** Rows of the S/MIME certificate description (UIxContactActions.m certificateAction: subject and issuer are [label, value] pairs). */
export function certificateRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => Array.isArray(row) && row.length >= 2)
    .map(([label, value]) => ({ label: str(label), value: str(value) }));
}

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Sets a value inside a form by a dotted path such as "emails.0.value" or "customFields.2". Paths come from the
 * editor's own markup; segments that could reach an object's prototype are refused anyway.
 * @param {object} form
 * @param {string} path
 * @param {string} value
 */
export function setFieldValue(form, path, value) {
  const segments = path.split('.');
  if (segments.some((segment) => FORBIDDEN_PATH_SEGMENTS.has(segment))) return;
  let target = form;
  for (const segment of segments.slice(0, -1)) {
    target = target?.[segment];
  }
  const last = segments.at(-1);
  if (target && typeof target === 'object' && last !== undefined && Object.hasOwn(target, last)) target[last] = value;
}
