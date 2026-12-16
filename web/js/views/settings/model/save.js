/**
 * Builds the body of POST /Preferences/save. SOGo's save replaces the stored defaults and settings, so
 * every request carries the complete objects (Preferences.service.js $save/$omit). A section edits a copy of
 * the loaded values and everything else is sent back as it was loaded.
 */
import { IDENTITY_KEYS } from './accounts.js';
import { clone } from './util.js';

/** HTTP status SOGo uses for a wrong TOTP verification code (UIxPreferences.m saveAction). */
export const TOTP_REJECTED_STATUS = 485;
const FORBIDDEN_STATUS = 403;
const UNAVAILABLE_STATUS = 503;

function pickIdentity(identity) {
  return Object.fromEntries(IDENTITY_KEYS.filter((key) => identity[key] !== undefined).map((key) => [key, identity[key]]));
}

/**
 * Clean-up $omit applies to every save: locale is never pushed back, read-only identities are dropped from every
 * account, and the external Sieve script flag tells the server whether it may replace an active external script.
 */
export function finalizeDefaults(defaults, { hasActiveExternalSieveScripts }) {
  delete defaults.locale;
  if (Array.isArray(defaults.AuxiliaryMailAccounts)) {
    for (const account of defaults.AuxiliaryMailAccounts) {
      if (Array.isArray(account.identities)) account.identities = account.identities.filter((identity) => !identity.isReadOnly).map(pickIdentity);
    }
  }
  if (hasActiveExternalSieveScripts !== undefined) defaults.hasActiveExternalSieveScripts = hasActiveExternalSieveScripts;
  return defaults;
}

/**
 * @param {{defaults: object, settings: object}} loaded values as loaded from SOGo
 * @param {(defaults: object, settings: object) => void} edit applies one section's changes in place
 * @param {{hasActiveExternalSieveScripts?: boolean}} [extras]
 * @returns {{defaults: object, settings: object}}
 */
export function buildSavePayload(loaded, edit, extras = {}) {
  const defaults = clone(loaded.defaults);
  const settings = clone(loaded.settings);
  edit(defaults, settings);
  return { defaults: finalizeDefaults(defaults, extras), settings };
}

/**
 * What a section save in Settings starts from: the defaults this visit loaded (its sections were built from them) and
 * the settings as they are now. Choices that apply at once (Send later, Privacy report, Display, Color rows by label) are
 * saved to settings.AstralMail on their own while Settings is open, and SOGo replaces the whole settings object on a save,
 * so sending back the copy loaded when Settings opened would erase them.
 * @param {{defaults: object, settings: object}} loaded what this Settings visit loaded
 * @param {{settings: object}} current the preferences as last read from SOGo (core/prefs.js)
 * @returns {{defaults: object, settings: object}}
 */
export function saveBase(loaded, current) {
  return { defaults: loaded.defaults, settings: current.settings };
}

/** Readable text for a failed save (statuses from UIxPreferences.m saveAction). */
export function describeSaveError(error) {
  const status = typeof error?.status === 'number' ? error.status : 0;
  const message = typeof error?.message === 'string' ? error.message : '';
  if (status === UNAVAILABLE_STATUS) return 'The mail server could not reach its filter service (Sieve), so nothing was saved. Try again in a moment.';
  if (status === FORBIDDEN_STATUS) return 'The mail server refused this change. Identities and addresses may be locked by the administrator.';
  if (status === TOTP_REJECTED_STATUS) return 'That verification code is not valid.';
  if (message === '' || /^Request failed \(\d+\)$/.test(message)) return 'The mail server could not save your settings. Try again.';
  return message;
}
