import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyCalendar, applyContacts, buildCalendarModel, buildContactsModel, parseWhitelist, validateCalendar, validateNames } from '../../web/js/views/settings/model/calendar.js';
import {
  applyExternalAccounts, applyMainAccount, buildExternalAccounts, buildMainAccountModel, externalAccountPayload, newExternalAccount, toggleDefaultIdentity,
  validateExternalAccount, validateIdentities,
} from '../../web/js/views/settings/model/accounts.js';
import { applyFilters, buildFiltersModel, coerceRule, fieldChoices, filterHasErrors, methodChoices, moveItem, newFilter, operatorChoices, validateFilter } from '../../web/js/views/settings/model/filters.js';
import {
  applyForward, applyNotification, buildForwardModel, buildNotificationModel, describeForwardConstraint, validateForward, validateForwardAddress,
} from '../../web/js/views/settings/model/forward.js';
import { applyGeneral, buildGeneralModel, totpUri, validateGeneral } from '../../web/js/views/settings/model/general.js';
import { encodeImapName } from '../../web/js/views/settings/model/imap-utf7.js';
import { applyLabels, buildLabelsModel, normalizeLabelKey, validateLabels } from '../../web/js/views/settings/model/labels.js';
import { applyMail, buildMailModel, validateMail } from '../../web/js/views/settings/model/mail.js';
import { encodeQr, qrSvg } from '../../web/js/views/settings/model/qr.js';
import { buildSavePayload, describeSaveError, finalizeDefaults, saveBase } from '../../web/js/views/settings/model/save.js';
import { decodeEntities, parseOptionLists, parsePreferencesPage, parseScriptVariables } from '../../web/js/views/settings/model/server-info.js';
import { clone, getPath, isEmail, setPath, splitAddresses, toInt, truthy, uniqueAddresses } from '../../web/js/views/settings/model/util.js';
import { applyVacation, buildVacationModel, dateStringToEpoch, epochToDateString, validateVacation } from '../../web/js/views/settings/model/vacation.js';

const PAGE = `<html><script type="text/javascript">
    var mailCustomFromEnabled = true;
    var forwardEnabled = true;
    var vacationEnabled = true;
    var timeZonesList = ["Europe/Berlin","UTC"];
    var defaultEmailAddresses = ["demo@example.test","alias@example.test"];
    var defaultCalendarCategories = {"Meeting":"#8653ed"};
    var defaultContactsCategories = ["Friend"];
    var forwardConstraints = 1;
    var forwardConstraintsDomains = [];
     var sieveCapabilities = ["fileinto","imap4flags","regex","body"];
  </script>
  <script type="text/ng-template" id="generalPreferences.html">
    <input type="text" ng-readonly="true" value="5.12.13"/>
    <md-select ng-model="app.preferences.defaults.SOGoLanguage" ng-change="x()">
      <md-option value="English">English <small md-colors="x">en</small></md-option>
      <md-option value="French">Fran&ccedil;ais &amp; co <small>fr</small></md-option>
    </md-select>
    <md-checkbox ng-model="app.preferences.defaults.SOGoGravatarEnabled"></md-checkbox>
    <md-checkbox ng-model="app.preferences.defaults.SOGoTOTPEnabled"></md-checkbox>
    <sg-qr-code text="JBSWY3DPEHPK3PXP" />
    <md-select ng-model="app.preferences.defaults.Vacation.daysBetweenResponse">
      <md-option value="0"><i>Always</i></md-option><md-option value="7">7</md-option>
    </md-select>
    <md-grid-list md-cols="7" ng-model="app.preferences.defaults.SOGoCalendarWeekdays">
      <md-grid-tile value="MO">Mon</md-grid-tile><md-grid-tile value="TU">Tue</md-grid-tile>
    </md-grid-list>
    <md-tab id="mailFiltersTab"></md-tab><md-tab id="mailVacationTab"></md-tab><md-tab id="mailForwardTab"></md-tab>
    <p class="text-preview" md-colors="x">Header note</p>
    <textarea name="autoReplyText"></textarea>
    <p class="text-preview">Footer note</p>
    <md-button ng-click="app.addMailAccount($event, preferencesForm)"></md-button>
  </script></html>`;

const INFO = parsePreferencesPage(PAGE);

function sampleDefaults() {
  return {
    SOGoLanguage: 'English',
    SOGoTimeZone: 'Europe/Berlin',
    SOGoShortDateFormat: 'default',
    SOGoLongDateFormat: 'default',
    SOGoTimeFormat: 'default',
    SOGoLoginModule: 'Mail',
    SOGoRefreshViewCheck: 'every_minute',
    SOGoAnimationMode: 'normal',
    SOGoTOTPEnabled: 0,
    SOGoDayStartTime: '08:00',
    SOGoDayEndTime: '18:00',
    SOGoFirstDayOfWeek: 1,
    SOGoCalendarWeekdays: ['MO', 'TU'],
    SOGoCalendarCategories: ['Meeting', 'Calls'],
    SOGoCalendarCategoriesColors: { Meeting: '#8653ed', Calls: '#2eae82' },
    SOGoContactsCategories: ['Friend'],
    SOGoMailAutoMarkAsReadDelay: -1,
    SOGoMailComposeFontSize: 0,
    SOGoMailAutoSave: 'never',
    SOGoMailComposeWindow: 'popup',
    SOGoMailLabelsColors: { $label1: ['Important', '#F00'] },
    SOGoSieveFilters: [{ name: 'Lists', active: 1, match: 'all', rules: [{ field: 'from', operator: 'contains', value: 'list' }], actions: [{ method: 'stop' }] }],
    Vacation: { enabled: 1, autoReplyText: 'Away', daysBetweenResponse: 7, autoReplyEmailAddresses: 'a@x.test, b@x.test' },
    Forward: { enabled: 0 },
    CDefaultsSize: 16777215,
    locale: { months: [] },
    AuxiliaryMailAccounts: [
      {
        name: 'demo@example.test',
        identities: [
          { fullName: 'Demo', email: 'demo@example.test', signature: 'Hi', isDefault: true },
          { fullName: 'Demo', email: 'alias@example.test', isReadOnly: true, isDefault: false },
        ],
        receipts: { receiptAction: 'ignore', receiptNonRecipientAction: 'ignore', receiptOutsideDomainAction: 'ignore', receiptAnyAction: 'ignore' },
        delegates: [{ uid: 'boss', cn: 'The Boss', c_email: 'boss@example.test' }],
      },
      { name: 'Work', serverName: 'imap.work.test', port: 993, encryption: 'ssl', userName: 'me', password: { cypher: 'x', iv: 'y', tag: 'z' }, identities: [{ fullName: 'Me', email: 'me@work.test' }] },
    ],
  };
}

describe('util', () => {
  it('converts SOGo flags and numbers', () => {
    assert.equal(truthy('0'), false);
    assert.equal(truthy(1), true);
    assert.equal(truthy('false'), false);
    assert.equal(toInt('12px', 3), 12);
    assert.equal(toInt('never', 5), 5);
  });

  it('validates and splits addresses', () => {
    assert.equal(isEmail('a@b.co'), true);
    assert.equal(isEmail('a@b'), false);
    assert.deepEqual(splitAddresses('a@b.co, c@d.co;e@f.co  g@h.co'), ['a@b.co', 'c@d.co', 'e@f.co', 'g@h.co']);
    assert.deepEqual(uniqueAddresses(['A@b.co', 'a@b.co', 'c@d.co']), ['A@b.co', 'c@d.co']);
  });

  it('reads and writes dotted paths', () => {
    const target = { a: { b: [1, 2] } };
    assert.equal(getPath(target, 'a.b.1'), 2);
    setPath(target, 'a.c.d', 5);
    assert.equal(target.a.c.d, 5);
    assert.equal(getPath(target, 'x.y'), undefined);
    assert.deepEqual(clone(target), target);
  });
});

describe('server page parsing', () => {
  it('reads script variables and ignores non JSON lines', () => {
    const vars = parseScriptVariables('  var a = true;\n var b = "x";\n var c = function () {};');
    assert.deepEqual(vars, { a: true, b: 'x' });
  });

  it('decodes entities', () => {
    assert.equal(decodeEntities('a &amp; b &lt;c&gt; &#233; &#x41; &unknown;'), 'a & b <c> é A &unknown;');
  });

  it('collects option lists and weekday grids by preference key', () => {
    const options = parseOptionLists(PAGE);
    assert.deepEqual(options.SOGoLanguage, [
      { value: 'English', label: 'English' },
      { value: 'French', label: 'Fran&ccedil;ais & co' },
    ]);
    assert.deepEqual(options['Vacation.daysBetweenResponse'].map((item) => item.value), ['0', '7']);
    assert.deepEqual(options.SOGoCalendarWeekdays, [{ value: 'MO', label: 'Mon' }, { value: 'TU', label: 'Tue' }]);
  });

  it('detects flags, secrets and notes', () => {
    assert.equal(INFO.version, '5.12.13');
    assert.equal(INFO.mailCustomFromEnabled, true);
    assert.deepEqual(INFO.timeZones, ['Europe/Berlin', 'UTC']);
    assert.deepEqual(INFO.sieveCapabilities, ['fileinto', 'imap4flags', 'regex', 'body']);
    assert.equal(INFO.forwardConstraints, 1);
    assert.equal(INFO.features.gravatar, true);
    assert.equal(INFO.features.totp, true);
    assert.equal(INFO.features.sieve, true);
    assert.equal(INFO.features.vacation, true);
    assert.equal(INFO.features.forward, true);
    assert.equal(INFO.features.notification, false);
    assert.equal(INFO.features.passwordRecovery, false);
    assert.equal(INFO.features.auxiliaryAccountCreation, true);
    assert.equal(INFO.totpSecret, 'JBSWY3DPEHPK3PXP');
    assert.equal(INFO.vacationHeader, 'Header note');
    assert.equal(INFO.vacationFooter, 'Footer note');
  });
});

describe('general', () => {
  it('folds the remember-last-module flag into the module choice and back', () => {
    const defaults = { ...sampleDefaults(), SOGoRememberLastModule: 1 };
    const model = buildGeneralModel(defaults);
    assert.equal(model.loginModule, 'Last');
    const out = applyGeneral(clone(defaults), model, INFO.features);
    assert.equal(out.SOGoLoginModule, 'Last');
    assert.equal(out.SOGoRememberLastModule, true);
    model.loginModule = 'Calendar';
    assert.equal(applyGeneral(clone(defaults), model, INFO.features).SOGoRememberLastModule, false);
  });

  it('requires the verification code only when enabling two-factor authentication', () => {
    const model = buildGeneralModel(sampleDefaults());
    model.totpEnabled = true;
    assert.ok(validateGeneral(model, INFO, false).totpVerificationCode);
    model.totpVerificationCode = '123456';
    assert.deepEqual(validateGeneral(model, INFO, false), {});
    assert.deepEqual(validateGeneral({ ...model, totpVerificationCode: '' }, INFO, true), {});
    const out = applyGeneral(sampleDefaults(), model, INFO.features);
    assert.equal(out.SOGoTOTPEnabled, 1);
    assert.equal(out.totpVerificationCode, '123456');
  });

  it('does not touch keys of features the server does not offer', () => {
    const defaults = { ...sampleDefaults(), SOGoGravatarEnabled: 1, SOGoAlternateAvatar: 'retro' };
    const model = { ...buildGeneralModel(defaults), gravatarEnabled: false };
    const out = applyGeneral(clone(defaults), model, { ...INFO.features, gravatar: false });
    assert.equal(out.SOGoGravatarEnabled, 1);
    assert.equal(out.SOGoAlternateAvatar, 'retro');
  });

  it('validates the time zone against the server list', () => {
    const model = buildGeneralModel(sampleDefaults());
    assert.deepEqual(validateGeneral(model, INFO, false), {});
    model.timeZone = 'Mars/Olympus';
    assert.ok(validateGeneral(model, INFO, false).timeZone);
  });

  it('builds the otpauth URI SOGo encodes', () => {
    assert.equal(totpUri('ABC===', 'me@x.test'), 'otpauth://totp/SOGo:me@x.test?secret=ABC&issuer=SOGo');
  });
});

describe('calendar and contacts', () => {
  it('round-trips categories with colours and the whitelist', () => {
    const defaults = sampleDefaults();
    const settings = { Calendar: { PreventInvitations: 1, PreventInvitationsWhitelist: { u1: 'Ann Lee <ann@x.test>' }, ReloadWebCalendars: true }, Mail: { a: 1 } };
    const model = buildCalendarModel(defaults, settings);
    assert.deepEqual(model.whitelist, [{ uid: 'u1', name: 'Ann Lee', email: 'ann@x.test' }]);
    assert.equal(model.categories[1].color, '#2eae82');
    const nextDefaults = clone(defaults);
    const nextSettings = clone(settings);
    model.firstDayOfWeek = '0';
    applyCalendar(nextDefaults, nextSettings, model);
    assert.equal(nextDefaults.SOGoFirstDayOfWeek, 0);
    assert.deepEqual(nextDefaults.SOGoCalendarCategoriesColors, defaults.SOGoCalendarCategoriesColors);
    assert.deepEqual(nextSettings.Calendar.PreventInvitationsWhitelist, { u1: 'Ann Lee <ann@x.test>' });
    assert.equal(nextSettings.Calendar.ReloadWebCalendars, true);
    assert.deepEqual(nextSettings.Mail, { a: 1 });
    const untouched = { ...nextDefaults, SOGoFirstDayOfWeek: defaults.SOGoFirstDayOfWeek };
    assert.deepEqual(untouched, { ...defaults, SOGoBusyOffHours: 0, SOGoFirstWeekOfYear: 'January1', SOGoDefaultCalendar: 'selected', SOGoCalendarEventsDefaultClassification: 'PUBLIC', SOGoCalendarTasksDefaultClassification: 'PUBLIC', SOGoCalendarDefaultReminder: 'NONE' });
  });

  it('parses odd whitelist values without throwing', () => {
    assert.deepEqual(parseWhitelist({ x: 'plain' }), [{ uid: 'x', name: 'plain', email: '' }]);
    assert.deepEqual(parseWhitelist(undefined), []);
  });

  it('flags empty and duplicate names', () => {
    assert.deepEqual(validateNames(['A', 'a ', '', 'A'], 'c'), { 'c.2': 'Enter a name.', 'c.3': 'Duplicate name.' });
    const model = buildCalendarModel(sampleDefaults(), {});
    model.weekdays = [];
    assert.ok(validateCalendar(model).weekdays);
  });

  it('edits contact categories', () => {
    const defaults = sampleDefaults();
    const model = buildContactsModel(defaults);
    model.categories.push('Client ');
    applyContacts(defaults, model);
    assert.deepEqual(defaults.SOGoContactsCategories, ['Friend', 'Client']);
  });
});

describe('mail', () => {
  it('encodes label keys like the server', () => {
    assert.equal(encodeImapName('a&b'), 'a&-b');
    assert.equal(encodeImapName('Résumé'), 'R&AOk-sum&AOk-');
    assert.equal(normalizeLabelKey(' $Label1 '), '$label1');
    assert.equal(normalizeLabelKey('Éa'), '&amk-a');
  });

  it('maps auto mark as read to -1, 0 and a delay', () => {
    const defaults = sampleDefaults();
    const model = buildMailModel(defaults);
    assert.equal(model.autoMarkRead.enabled, false);
    model.autoMarkRead.enabled = true;
    model.autoMarkRead.mode = 'delay';
    model.autoMarkRead.delay = 8;
    applyMail(defaults, model, INFO.features);
    assert.equal(defaults.SOGoMailAutoMarkAsReadDelay, 8);
    model.autoMarkRead.mode = 'immediate';
    applyMail(defaults, model, INFO.features);
    assert.equal(defaults.SOGoMailAutoMarkAsReadDelay, 0);
    model.autoMarkRead.enabled = false;
    applyMail(defaults, model, INFO.features);
    assert.equal(defaults.SOGoMailAutoMarkAsReadDelay, -1);
  });

  it('removes the compose window key when disabled and zeroes the font size', () => {
    const defaults = sampleDefaults();
    const model = buildMailModel(defaults);
    model.composeWindowEnabled = false;
    applyMail(defaults, model, INFO.features);
    assert.equal('SOGoMailComposeWindow' in defaults, false);
    assert.equal(defaults.SOGoMailComposeFontSize, 0);
    assert.equal(defaults.SOGoMailAutoSave, 0);
  });

  it('keeps labels as {key: [name, colour]} and validates keys', () => {
    const defaults = sampleDefaults();
    const model = buildLabelsModel(defaults);
    assert.deepEqual(model.labels, [{ key: '$label1', name: 'Important', color: '#F00' }]);
    model.labels.push({ key: 'Work', name: 'Work', color: '#00ff00' });
    applyLabels(defaults, model);
    assert.deepEqual(defaults.SOGoMailLabelsColors, { $label1: ['Important', '#F00'], work: ['Work', '#00ff00'] });
    model.labels.push({ key: 'WORK', name: 'Dup', color: '#000000' }, { key: 'bad key', name: 'x', color: '#000000' }, { key: '_$x', name: 'x', color: '#000000' });
    const errors = validateLabels(model);
    assert.equal(errors['labels.2.key'], 'Duplicate label key.');
    assert.equal(errors['labels.3.key'], 'Invalid label key.');
    assert.equal(errors['labels.4.key'], 'Invalid label key.');
  });

  it('does not write labels from the mail model', () => {
    const defaults = sampleDefaults();
    const before = JSON.stringify(defaults.SOGoMailLabelsColors);
    applyMail(defaults, buildMailModel(defaults), INFO.features);
    assert.equal(JSON.stringify(defaults.SOGoMailLabelsColors), before);
  });

  it('leaves the EAS option alone when the server does not offer it', () => {
    const defaults = { ...sampleDefaults(), SOGoMailSynchronizeOnlyDefaultFolders: 1 };
    const model = { ...buildMailModel(defaults), synchronizeOnlyDefaultFolders: false };
    applyMail(defaults, model, { eas: false });
    assert.equal(defaults.SOGoMailSynchronizeOnlyDefaultFolders, 1);
  });
});

describe('accounts and identities', () => {
  it('hides read-only identities and drops them on save', () => {
    const defaults = sampleDefaults();
    const model = buildMainAccountModel(defaults);
    assert.equal(model.identities.length, 1);
    assert.equal(model.readOnlyIdentityCount, 1);
    model.identities.push({ fullName: 'Second', email: 'second@example.test', replyTo: '', signature: '<b>x</b>', isDefault: false });
    model.forceDefaultIdentity = true;
    applyMainAccount(defaults, model);
    const account = defaults.AuxiliaryMailAccounts[0];
    assert.deepEqual(account.identities, [
      { email: 'demo@example.test', fullName: 'Demo', signature: 'Hi', isDefault: true },
      { email: 'second@example.test', fullName: 'Second', signature: '<b>x</b>' },
    ]);
    assert.equal(account.forceDefaultIdentity, true);
    assert.equal(account.receipts.receiptAction, 'ignore');
    model.identities[0].isDefault = false;
    applyMainAccount(defaults, model);
    assert.equal('forceDefaultIdentity' in defaults.AuxiliaryMailAccounts[0], false);
  });

  it('allows one default identity', () => {
    const list = [{ isDefault: true }, { isDefault: false }];
    toggleDefaultIdentity(list, 1);
    assert.deepEqual(list.map((item) => item.isDefault), [false, true]);
    toggleDefaultIdentity(list, 1);
    assert.deepEqual(list.map((item) => item.isDefault), [false, false]);
  });

  it('validates identities against custom From rules', () => {
    const identities = [{ fullName: '', email: 'x@other.test', replyTo: 'bad', signature: '', isDefault: false }];
    const strict = validateIdentities(identities, { customFrom: false, allowedEmails: INFO.defaultEmailAddresses, prefix: 'main' });
    assert.ok(strict['main.identities.0.fullName']);
    assert.ok(strict['main.identities.0.email']);
    assert.ok(strict['main.identities.0.replyTo']);
    const open = validateIdentities([{ ...identities[0], fullName: 'A', replyTo: '' }], { customFrom: true, allowedEmails: [], prefix: 'main' });
    assert.deepEqual(open, {});
    assert.ok(validateIdentities([], { customFrom: true, allowedEmails: [], prefix: 'main' })['main.identities']);
  });

  it('never resends a stored encrypted password', () => {
    const defaults = sampleDefaults();
    const [account] = buildExternalAccounts(defaults);
    assert.equal(account.passwordStored, true);
    assert.equal(account.password, '');
    const payload = externalAccountPayload(account);
    assert.equal('password' in payload, false);
    assert.equal(payload.port, 993);
    account.password = 'new-secret';
    assert.equal(externalAccountPayload(account).password, 'new-secret');
  });

  it('asks for the password again when the server or user changes', () => {
    const [account] = buildExternalAccounts(sampleDefaults());
    assert.deepEqual(validateExternalAccount(account, true, []), {});
    account.serverName = 'imap.other.test';
    assert.ok(validateExternalAccount(account, true, []).password);
    account.password = 'x';
    assert.deepEqual(validateExternalAccount(account, true, []), {});
  });

  it('validates a blank external account and port ranges', () => {
    const errors = validateExternalAccount({ ...newExternalAccount(), port: '70000' }, true, []);
    for (const key of ['name', 'serverName', 'userName', 'port', 'account.identities.0.fullName', 'account.identities.0.email']) assert.ok(errors[key], key);
  });

  it('writes the main account first and the external accounts after it', () => {
    const defaults = sampleDefaults();
    const externals = buildExternalAccounts(defaults);
    externals[0].name = 'Work mail';
    applyExternalAccounts(defaults, externals);
    assert.equal(defaults.AuxiliaryMailAccounts.length, 2);
    assert.equal(defaults.AuxiliaryMailAccounts[0].name, 'demo@example.test');
    assert.equal(defaults.AuxiliaryMailAccounts[1].name, 'Work mail');
    applyExternalAccounts(defaults, []);
    assert.equal(defaults.AuxiliaryMailAccounts.length, 1);
  });
});

describe('filters', () => {
  const caps = INFO.sieveCapabilities;
  const features = { forward: true, notification: false };

  it('offers fields, operators and actions by capability', () => {
    assert.ok(fieldChoices(caps).some((field) => field.value === 'body'));
    assert.equal(fieldChoices([]).some((field) => field.value === 'body'), false);
    assert.deepEqual(operatorChoices('size', caps).map((item) => item.value), ['under', 'over']);
    assert.ok(operatorChoices('from', caps).some((item) => item.value === 'regex'));
    assert.equal(operatorChoices('from', []).some((item) => item.value === 'regex'), false);
    const methods = methodChoices(caps, features).map((item) => item.value);
    assert.deepEqual(methods, ['fileinto', 'addflag', 'stop', 'keep', 'discard', 'redirect']);
    assert.equal(methodChoices([], { forward: false, notification: true }).map((item) => item.value).includes('notify'), true);
  });

  it('keeps the operator valid when the field changes', () => {
    const rule = { field: 'size', operator: 'contains', value: '1' };
    coerceRule(rule, caps);
    assert.equal(rule.operator, 'under');
    Object.assign(rule, { field: 'from', custom_header: 'X' });
    coerceRule(rule, caps);
    assert.equal(rule.operator, 'is');
    assert.equal('custom_header' in rule, false);
  });

  it('validates rules and actions', () => {
    const context = { ...INFO };
    assert.equal(filterHasErrors(validateFilter(newFilter(), context)), true);
    const ok = { name: 'Lists', match: 'all', active: 1, rules: [{ field: 'from', operator: 'contains', value: 'x' }], actions: [{ method: 'fileinto', argument: 'INBOX/Lists' }] };
    assert.equal(filterHasErrors(validateFilter(ok, context)), false);
    const header = { ...ok, rules: [{ field: 'header', operator: 'is', value: 'x' }, { field: 'size', operator: 'over', value: 'ten' }] };
    const errors = validateFilter(header, context);
    assert.ok(errors.rules[0].custom_header);
    assert.ok(errors.rules[1].value);
    const forward = { ...ok, actions: [{ method: 'redirect', argument: 'someone@elsewhere.test' }] };
    assert.match(validateFilter(forward, context).actions[0], /external/);
    assert.equal(filterHasErrors(validateFilter({ name: 'All', match: 'allmessages', actions: [{ method: 'stop' }] }, context)), false);
    assert.ok(validateFilter({ name: 'x', match: 'any', rules: [], actions: [{ method: 'keep' }] }, context).general);
  });

  it('round-trips the filter list and reorders it', () => {
    const defaults = sampleDefaults();
    const model = buildFiltersModel(defaults);
    model.filters.push(newFilter());
    moveItem(model.filters, 1, 0);
    assert.equal(model.filters[1].name, 'Lists');
    model.filters[0].active = false;
    applyFilters(defaults, model);
    assert.equal(defaults.SOGoSieveFilters[0].active, 0);
    assert.equal(defaults.SOGoSieveFilters[1].active, 1);
    assert.deepEqual(moveItem([1, 2], 0, 5), [1, 2]);
  });
});

describe('forward and notification', () => {
  it('applies the forward constraint modes', () => {
    const base = { defaultEmailAddresses: ['me@own.test'], forwardConstraintsDomains: ['partner.test'] };
    assert.equal(validateForwardAddress('x@y.test', { ...base, forwardConstraints: 0 }), null);
    assert.match(validateForwardAddress('x@y.test', { ...base, forwardConstraints: 1 }), /external/);
    assert.equal(validateForwardAddress('x@own.test', { ...base, forwardConstraints: 1 }), null);
    assert.match(validateForwardAddress('x@own.test', { ...base, forwardConstraints: 2 }), /internal/);
    assert.match(validateForwardAddress('x@y.test', { ...base, forwardConstraints: 2 }), /y\.test/);
    assert.equal(validateForwardAddress('x@partner.test', { ...base, forwardConstraints: 2 }), null);
    assert.equal(validateForwardAddress('x@partner.test', { ...base, forwardConstraints: 3 }), null);
    assert.match(validateForwardAddress('x@y.test', { ...base, forwardConstraints: 3 }), /y\.test/);
    assert.equal(describeForwardConstraint({ forwardConstraints: 0, forwardConstraintsDomains: [] }), '');
    assert.match(describeForwardConstraint({ forwardConstraints: 3, forwardConstraintsDomains: ['a.test'] }), /a\.test/);
  });

  it('validates and writes the forward settings', () => {
    const defaults = { Forward: { enabled: 1, forwardAddress: 'a@own.test, b@own.test', extra: 'kept' } };
    const model = buildForwardModel(defaults);
    assert.deepEqual(model.addresses, ['a@own.test', 'b@own.test']);
    assert.deepEqual(validateForward(model, { defaultEmailAddresses: ['me@own.test'], forwardConstraints: 0, forwardConstraintsDomains: [] }), {});
    model.addresses.push('nope');
    assert.ok(validateForward(model, { defaultEmailAddresses: [], forwardConstraints: 0, forwardConstraintsDomains: [] }).addresses);
    model.addresses.pop();
    model.keepCopy = true;
    applyForward(defaults, model);
    assert.deepEqual(defaults.Forward, { enabled: 1, forwardAddress: ['a@own.test', 'b@own.test'], alwaysSend: 0, keepCopy: 1, extra: 'kept' });
    assert.ok(validateForward({ ...model, addresses: [] }, { defaultEmailAddresses: [], forwardConstraints: 0, forwardConstraintsDomains: [] }).addresses);
  });

  it('fills the notification message like SOGo', () => {
    const defaults = {};
    const model = buildNotificationModel(defaults, ['me@own.test']);
    assert.equal(model.message, 'Notification of new message on me@own.test');
    model.enabled = true;
    model.addresses = ['x@y.test'];
    applyNotification(defaults, model);
    assert.equal(defaults.Notification.enabled, 1);
    assert.deepEqual(defaults.Notification.notificationAddress, ['x@y.test']);
  });
});

describe('vacation', () => {
  const TODAY = new Date(2026, 10, 13, 12, 0, 0);

  it('loads stored values and SOGo defaults', () => {
    const model = buildVacationModel(sampleDefaults(), INFO.defaultEmailAddresses, TODAY);
    assert.equal(model.enabled, true);
    assert.deepEqual(model.addresses, ['a@x.test', 'b@x.test']);
    assert.equal(model.startDateEnabled, false);
    assert.equal(model.startDate, '2026-11-14');
    assert.equal(model.endDate, '2026-11-15');
    assert.equal(model.startTime, '18:00');
    assert.equal(model.endTime, '08:00');
    const empty = buildVacationModel({}, INFO.defaultEmailAddresses, TODAY);
    assert.deepEqual(empty.addresses, INFO.defaultEmailAddresses);
    assert.equal(empty.daysBetweenResponse, 7);
  });

  it('serialises dates as epoch seconds and drops disabled constraints', () => {
    const defaults = sampleDefaults();
    const model = buildVacationModel(defaults, INFO.defaultEmailAddresses, TODAY);
    model.startDateEnabled = true;
    model.startDate = '2026-12-01';
    model.endTimeEnabled = true;
    applyVacation(defaults, model, true);
    assert.equal(defaults.Vacation.startDate, dateStringToEpoch('2026-12-01'));
    assert.equal(epochToDateString(defaults.Vacation.startDate), '2026-12-01');
    assert.equal('endDate' in defaults.Vacation, false);
    assert.equal('endTime' in defaults.Vacation, false);
    model.startTimeEnabled = true;
    applyVacation(defaults, model, true);
    assert.equal(defaults.Vacation.startTime, '18:00');
    assert.equal(defaults.Vacation.endTime, '08:00');
    assert.deepEqual(defaults.Vacation.autoReplyEmailAddresses, ['a@x.test', 'b@x.test']);
  });

  it('round-trips a stored vacation unchanged when nothing is edited', () => {
    const defaults = sampleDefaults();
    defaults.Vacation = {
      enabled: 1, autoReplyText: 'Away', daysBetweenResponse: 7, autoReplyEmailAddresses: ['a@x.test'], customSubjectEnabled: 0, customSubject: '',
      ignoreLists: 0, alwaysSend: 0, discardMails: 0, startDateEnabled: 1, startDate: dateStringToEpoch('2026-12-01'), startTimeEnabled: 1, startTime: '09:00',
      weekdaysEnabled: 1, days: [1, 2],
    };
    const before = clone(defaults.Vacation);
    applyVacation(defaults, buildVacationModel(defaults, INFO.defaultEmailAddresses, TODAY), true);
    assert.deepEqual(defaults.Vacation, before);
  });

  it('leaves period keys alone when the server has no vacation period', () => {
    const defaults = { Vacation: { enabled: 0, startDateEnabled: 1, startDate: 5 } };
    applyVacation(defaults, buildVacationModel(defaults, [], TODAY), false);
    assert.equal(defaults.Vacation.startDate, 5);
  });

  it('validates the vacation form', () => {
    const model = buildVacationModel({ Vacation: { enabled: 1 } }, [], TODAY);
    const errors = validateVacation(model, true);
    assert.ok(errors.autoReplyText);
    assert.ok(errors.addresses);
    Object.assign(model, { autoReplyText: 'x', addresses: ['a@b.co'], startDateEnabled: true, endDateEnabled: true, startDate: '2026-12-02', endDate: '2026-12-01', weekdaysEnabled: true, days: [] });
    const next = validateVacation(model, true);
    assert.ok(next.endDate);
    assert.ok(next.days);
    assert.deepEqual(validateVacation({ ...model, endDateEnabled: false, weekdaysEnabled: false }, true), {});
    assert.deepEqual(validateVacation({ ...model, endDate: '2026-12-01', weekdaysEnabled: true }, false), {});
  });
});

describe('save payload', () => {
  it('sends the complete objects with only the section changed', () => {
    const loaded = { defaults: sampleDefaults(), settings: { Calendar: {}, Mail: { ExpandedFolders: ['/0'] } } };
    const payload = buildSavePayload(loaded, (defaults) => {
      defaults.SOGoDayStartTime = '09:00';
    }, { hasActiveExternalSieveScripts: false });
    assert.equal(payload.defaults.SOGoDayStartTime, '09:00');
    assert.equal('locale' in payload.defaults, false);
    assert.equal(payload.defaults.hasActiveExternalSieveScripts, false);
    assert.equal(payload.defaults.AuxiliaryMailAccounts[0].identities.length, 1);
    assert.equal('isReadOnly' in payload.defaults.AuxiliaryMailAccounts[0].identities[0], false);
    assert.deepEqual(payload.settings, loaded.settings);
    assert.equal(loaded.defaults.SOGoDayStartTime, '08:00');
    assert.ok('locale' in loaded.defaults);
    const expected = clone(loaded.defaults);
    delete expected.locale;
    expected.AuxiliaryMailAccounts[0].identities = [{ fullName: 'Demo', email: 'demo@example.test', signature: 'Hi', isDefault: true }];
    expected.hasActiveExternalSieveScripts = false;
    expected.SOGoDayStartTime = '09:00';
    assert.deepEqual(payload.defaults, expected);
  });

  it('starts a section save from the settings as they are now, so a choice saved meanwhile is kept', () => {
    const loaded = { defaults: sampleDefaults(), settings: { Calendar: { PreventInvitations: 0 }, Contact: {}, Mail: {} } };
    const current = { defaults: { ...sampleDefaults(), SOGoDayStartTime: '07:00' }, settings: { ...loaded.settings, AstralMail: { sendNudge: { enabled: false } } } };
    const payload = buildSavePayload(saveBase(loaded, current), (defaults, settings) => {
      defaults.SOGoDayStartTime = '09:00';
      settings.Calendar.PreventInvitations = 1;
    });
    assert.deepEqual(payload.settings, { Calendar: { PreventInvitations: 1 }, Contact: {}, Mail: {}, AstralMail: { sendNudge: { enabled: false } } });
    assert.equal(payload.defaults.SOGoDayStartTime, '09:00');
    assert.equal(current.settings.Calendar.PreventInvitations, 0, 'the current settings are not changed in place');
    assert.equal(saveBase(loaded, current).defaults, loaded.defaults);
  });

  it('only sets the sieve flag when asked to', () => {
    assert.equal('hasActiveExternalSieveScripts' in finalizeDefaults({}, {}), false);
  });

  it('explains save failures in plain words', () => {
    assert.match(describeSaveError({ status: 503, message: 'Service temporarily unavailable' }), /filter service/);
    assert.match(describeSaveError({ status: 403, message: 'Request failed (403)' }), /refused/);
    assert.match(describeSaveError({ status: 485, message: 'Invalid TOTP verification code' }), /verification code/);
    assert.equal(describeSaveError({ status: 500, message: 'Error during the validation' }), 'Error during the validation');
    assert.match(describeSaveError({ status: 500, message: 'Request failed (500)' }), /could not save/);
    assert.match(describeSaveError(null), /could not save/);
  });
});

describe('QR code', () => {
  it('draws the three finder patterns and sizes the symbol for the text', () => {
    const small = encodeQr('HELLO');
    assert.equal(small.length, 21);
    const uri = totpUri('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', 'demo@example.test');
    const matrix = encodeQr(uri);
    assert.ok(matrix.length >= 41 && matrix.length <= 49, `size ${matrix.length}`);
    const last = matrix.length - 1;
    for (const [x, y] of [[0, 0], [last - 6, 0], [0, last - 6]]) {
      for (let i = 0; i < 7; i += 1) {
        assert.equal(matrix[y][x + i], true);
        assert.equal(matrix[y + 6][x + i], true);
        assert.equal(matrix[y + i][x], true);
        assert.equal(matrix[y + i][x + 6], true);
      }
      assert.equal(matrix[y + 3][x + 3], true);
      assert.equal(matrix[y + 1][x + 1], false);
    }
    assert.equal(matrix[6][8], true);
    assert.equal(matrix[6][9], false);
    assert.equal(matrix[last - 7][8], true);
  });

  it('refuses text that does not fit and renders SVG', () => {
    assert.throws(() => encodeQr('x'.repeat(400)), RangeError);
    const svg = qrSvg(encodeQr('hi'));
    assert.match(svg, /^<svg viewBox="0 0 29 29"/);
    assert.ok(svg.includes('<path d="M'));
  });
});
