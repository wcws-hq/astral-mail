/**
 * The records handed to expo-contacts, built from the store's own types. Pure (only types come from expo-contacts), so
 * the rules that keep a bad input from reaching native code are unit tested; expo-store.ts makes the calls.
 *
 * Birthdays are never part of a patch: the object API's birthday writer sets a year without the calendar iOS requires
 * (CNMutableContact raises an Objective-C exception, which aborts the app), and its patch does not even fetch the
 * birthday key. expo-store.ts writes a birthday through the legacy API, which sets the calendar; see legacyBirthday.
 */
import type { ContactPatch, CreateContactRecord } from 'expo-contacts';
import type { NativeBirthday, NativeChange, NativeDraft } from './store';

/** A birthday as the legacy API takes it: its month is 0 based (January is 0). */
export interface LegacyBirthday {
  day: number;
  month: number;
  year: number;
}

const MAX_YEAR = 9999;

/**
 * The birthday in the legacy form, or null when it is not a real date with a year from 1 to 9999. Such a birthday is
 * skipped instead of being passed on.
 */
export function legacyBirthday(birthday: NativeBirthday): LegacyBirthday | null {
  const { year, month, day } = birthday;
  if (year === undefined || !Number.isInteger(year) || year < 1 || year > MAX_YEAR) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  const last = new Date(0);
  last.setUTCFullYear(year, month, 0);
  if (!Number.isInteger(day) || day < 1 || day > last.getUTCDate()) return null;
  return { day, month: month - 1, year };
}

const clearable = (value: string): string | null => (value === '' ? null : value);

/** The patch for a change, without any birthday. A cleared text field is null; a list is replaced by the entries named. */
export function toPatch(change: NativeChange): ContactPatch {
  const patch: ContactPatch = {};
  if (change.givenName !== undefined) patch.givenName = clearable(change.givenName);
  if (change.familyName !== undefined) patch.familyName = clearable(change.familyName);
  if (change.nickname !== undefined) patch.nickname = clearable(change.nickname);
  if (change.company !== undefined) patch.company = clearable(change.company);
  if (change.jobTitle !== undefined) patch.jobTitle = clearable(change.jobTitle);
  if (change.emails) {
    patch.emails = change.emails.map((entry) =>
      'id' in entry ? { id: entry.id } : { label: entry.label, address: entry.value },
    );
  }
  if (change.phones) {
    patch.phones = change.phones.map((entry) =>
      'id' in entry ? { id: entry.id } : { label: entry.label, number: entry.value },
    );
  }
  if (change.urls) {
    patch.urlAddresses = change.urls.map((entry) =>
      'id' in entry ? { id: entry.id } : { label: entry.label, url: entry.value },
    );
  }
  if (change.addresses) {
    patch.addresses = change.addresses.map((entry) =>
      'id' in entry
        ? { id: entry.id }
        : {
            label: entry.label,
            street: entry.street,
            city: entry.city,
            region: entry.region,
            postcode: entry.postalCode,
            country: entry.country,
          },
    );
  }
  return patch;
}

const present = (value: string): string | undefined => (value === '' ? undefined : value);

/**
 * The record of a new contact for the object API's create (Android). It has no nickname and no birthday: the Android
 * object API has neither (see ContactStore.unsupported).
 */
export function toRecord(draft: NativeDraft): CreateContactRecord {
  return {
    givenName: present(draft.givenName),
    familyName: present(draft.familyName),
    company: present(draft.company),
    jobTitle: present(draft.jobTitle),
    emails: draft.emails.map((entry) => ({ label: entry.label, address: entry.value })),
    phones: draft.phones.map((entry) => ({ label: entry.label, number: entry.value })),
    urlAddresses: draft.urls.map((entry) => ({ label: entry.label, url: entry.value })),
    addresses: draft.addresses.map((entry) => ({
      label: entry.label,
      street: entry.street,
      city: entry.city,
      region: entry.region,
      postcode: entry.postalCode,
      country: entry.country,
    })),
  };
}
