/** General preferences: language, formats, start module, refresh, notifications, avatars, animation, two-factor, recovery. */
import { html, raw } from '../../../core/dom.js';
import { toast } from '../../../core/ui.js';
import { controls, externalLink, notice } from '../controls.js';
import { applyGeneral, ANIMATION_MODES, buildGeneralModel, totpUri, validateGeneral } from '../model/general.js';
import { encodeQr, qrSvg } from '../model/qr.js';
import { truthy } from '../model/util.js';

const NOTIFICATIONS_DENIED = 'Your browser is blocking notifications for this site. Allow them in the browser site settings to get alerts.';

function qrMarkup(info, email) {
  if (info.totpSecret === '') return '';
  try {
    return raw(qrSvg(encodeQr(totpUri(info.totpSecret, email))));
  } catch {
    return '';
  }
}

function notificationState() {
  if (typeof Notification === 'undefined') return null;
  return Notification.permission;
}

/** @param {{store: object, ctx: object}} env */
export function createGeneral(env) {
  const { info } = env.store;
  const defaults = env.store.prefs.defaults;
  const serverTotpEnabled = truthy(defaults.SOGoTOTPEnabled);
  const options = (key) => info.options[key] ?? [];
  const mailcow = env.ctx.session.mailcowUiUrl;
  const serverErrors = {};

  const section = {
    model: buildGeneralModel(defaults),
    reset() {
      for (const key of Object.keys(serverErrors)) delete serverErrors[key];
      section.model = buildGeneralModel(env.store.prefs.defaults);
    },
    validate: () => ({ ...validateGeneral(section.model, info, serverTotpEnabled), ...serverErrors }),
    /** Shows a message the server returned (a rejected two-factor code) under a field. */
    setServerError(path, message) {
      serverErrors[path] = message;
    },
    apply: (nextDefaults) => applyGeneral(nextDefaults, section.model, info.features),
    afterSave: () => env.store.refreshInfo(),
    onChange(path, value) {
      delete serverErrors[path];
      if (path === 'desktopNotifications' && value === true && typeof Notification !== 'undefined') {
        // SOGo asks for permission as soon as the option is switched on (Preferences.authorizeNotifications)
        void Notification.requestPermission().then((permission) => {
          if (permission !== 'granted') toast(NOTIFICATIONS_DENIED, 'error');
        });
      }
    },
    render() {
      const c = controls(section.model);
      const permission = notificationState();
      return html`
        ${info.version ? html`<p class="section-note">Connected to SOGo ${info.version} on the mail server.</p>` : ''}
        <div class="form-grid two">
          ${c.select('language', options('SOGoLanguage'), { label: 'Language' })}
          <div class="field">
            <label class="field-label" for="f-timeZone">Time zone</label>
            <input class="text-field" id="f-timeZone" list="timeZoneList" autocomplete="off" value="${section.model.timeZone}" data-bind="timeZone">
            <datalist id="timeZoneList">${info.timeZones.map((zone) => html`<option value="${zone}"></option>`)}</datalist>
            <span class="field-error" role="alert" data-error-for="timeZone" hidden></span>
          </div>
        </div>
        <div class="form-grid three">
          ${c.select('shortDateFormat', options('SOGoShortDateFormat'), { label: 'Short date format' })}
          ${c.select('longDateFormat', options('SOGoLongDateFormat'), { label: 'Long date format' })}
          ${c.select('timeFormat', options('SOGoTimeFormat'), { label: 'Time format' })}
        </div>
        <div class="form-grid two">
          ${c.select('loginModule', options('SOGoLoginModule'), { label: 'Default module', hint: 'The page you land on after signing in.' })}
          ${c.select('refreshViewCheck', options('SOGoRefreshViewCheck'), { label: 'Refresh view', hint: 'How often SOGo checks for new mail and calendar changes.' })}
        </div>
        ${c.radios('animationMode', ANIMATION_MODES, { label: 'Animation level', name: 'animationMode' })}
        ${permission === null ? '' : c.toggle('desktopNotifications', {
          label: 'Desktop notifications',
          description: permission === 'denied' ? NOTIFICATIONS_DENIED : 'Show a browser notification for new mail and calendar reminders.',
        })}
        ${info.features.gravatar ? html`<div class="settings-subgroup">
          ${c.toggle('gravatarEnabled', { label: 'Use Gravatar', description: 'Look up profile pictures for senders with Gravatar. This shares sender addresses with an outside service.' })}
          ${c.select('alternateAvatar', options('SOGoAlternateAvatar'), { label: 'Alternate avatar', enable: 'gravatarEnabled', hint: 'Used when an address has no Gravatar.' })}
        </div>` : ''}
        ${info.features.totp ? section.totp(c) : ''}
        ${info.features.passwordRecovery ? section.recovery(c) : ''}
        <div class="settings-subgroup">
          <h3 class="subgroup-title">Password</h3>
          ${notice('info', html`<span>Your password is changed on the mail server, not here. ${mailcow ? externalLink(mailcow, 'Open the mail server account page', 'btn small inline-action') : ''}</span>`)}
        </div>`;
    },
    totp(c) {
      const email = env.ctx.session.username;
      const qr = qrMarkup(info, email);
      return html`<div class="settings-subgroup">
        <h3 class="subgroup-title">SOGo two-factor authentication</h3>
        ${c.toggle('totpEnabled', { label: 'Two-factor authentication on SOGo\'s own login (TOTP app)', description: 'This applies only to SOGo\'s own sign-in page. Astral Mail signs in through the mail server\'s login and does not use it. To protect signing in here, turn on two-factor authentication in the mail server account page.' })}
        <div class="totp-setup" data-show="totpEnabled">
          ${qr === '' ? '' : html`<div class="qr-frame">${qr}</div>`}
          <div class="totp-details">
            <p>Scan the code or type this key into your authenticator app. It is only asked for on SOGo's own sign-in page.</p>
            ${info.totpSecret === '' ? '' : html`<code class="secret-key" data-secret>${info.totpSecret}</code>`}
            ${serverTotpEnabled
    ? html`<p class="field-hint">Two-factor authentication is already active for this account.</p>`
    : c.text('totpVerificationCode', { label: 'Verification code', placeholder: '123456', autocomplete: 'one-time-code', inputmode: 'numeric', hint: 'Enter the current code from the app to confirm it works before saving.' })}
          </div>
        </div>
      </div>`;
    },
    recovery(c) {
      return html`<div class="settings-subgroup">
        <h3 class="subgroup-title">Password recovery</h3>
        ${c.select('passwordRecoveryMode', options('SOGoPasswordRecoveryMode'), { label: 'Recovery method' })}
        <div class="form-grid two" data-show="passwordRecoveryMode=SecretQuestion">
          ${c.select('passwordRecoveryQuestion', options('SOGoPasswordRecoveryQuestion'), { label: 'Question' })}
          ${c.text('passwordRecoveryQuestionAnswer', { label: 'Answer' })}
        </div>
        <div data-show="passwordRecoveryMode=SecondaryEmail">${c.text('passwordRecoverySecondaryEmail', { label: 'Secondary email', type: 'email' })}</div>
      </div>`;
    },
  };
  return section;
}
