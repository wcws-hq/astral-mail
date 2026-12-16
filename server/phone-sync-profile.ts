import { createHash, randomUUID } from 'node:crypto';

/**
 * The iOS configuration profile (.mobileconfig) that adds one Exchange ActiveSync account for the Calendar and Contacts apps
 * and for nothing else. The keys are those of Apple's `com.apple.eas.account` payload:
 * https://github.com/apple/device-management/blob/release/mdm/profiles/com.apple.eas.account.yaml
 * (EnableMail, EnableContacts, EnableCalendars, EnableReminders and EnableNotes, each with an `...UserOverridable` partner, from iOS 13).
 * This module only builds text: it makes no request and keeps nothing.
 */

const LOCAL_PART_PATTERN = /^[a-z0-9._+-]{1,64}$/;
const LABEL_PATTERN = /^[a-z0-9-]{1,63}$/;

/** A plain lower case address: the same shape the mailcow client accepts. */
function isPlainMailbox(mailbox: string): boolean {
  const [local = '', domain = '', ...rest] = mailbox.split('@');
  const labels = domain.split('.');
  return rest.length === 0 && LOCAL_PART_PATTERN.test(local) && labels.length >= 2 && labels.every((label) => LABEL_PATTERN.test(label));
}

/** A DNS name or an IPv4 address: no port, no brackets, no path. */
function isPlainHost(host: string): boolean {
  return host.split('.').every((label) => LABEL_PATTERN.test(label) && !label.startsWith('-') && !label.endsWith('-'));
}

const MAX_MAILBOX_CHARS = 254;
const MAX_HOST_CHARS = 253;
const MAX_PASSWORD_CHARS = 1024;
const IDENTIFIER_DIGEST_CHARS = 12;
const TAB = 0x09;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const FIRST_PRINTABLE = 0x20;
const NONCHARACTERS = [0xfffe, 0xffff];

const DISPLAY_NAME = 'Astral Mail calendar and contacts';
const ORGANIZATION = 'Astral Mail';
const IDENTIFIER_ROOT = 'app.astralmail.phone-sync';

export interface PhoneSyncProfileInput {
  /** The signed-in mailbox: it is both the e-mail address and the user name of the account. */
  readonly mailbox: string;
  /** The Exchange ActiveSync host (the host of MAILCOW_URL), without a port. */
  readonly host: string;
  /** Whether the connection uses TLS (MAILCOW_URL is https). */
  readonly ssl: boolean;
  /** The EAS-only app password. It is written into the profile and nowhere else. */
  readonly password: string;
}

type PlistValue = string | number | boolean | readonly PlistValue[] | { readonly [key: string]: PlistValue };

function escapeXml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

/** XML 1.0 cannot carry most control characters at all, even escaped. */
function carriesControl(text: string): boolean {
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if ((code < FIRST_PRINTABLE && code !== TAB && code !== LINE_FEED && code !== CARRIAGE_RETURN) || NONCHARACTERS.includes(code)) return true;
  }
  return false;
}

function plain(text: string): string {
  if (carriesControl(text)) throw new TypeError('the profile cannot carry control characters');
  return escapeXml(text);
}

function serialize(value: PlistValue, depth: number): string {
  const pad = '\t'.repeat(depth);
  if (typeof value === 'string') return `${pad}<string>${plain(value)}</string>\n`;
  if (typeof value === 'number') return `${pad}<integer>${String(value)}</integer>\n`;
  if (typeof value === 'boolean') return `${pad}<${value ? 'true' : 'false'}/>\n`;
  if (Array.isArray(value)) return `${pad}<array>\n${value.map((item) => serialize(item as PlistValue, depth + 1)).join('')}${pad}</array>\n`;
  const entries = Object.entries(value as { readonly [key: string]: PlistValue });
  return `${pad}<dict>\n${entries.map(([key, item]) => `${pad}\t<key>${plain(key)}</key>\n${serialize(item, depth + 1)}`).join('')}${pad}</dict>\n`;
}

/** Throws a TypeError when the mailbox, the host or the password cannot go into the profile as given. */
export function buildPhoneSyncProfile(input: PhoneSyncProfileInput): string {
  const { mailbox, host, ssl, password } = input;
  if (mailbox.length > MAX_MAILBOX_CHARS || !isPlainMailbox(mailbox)) throw new TypeError('the mailbox is not a plain lower case address');
  if (host.length > MAX_HOST_CHARS || !isPlainHost(host)) throw new TypeError('the host is not a plain host name');
  if (password === '' || password.length > MAX_PASSWORD_CHARS) throw new TypeError('the password is empty or too long');

  const digest = createHash('sha256').update(mailbox).digest('hex').slice(0, IDENTIFIER_DIGEST_CHARS);
  // The same mailbox always gets the same identifiers, so installing again replaces the earlier profile instead of stacking a second one.
  const identifier = `${IDENTIFIER_ROOT}.${digest}`;
  const description = `Adds the calendar and contacts of ${mailbox} to this iPhone. It does not add mail, reminders or notes.`;

  const account: PlistValue = {
    PayloadType: 'com.apple.eas.account',
    PayloadVersion: 1,
    PayloadIdentifier: `${identifier}.account`,
    PayloadUUID: randomUUID().toUpperCase(),
    PayloadDisplayName: DISPLAY_NAME,
    PayloadDescription: description,
    PayloadOrganization: ORGANIZATION,
    EmailAddress: mailbox,
    UserName: mailbox,
    Host: host,
    SSL: ssl,
    Password: password,
    EnableMail: false,
    EnableMailUserOverridable: false,
    EnableContacts: true,
    EnableCalendars: true,
    EnableReminders: false,
    EnableRemindersUserOverridable: false,
    EnableNotes: false,
    EnableNotesUserOverridable: false,
    PreventAppSheet: true,
  };
  const profile: PlistValue = {
    PayloadContent: [account],
    PayloadType: 'Configuration',
    PayloadVersion: 1,
    PayloadIdentifier: identifier,
    PayloadUUID: randomUUID().toUpperCase(),
    PayloadDisplayName: DISPLAY_NAME,
    PayloadDescription: description,
    PayloadOrganization: ORGANIZATION,
    PayloadRemovalDisallowed: false,
  };
  return [
    '<?xml version="1.0" encoding="UTF-8"?>\n',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n',
    '<plist version="1.0">\n',
    serialize(profile, 0),
    '</plist>\n',
  ].join('');
}
