/**
 * The words of the Calendar and contacts settings: what each switch does, what is asked before it is turned on or off,
 * and what to expect. Kept apart from the components so that it can be read, and tested, as text.
 */
import type { DevicePlatform } from '../devices-api';
import type { FeatureId } from '../feature';

interface FeatureCopy {
  title: string;
  /** What turning it on does and what permission is asked. */
  explanation: (platform: DevicePlatform) => string;
  consentTitle: string;
  consent: readonly string[];
  disableTitle: string;
  disable: readonly string[];
  denied: string;
}

const DISABLE_TAIL =
  'The mailbox is not changed: everything stays on the server. Changes made on the phone that were not copied yet are lost.';

export const FEATURE_COPY: Record<FeatureId, FeatureCopy> = {
  calendar: {
    title: 'Calendar',
    explanation: () =>
      'Adds your calendars to the Calendar app as separate Astral Mail calendars and copies changes both ways. Needs permission to read and change your calendars.',
    consentTitle: 'Copy your calendars to this phone?',
    consent: [
      'Astral Mail copies your calendars and their events into the Calendar app on this phone, as separate Astral Mail calendars. Changes made on the phone are copied back to the server.',
      'If you delete many events at once on the phone, that is not copied to the server, and the events come back.',
      'You can turn this off at any time. Next, the phone asks for permission to read and change your calendars.',
    ],
    disableTitle: 'Remove Astral Mail calendars from this phone?',
    disable: [
      `The Astral Mail calendars and their events are removed from the Calendar app on this phone. ${DISABLE_TAIL}`,
    ],
    denied:
      'Astral Mail does not have permission to read and change your calendars, so calendar sync stays off. Allow it in Settings, then turn it on again.',
  },
  contacts: {
    title: 'Contacts',
    explanation: (platform) =>
      `Adds your address books to the Contacts app as Astral Mail groups and copies changes both ways. Needs permission to read and change your contacts. ${
        platform === 'ios'
          ? 'On iPhone, a contact you add to one of those groups is uploaded.'
          : 'On Android, new contacts made in the Contacts app are not picked up.'
      }`,
    consentTitle: 'Copy your contacts to this phone?',
    consent: [
      'Astral Mail copies your address books and their contacts into the Contacts app on this phone, as Astral Mail groups. Changes made on the phone are copied back to the server.',
      'If you delete many contacts at once on the phone, that is not copied to the server, and the contacts come back.',
      'You can turn this off at any time. Next, the phone asks for permission to read and change your contacts.',
    ],
    disableTitle: 'Remove Astral Mail contacts from this phone?',
    disable: [
      `The Astral Mail groups and the contacts in them are removed from the Contacts app on this phone. ${DISABLE_TAIL}`,
    ],
    denied:
      'Astral Mail does not have permission to read and change your contacts, so contacts sync stays off. Allow it in Settings, then turn it on again.',
  },
};

/** Said once, below the switches. The merge rules are here and nowhere else. */
export const EXPECTATIONS: readonly string[] = [
  'Changes are copied both ways.',
  'If the same field changes on both sides, the server version wins. Changes to different fields are merged.',
  'Deleting on one side deletes on the other, unless the other side changed that item since. Then the change wins.',
  'Repeating events appear as separate events on the phone.',
  'Events from 30 days ago to one year ahead are copied.',
  'Contact photos and notes are not copied.',
  'Edits made in the Calendar or Contacts app reach the server the next time Astral Mail is opened or runs in the background. Contact changes are also noticed while the app is open.',
];

/** The native accounts screen. */
export const NATIVE_COPY = {
  intro: (platform: DevicePlatform): string =>
    `Your phone can also talk to the mail server directly through CalDAV and CardDAV. That makes the built-in Calendar and Contacts apps real accounts, with their own sync.${
      platform === 'ios'
        ? ' On iPhone, Sync with the Calendar and Contacts apps on the previous screen installs an Exchange account for you, with push. Use these values only if you prefer plain CalDAV and CardDAV accounts: iOS then asks the server from time to time instead of getting push.'
        : ''
    }`,
  warning:
    'Do not use both this and Calendar and contacts sync for the same calendar or address book, or items appear twice.',
  password:
    'Your mailbox password, or an app password that has CalDAV and CardDAV access. If your mailbox uses two-step sign-in, only an app password works',
  steps: (platform: DevicePlatform): readonly string[] =>
    platform === 'ios'
      ? [
          'Calendar: Settings, Calendar, Accounts, Add Account, Other, Add CalDAV Account.',
          'Contacts: Settings, Contacts, Accounts, Add Account, Other, Add CardDAV Account.',
          'On recent versions of iOS the Calendar path is Settings, Apps, Calendar, Calendar Accounts. Use that, or the equivalent place in your version of iOS.',
          'Enter the server, user name and password from above.',
        ]
      : ['Install a CalDAV and CardDAV sync app such as DAVx5, then add an account with these values.'],
  openSettings:
    'Opens the page of Astral Mail in Settings. Go back to the main Settings list from there to find Calendar and Contacts.',
  missing:
    'The server did not report any CalDAV or CardDAV address, so there is nothing to show here. Calendars and address books load when you are online.',
  failed: 'The addresses could not be loaded from the server. Check your connection and try again.',
} as const;
