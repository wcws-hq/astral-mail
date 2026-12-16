/** State changes of the contact editor as pure functions over the form, so the screen only wires fields to them. */
import {
  ADDRESS_TYPES,
  EMAIL_TYPES,
  PHONE_TYPES,
  URL_TYPES,
  buildCardPayload,
  emptyAddress,
  emptyCard,
  isValidDate,
  setFieldValue,
  validateCard,
  type Address,
  type AddressField,
  type CardForm,
} from '../card-form';
import type { Typed } from '../cards';

export type TypedKind = 'phones' | 'emails' | 'urls';

/** The types each kind of row offers, in the order SOGo lists them. */
export const TYPE_CHOICES: Record<TypedKind | 'addresses', string[]> = {
  phones: PHONE_TYPES,
  emails: EMAIL_TYPES,
  urls: URL_TYPES,
  addresses: ADDRESS_TYPES,
};

/** The type of the first row of each kind: a phone is most often a mobile, mail and sites are most often private. */
const FIRST_TYPE: Record<TypedKind, string> = { phones: 'cell', emails: 'home', urls: 'home' };

/** An independent copy, so a change never reaches the form the screen started from. */
export function cloneForm(form: CardForm): CardForm {
  return {
    ...form,
    orgUnits: [...form.orgUnits],
    emails: form.emails.map((entry) => ({ ...entry })),
    phones: form.phones.map((entry) => ({ ...entry })),
    urls: form.urls.map((entry) => ({ ...entry })),
    addresses: form.addresses.map((entry) => ({ ...entry })),
    notes: [...form.notes],
    categories: [...form.categories],
    allCategories: [...form.allCategories],
    customFields: { ...form.customFields },
  };
}

/** The name a card is filed under when nobody typed a display name: first and last name, else the organisation. */
function derivedName(form: CardForm): string {
  const names = [form.givenName.trim(), form.surname.trim()].filter(Boolean).join(' ');
  return names || form.org.trim();
}

/**
 * Sets a text field by its path ("givenName", "notes.0"). The editor has no display name field, so the display name
 * follows the first name, last name and organisation as long as it was derived from them (a name set elsewhere stays).
 */
export function withValue(form: CardForm, path: string, value: string): CardForm {
  const next = cloneForm(form);
  setFieldValue(next, path, value);
  if (form.fullName === derivedName(form)) next.fullName = derivedName(next);
  return next;
}

/** The notes as one multiline text, and back. */
export function notesText(form: CardForm): string {
  return form.notes.join('\n');
}

export function withNotes(form: CardForm, text: string): CardForm {
  return { ...cloneForm(form), notes: [text] };
}

function nextType(kind: TypedKind | 'addresses', used: string[]): string {
  const choices = TYPE_CHOICES[kind];
  const first = kind === 'addresses' ? undefined : FIRST_TYPE[kind];
  if (first !== undefined && !used.includes(first)) return first;
  return choices.find((type) => !used.includes(type)) ?? first ?? choices[0] ?? '';
}

/** Adds an empty row of a kind, with the first type no row has yet. */
export function addTyped(form: CardForm, kind: TypedKind): CardForm {
  const next = cloneForm(form);
  next[kind].push({
    type: nextType(
      kind,
      form[kind].map((entry) => entry.type),
    ),
    value: '',
  });
  return next;
}

export function removeTyped(form: CardForm, kind: TypedKind, index: number): CardForm {
  const next = cloneForm(form);
  next[kind] = next[kind].filter((_entry, position) => position !== index);
  return next;
}

export function setTyped(form: CardForm, kind: TypedKind, index: number, patch: Partial<Typed>): CardForm {
  const next = cloneForm(form);
  next[kind] = next[kind].map((entry, position) => (position === index ? { ...entry, ...patch } : entry));
  return next;
}

export function addAddress(form: CardForm): CardForm {
  const next = cloneForm(form);
  next.addresses.push({
    ...emptyAddress(),
    type: nextType(
      'addresses',
      form.addresses.map((entry) => entry.type),
    ),
  });
  return next;
}

export function removeAddress(form: CardForm, index: number): CardForm {
  const next = cloneForm(form);
  next.addresses = next.addresses.filter((_entry, position) => position !== index);
  return next;
}

export function setAddress(
  form: CardForm,
  index: number,
  patch: Partial<Record<AddressField | 'type', string>>,
): CardForm {
  const next = cloneForm(form);
  next.addresses = next.addresses.map((entry: Address, position) =>
    position === index ? { ...entry, ...patch } : entry,
  );
  return next;
}

export function withoutCategory(form: CardForm, name: string): CardForm {
  return { ...cloneForm(form), categories: form.categories.filter((entry) => entry !== name) };
}

/** Splits "Ada Lovelace" into a first and a last name: the last word is the last name. */
export function splitName(name: string): { givenName: string; surname: string } {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return { givenName: words[0] ?? '', surname: '' };
  return { givenName: words.slice(0, -1).join(' '), surname: words.at(-1) ?? '' };
}

/** The form for "Add to contacts" from a message: the name and address the link carries. */
export function newCardForm(bookId: string, prefill: { name?: string; email?: string } = {}): CardForm {
  const form = emptyCard(bookId);
  const name = (prefill.name ?? '').trim();
  const email = (prefill.email ?? '').trim();
  // A name that is only the address says nothing.
  const person = name !== '' && name.toLowerCase() !== email.toLowerCase() ? splitName(name) : null;
  if (person) {
    form.givenName = person.givenName;
    form.surname = person.surname;
    form.fullName = name;
  }
  if (email !== '') form.emails = [{ type: 'home', value: email }];
  return form;
}

/** Whether two forms would save the same card. Blank rows and stray spaces do not count as a change. */
export function isDirty(initial: CardForm, current: CardForm): boolean {
  return JSON.stringify(buildCardPayload(initial)) !== JSON.stringify(buildCardPayload(current));
}

export interface EditorErrors {
  /** Messages by the keys validateCard uses ("emails.0", "birthday", "givenName"). */
  errors: Record<string, string>;
  valid: boolean;
}

/**
 * What the editor shows under its fields and whether Save is allowed. Messages stay hidden until the form has been
 * changed, so a new empty contact does not open with a complaint. A missing name is shown under the first name.
 */
export function editorErrors(initial: CardForm, current: CardForm): EditorErrors {
  const { valid, errors } = validateCard(current);
  if (!isDirty(initial, current)) return { errors: {}, valid };
  const shown = { ...errors };
  const identity = shown['fullName'];
  if (identity !== undefined && shown['givenName'] === undefined) {
    shown['givenName'] = identity;
    delete shown['fullName'];
  }
  return { errors: shown, valid };
}

/** Save is allowed for a changed, valid form, or for a new contact that is valid (it has something to save). */
export function canSave(initial: CardForm, current: CardForm, isNew: boolean): boolean {
  return validateCard(current).valid && (isNew || isDirty(initial, current));
}

/** The date a birthday picker starts on and returns: UTC midnight, so the day is the same in every time zone. */
export function birthdayToDate(birthday: string, today: Date = new Date()): Date {
  if (isValidDate(birthday)) return new Date(`${birthday}T00:00:00.000Z`);
  return new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
}

/** The civil date of a picked date, read in UTC to match birthdayToDate. */
export function dateToBirthday(date: Date): string {
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${month}-${day}`;
}
