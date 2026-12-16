/**
 * General preferences. Derived from UI/Templates/PreferencesUI/UIxPreferences.wox (generalPreferences.html),
 * Preferences.service.js (SOGoRememberLastModule folded into SOGoLoginModule "Last") and UIxPreferences.m
 * saveAction (removes "default" formats, TOTP verification code check).
 */
import { flag, isEmail, truthy } from './util.js';

const LOGIN_MODULE_LAST = 'Last';
const TOTP_CODE_LENGTH = 6;
const TOTP_CODE_PATTERN = /^\d{6}$/;
export const ANIMATION_MODES = [
  { value: 'normal', label: 'Normal' },
  { value: 'limited', label: 'Limited' },
  { value: 'none', label: 'None' },
];

/** SOGo omits the format keys when "default" is chosen; the form uses the word "default". */
const FORMAT_KEYS = { shortDateFormat: 'SOGoShortDateFormat', longDateFormat: 'SOGoLongDateFormat', timeFormat: 'SOGoTimeFormat' };

/** @returns the editable general model */
export function buildGeneralModel(defaults) {
  return {
    language: defaults.SOGoLanguage ?? '',
    timeZone: defaults.SOGoTimeZone ?? '',
    shortDateFormat: defaults.SOGoShortDateFormat ?? 'default',
    longDateFormat: defaults.SOGoLongDateFormat ?? 'default',
    timeFormat: defaults.SOGoTimeFormat ?? 'default',
    loginModule: truthy(defaults.SOGoRememberLastModule) ? LOGIN_MODULE_LAST : (defaults.SOGoLoginModule ?? 'Mail'),
    refreshViewCheck: defaults.SOGoRefreshViewCheck ?? 'manually',
    desktopNotifications: truthy(defaults.SOGoDesktopNotifications),
    gravatarEnabled: truthy(defaults.SOGoGravatarEnabled),
    alternateAvatar: defaults.SOGoAlternateAvatar ?? 'none',
    animationMode: defaults.SOGoAnimationMode ?? 'normal',
    totpEnabled: truthy(defaults.SOGoTOTPEnabled),
    totpVerificationCode: '',
    passwordRecoveryMode: defaults.SOGoPasswordRecoveryMode ?? '',
    passwordRecoveryQuestion: defaults.SOGoPasswordRecoveryQuestion ?? '',
    passwordRecoveryQuestionAnswer: defaults.SOGoPasswordRecoveryQuestionAnswer ?? '',
    passwordRecoverySecondaryEmail: defaults.SOGoPasswordRecoverySecondaryEmail ?? '',
  };
}

/**
 * Writes the general model into a copy of the defaults. Keys of features the server does not offer
 * (Gravatar, TOTP, password recovery) are left exactly as they were.
 */
export function applyGeneral(defaults, model, features) {
  const serverTotpEnabled = truthy(defaults.SOGoTOTPEnabled);
  defaults.SOGoLanguage = model.language;
  defaults.SOGoTimeZone = model.timeZone;
  for (const [field, key] of Object.entries(FORMAT_KEYS)) defaults[key] = model[field];
  defaults.SOGoLoginModule = model.loginModule;
  defaults.SOGoRememberLastModule = model.loginModule === LOGIN_MODULE_LAST;
  defaults.SOGoRefreshViewCheck = model.refreshViewCheck;
  defaults.SOGoDesktopNotifications = flag(model.desktopNotifications);
  defaults.SOGoAnimationMode = model.animationMode;
  if (features.gravatar) {
    defaults.SOGoGravatarEnabled = flag(model.gravatarEnabled);
    defaults.SOGoAlternateAvatar = model.alternateAvatar;
  }
  if (features.totp) {
    defaults.SOGoTOTPEnabled = flag(model.totpEnabled);
    if (model.totpEnabled && !serverTotpEnabled) defaults.totpVerificationCode = model.totpVerificationCode.trim();
  }
  if (features.passwordRecovery) {
    defaults.SOGoPasswordRecoveryMode = model.passwordRecoveryMode;
    defaults.SOGoPasswordRecoveryQuestion = model.passwordRecoveryQuestion;
    defaults.SOGoPasswordRecoveryQuestionAnswer = model.passwordRecoveryQuestionAnswer;
    defaults.SOGoPasswordRecoverySecondaryEmail = model.passwordRecoverySecondaryEmail;
  }
  return defaults;
}

/** @returns {Record<string,string>} field path to message */
export function validateGeneral(model, info, serverTotpEnabled) {
  const errors = {};
  if (info.timeZones.length > 0 && !info.timeZones.includes(model.timeZone)) errors.timeZone = 'Choose a time zone from the list.';
  if (info.features.totp && model.totpEnabled && !serverTotpEnabled && !TOTP_CODE_PATTERN.test(model.totpVerificationCode.trim())) {
    errors.totpVerificationCode = `Enter the ${TOTP_CODE_LENGTH} digit code from your authenticator app.`;
  }
  if (info.features.passwordRecovery) {
    if (model.passwordRecoveryMode === 'SecondaryEmail' && !isEmail(model.passwordRecoverySecondaryEmail)) {
      errors.passwordRecoverySecondaryEmail = 'Enter a valid email address.';
    }
    if (model.passwordRecoveryMode === 'SecretQuestion' && model.passwordRecoveryQuestionAnswer.trim() === '') {
      errors.passwordRecoveryQuestionAnswer = 'Enter an answer.';
    }
  }
  return errors;
}

/** otpauth URI SOGo encodes in its QR code (Common/sgQrCode.directive.js). */
export function totpUri(secret, email) {
  return `otpauth://totp/SOGo:${email}?secret=${secret.replace(/=+$/, '')}&issuer=SOGo`;
}
