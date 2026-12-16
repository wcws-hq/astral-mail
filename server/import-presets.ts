/**
 * The providers the Import page offers. Every host, port and instruction here comes from the provider's own help pages (the
 * addresses are listed in docs/import.md); nothing was tried against a real account. Only TLS is ever used: port 993 with TLS
 * from the first byte, or port 143 upgraded with STARTTLS. There is no plain-text choice.
 */

export type Security = 'ssl' | 'starttls';
export type SpecialUse = 'all' | 'trash' | 'junk' | 'important' | 'sent' | 'drafts' | 'flagged' | 'archive';

interface PresetLink {
  readonly label: string;
  readonly url: string;
}

/** What the browser is told about a provider. */
export interface PresetView {
  readonly id: string;
  readonly name: string;
  readonly available: boolean;
  readonly unavailableReason: string | null;
  readonly host: string | null;
  readonly port: number | null;
  readonly security: Security | null;
  readonly usernameLabel: string;
  readonly passwordLabel: string;
  /** What to do at the provider before this form, as numbered plain-text steps. */
  readonly steps: readonly string[];
  /** Cautions that are true for this provider and that the person should know before starting. */
  readonly notes: readonly string[];
  readonly links: readonly PresetLink[];
}

/** A preset with the parts that only the server uses. */
export interface Preset extends PresetView {
  /** Folders that are not copied unless the person ticks them, by the special-use flag the server reports for them. */
  readonly skipByDefault: readonly SpecialUse[];
  /** imapsync's --skipcrossduplicates: a message that is in several folders is copied once. Gmail shows labels as folders. */
  readonly skipCrossDuplicates: boolean;
  /** Limits the download speed after a while, for providers that cap daily IMAP downloads. */
  readonly throttle: { readonly bytesPerSecond: number; readonly afterBytes: number } | undefined;
  /** Which user names to try, in this order: the address as typed, or its local part first (iCloud). */
  readonly userNames: 'typed' | 'local-part-first';
}

const SKIP_BY_DEFAULT: readonly SpecialUse[] = ['all', 'junk', 'trash'];

/** Gmail's documented IMAP download limit is 2,500 MB a day (Google Workspace Help, "Gmail bandwidth limits"); imapsync's own Gmail mode slows down after 3 GB. */
const GMAIL_THROTTLE = { bytesPerSecond: 300_000, afterBytes: 3_000_000_000 } as const;

export const PRESETS: readonly Preset[] = [
  {
    id: 'gmail',
    name: 'Gmail',
    available: true,
    unavailableReason: null,
    host: 'imap.gmail.com',
    port: 993,
    security: 'ssl',
    usernameLabel: 'Gmail address',
    passwordLabel: 'App password',
    steps: [
      'Turn on 2-Step Verification for your Google Account if it is not on yet.',
      'Open myaccount.google.com/apppasswords, create an app password (call it Astral Mail import) and copy the 16 characters Google shows you.',
      'Enter your full Gmail address below and paste the app password without spaces.',
      'When the import is done, delete that app password on the same page.',
    ],
    notes: [
      'Gmail shows its labels as folders, so one message can sit in several. A message is copied once, into the first folder that holds it.',
      'Mail you archived in Gmail and never labelled is only in All Mail, which is not copied (it holds a copy of everything and would duplicate your mail). Give that mail a label in Gmail first if you want it.',
      'Work and school accounts managed by an organization often cannot make app passwords. In that case ask your administrator, or use Google Takeout instead.',
      'Google limits how much IMAP can download (2,500 MB a day on Google Workspace) and can pause an account for 1 to 24 hours. After the first 3 GB this import slows down to stay under that.',
    ],
    links: [
      { label: 'Create an app password', url: 'https://support.google.com/accounts/answer/185833' },
      { label: 'Gmail IMAP settings', url: 'https://support.google.com/mail/answer/7126229' },
      { label: 'Gmail bandwidth limits', url: 'https://knowledge.workspace.google.com/admin/gmail/gmail-bandwidth-limits' },
    ],
    skipByDefault: [...SKIP_BY_DEFAULT, 'important'],
    skipCrossDuplicates: true,
    throttle: GMAIL_THROTTLE,
    userNames: 'typed',
  },
  {
    id: 'yahoo',
    name: 'Yahoo Mail',
    available: true,
    unavailableReason: null,
    host: 'imap.mail.yahoo.com',
    port: 993,
    security: 'ssl',
    usernameLabel: 'Yahoo email address',
    passwordLabel: 'App password',
    steps: [
      'Sign in at login.yahoo.com/account/security and choose Create app password under External connections.',
      'Name it Astral Mail import, generate it and copy the password.',
      'Enter your full Yahoo address below and paste the app password.',
      'When the import is done, delete the app password on the same page.',
    ],
    notes: ['Yahoo may refuse to create an app password in a browser you only just started using. Use one you have signed in with for several days, and not a private window.'],
    links: [
      { label: 'Yahoo app passwords', url: 'https://help.yahoo.com/kb/SLN15241.html' },
      { label: 'Yahoo IMAP settings', url: 'https://help.yahoo.com/kb/SLN4075.html' },
    ],
    skipByDefault: SKIP_BY_DEFAULT,
    skipCrossDuplicates: false,
    throttle: undefined,
    userNames: 'typed',
  },
  {
    id: 'icloud',
    name: 'iCloud Mail',
    available: true,
    unavailableReason: null,
    host: 'imap.mail.me.com',
    port: 993,
    security: 'ssl',
    usernameLabel: 'iCloud email address',
    passwordLabel: 'App-specific password',
    steps: [
      'Make sure two-factor authentication is on for your Apple Account.',
      'Sign in at account.apple.com, open Sign-In and Security, then App-Specific Passwords, and generate one.',
      'Enter your iCloud address below and paste the app-specific password.',
      'When the import is done, revoke the app-specific password on the same page.',
    ],
    notes: [
      'Apple says the user name is usually the part before @icloud.com, and that the full address may be needed instead. This form tries the short name first, then the full address.',
      'Changing your Apple Account password revokes all app-specific passwords.',
    ],
    links: [
      { label: 'iCloud Mail server settings', url: 'https://support.apple.com/en-us/102525' },
      { label: 'App-specific passwords', url: 'https://support.apple.com/en-us/102654' },
    ],
    skipByDefault: SKIP_BY_DEFAULT,
    skipCrossDuplicates: false,
    throttle: undefined,
    userNames: 'local-part-first',
  },
  {
    id: 'fastmail',
    name: 'Fastmail',
    available: true,
    unavailableReason: null,
    host: 'imap.fastmail.com',
    port: 993,
    security: 'ssl',
    usernameLabel: 'Fastmail email address',
    passwordLabel: 'App password',
    steps: [
      'In Fastmail open Settings, Privacy and security, then Manage app passwords and access.',
      'Choose New app password, keep access to Mail, Contacts and Calendars, and generate it.',
      'Enter your full Fastmail address below and paste the app password. Your normal password does not work.',
      'When the import is done, remove the app password on the same page.',
    ],
    notes: ['Fastmail Basic plans do not include IMAP, so this import cannot read a Basic account.'],
    links: [
      { label: 'Fastmail server names and ports', url: 'https://www.fastmail.help/hc/en-us/articles/1500000278342-Server-names-and-ports' },
      { label: 'Fastmail app passwords', url: 'https://www.fastmail.help/hc/en-us/articles/360058752854-App-passwords' },
    ],
    skipByDefault: SKIP_BY_DEFAULT,
    skipCrossDuplicates: false,
    throttle: undefined,
    userNames: 'typed',
  },
  {
    id: 'outlook',
    name: 'Outlook.com and Microsoft 365',
    available: false,
    unavailableReason:
      'Microsoft no longer lets programs sign in to Outlook.com, Hotmail or Microsoft 365 mailboxes with a password over IMAP (Outlook.com since September 16, 2024, Microsoft 365 for all organizations since early 2023). This form can only use a password, so it cannot copy these accounts.',
    host: 'outlook.office365.com',
    port: 993,
    security: 'ssl',
    usernameLabel: 'Email address',
    passwordLabel: 'Password',
    steps: [],
    notes: [
      'If your mailcow administrator has set up an OAuth sync source for Microsoft 365, mailcow can copy the mailbox from its own Sync jobs page, which signs in through Microsoft.',
      'Your contacts and calendar can still be moved below, from exported files.',
    ],
    links: [
      { label: 'Microsoft: Outlook.com basic authentication ends', url: 'https://support.microsoft.com/en-US/Support/known-issues/modern-authentication-methods-now-needed-to-continue-syncing-outlook-email-in-non-microsoft-email-ap' },
      { label: 'Microsoft: basic authentication in Exchange Online', url: 'https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/deprecation-of-basic-authentication-exchange-online' },
    ],
    skipByDefault: SKIP_BY_DEFAULT,
    skipCrossDuplicates: false,
    throttle: undefined,
    userNames: 'typed',
  },
  {
    id: 'custom',
    name: 'Another IMAP server',
    available: true,
    unavailableReason: null,
    host: null,
    port: null,
    security: null,
    usernameLabel: 'User name',
    passwordLabel: 'Password',
    steps: [
      'Ask your provider for the IMAP server name, the port (993 for SSL, 143 for STARTTLS) and whether you need an app password.',
      'Enter them below with your user name (often your full email address) and password.',
    ],
    notes: ['The server must be on the public internet with a normal host name. Servers on private networks, IP addresses and single-word names are refused for safety.'],
    links: [],
    skipByDefault: SKIP_BY_DEFAULT,
    skipCrossDuplicates: false,
    throttle: undefined,
    userNames: 'typed',
  },
];

export function findPreset(id: string): Preset | undefined {
  return PRESETS.find((preset) => preset.id === id);
}

/** The preset as the browser sees it, without the server's own settings. */
export function presetView(preset: Preset): PresetView {
  const { id, name, available, unavailableReason, host, port, security, usernameLabel, passwordLabel, steps, notes, links } = preset;
  return { id, name, available, unavailableReason, host, port, security, usernameLabel, passwordLabel, steps, notes, links };
}

const SKIP_REASONS: Readonly<Record<SpecialUse, string | undefined>> = {
  all: 'This folder holds a copy of every message, so copying it would duplicate your mail.',
  important: 'This is a view of messages that also live in other folders.',
  junk: 'Spam is usually not worth keeping.',
  trash: 'Deleted mail.',
  sent: undefined,
  drafts: undefined,
  flagged: undefined,
  archive: undefined,
};

/** Why a folder with this special use is skipped unless the person ticks it, or undefined when it is not skipped by default. */
export function skipReason(preset: Preset, specialUse: SpecialUse | null): string | null {
  if (specialUse === null || !preset.skipByDefault.includes(specialUse)) return null;
  return SKIP_REASONS[specialUse] ?? null;
}
