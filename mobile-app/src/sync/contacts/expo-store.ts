/**
 * The ContactStore on top of expo-contacts (the object API: Contact, Group, Container). The only file of the contacts
 * sync that imports it; native modules do not load in jest, so nothing here has a unit test (the record building and the
 * input checks are in expo-records.ts, which has). See store.ts for what each call must do.
 *
 * iOS:
 * - Groups and containers exist. A new contact has to be created inside the phone's local container, because a group
 *   can only hold contacts of its own container; the object API cannot name a container for a new contact, so the
 *   contact is created through the legacy function API (addContactAsync takes a container id) with its names and its
 *   birthday, then filled in with one patch, then put into the group. If a later step fails the contact is deleted
 *   again, so a half made contact never lingers in the group where it would be uploaded.
 * - A birthday is only ever written through the legacy API (see expo-records.ts for why). The legacy month is 0 based.
 *   The legacy update sets the contact type from what it is given, so the current type is read first and passed back.
 *   The legacy API cannot clear a birthday; that is the object API's setBirthday(null), which sets no date at all.
 * - A patch carries entries by id or as new entries only; ids in one list are never repeated (the native patch builds a
 *   dictionary of them and would trap on a repeat).
 *
 * Android: no groups or containers in expo-contacts; a contact is created with Contact.create (the phone's own storage).
 * The Android object API has no nickname and no birthday, so those are `unsupported`. None of the Android paths could be
 * run here.
 */
import { PermissionStatus } from 'expo';
import { Platform } from 'react-native';
import {
  Contact,
  ContactField,
  Container,
  Group,
  addContactsChangeListener,
  getPermissionsAsync,
  requestPermissionsAsync,
  type ContactsPermissionResponse,
} from 'expo-contacts';
import { ContactTypes, Fields, addContactAsync, getContactByIdAsync, updateContactAsync } from 'expo-contacts/legacy';
import { legacyBirthday, toPatch, toRecord, type LegacyBirthday } from './expo-records';
import type { ContactGroups, ContactStore, NativeContact, NativeDraft, StorePermission } from './store';

const IOS = Platform.OS === 'ios';

/** The fields the sync reads, and nothing else. Nickname and birthday do not exist in the Android object API. */
const FIELDS = [
  ContactField.GIVEN_NAME,
  ContactField.FAMILY_NAME,
  ContactField.COMPANY,
  ContactField.JOB_TITLE,
  ContactField.EMAILS,
  ContactField.PHONES,
  ContactField.URL_ADDRESSES,
  ContactField.ADDRESSES,
] as const;

const IOS_FIELDS = [...FIELDS, ContactField.NICKNAME, ContactField.BIRTHDAY] as const;

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && String(error.code).includes('NOT_FOUND');
}

function toPermission(response: ContactsPermissionResponse): StorePermission {
  if (response.accessPrivileges === 'limited') return 'limited';
  if (response.status === PermissionStatus.GRANTED) return 'granted';
  return response.status === PermissionStatus.DENIED ? 'denied' : 'undetermined';
}

async function readContact(id: string): Promise<NativeContact | null> {
  try {
    const contact = new Contact(id);
    const details = IOS
      ? await contact.getDetails(IOS_FIELDS)
      : { ...(await contact.getDetails(FIELDS)), nickname: null, birthday: null };
    return {
      id: details.id,
      givenName: details.givenName ?? '',
      familyName: details.familyName ?? '',
      nickname: details.nickname ?? '',
      company: details.company ?? '',
      jobTitle: details.jobTitle ?? '',
      emails: details.emails.map((entry) => ({ id: entry.id, label: entry.label ?? '', value: entry.address ?? '' })),
      phones: details.phones.map((entry) => ({ id: entry.id, label: entry.label ?? '', value: entry.number ?? '' })),
      urls: details.urlAddresses.map((entry) => ({ id: entry.id, label: entry.label ?? '', value: entry.url ?? '' })),
      addresses: details.addresses.map((entry) => ({
        id: entry.id,
        label: entry.label ?? '',
        street: entry.street ?? '',
        city: entry.city ?? '',
        region: entry.region ?? '',
        postalCode: entry.postcode ?? '',
        country: entry.country ?? '',
      })),
      birthday: details.birthday ?? null,
    };
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

async function removeContact(id: string): Promise<void> {
  try {
    await new Contact(id).delete();
  } catch (error) {
    if (isNotFound(error) || (await readContact(id)) === null) return;
    throw error;
  }
}

/** Writes a birthday (iOS) through the legacy API, which sets the calendar a birthday with a year needs. */
async function writeBirthday(id: string, birthday: LegacyBirthday): Promise<void> {
  const current = await getContactByIdAsync(id, [Fields.ContactType]);
  if (!current) throw new Error('The contact is no longer on the phone.');
  await updateContactAsync({ id, contactType: current.contactType, birthday });
}

async function createInGroup(draft: NativeDraft, containerId: string, groupId: string): Promise<string> {
  const birthday = draft.birthday ? legacyBirthday(draft.birthday) : null;
  const id = await addContactAsync(
    {
      contactType: ContactTypes.Person,
      name: '',
      firstName: draft.givenName,
      lastName: draft.familyName,
      nickname: draft.nickname,
      company: draft.company,
      jobTitle: draft.jobTitle,
      ...(birthday ? { birthday } : {}),
    },
    containerId,
  );
  const contact = new Contact(id);
  try {
    await contact.patch(toPatch(draft));
    await new Group(groupId).addContact(contact);
  } catch (error) {
    try {
      await contact.delete();
    } catch {
      // The contact is not in the group, so it is never read or uploaded; the original error is the one to report.
    }
    throw error;
  }
  return id;
}

const iosGroups: ContactGroups = {
  async localContainer() {
    for (const container of await Container.getAll()) {
      if ((await container.getType()) === 'local') return container.id;
    }
    return null;
  },
  async list(containerId) {
    const found = await Group.getAll(containerId);
    return Promise.all(found.map(async (group) => ({ id: group.id, name: (await group.getName()) ?? '' })));
  },
  async create(name, containerId) {
    return (await Group.create(name, containerId)).id;
  },
  rename: (id, name) => new Group(id).setName(name),
  async remove(id) {
    try {
      await new Group(id).delete();
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  },
  async members(id) {
    return (await new Group(id).getContacts()).map((contact) => contact.id);
  },
  addMember: (id, contactId) => new Group(id).addContact(new Contact(contactId)),
};

export const expoContactsStore: ContactStore = {
  async permission() {
    return toPermission(await getPermissionsAsync());
  },
  async requestPermission() {
    return toPermission(await requestPermissionsAsync());
  },
  unsupported: IOS ? [] : ['nickname', 'birthday'],
  groups: IOS ? iosGroups : null,
  read: readContact,
  async create(draft, placement) {
    if (placement) return createInGroup(draft, placement.containerId, placement.groupId);
    return (await Contact.create(toRecord(draft))).id;
  },
  async patch(id, change) {
    const contact = new Contact(id);
    const patch = toPatch(change);
    if (Object.keys(patch).length > 0) await contact.patch(patch);
    if (!IOS || change.birthday === undefined) return;
    if (change.birthday === null) {
      await contact.setBirthday(null);
      return;
    }
    const birthday = legacyBirthday(change.birthday);
    if (birthday) await writeBirthday(id, birthday);
  },
  remove: removeContact,
};

/** Calls `listener` when contacts change on the phone (also for this sync's own writes). Returns the unsubscribe. */
export function watchContactChanges(listener: () => void): () => void {
  const subscription = addContactsChangeListener(listener);
  return () => {
    subscription.remove();
  };
}
