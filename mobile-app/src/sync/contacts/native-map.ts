/**
 * The phone side of the canonical contact: a NativeContact read into CanonContact, a CanonContact turned into a new
 * contact, and the smallest change that turns an existing phone contact into a canonical target.
 *
 * | canonical    | phone                                                    |
 * | givenName    | given name                                               |
 * | familyName   | family name                                              |
 * | nickname     | nickname                                                 |
 * | company      | organisation                                             |
 * | jobTitle     | job title                                                |
 * | emails       | emails: label, address                                   |
 * | phones       | phones: label, number (iPhone is mobile, faxHome and     |
 * |              | faxWork and otherFax are fax, written as faxWork)        |
 * | urls         | url addresses (homepage is home, written as homepage)    |
 * | addresses    | street, city, region (state), postal code, country       |
 * | birthday     | birthday, only with a year                               |
 * Everything else on the phone contact is never read or written.
 *
 * A change only names what differs. An existing list entry that stays is kept by id (so the phone keeps whatever else
 * it knows about that entry); when the phone's order rules (kept entries first, new ones after) would not give the
 * order wanted, every entry is sent again as new, keeping the phone's own label and text of the ones that stay.
 */
import { stableStringify } from '../core/canon';
import {
  canonAddress,
  canonContact,
  canonEntry,
  nativeLabel,
  type CanonAddress,
  type CanonContact,
  type LabeledValue,
} from './canon';
import type { AddressDraft, LabeledDraft, NativeBirthday, NativeChange, NativeContact, NativeDraft } from './store';

const pad = (value: number, width: number): string => String(value).padStart(width, '0');

function birthdayText(birthday: NativeBirthday | null): string {
  if (birthday?.year === undefined || birthday.year <= 0) return '';
  return `${pad(birthday.year, 4)}-${pad(birthday.month, 2)}-${pad(birthday.day, 2)}`;
}

function birthdayOf(text: string): NativeBirthday | null {
  const [year, month, day] = text.split('-').map(Number);
  return year === undefined || month === undefined || day === undefined ? null : { year, month, day };
}

export function nativeToCanon(contact: NativeContact): CanonContact {
  const labeled = (entries: NativeContact['emails']): LabeledValue[] =>
    entries.map((entry) => ({ label: entry.label, value: entry.value }));
  return canonContact({
    givenName: contact.givenName,
    familyName: contact.familyName,
    nickname: contact.nickname,
    company: contact.company,
    jobTitle: contact.jobTitle,
    emails: labeled(contact.emails),
    phones: labeled(contact.phones),
    urls: labeled(contact.urls),
    addresses: contact.addresses.map(({ label, street, city, region, postalCode, country }) => ({
      label,
      street,
      city,
      region,
      postalCode,
      country,
    })),
    birthday: birthdayText(contact.birthday),
  });
}

const draftEntry = (kind: 'email' | 'phone' | 'url', entry: LabeledValue): LabeledDraft => ({
  label: nativeLabel(kind, entry.label),
  value: entry.value,
});

const draftAddress = (address: CanonAddress): AddressDraft => ({
  ...address,
  label: nativeLabel('address', address.label),
});

export function canonToDraft(canon: CanonContact): NativeDraft {
  return {
    givenName: canon.givenName,
    familyName: canon.familyName,
    nickname: canon.nickname,
    company: canon.company,
    jobTitle: canon.jobTitle,
    emails: canon.emails.map((entry) => draftEntry('email', entry)),
    phones: canon.phones.map((entry) => draftEntry('phone', entry)),
    urls: canon.urls.map((entry) => draftEntry('url', entry)),
    addresses: canon.addresses.map(draftAddress),
    birthday: birthdayOf(canon.birthday),
  };
}

const same = (a: unknown, b: unknown): boolean => stableStringify(a) === stableStringify(b);

/**
 * The write of one list. `existing` are the entries on the phone, `canonOf` their canonical form (null for an entry
 * the canonical form leaves out), `target` the canonical list wanted, `fresh` the new entry for a wanted one and
 * `restate` the new entry that repeats an existing one.
 */
function planList<R extends { id: string }, C, W>(
  existing: readonly R[],
  canonOf: (entry: R) => C | null,
  target: readonly C[],
  fresh: (wanted: C) => W,
  restate: (entry: R) => W,
): ({ id: string } | W)[] {
  const slots = existing.map((entry) => ({ entry, canon: canonOf(entry), used: false }));
  const matches = target.map((wanted) => {
    const slot = slots.find(
      (candidate) => !candidate.used && candidate.canon !== null && same(candidate.canon, wanted),
    );
    if (slot) slot.used = true;
    return slot;
  });
  const kept = slots.filter((slot) => slot.used);
  const added = target.filter((_wanted, index) => matches[index] === undefined);
  const predicted = [...kept.map((slot) => slot.canon), ...added];
  if (same(predicted, target)) return [...kept.map((slot) => ({ id: slot.entry.id })), ...added.map(fresh)];
  return target.map((wanted, index) => {
    const slot = matches[index];
    return slot ? restate(slot.entry) : fresh(wanted);
  });
}

/**
 * What to change on `existing` so it reads back as `target`. Null when it already does.
 */
export function canonToChange(existing: NativeContact, target: CanonContact): NativeChange | null {
  const current = nativeToCanon(existing);
  if (same(current, target)) return null;
  const change: NativeChange = {};
  if (current.givenName !== target.givenName) change.givenName = target.givenName;
  if (current.familyName !== target.familyName) change.familyName = target.familyName;
  if (current.nickname !== target.nickname) change.nickname = target.nickname;
  if (current.company !== target.company) change.company = target.company;
  if (current.jobTitle !== target.jobTitle) change.jobTitle = target.jobTitle;
  if (current.birthday !== target.birthday) change.birthday = birthdayOf(target.birthday);
  const lists = [
    ['emails', 'email'],
    ['phones', 'phone'],
    ['urls', 'url'],
  ] as const;
  for (const [field, kind] of lists) {
    if (same(current[field], target[field])) continue;
    change[field] = planList(
      existing[field],
      (entry) => canonEntry(kind, { label: entry.label, value: entry.value }),
      target[field],
      (wanted) => draftEntry(kind, wanted),
      (entry) => ({ label: entry.label, value: entry.value }),
    );
  }
  if (!same(current.addresses, target.addresses)) {
    change.addresses = planList(
      existing.addresses,
      (entry) => canonAddress(entry),
      target.addresses,
      draftAddress,
      ({ label, street, city, region, postalCode, country }) => ({ label, street, city, region, postalCode, country }),
    );
  }
  return change;
}
