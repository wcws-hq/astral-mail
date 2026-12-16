/**
 * Reads what SOGo renders into its Preferences HTML page (GET /SOGo/so/<uid>/Preferences).
 *
 * Derived from UI/Templates/PreferencesUI/UIxPreferences.wox and UIxPreferences.m: the JSON endpoints
 * (jsonDefaults, jsonSettings) do not say which preference sections the server enables, which options
 * a drop-down offers (languages, date formats, address books, ...) or the TOTP secret. SOGo's own UI gets
 * them from that page: inline `var x = ...;` lines and server-rendered <md-option>/<md-grid-tile> lists.
 * The page is parsed as text (never inserted into the document), so nothing in it can run.
 */

const DEFAULTS_PREFIX = 'app.preferences.defaults.';
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Decodes the few HTML entities SOGo's templates emit. */
export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body) => {
    if (body.startsWith('#x') || body.startsWith('#X')) return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
    if (body.startsWith('#')) return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
    return ENTITIES[body.toLowerCase()] ?? match;
  });
}

function plainText(markup) {
  return decodeEntities(markup.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function attribute(tagSource, name) {
  for (const match of tagSource.matchAll(/([\w:.-]+)="([^"]*)"/g)) {
    if (match[1] === name) return decodeEntities(match[2] ?? '');
  }
  return null;
}

/** Inline `var name = <json>;` lines from the page's script block. */
export function parseScriptVariables(html) {
  const variables = {};
  for (const line of html.split('\n')) {
    const match = /^\s*var (\w+) = (.*?);?\s*$/.exec(line);
    if (!match) continue;
    try {
      variables[match[1]] = JSON.parse(match[2] ?? '');
    } catch {
      // not a JSON literal (the page has a few of those for SOGo's own scripts): ignore
    }
  }
  return variables;
}

/**
 * Every server-rendered list, keyed by the preference it edits:
 * `options.SOGoLanguage` is [{value, label}], `options['Vacation.daysBetweenResponse']`, and so on.
 * Weekday grids (md-grid-tile) are collected the same way.
 */
export function parseOptionLists(html) {
  const options = {};
  for (const block of html.split('<md-select').slice(1)) {
    const end = block.indexOf('</md-select>');
    const body = end < 0 ? block : block.slice(0, end);
    const model = attribute(body.slice(0, body.indexOf('>') + 1), 'ng-model');
    if (!model?.startsWith(DEFAULTS_PREFIX)) continue;
    const list = [];
    for (const option of body.matchAll(/<md-option\b([^>]*)>([\s\S]*?)<\/md-option>/g)) {
      const value = attribute(option[1] ?? '', 'value');
      if (value === null) continue;
      list.push({ value, label: plainText((option[2] ?? '').replace(/<small[\s\S]*?<\/small>/g, '')) });
    }
    if (list.length > 0) options[model.slice(DEFAULTS_PREFIX.length)] = list;
  }
  for (const block of html.split('<md-grid-list').slice(1)) {
    const end = block.indexOf('</md-grid-list>');
    const body = end < 0 ? block : block.slice(0, end);
    const model = attribute(body.slice(0, body.indexOf('>') + 1), 'ng-model');
    if (!model?.startsWith(DEFAULTS_PREFIX)) continue;
    const list = [];
    for (const tile of body.matchAll(/<md-grid-tile\b([^>]*)>([\s\S]*?)<\/md-grid-tile>/g)) {
      const value = attribute(tile[1] ?? '', 'value');
      if (value !== null) list.push({ value, label: plainText(tile[2] ?? '') });
    }
    if (list.length > 0) options[model.slice(DEFAULTS_PREFIX.length)] = list;
  }
  return options;
}

function vacationNotes(html) {
  const area = html.indexOf('name="autoReplyText"');
  const notes = { header: '', footer: '' };
  for (const match of html.matchAll(/<p class="text-preview"[^>]*>([\s\S]*?)<\/p>/g)) {
    const text = decodeEntities((match[1] ?? '').trim());
    if (area >= 0 && match.index < area) notes.header = text;
    else notes.footer = text;
  }
  return notes;
}

/**
 * @param {string} html the Preferences page
 * @returns the server flags and option lists the settings views need
 */
export function parsePreferencesPage(html) {
  const variables = parseScriptVariables(html);
  const has = (needle) => html.includes(needle);
  const secret = /<sg-qr-code\b[^>]*\btext="([^"]*)"/.exec(html);
  const version = /<input\b[^>]*ng-readonly="true"[^>]*\bvalue="([^"]*)"/.exec(html);
  const notes = vacationNotes(html);
  const constraints = Number.parseInt(String(variables.forwardConstraints ?? 0), 10);

  return {
    version: version ? decodeEntities(version[1] ?? '') : '',
    mailCustomFromEnabled: variables.mailCustomFromEnabled === true,
    timeZones: Array.isArray(variables.timeZonesList) ? variables.timeZonesList : [],
    defaultEmailAddresses: Array.isArray(variables.defaultEmailAddresses) ? variables.defaultEmailAddresses : [],
    defaultCalendarCategories: variables.defaultCalendarCategories ?? {},
    defaultContactsCategories: Array.isArray(variables.defaultContactsCategories) ? variables.defaultContactsCategories : [],
    forwardConstraints: Number.isNaN(constraints) ? 0 : constraints,
    forwardConstraintsDomains: Array.isArray(variables.forwardConstraintsDomains) ? variables.forwardConstraintsDomains : [],
    sieveCapabilities: Array.isArray(variables.sieveCapabilities) ? variables.sieveCapabilities : [],
    options: parseOptionLists(html),
    features: {
      calendar: has(`${DEFAULTS_PREFIX}SOGoFirstDayOfWeek`),
      mail: has(`${DEFAULTS_PREFIX}SOGoMailShowSubscribedFoldersOnly`),
      gravatar: has(`${DEFAULTS_PREFIX}SOGoGravatarEnabled`),
      totp: has(`${DEFAULTS_PREFIX}SOGoTOTPEnabled`),
      passwordRecovery: has(`${DEFAULTS_PREFIX}SOGoPasswordRecoveryMode`),
      passwordChange: has('app.changePassword('),
      eas: has(`${DEFAULTS_PREFIX}SOGoMailSynchronizeOnlyDefaultFolders`),
      sieve: has('id="mailFiltersTab"'),
      vacation: has('id="mailVacationTab"'),
      vacationPeriod: has(`${DEFAULTS_PREFIX}Vacation.startDateEnabled`),
      forward: has('id="mailForwardTab"'),
      notification: has('id="mailNotificationTab"'),
      auxiliaryAccountCreation: has('app.addMailAccount('),
    },
    totpSecret: secret ? decodeEntities(secret[1] ?? '') : '',
    vacationHeader: notes.header,
    vacationFooter: notes.footer,
  };
}
