/**
 * Model of a contact card: parsing the card view response, the editor form, validation and the save payload.
 * Derived from SOGo 5.12.13 UI/Contacts/UIxContactView.m (dataAction), UIxContactEditor.m (setAttributes, saveAction)
 * and js/Contacts/Card.service.js (init, $omit, type lists). A port of web/js/views/contacts/card-form.js.
 */
import { displayName, normalizeTyped, parseCategories, preferredEmail, type Typed } from './cards';
import { asRecord, str, type Raw } from './raw';

/** Card.$EMAIL_TYPES, $TEL_TYPES, $URL_TYPES and $ADDRESS_TYPES. */
export const EMAIL_TYPES = ['work', 'home', 'pref'];
export const PHONE_TYPES = ['work', 'home', 'cell', 'fax', 'pager'];
export const URL_TYPES = ['work', 'home', 'pref'];
export const ADDRESS_TYPES = ['work', 'home'];

/** The editor offers custom fields 1 to 4 (UIxContactEditor.m customFields, CardController.addCustomField). */
export const CUSTOM_FIELD_KEYS = ['1', '2', '3', '4'];

const TYPE_LABELS: Record<string, string> = {
  work: 'Work',
  home: 'Home',
  pref: 'Preferred',
  cell: 'Mobile',
  fax: 'Fax',
  pager: 'Pager',
};

const ADDRESS_FIELDS = ['postoffice', 'street2', 'street', 'locality', 'region', 'postalcode', 'country'] as const;
const MAX_NAME_LENGTH = 255;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const SAFE_URL_SCHEMES = new Set(['http:', 'https:', 'ftp:']);

export type AddressField = (typeof ADDRESS_FIELDS)[number];
export type Address = Record<AddressField, string> & { type: string };

export interface CardForm {
  id: string;
  pid: string;
  component: 'vcard';
  fullName: string;
  givenName: string;
  surname: string;
  nickname: string;
  org: string;
  orgUnits: string[];
  title: string;
  role: string;
  screenName: string;
  /** YYYY-MM-DD or ''. */
  birthday: string;
  emails: Typed[];
  phones: Typed[];
  urls: Typed[];
  addresses: Address[];
  notes: string[];
  categories: string[];
  allCategories: string[];
  customFields: Record<string, string>;
  hasCertificate: boolean;
  hasPhoto: boolean;
}

/** A parsed card: the form plus the display name and the address to show. */
export interface ParsedCard extends CardForm {
  name: string;
  email: string;
}

/** Label for a vCard type such as "cell". Unknown types are shown capitalised. */
export function typeLabel(type: string): string {
  if (!type) return '';
  return TYPE_LABELS[type] ?? `${type.slice(0, 1).toUpperCase()}${type.slice(1)}`;
}

function normalizeAddress(entry: Raw): Address {
  const address = { type: str(entry['type']).toLowerCase() } as Address;
  for (const field of ADDRESS_FIELDS) address[field] = str(entry[field]).trim();
  return address;
}

function hasAddressContent(address: Address): boolean {
  return ADDRESS_FIELDS.some((field) => address[field] !== '');
}

function normalizeNotes(notes: unknown): string[] {
  const list = Array.isArray(notes)
    ? (notes as unknown[]).map((note) => (typeof note === 'string' ? note : str(asRecord(note)['value'])))
    : [];
  return list.length > 0 ? list : [''];
}

function normalizeCustomFields(fields: unknown): Record<string, string> {
  const source = asRecord(fields);
  return Object.fromEntries(CUSTOM_FIELD_KEYS.map((key) => [key, str(source[key])]));
}

/**
 * Parses the response of GET Contacts/<book>/<card>/view for a vcard into the structure used by both the detail view
 * and the editor. Missing values become empty strings or arrays so nothing shows as "undefined".
 */
export function parseCard(payloadInput: unknown): ParsedCard {
  const payload = asRecord(payloadInput);
  const emails = normalizeTyped(payload['emails']);
  const orgs = payload['orgs'];
  const addresses = payload['addresses'];
  const birthday = str(payload['birthday']);
  const form: CardForm = {
    id: str(payload['id']),
    pid: str(payload['pid']),
    component: 'vcard',
    fullName: str(payload['c_cn']).trim(),
    givenName: str(payload['c_givenname']).trim(),
    surname: str(payload['c_sn']).trim(),
    nickname: str(payload['nickname']).trim(),
    org: str(payload['org']).trim(),
    orgUnits: Array.isArray(orgs)
      ? (orgs as unknown[]).filter((unit): unit is string => typeof unit === 'string' && unit.trim() !== '')
      : [],
    title: str(payload['title']).trim(),
    role: str(payload['role']).trim(),
    screenName: str(payload['c_screenname']).trim(),
    birthday: DATE_PATTERN.test(birthday) ? birthday : '',
    emails,
    phones: normalizeTyped(payload['phones']),
    urls: normalizeTyped(payload['urls']),
    addresses: (Array.isArray(addresses) ? (addresses as unknown[]) : [])
      .map((entry) => normalizeAddress(asRecord(entry)))
      .filter(hasAddressContent),
    notes: normalizeNotes(payload['notes']),
    categories: parseCategories(payload['categories']),
    allCategories: parseCategories(payload['allCategories']),
    customFields: normalizeCustomFields(payload['customFields']),
    hasCertificate: Boolean(payload['hasCertificate']),
    hasPhoto: Boolean(payload['photoURL']),
  };
  return { ...form, name: displayName(form) || 'Unnamed contact', email: preferredEmail(emails) };
}

/** A blank form for a new card. */
export function emptyCard(bookId: string): CardForm {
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
export function emptyAddress(): Address {
  const address = { type: ADDRESS_TYPES[0] ?? 'work' } as Address;
  for (const field of ADDRESS_FIELDS) address[field] = '';
  return address;
}

/** Postal address lines for display: street lines, then "postal code city", region, country. */
export function addressLines(address: Partial<Address>): string[] {
  const cityLine = [address.postalcode, address.locality].filter(Boolean).join(' ');
  return [address.postoffice, address.street, address.street2, cityLine, address.region, address.country].filter(
    (line): line is string => Boolean(line),
  );
}

/** True when the value looks like an address (one @, no spaces, a dot in the domain). */
export function isValidEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim());
}

/** True for a calendar date written as YYYY-MM-DD. */
export function isValidDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * Link target for a card URL. Like SOGo's view, a value without a scheme gets "http://". Anything that is not http,
 * https or ftp (for example javascript:) gives '' so it is shown as text without a link.
 */
export function safeHref(value: string): string {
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
 * Checks a card form. errors maps a field name ("emails.0", "birthday", "fullName") to a message. SOGo only checks the
 * email pattern and a 255 character limit on the names; a card with nothing identifying at all is also rejected here
 * because it could not be found or shown afterwards.
 */
export function validateCard(form: CardForm): { valid: boolean; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  for (const field of ['fullName', 'givenName', 'surname'] as const) {
    if (form[field].length > MAX_NAME_LENGTH) errors[field] = `Use at most ${MAX_NAME_LENGTH} characters.`;
  }
  form.emails.forEach((entry, index) => {
    if (entry.value.trim() !== '' && !isValidEmail(entry.value))
      errors[`emails.${index}`] = 'Enter a valid email address.';
  });
  if (form.birthday !== '' && !isValidDate(form.birthday)) errors['birthday'] = 'Enter a valid date.';
  const identifying = [
    form.fullName,
    form.givenName,
    form.surname,
    form.nickname,
    form.org,
    ...form.emails.map((entry) => entry.value),
  ];
  if (Object.keys(errors).length === 0 && identifying.every((value) => value.trim() === '')) {
    errors['fullName'] = 'Add a name, an organization or an email address.';
  }
  return { valid: Object.keys(errors).length === 0, errors };
}

function cleanTyped(list: Typed[]): Typed[] {
  return list.map((entry) => ({ type: entry.type, value: entry.value.trim() })).filter((entry) => entry.value !== '');
}

export interface CardPayload {
  pid: string;
  id: string;
  c_component: 'vcard';
  c_cn: string;
  c_givenname: string;
  c_sn: string;
  nickname: string;
  org: string;
  orgs: string[];
  title: string;
  role: string;
  c_screenname: string;
  birthday: string;
  emails: Typed[];
  phones: Typed[];
  urls: Typed[];
  addresses: Address[];
  notes: string[];
  categories: { value: string }[];
  customFields: Record<string, string>;
  hasCertificate: number;
  ignoreDuplicate?: number;
}

/**
 * Body for POST Contacts/<book>/<card or _new_>/saveAsContact. Lists the attributes UIxContactEditor.m setAttributes
 * reads. Cleared optional values are sent as empty strings, because the server leaves an attribute untouched when the
 * key is missing (screen name and custom fields), and blank rows are dropped.
 */
export function buildCardPayload(form: CardForm, options: { ignoreDuplicate?: boolean } = {}): CardPayload {
  const payload: CardPayload = {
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
    addresses: form.addresses.map((entry) => normalizeAddress({ ...entry })).filter(hasAddressContent),
    notes: form.notes.map((note) => note.trim()).filter(Boolean),
    categories: form.categories.map((value) => ({ value })),
    customFields: Object.fromEntries(CUSTOM_FIELD_KEYS.map((key) => [key, form.customFields[key]?.trim() ?? ''])),
    hasCertificate: form.hasCertificate ? 1 : 0,
  };
  if (options.ignoreDuplicate) payload.ignoreDuplicate = 1;
  return payload;
}

/** Adds a category to the form's list unless it is blank or already there (case-insensitive). */
export function addCategory(categories: string[], name: string): string[] {
  const clean = name.trim();
  if (clean === '' || categories.some((entry) => entry.toLowerCase() === clean.toLowerCase())) return categories;
  return [...categories, clean];
}

/**
 * Category names to offer in the editor: the ones the user defined in preferences plus any the card or the server
 * lists, without duplicates, in a stable order.
 */
export function categoryChoices(
  preferenceCategories: string[],
  card: { allCategories: string[]; categories: string[] },
): string[] {
  return parseCategories([...preferenceCategories, ...card.allCategories, ...card.categories]);
}

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Sets a value inside a form by a dotted path such as "emails.0.value" or "customFields.2". Paths come from the
 * editor's own fields; segments that could reach an object's prototype are refused anyway.
 */
export function setFieldValue(form: CardForm, path: string, value: string): void {
  const segments = path.split('.');
  if (segments.some((segment) => FORBIDDEN_PATH_SEGMENTS.has(segment))) return;
  let target: unknown = form;
  for (const segment of segments.slice(0, -1)) {
    target = target !== null && typeof target === 'object' ? (target as Raw)[segment] : undefined;
  }
  const last = segments.at(-1);
  if (target !== null && typeof target === 'object' && last !== undefined && Object.hasOwn(target, last)) {
    (target as Raw)[last] = value;
  }
}
