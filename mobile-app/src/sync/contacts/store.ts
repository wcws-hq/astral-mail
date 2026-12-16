/**
 * What the sync needs from the phone's Contacts, as a small interface. The real one (expo-store.ts) sits on
 * expo-contacts; the tests use an in-memory one. Everything above this file knows nothing about expo-contacts.
 *
 * The store reads and writes the fields of NativeContact only. A write never touches any other field of the phone
 * contact (photo, notes, middle name, relations, ...).
 */

/** 'limited' is iOS 18 access to selected contacts only: it cannot read the sync group. */
export type StorePermission = 'granted' | 'limited' | 'denied' | 'undetermined';

export interface NativeLabeled {
  id: string;
  /** The phone's own label, for example 'mobile', 'faxWork' or a custom word. */
  label: string;
  value: string;
}

export interface NativeAddress {
  id: string;
  label: string;
  street: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
}

/** Month is 1 to 12. A birthday without a year has no `year`. */
export interface NativeBirthday {
  year?: number;
  month: number;
  day: number;
}

export interface NativeContact {
  id: string;
  givenName: string;
  familyName: string;
  nickname: string;
  company: string;
  jobTitle: string;
  emails: NativeLabeled[];
  phones: NativeLabeled[];
  urls: NativeLabeled[];
  addresses: NativeAddress[];
  birthday: NativeBirthday | null;
}

export interface LabeledDraft {
  label: string;
  value: string;
}

export type AddressDraft = Omit<NativeAddress, 'id'>;

/** A new contact. */
export interface NativeDraft {
  givenName: string;
  familyName: string;
  nickname: string;
  company: string;
  jobTitle: string;
  emails: LabeledDraft[];
  phones: LabeledDraft[];
  urls: LabeledDraft[];
  addresses: AddressDraft[];
  birthday: NativeBirthday | null;
}

/** An entry of a list write: `{ id }` keeps that existing entry as it is, anything else is a new entry. */
export type LabeledWrite = { id: string } | LabeledDraft;
export type AddressWrite = { id: string } | AddressDraft;

/**
 * The fields to change on an existing contact. A field that is absent is left alone. A list that is present becomes
 * exactly the entries given. The phone keeps the entries named by id in their existing order and puts the new ones
 * after them, so the caller (native-map.ts) only names entries by id when that gives the order it wants, and
 * otherwise sends every entry as new.
 */
export interface NativeChange {
  givenName?: string;
  familyName?: string;
  nickname?: string;
  company?: string;
  jobTitle?: string;
  emails?: LabeledWrite[];
  phones?: LabeledWrite[];
  urls?: LabeledWrite[];
  addresses?: AddressWrite[];
  birthday?: NativeBirthday | null;
}

/** Where a new contact goes (iOS): the local container and the group that marks it as synced. */
export interface Placement {
  containerId: string;
  groupId: string;
}

export interface NativeGroup {
  id: string;
  name: string;
}

/** Groups and containers: iOS only. Android has no such thing in expo-contacts. */
export interface ContactGroups {
  /** The id of the phone's own (local) container, or null when the phone has none. Never an account such as iCloud. */
  localContainer: () => Promise<string | null>;
  list: (containerId: string) => Promise<NativeGroup[]>;
  create: (name: string, containerId: string) => Promise<string>;
  rename: (id: string, name: string) => Promise<void>;
  /** Deletes the group only; its contacts stay on the phone. */
  remove: (id: string) => Promise<void>;
  members: (id: string) => Promise<string[]>;
  addMember: (id: string, contactId: string) => Promise<void>;
}

export interface ContactStore {
  permission: () => Promise<StorePermission>;
  requestPermission: () => Promise<StorePermission>;
  /**
   * Canonical fields the phone cannot read or write (Android's object API has no nickname and no birthday). The sync
   * never changes them on the phone and keeps their value from the id map, so the missing field never looks like an edit.
   */
  unsupported: readonly ('nickname' | 'birthday')[];
  /** Present on iOS, absent on Android. */
  groups: ContactGroups | null;
  /** The contact, or null when it does not exist (any more). */
  read: (id: string) => Promise<NativeContact | null>;
  /** Creates the contact in the placement (or, without one, in the phone's own storage) and returns its id. */
  create: (draft: NativeDraft, placement: Placement | null) => Promise<string>;
  patch: (id: string, change: NativeChange) => Promise<void>;
  /** Deletes the contact. A contact that is already gone is not an error. */
  remove: (id: string) => Promise<void>;
}
