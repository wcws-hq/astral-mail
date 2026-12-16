import type { MockHandler } from '../mock-sogo.ts';
import { exposeAction, exposeState } from '../mock-inspect.ts';
import { DIRECTORY } from './dav-users.ts';

/**
 * Shapes follow UIxJSONPreferences.m, UIxPreferences.m and UIxPreferences.wox (SOGo 5.12.13).
 * Optional server features can be switched on with environment variables when starting the mock:
 *   MOCK_NOTIFICATION=1  enables the Notification tab      MOCK_RECOVERY=1  enables password recovery
 *   MOCK_NO_SIEVE=1      hides Filters, Vacation, Forward   MOCK_NO_AUX=1    hides external account creation
 *   MOCK_SMIME=1         installs an S/MIME certificate (the Security part only exists when SOGo exposes it)
 * Saving a vacation text of MOCK-503 answers 503 and an identity with denied@ answers 403, to show error states.
 */
interface Stored {
  defaults: Record<string, unknown>;
  settings: Record<string, unknown>;
}

const TOTP_CODE = '123456';
/** SOGo fills these in with the locale's formats when the user has not chosen one (UIxJSONPreferences.m). */
const FORMAT_DEFAULTS = { SOGoShortDateFormat: '%m/%d/%Y', SOGoLongDateFormat: '%A, %B %d, %Y', SOGoTimeFormat: '%I:%M %p' };
const TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const env = process.env;
const flags = {
  notification: env['MOCK_NOTIFICATION'] === '1',
  recovery: env['MOCK_RECOVERY'] === '1',
  sieve: env['MOCK_NO_SIEVE'] !== '1',
  aux: env['MOCK_NO_AUX'] !== '1',
};

const stored: Stored = {
  defaults: {
    SOGoLanguage: 'English',
    SOGoTimeZone: 'UTC',
    SOGoLoginModule: 'Mail',
    SOGoRememberLastModule: false,
    SOGoRefreshViewCheck: 'every_minute',
    SOGoAnimationMode: 'normal',
    SOGoGravatarEnabled: 0,
    SOGoAlternateAvatar: 'none',
    SOGoTOTPEnabled: 0,
    SOGoFirstDayOfWeek: 1,
    SOGoDayStartTime: '08:00',
    SOGoDayEndTime: '18:00',
    SOGoCalendarWeekdays: ['MO', 'TU', 'WE', 'TH', 'FR'],
    SOGoBusyOffHours: 0,
    SOGoFirstWeekOfYear: 'January1',
    SOGoDefaultCalendar: 'selected',
    SOGoCalendarEventsDefaultClassification: 'PUBLIC',
    SOGoCalendarTasksDefaultClassification: 'PUBLIC',
    SOGoCalendarDefaultReminder: 'NONE',
    SOGoCalendarCategories: ['Customer', 'Calls', 'Favorites', 'Meeting', 'Ideas', 'Miscellaneous', 'Birthday'],
    SOGoCalendarCategoriesColors: { Customer: '#aaaaaa', Calls: '#2eae82', Favorites: '#eeb47f', Meeting: '#8653ed', Ideas: '#7dd9da', Miscellaneous: '#ee8fd1', Birthday: '#F00' },
    SOGoContactsCategories: ['Colleague', 'Family', 'Friend'],
    SOGoMailShowSubscribedFoldersOnly: env['MOCK_DEEPFOLDERS'] === '1' ? 1 : 0,
    SOGoMailSynchronizeOnlyDefaultFolders: 0,
    SOGoMailFetchAllUnseenCountFolders: 0,
    SOGoMailSortByThreads: 0,
    SOGoMailDisplayFullEmail: 0,
    SOGoMailHideInlineAttachments: 1,
    SOGoMailDisplayAttachmentAbove: 0,
    SOGoMailAutoMarkAsReadDelay: 0,
    SOGoMailComposeWindow: 'popup',
    SOGoMailAddOutgoingAddresses: 1,
    SOGoSelectedAddressBook: 'personal',
    SOGoMailMessageForwarding: 'inline',
    SOGoMailReplyPlacement: 'below',
    SOGoMailSignaturePlacement: 'below',
    SOGoMailUseSignatureOnNew: 1,
    SOGoMailUseSignatureOnReply: 1,
    SOGoMailUseSignatureOnForward: 1,
    SOGoMailComposeMessageType: 'html',
    SOGoMailComposeFontSize: 0,
    SOGoMailDisplayRemoteInlineImages: 'never',
    SOGoMailAutoSave: '5',
    SOGoMailLabelsColors: { $label1: ['Important', '#F00'], $label2: ['Work', '#F90'], $label3: ['Personal', '#0C0'], $label4: ['To Do', '#00F'], $label5: ['Later', '#909'] },
    SOGoPasswordRecoveryMode: 'Disabled',
    SOGoPasswordRecoveryQuestion: 'Question1',
    SOGoPasswordRecoveryQuestionAnswer: '',
    SOGoPasswordRecoverySecondaryEmail: '',
    SOGoSieveFilters: [
      { name: 'Mailing lists', active: 1, match: 'any', rules: [{ field: 'header', custom_header: 'List-Id', operator: 'contains', value: 'lists.example.test' }, { field: 'from', operator: 'contains', value: 'noreply' }], actions: [{ method: 'fileinto', argument: 'INBOX/Lists' }, { method: 'addflag', argument: 'seen' }] },
      { name: 'Big attachments', active: 0, match: 'all', rules: [{ field: 'size', operator: 'over', value: '5000' }], actions: [{ method: 'addflag', argument: 'flagged' }] },
      { name: 'Everything', active: 1, match: 'allmessages', actions: [{ method: 'keep' }] },
    ],
    Vacation: { enabled: 0, autoReplyText: '', daysBetweenResponse: 7 },
    Forward: { enabled: 0 },
    CDefaultsSize: 16777215,
    LocaleCode: 'en',
    locale: { months: ['January'], shortMonths: ['Jan'], days: ['Sunday'], shortDays: ['Sun'] },
    UserTimeZoneSecondsFromGMT: 0,
    SOGoAppointmentSendEMailNotifications: true,
    SOGoLDAPGroupExpansionEnabled: false,
    AuxiliaryMailAccounts: [
      {
        name: 'demo@example.test',
        userName: 'demo@example.test',
        serverName: 'mail.example.test',
        port: 993,
        encryption: 'ssl',
        smtpServerName: 'mail.example.test',
        smtpPort: 465,
        smtpEncryption: 'ssl',
        identities: [
          { fullName: 'Demo User', email: 'demo@example.test', signature: '<p>Best regards,<br><b>Demo User</b></p>', isDefault: true },
          { fullName: 'Demo User', email: 'alias@example.test', replyTo: 'support@example.test', signature: 'Support desk' },
          { fullName: 'Demo User', email: 'old-alias@example.test', isReadOnly: true, isDefault: false },
          ...(process.env['MOCK_SHARING'] === '1' ? [{ fullName: 'Bob Keller', email: 'bob@example.test', isReadOnly: true, isDefault: false }] : []),
        ],
        receipts: { receiptAction: 'allow', receiptNonRecipientAction: 'ask', receiptOutsideDomainAction: 'ignore', receiptAnyAction: 'send' },
        specialMailboxes: { Drafts: 'Drafts', Sent: 'Sent', Trash: 'Trash', Junk: 'Junk', Templates: 'Templates' },
        delegates: [{ uid: 'alice@example.test', cn: 'Alice Martin', c_email: 'alice@example.test' }],
      },
      {
        name: 'Work mailbox',
        serverName: 'imap.work.test',
        port: 993,
        encryption: 'ssl',
        smtpServerName: 'smtp.work.test',
        smtpPort: 587,
        smtpEncryption: 'tls',
        smtpAuth: 1,
        userName: 'demo.work',
        password: { cypher: 'c2VjcmV0', iv: 'aXY=', tag: 'dGFn' },
        identities: [{ fullName: 'Demo at Work', email: 'demo@work.test', signature: '' }],
        receipts: { receiptAction: 'ignore', receiptNonRecipientAction: 'ignore', receiptOutsideDomainAction: 'ignore', receiptAnyAction: 'ignore' },
      },
    ],
  },
  settings: {
    Calendar: { InvitationNotificationsOnCalDavDisabled: 0, PreventInvitations: 1, PreventInvitationsWhitelist: { 'alice@example.test': 'Alice Martin <alice@example.test>' } },
    Contact: {},
    // MOCK_SHARING=1: Bob made the demo user his delegate (SOGoUser.m reads settings.Mail.DelegateFrom)
    Mail: { ExpandedFolders: ['/0'], ...(process.env['MOCK_SHARING'] === '1' ? { DelegateFrom: ['bob@example.test'] } : {}) },
  },
};

exposeState('preferences', () => stored);

let externalSieveActive = true;
/**
 * For the end-to-end suite: whether a Sieve script that SOGo did not write is active (a save with
 * hasActiveExternalSieveScripts false turns it off), and a way to put it back so a scenario starts from either state.
 */
exposeState('sieve', () => ({ externalScriptActive: externalSieveActive }));
exposeAction('external-sieve', (body) => {
  externalSieveActive = body['active'] !== false;
  return { externalScriptActive: externalSieveActive };
});

if (env['MOCK_SMIME'] === '1') {
  const main = (stored.defaults['AuxiliaryMailAccounts'] as { security?: unknown }[])[0];
  if (main) main.security = { hasCertificate: true, alwaysSign: 1, alwaysEncrypt: 0 };
}

const MAILBOXES = [
  { path: 'INBOX', name: 'INBOX', type: 'inbox', sievePath: 'INBOX', flags: [], subscribed: true, children: [
    { path: 'INBOX/Lists', name: 'Lists', type: 'folder', sievePath: 'INBOX/Lists', flags: [], subscribed: true, children: [] },
    { path: 'INBOX/Clients', name: 'Clients', type: 'folder', sievePath: 'INBOX/Clients', flags: [], subscribed: true, children: [] },
  ] },
  { path: 'Drafts', name: 'Drafts', type: 'draft', sievePath: 'Drafts', flags: [], subscribed: true, children: [] },
  { path: 'Sent', name: 'Sent', type: 'sent', sievePath: 'Sent', flags: [], subscribed: true, children: [] },
  { path: 'Junk', name: 'Junk', type: 'junk', sievePath: 'Junk', flags: [], subscribed: true, children: [] },
  { path: 'Trash', name: 'Trash', type: 'trash', sievePath: 'Trash', flags: [], subscribed: true, children: [] },
];

type Option = readonly [value: string, label: string];

function select(model: string, options: readonly Option[]): string {
  const items = options.map(([value, label]) => `<md-option value="${value}">${label}</md-option>`).join('\n');
  return `<md-select ng-model="app.preferences.defaults.${model}">\n${items}\n</md-select>`;
}

function grid(model: string, tiles: readonly Option[]): string {
  return `<md-grid-list md-cols="7" ng-model="app.preferences.defaults.${model}">${tiles.map(([value, label]) => `<md-grid-tile value="${value}">${label}</md-grid-tile>`).join('')}</md-grid-list>`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ICAL_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const HOURS = Array.from({ length: 24 }, (_, hour): Option => [`${String(hour).padStart(2, '0')}:00`, `${String(hour).padStart(2, '0')}:00`]);
const FONT_SIZES = ['8', '9', '10', '11', '12', '13', '14', '16', '18', '20', '22', '24'].map((size): Option => [size, `${size} px`]);

function preferencesPage(): string {
  const aux = flags.aux ? '<md-button ng-click="app.addMailAccount($event, preferencesForm)"></md-button>' : '';
  const tabs = [
    flags.sieve ? '<md-tab id="mailFiltersTab"></md-tab>' : '',
    flags.sieve ? '<md-tab id="mailVacationTab"></md-tab>' : '',
    flags.sieve ? '<md-tab id="mailForwardTab"></md-tab>' : '',
    flags.notification ? '<md-tab id="mailNotificationTab"></md-tab>' : '',
  ].join('\n');
  const recovery = flags.recovery
    ? select('SOGoPasswordRecoveryMode', [['Disabled', 'Disabled'], ['SecretQuestion', 'Secret question'], ['SecondaryEmail', 'Secondary email']]) +
      select('SOGoPasswordRecoveryQuestion', [['Question1', 'Name of your first pet?'], ['Question2', 'Street you grew up on?'], ['Question3', 'First school?']])
    : '';
  return `<!DOCTYPE html><html><body><main ui-view="preferences"></main>
<script type="text/javascript">
    var mailCustomFromEnabled = true;
    var forwardEnabled = ${String(flags.sieve)};
    var notificationEnabled = ${String(flags.notification)};
    var vacationEnabled = ${String(flags.sieve)};
    var timeZonesList = ["Africa/Cairo","America/New_York","Asia/Tokyo","Europe/Berlin","Europe/London","UTC"];
    var defaultEmailAddresses = ["demo@example.test","alias@example.test","old-alias@example.test"];
    var defaultCalendarCategories = {"Customer":"#aaaaaa","Calls":"#2eae82","Meeting":"#8653ed"};
    var defaultContactsCategories = ["Colleague","Family","Friend"];
    var forwardConstraints = 3;
    var forwardConstraintsDomains = ["partner.example.org"];
     var sieveCapabilities = ["fileinto","reject","imap4flags","regex","body","variables","vacation","date","relational","enotify"];
</script>
<script type="text/ng-template" id="generalPreferences.html">
  <input type="text" ng-readonly="true" value="5.12.13"/>
  ${select('SOGoLanguage', [['English', 'English <small>en</small>'], ['French', 'Fran&ccedil;ais <small>fr</small>'], ['German', 'Deutsch <small>de</small>']])}
  ${select('SOGoShortDateFormat', [['default', 'Default (11/13/2026)'], ['%m/%d/%Y', '11/13/2026'], ['%d/%m/%Y', '13/11/2026'], ['%Y-%m-%d', '2026-11-13']])}
  ${select('SOGoLongDateFormat', [['default', 'Default (Friday, November 13, 2026)'], ['%A, %B %d, %Y', 'Friday, November 13, 2026'], ['%d %B %Y', '13 November 2026']])}
  ${select('SOGoTimeFormat', [['default', 'Default (3:42 PM)'], ['%H:%M', '15:42'], ['%I:%M %p', '03:42 PM']])}
  ${select('SOGoLoginModule', [['Last', 'Last used'], ['Contacts', 'Contacts'], ['Calendar', 'Calendar'], ['Mail', 'Mail']])}
  ${select('SOGoRefreshViewCheck', [['manually', 'Manually'], ['every_minute', 'Every minute'], ['every_2_minutes', 'Every 2 minutes'], ['every_5_minutes', 'Every 5 minutes'], ['every_10_minutes', 'Every 10 minutes'], ['every_20_minutes', 'Every 20 minutes'], ['every_30_minutes', 'Every 30 minutes'], ['once_per_hour', 'Once per hour']])}
  <md-checkbox ng-model="app.preferences.defaults.SOGoGravatarEnabled"></md-checkbox>
  ${select('SOGoAlternateAvatar', [['none', 'None'], ['identicon', 'Identicon'], ['monsterid', 'Monster'], ['wavatar', 'Wavatar'], ['retro', 'Retro']])}
  <md-checkbox ng-model="app.preferences.defaults.SOGoTOTPEnabled"></md-checkbox>
  <sg-qr-code text="${TOTP_SECRET}" />
  ${recovery}
</script>
<script type="text/ng-template" id="calendarsPreferences.html">
  ${select('SOGoFirstDayOfWeek', DAYS.map((day, index): Option => [String(index), day]))}
  ${select('SOGoDayStartTime', HOURS)}
  ${select('SOGoDayEndTime', HOURS)}
  ${grid('SOGoCalendarWeekdays', SHORT_DAYS.map((day, index): Option => [ICAL_DAYS[index] ?? '', day]))}
  ${select('SOGoFirstWeekOfYear', [['January1', 'Week starts on January 1st'], ['First4DayWeek', 'First week with at least four days'], ['FirstFullWeek', 'First full week']])}
  ${select('SOGoDefaultCalendar', [['selected', 'Selected calendar'], ['personal', 'Personal calendar'], ['first', 'First enabled calendar']])}
  ${select('SOGoCalendarEventsDefaultClassification', [['PUBLIC', 'Public'], ['CONFIDENTIAL', 'Confidential'], ['PRIVATE', 'Private']])}
  ${select('SOGoCalendarTasksDefaultClassification', [['PUBLIC', 'Public'], ['CONFIDENTIAL', 'Confidential'], ['PRIVATE', 'Private']])}
  ${select('SOGoCalendarDefaultReminder', [['NONE', 'None'], ['-PT5M', '5 minutes before'], ['-PT10M', '10 minutes before'], ['-PT15M', '15 minutes before'], ['-PT30M', '30 minutes before'], ['-PT1H', '1 hour before'], ['-P1D', '1 day before'], ['-P1W', '1 week before']])}
</script>
<script type="text/ng-template" id="mailerPreferences.html">
  <md-checkbox ng-model="app.preferences.defaults.SOGoMailShowSubscribedFoldersOnly"></md-checkbox>
  <md-checkbox ng-model="app.preferences.defaults.SOGoMailSynchronizeOnlyDefaultFolders"></md-checkbox>
  ${select('SOGoSelectedAddressBook', [['personal', 'Personal Address Book'], ['collected', 'Collected Address Book']])}
  ${select('SOGoMailComposeWindow', [['inline', 'Inside current window'], ['popup', 'In a popup window']])}
  ${select('SOGoMailMessageForwarding', [['inline', 'Inline'], ['attached', 'As attachment']])}
  ${select('SOGoMailReplyPlacement', [['above', 'Start my reply above the quote'], ['below', 'Start my reply below the quote']])}
  ${select('SOGoMailSignaturePlacement', [['above', 'Above the quote'], ['below', 'Below the reply']])}
  ${select('SOGoMailComposeMessageType', [['text', 'Plain text'], ['html', 'HTML']])}
  ${select('SOGoMailComposeFontSize', FONT_SIZES)}
  ${select('SOGoMailDisplayRemoteInlineImages', [['never', 'Never'], ['always', 'Always']])}
  ${tabs}
  ${aux}
  ${select('Vacation.daysBetweenResponse', [['1', '1'], ['2', '2'], ['3', '3'], ['5', '5'], ['7', '7'], ['14', '14'], ['21', '21'], ['30', '30']])}
  ${grid('Vacation.days', SHORT_DAYS.map((day, index): Option => [String(index), day]))}
  <md-checkbox ng-model="app.preferences.defaults.Vacation.startDateEnabled"></md-checkbox>
  <p class="text-preview" md-colors="x">Sent on behalf of Example Ltd.</p>
  <textarea name="autoReplyText"></textarea>
  <p class="text-preview">This message was generated automatically.</p>
</script></body></html>`;
}

function describeCertificate(): unknown {
  return { emails: ['demo@example.test'], subject: [['Common Name', 'Demo User'], ['Organization', 'Example Ltd']], issuer: [['Common Name', 'Example CA'], ['Country', 'DE']] };
}

function applyServerRules(body: Stored): { status: number; text?: string; message?: string } | null {
  const defaults = body.defaults;
  const vacation = defaults['Vacation'] as { autoReplyText?: string } | undefined;
  if (vacation?.autoReplyText === 'MOCK-503') return { status: 503, message: 'Service temporarily unavailable' };
  const accounts = defaults['AuxiliaryMailAccounts'] as { identities?: { email: string }[] }[] | undefined;
  if (accounts?.[0]?.identities?.some((identity) => identity.email.startsWith('denied@'))) return { status: 403, text: 'Invalid operation' };
  if (defaults['SOGoTOTPEnabled'] === 1 && stored.defaults['SOGoTOTPEnabled'] !== 1 && defaults['totpVerificationCode'] !== TOTP_CODE) {
    return { status: 485, message: 'Invalid TOTP verification code' };
  }
  return null;
}

/** UIxPreferences.m _updateAuxiliaryAccount: an account saved without a password keeps the one stored for the same server and user. */
function keepStoredPasswords(defaults: Record<string, unknown>): void {
  const previous = (stored.defaults['AuxiliaryMailAccounts'] as Record<string, unknown>[] | undefined) ?? [];
  const accounts = (defaults['AuxiliaryMailAccounts'] as Record<string, unknown>[] | undefined) ?? [];
  accounts.forEach((account, index) => {
    if (index === 0 || account['password'] !== undefined) return;
    const old = previous.slice(1).find((candidate) => candidate['serverName'] === account['serverName'] && candidate['userName'] === account['userName']);
    if (old?.['password'] !== undefined) account['password'] = old['password'];
  });
}

interface IdentityHolder {
  identities?: { email?: string; isReadOnly?: boolean }[];
}

/**
 * SOGoUser.m adds the addresses a user cannot edit to the main account every time the defaults are read, and a client
 * never sends them back (Preferences.service.js $omit drops read-only identities), so a save must not lose them.
 */
function keepReadOnlyIdentities(defaults: Record<string, unknown>): void {
  const previous = (stored.defaults['AuxiliaryMailAccounts'] as IdentityHolder[] | undefined)?.[0]?.identities ?? [];
  const sent = (defaults['AuxiliaryMailAccounts'] as IdentityHolder[] | undefined)?.[0]?.identities;
  if (!sent) return;
  const emails = new Set(sent.map((identity) => identity.email));
  sent.push(...previous.filter((identity) => identity.isReadOnly === true && !emails.has(identity.email)));
}

function normalise(body: Stored): void {
  const defaults = body.defaults;
  if (defaults['SOGoLoginModule'] === 'Last') {
    defaults['SOGoRememberLastModule'] = true;
    defaults['SOGoLoginModule'] = stored.defaults['SOGoLoginModule'];
  } else defaults['SOGoRememberLastModule'] = false;
  for (const key of Object.keys(FORMAT_DEFAULTS)) if (defaults[key] === 'default') Reflect.deleteProperty(defaults, key);
  delete defaults['totpVerificationCode'];
  const labels = defaults['SOGoMailLabelsColors'] as Record<string, unknown> | undefined;
  if (labels) defaults['SOGoMailLabelsColors'] = Object.fromEntries(Object.entries(labels).map(([key, value]) => [key.toLowerCase(), value]));
  keepStoredPasswords(defaults);
  keepReadOnlyIdentities(defaults);
  if (defaults['hasActiveExternalSieveScripts'] === false) externalSieveActive = false;
  delete defaults['hasActiveExternalSieveScripts'];
}

/** The saved Sieve filters, so the mail mock can apply their flag actions to mail it delivers (as the real script would). */
export const storedFilters = (): unknown => stored.defaults['SOGoSieveFilters'];

/** SOGoMailShowSubscribedFoldersOnly: the folder list leaves out folders the user is not subscribed to. */
export const showSubscribedOnly = (): boolean => Number(stored.defaults['SOGoMailShowSubscribedFoldersOnly']) === 1;

/** SOGoMailComposeMessageType: a new draft is HTML unless the person chose plain text (UIxMailEditor.m). */
export const composesHtml = (): boolean => stored.defaults['SOGoMailComposeMessageType'] !== 'text';

/** SOGoMailAutoMarkAsReadDelay is 0: SOGo itself marks a message read while it serves it (UIxMailView.m viewAction). */
export const marksReadOnView = (): boolean => Number(stored.defaults['SOGoMailAutoMarkAsReadDelay']) === 0;

/** What saveFoldersState stores (UIxMailMainFrame.m): the ids of the expanded folders, kept in settings.Mail.ExpandedFolders. */
export function saveExpandedFolders(expanded: string[]): void {
  const mail = (stored.settings['Mail'] ?? {}) as Record<string, unknown>;
  stored.settings['Mail'] = { ...mail, ExpandedFolders: expanded };
}

export const handle: MockHandler = async (req, res, ctx, url) => {
  const [first, second, third] = ctx.segments;
  if (req.method === 'GET' && first === 'Preferences' && second === undefined) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(preferencesPage());
    return true;
  }
  if ((req.method === 'GET' && first === 'jsonDefaults') || (req.method === 'POST' && first === 'Preferences' && second === 'jsonDefaults')) {
    ctx.json(200, { ...FORMAT_DEFAULTS, ...stored.defaults });
    return true;
  }
  if (req.method === 'GET' && first === 'jsonSettings') {
    ctx.json(200, stored.settings);
    return true;
  }
  if (req.method === 'GET' && first === 'activeExternalSieveScripts') {
    ctx.empty(externalSieveActive ? 204 : 404);
    return true;
  }
  if (req.method === 'POST' && first === 'Preferences' && second === 'save') {
    const body = JSON.parse((await ctx.readBody()) || '{}') as Partial<Stored>;
    const next: Stored = { defaults: body.defaults ?? stored.defaults, settings: body.settings ?? stored.settings };
    const failure = applyServerRules(next);
    if (failure?.text !== undefined) {
      res.writeHead(failure.status, { 'content-type': 'text/plain' }).end(failure.text);
      return true;
    }
    if (failure) {
      ctx.json(failure.status, { message: failure.message });
      return true;
    }
    normalise(next);
    stored.defaults = next.defaults;
    stored.settings = next.settings;
    ctx.empty(200);
    return true;
  }
  if (first === 'Mail' && second === '0' && req.method === 'GET') {
    const account = (stored.defaults['AuxiliaryMailAccounts'] as { delegates: { uid: string }[]; security?: unknown }[])[0];
    if (third === 'viewAll') {
      ctx.json(200, { mailboxes: MAILBOXES });
      return true;
    }
    if (account && third === 'addDelegate') {
      const uid = url.searchParams.get('uid') ?? '';
      const user = DIRECTORY.find((candidate) => candidate.uid === uid);
      if (user && !account.delegates.some((delegate) => delegate.uid === uid)) account.delegates.push({ uid, cn: user.cn, c_email: user.c_email } as never);
      ctx.empty(204);
      return true;
    }
    if (account && third === 'removeDelegate') {
      account.delegates = account.delegates.filter((delegate) => delegate.uid !== url.searchParams.get('uid'));
      ctx.empty(204);
      return true;
    }
    if (account && third === 'certificate') {
      if (account.security) ctx.json(200, describeCertificate());
      else ctx.json(404, { message: 'No certificate associated to account.' });
      return true;
    }
    if (account && third === 'removeCertificate') {
      account.security = undefined;
      ctx.empty(204);
      return true;
    }
  }
  if (first === 'Mail' && second === '0' && third === 'importCertificate' && req.method === 'POST') {
    await ctx.readBody();
    const account = (stored.defaults['AuxiliaryMailAccounts'] as { security?: unknown }[])[0];
    if (account) account.security = { hasCertificate: true, alwaysSign: 0, alwaysEncrypt: 0 };
    ctx.json(200, describeCertificate());
    return true;
  }
  return false;
};
