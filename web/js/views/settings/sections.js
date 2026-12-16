/** Registry of the settings sections: what they are called, whether the server offers them, and how to build them. */
import { createAccounts } from './sections/accounts.js';
import { createCalendar } from './sections/calendar.js';
import { createContacts } from './sections/contacts.js';
import { createFilters } from './sections/filters.js';
import { createForward, createNotification } from './sections/forward.js';
import { createGeneral } from './sections/general.js';
import { createLabels } from './sections/labels.js';
import { createMail } from './sections/mail.js';
import { createVacation } from './sections/vacation.js';
import { mountAlerts, mountAppearance, mountDisplay, mountServerAccount } from './sections/static.js';
import { mountPasskeys } from './sections/passkeys.js';
import { mountScheduledSend } from './sections/scheduled-send.js';
import { mountSendNudge } from './sections/send-nudge.js';
import { mountOffline } from './sections/offline.js';
import { mountSecurityCentre } from './sections/security-centre.js';
import { mountSharing } from './sections/sharing.js';
import { mountImport } from '../import/index.js';
import { mountTrackers } from './sections/trackers.js';
import { getSession } from '../../core/session.js';

export const DEFAULT_SECTION = 'general';

/**
 * `create(env)` builds an editable section with a Save button; `mount(panel, env)` fills a section that
 * has nothing to save and returns a cleanup function. `unavailable` is shown when the server does not offer it.
 */
export const GROUPS = [
  {
    label: 'Preferences',
    sections: [
      { id: 'general', title: 'General', icon: 'sliders', description: 'Language, date and time formats, start page, refresh, notifications and two-factor sign-in.', available: () => true, create: createGeneral },
      { id: 'calendar', title: 'Calendar', icon: 'calendar', description: 'Week layout, working hours, default reminder, categories and invitation rules.', available: (info) => info.features.calendar, unavailable: 'Calendar is not available for this account.', create: createCalendar },
      { id: 'contacts', title: 'Contacts', icon: 'users', description: 'Categories for your contacts.', available: () => true, create: createContacts },
      { id: 'mail', title: 'Mail', icon: 'mail', description: 'How mail is listed, read and written.', available: (info) => info.features.mail, unavailable: 'Mail is not available for this account.', create: createMail },
      { id: 'labels', title: 'Labels', icon: 'tag', description: 'Color labels for your mail, and the filters that put them on incoming mail.', available: (info) => info.features.mail, unavailable: 'Mail is not available for this account.', create: createLabels },
      { id: 'send-later', title: 'Send later', icon: 'clock', description: 'Suggest scheduling a message for the morning when you send it late, early or at the weekend.', available: () => getSession()?.scheduledSend === true, unavailable: 'Scheduled send is not turned on for this webmail.', mount: mountSendNudge },
      { id: 'accounts', title: 'Accounts and identities', icon: 'at-sign', description: 'Your sender identities and signatures, return receipts, S/MIME certificate and external mail accounts.', available: (info) => info.features.mail, unavailable: 'Mail is not available for this account.', create: createAccounts },
      { id: 'sharing', title: 'Sharing and delegation', icon: 'share', description: 'What other people share with you, what you share with them, and who can send mail as you.', available: () => true, mount: mountSharing },
      { id: 'filters', title: 'Filters', icon: 'filter', description: 'Rules that sort, flag, forward or discard incoming mail.', available: (info) => info.features.sieve, unavailable: 'Mail filters are not enabled on this mail server.', create: createFilters },
      { id: 'vacation', title: 'Vacation', icon: 'sun', description: 'Automatic replies while you are away.', available: (info) => info.features.vacation, unavailable: 'Vacation replies are not enabled on this mail server.', create: createVacation },
      { id: 'forward', title: 'Forward', icon: 'forward', description: 'Send incoming mail on to other addresses.', available: (info) => info.features.forward, unavailable: 'Forwarding is not enabled on this mail server.', create: createForward },
      { id: 'notification', title: 'Notification', icon: 'bell', description: 'Email another address when new mail arrives.', available: (info) => info.features.notification, unavailable: 'Notification emails are not enabled on this mail server.', create: createNotification },
    ],
  },
  {
    label: 'Interface',
    sections: [
      { id: 'appearance', title: 'Appearance', icon: 'palette', description: 'Choose the colors that feel best to you.', available: () => true, mount: mountAppearance },
      { id: 'display', title: 'Display', icon: 'monitor', description: 'Text size, fonts, motion and contrast, plus mail density, reading pane, message list options and accent color.', available: () => true, mount: mountDisplay },
      { id: 'alerts', title: 'Alerts', icon: 'bell', description: 'Desktop notifications, a sound and the unread count when new mail arrives.', available: () => true, mount: mountAlerts },
      { id: 'privacy', title: 'Privacy report', icon: 'eye-off', description: 'Which trackers tried to follow you in the mail you opened, how often, and which senders embed them.', available: () => true, mount: mountTrackers },
      { id: 'offline', title: 'Offline', icon: 'download', description: 'Install Astral Mail as an app, and choose whether recent mail can be read without a connection.', available: () => true, mount: mountOffline },
    ],
  },
  {
    label: 'Mail server',
    sections: [
      { id: 'security', title: 'Account and security', icon: 'shield', description: 'Password, app passwords, spam and security options that only the mail server can change.', available: () => true, mount: mountServerAccount },
      { id: 'security-centre', title: 'Security centre', icon: 'shield-alert', description: 'Where you are signed in, recent sign-in attempts on your account, and a checklist of what protects it.', available: () => true, mount: mountSecurityCentre },
      { id: 'passkeys', title: 'Passkeys', icon: 'key', description: 'Sign in with your fingerprint, face or a security key instead of typing your password.', available: () => getSession()?.passkeys === true, mount: mountPasskeys },
      { id: 'scheduled-send', title: 'Scheduled send', icon: 'clock', description: 'The app password this server uses to send your scheduled messages while you are away.', available: () => getSession()?.scheduledSend === true, unavailable: 'Scheduled send is not turned on for this webmail.', mount: mountScheduledSend },
    ],
  },
  {
    label: 'Your data',
    sections: [
      { id: 'import', title: 'Import', icon: 'download', description: 'Bring mail, contacts and calendars over from another provider.', available: () => true, mount: mountImport },
    ],
  },
];

const ALL_SECTIONS = GROUPS.flatMap((group) => group.sections);

export function findSection(id) {
  return ALL_SECTIONS.find((section) => section.id === id);
}
