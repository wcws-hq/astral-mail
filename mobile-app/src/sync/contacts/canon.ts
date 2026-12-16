/**
 * The canonical contact: exactly the fields the SOGo address book and the phone's Contacts both represent. Both stores
 * are read into this shape and compared there, so everything here is normalised and idempotent: canonContact(x) equals
 * canonContact(canonContact(x)), which is what keeps the engine from seeing a change that nobody made.
 *
 * Not carried (and never lost): notes, categories, custom fields, photos, certificates, middle names, name prefixes and
 * suffixes, organisation units, relations, social profiles. Writes to either side change only the fields below and
 * leave everything else of the existing record alone.
 *
 * Labels use one closed vocabulary per kind of entry. Any label from either store is mapped into it (anything unknown
 * becomes 'other') and written back in the form that store uses.
 */
import { isValidDate } from '@/contacts/card-form';
import { mergeFields } from '../core/merge';
import type { MergeFn } from '../core/types';

export interface LabeledValue {
  label: string;
  value: string;
}

export interface CanonAddress {
  label: string;
  street: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
}

export interface CanonContact {
  givenName: string;
  familyName: string;
  nickname: string;
  company: string;
  jobTitle: string;
  emails: LabeledValue[];
  phones: LabeledValue[];
  urls: LabeledValue[];
  addresses: CanonAddress[];
  /** 'YYYY-MM-DD', or '' for none. A birthday without a year is not carried. */
  birthday: string;
}

export type EntryKind = 'email' | 'phone' | 'url' | 'address';

export const EMPTY_CONTACT: CanonContact = {
  givenName: '',
  familyName: '',
  nickname: '',
  company: '',
  jobTitle: '',
  emails: [],
  phones: [],
  urls: [],
  addresses: [],
  birthday: '',
};

/** The closed vocabularies. */
export const LABELS = {
  email: ['home', 'work', 'other'],
  phone: ['mobile', 'home', 'work', 'main', 'fax', 'pager', 'other'],
  url: ['home', 'work', 'other'],
  address: ['home', 'work', 'other'],
} as const satisfies Record<EntryKind, readonly string[]>;

/** The words each label is recognised by, strongest first. Compared against the lower case words of a label. */
const RECOGNISERS: Record<EntryKind, readonly (readonly [string, (word: string) => boolean])[]> = {
  phone: [
    ['fax', (word) => word.includes('fax')],
    ['pager', (word) => word.includes('pager')],
    ['mobile', (word) => word === 'cell' || word === 'mobile' || word === 'iphone' || word === 'workmobile'],
    ['work', (word) => word === 'work'],
    ['home', (word) => word === 'home'],
    ['main', (word) => word === 'main' || word === 'companymain' || word === 'pref'],
  ],
  email: [
    ['work', (word) => word === 'work'],
    ['home', (word) => word === 'home'],
  ],
  url: [
    ['work', (word) => word === 'work'],
    ['home', (word) => word === 'home' || word === 'homepage'],
  ],
  address: [
    ['work', (word) => word === 'work'],
    ['home', (word) => word === 'home'],
  ],
};

/**
 * Any label (a SOGo type such as 'cell,pref', a phone label such as 'faxWork' or 'iPhone', a custom one, or a label of
 * the vocabulary itself) as a member of the closed vocabulary of its kind.
 */
export function canonLabel(kind: EntryKind, raw: string): string {
  const words = raw
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  for (const [label, matches] of RECOGNISERS[kind]) {
    if (words.some(matches)) return label;
  }
  return 'other';
}

/** The SOGo type written for a label of the vocabulary. */
export function serverType(kind: EntryKind, label: string): string {
  if (kind === 'phone') {
    if (label === 'mobile') return 'cell';
    if (label === 'main') return 'pref';
  }
  return label;
}

/** The label written to the phone for a label of the vocabulary. */
export function nativeLabel(kind: EntryKind, label: string): string {
  if (kind === 'phone' && label === 'fax') return 'faxWork';
  if (kind === 'url' && label === 'home') return 'homepage';
  return label;
}

/** Text with one space between words, composed Unicode and no outer spaces. */
function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
}

/** Text of several lines, each one cleaned, empty lines dropped. */
export function cleanLines(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .split(/\r?\n/)
    .map(cleanText)
    .filter((line) => line !== '')
    .join('\n');
}

export function canonEntry(kind: Exclude<EntryKind, 'address'>, entry: LabeledValue): LabeledValue | null {
  const value = cleanText(entry.value);
  return value === '' ? null : { label: canonLabel(kind, entry.label), value };
}

export function canonAddress(entry: CanonAddress): CanonAddress | null {
  const address: CanonAddress = {
    label: canonLabel('address', entry.label),
    street: cleanLines(entry.street),
    city: cleanText(entry.city),
    region: cleanText(entry.region),
    postalCode: cleanText(entry.postalCode),
    country: cleanText(entry.country),
  };
  return address.street === '' &&
    address.city === '' &&
    address.region === '' &&
    address.postalCode === '' &&
    address.country === ''
    ? null
    : address;
}

/** What makes two entries the same entry when the sides are merged. */
export const emailKey = (entry: unknown): string => (entry as LabeledValue).value.toLowerCase();
export const urlKey = (entry: unknown): string => (entry as LabeledValue).value.toLowerCase();
export const phoneKey = (entry: unknown): string => {
  const { value } = entry as LabeledValue;
  const digits = value.replace(/\D/g, '');
  return digits === '' ? value.toLowerCase() : digits;
};
export const addressKey = (entry: unknown): string => {
  const address = entry as CanonAddress;
  return [address.street, address.city, address.region, address.postalCode, address.country].join('|').toLowerCase();
};

/** The entries in their order, each key once (the first one stays). */
function distinct<E>(entries: readonly E[], keyOf: (entry: unknown) => string): E[] {
  const seen = new Set<string>();
  const kept: E[] = [];
  for (const entry of entries) {
    const key = keyOf(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(entry);
  }
  return kept;
}

function labeled(
  kind: Exclude<EntryKind, 'address'>,
  entries: readonly LabeledValue[],
  keyOf: (entry: unknown) => string,
): LabeledValue[] {
  const clean: LabeledValue[] = [];
  for (const entry of entries) {
    const canon = canonEntry(kind, entry);
    if (canon) clean.push(canon);
  }
  return distinct(clean, keyOf);
}

/** The contact in its one normal form. Labels may be raw (any vocabulary) or canonical. */
export function canonContact(contact: CanonContact): CanonContact {
  const addresses: CanonAddress[] = [];
  for (const entry of contact.addresses) {
    const canon = canonAddress(entry);
    if (canon) addresses.push(canon);
  }
  const birthday = contact.birthday.trim();
  return {
    givenName: cleanText(contact.givenName),
    familyName: cleanText(contact.familyName),
    nickname: cleanText(contact.nickname),
    company: cleanText(contact.company),
    jobTitle: cleanText(contact.jobTitle),
    emails: labeled('email', contact.emails, emailKey),
    phones: labeled('phone', contact.phones, phoneKey),
    urls: labeled('url', contact.urls, urlKey),
    addresses: distinct(addresses, addressKey),
    birthday: isValidDate(birthday) ? birthday : '',
  };
}

/**
 * Three way merge of the contact. Lists merge as sets, so a number added on each side survives; for the other fields
 * the side that changed wins and the server wins when both did.
 */
export const mergeContacts: MergeFn<CanonContact> = (base, remote, native) => {
  const merged = mergeFields(base, remote, native, {
    sets: { emails: emailKey, phones: phoneKey, urls: urlKey, addresses: addressKey },
  });
  return { value: canonContact(merged.value), conflicts: merged.conflicts };
};
