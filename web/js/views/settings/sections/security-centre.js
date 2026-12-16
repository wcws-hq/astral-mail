/**
 * Security centre card: the checklist, this account's active sessions (with sign out), the recent sign-in log, and
 * shortcuts to the passkeys and app password cards. The server decides everything shown here (server/audit.ts,
 * server/audit-routes.ts); a session is only ever named by an opaque label, never by its id.
 */
import { request } from '../../../core/api.js';
import { html, on, render } from '../../../core/dom.js';
import { iconize } from '../../../core/icons.js';
import { dismissSignInAlert, describeBrowser, formatWhen } from '../../../core/security-notice.js';
import { getSession, logout } from '../../../core/session.js';
import { confirmDialog, errorMessage, showError, showLoading, toast } from '../../../core/ui.js';
import { removalNotice } from '../../mail/scheduled-model.js';
import { refreshScheduled, removeScheduleCredential, scheduleAutomatic, scheduleCredential } from '../../mail/scheduled-store.js';
import { externalLink } from '../controls.js';
import { checklist, describeAction, describeSignIn, deviceIcon, methodLabel, phoneSyncTitle, phoneTitle, pushStatus, relativeTime, retentionNote } from '../security-model.js';

const SIGNINS_URL = '/api/security/signins';
const SESSIONS_URL = '/api/security/sessions';
const DEVICES_URL = '/api/mobile/devices';
const PHONE_SYNC_URL = '/api/mobile/exchange-profile';
const PASSKEYS_URL = '/api/passkeys';
const STATUS_TEXT = { yes: 'Yes', no: 'No', unknown: 'Not checked', off: 'Not available' };
const MAILCOW_USER_PATH = '/user';

function sessionItem(entry, now) {
  return html`<li class="sec-item" data-label="${entry.label}">
    <span class="sec-icon" aria-hidden="true"><span data-icon="${deviceIcon(entry.os)}"></span></span>
    <div class="sec-main">
      <span class="sec-name">${describeBrowser(entry)}${entry.current ? html` <span class="sec-chip is-current">This device</span>` : ''}</span>
      <span class="sec-meta">Network ${entry.ip} &middot; Signed in ${formatWhen(entry.createdAt)} &middot; Active ${relativeTime(entry.lastSeenAt, now)}</span>
    </div>
    <div class="sec-actions"><button type="button" class="btn small ${entry.current ? '' : 'danger'}" data-end-session>Sign out</button></div>
  </li>`;
}

function phoneItem(device, now) {
  const push = pushStatus(device);
  return html`<li class="sec-item" data-device="${device.id}">
    <span class="sec-icon" aria-hidden="true"><span data-icon="smartphone"></span></span>
    <div class="sec-main">
      <span class="sec-name">${phoneTitle(device)} <span class="sec-chip ${push.on ? 'is-yes' : 'is-off'}">${push.label}</span></span>
      <span class="sec-meta">App ${device.appVersion} &middot; Added ${formatWhen(device.createdAt)} &middot; Last seen ${relativeTime(device.lastSeenAt, now)}${device.staysSignedInUntil ? html` &middot; Stays signed in until ${formatWhen(device.staysSignedInUntil)}` : ''}</span>
    </div>
    <div class="sec-actions"><button type="button" class="btn small danger" data-remove-phone>Remove</button></div>
  </li>`;
}

function phoneSyncItem(password) {
  return html`<li class="sec-item" data-phone-sync="${password.id}">
    <span class="sec-icon" aria-hidden="true"><span data-icon="smartphone"></span></span>
    <div class="sec-main">
      <span class="sec-name">${phoneSyncTitle(password)}</span>
      <span class="sec-meta">App password in mailcow: ${password.name}</span>
    </div>
    <div class="sec-actions"><button type="button" class="btn small danger" data-revoke-phone-sync>Revoke</button></div>
  </li>`;
}

function signInItem(event, now) {
  const { tone, title } = describeSignIn(event);
  return html`<li class="sec-item is-${tone}">
    <span class="sec-icon" aria-hidden="true"><span data-icon="${tone === 'ok' ? 'check-circle' : 'alert-triangle'}"></span></span>
    <div class="sec-main">
      <span class="sec-name">${title}${event.thisSession ? html` <span class="sec-chip is-current">This session</span>` : ''}</span>
      <span class="sec-meta">${describeBrowser(event)} &middot; Network ${event.ip} &middot; ${methodLabel(event.method)} &middot; ${formatWhen(event.at)} (${relativeTime(event.at, now)})</span>
    </div>
  </li>`;
}

function actionItem(action, now) {
  const { tone, title } = describeAction(action);
  const where = action.ip === 'unknown' ? html`By this server in the background` : html`${describeBrowser(action)} &middot; Network ${action.ip}`;
  return html`<li class="sec-item is-${tone}">
    <span class="sec-icon" aria-hidden="true"><span data-icon="${tone === 'ok' ? 'check-circle' : 'alert-triangle'}"></span></span>
    <div class="sec-main">
      <span class="sec-name">${title}</span>
      <span class="sec-meta">${where} &middot; ${formatWhen(action.at)} (${relativeTime(action.at, now)})</span>
    </div>
  </li>`;
}

function checklistMarkup(items) {
  return html`<ul class="sec-checklist" aria-label="Security checklist">${items.map((item) => html`
    <li class="sec-check"><span class="sec-chip is-${item.status}">${STATUS_TEXT[item.status]}</span><div><b>${item.label}</b><p>${item.text}</p></div></li>`)}</ul>`;
}

function alertMarkup(alert) {
  if (!alert) return '';
  return html`<div class="notice warn sec-alert" role="alert">
    <div><b>New sign-in from ${describeBrowser(alert)}</b><p>Network ${alert.ip}, ${formatWhen(alert.at)}. If that was not you, sign out other sessions below and change your password on the mail server.</p></div>
    <button type="button" class="btn small" data-dismiss-alert>Dismiss</button>
  </div>`;
}

function markup(state) {
  const { sessions, signins, passkeys, now } = state;
  const session = getSession();
  const credential = scheduleCredential();
  const others = sessions.filter((entry) => !entry.current).length;
  const items = checklist({
    passkeysAvailable: session.passkeys === true,
    passkeyCount: passkeys?.length ?? 0,
    scheduledAvailable: session.scheduledSend === true,
    credential,
  });
  const userPage = session.mailcowUiUrl ? `${session.mailcowUiUrl}${MAILCOW_USER_PATH}` : '';
  const lastUsed = (passkeys ?? []).map((passkey) => passkey.lastUsedAt).filter((time) => time !== null).sort((a, b) => b - a)[0];
  return html`
    ${alertMarkup(signins.alert)}
    <div class="settings-subgroup first">
      <h3 class="subgroup-title">Checklist</h3>
      ${checklistMarkup(items)}
    </div>
    <div class="settings-subgroup">
      <h3 class="subgroup-title">Active sessions</h3>
      <p class="section-note">Every browser that is signed in to this account on this webmail. Signing out a session also ends its mail server session, so it can no longer open anything.</p>
      <ul class="sec-list" aria-label="Active sessions">${sessions.map((entry) => sessionItem(entry, now))}</ul>
      <div class="list-actions start">
        <button type="button" class="btn small danger" data-end-others ${others === 0 ? 'disabled' : ''}>Sign out everywhere else</button>
      </div>
    </div>
    ${state.phones
      ? html`<div class="settings-subgroup">
          <h3 class="subgroup-title">Phones</h3>
          <p class="section-note">A phone appears here after the Astral Mail app is signed in on it. Removing a phone stops notifications to it from this account.</p>
          ${state.phones.length === 0
            ? html`<p class="section-note">No phones are registered for notifications.</p>`
            : html`<ul class="sec-list" aria-label="Phones">${state.phones.map((device) => phoneItem(device, now))}</ul>`}
        </div>`
      : ''}
    ${state.phoneSync
      ? html`<div class="settings-subgroup">
          <h3 class="subgroup-title">Calendar and contacts sync passwords</h3>
          <p class="section-note">Each iPhone that syncs its calendar and contacts through Exchange has its own app password in mailcow. It is meant for calendar and contacts, but anything that speaks Exchange ActiveSync can use it, and that includes mail. Revoke the ones you no longer use: that phone stops syncing until you set it up again.</p>
          ${state.phoneSync.passwords === null
            ? html`<p class="section-note">The list could not be loaded from the mail server. Try again later.</p>`
            : state.phoneSync.passwords.length === 0
              ? html`<p class="section-note">No calendar and contacts sync passwords exist for this account.</p>`
              : html`<ul class="sec-list" aria-label="Calendar and contacts sync passwords">${state.phoneSync.passwords.map((password) => phoneSyncItem(password))}</ul>`}
        </div>`
      : ''}
    <div class="settings-subgroup">
      <h3 class="subgroup-title">Recent sign-ins</h3>
      ${signins.events.length === 0
        ? html`<p class="section-note">Nothing recorded yet. Sign-ins from now on are listed here, including failed attempts on your account.</p>`
        : html`<ul class="sec-list" aria-label="Recent sign-ins">${signins.events.map((event) => signInItem(event, now))}</ul>`}
      <p class="section-note">${retentionNote(signins.persistent)} Failed attempts are listed only once your account has signed in at least once on this server. The Passkey label means a passkey check just succeeded from the same network, as reported by this server.</p>
    </div>
    ${(signins.actions ?? []).length > 0
      ? html`<div class="settings-subgroup">
          <h3 class="subgroup-title">Security changes</h3>
          <ul class="sec-list" aria-label="Security changes">${signins.actions.map((action) => actionItem(action, now))}</ul>
          <p class="section-note">App passwords this server created or deleted in your mailcow account. No passwords are recorded.</p>
        </div>`
      : ''}
    ${session.passkeys === true
      ? html`<div class="settings-subgroup">
          <h3 class="subgroup-title">Passkeys</h3>
          <p class="section-note">${(passkeys ?? []).length === 0 ? 'You have no passkeys.' : `${passkeys.length === 1 ? '1 passkey' : `${passkeys.length} passkeys`}${lastUsed ? `, last used ${formatWhen(lastUsed)}` : ', never used'}.`} Add, rename, refresh and remove them in the Passkeys card.</p>
          <div class="list-actions start"><a class="btn small" href="#/settings/passkeys">Manage passkeys</a></div>
        </div>`
      : ''}
    ${session.scheduledSend === true
      ? html`<div class="settings-subgroup">
          <h3 class="subgroup-title">App password for scheduled send</h3>
          <p class="section-note">${credential?.configured ? (credential.source === 'app' ? 'This server created an app password in your mailcow account that lets it send mail as you while you are away. Removing it here deletes it in mailcow too and cancels waiting scheduled messages.' : 'This server holds an app password that lets it send mail as you while you are away. Removing it here stops this server from using it and cancels waiting scheduled messages. It does not delete the app password in mailcow: to revoke it everywhere, delete it there too.') : 'This server holds no app password for you.'}</p>
          <div class="list-actions start">
            <a class="btn small" href="#/settings/scheduled-send">Open Scheduled send</a>
            ${credential?.configured ? html`<button type="button" class="btn small danger" data-remove-app-password>${credential.source === 'app' ? 'Remove and delete in mailcow' : 'Remove from this server'}</button>` : ''}
            ${credential?.configured && credential.source !== 'app' && userPage ? externalLink(userPage, 'Revoke in mailcow', 'btn small') : ''}
          </div>
        </div>`
      : ''}
    <p class="section-note">Two-step verification and your password are managed on the mail server, and signing in here uses them. ${userPage ? externalLink(userPage, 'Open the mail server account page', 'inline-link') : ''}</p>`;
}

/** Fills the Security centre section. Returns a cleanup function. */
export function mountSecurityCentre(panel) {
  let state = null;
  let disposed = false;

  const paint = () => {
    if (disposed || !state) return;
    render(panel, markup({ ...state, now: Date.now() }));
    iconize(panel);
  };

  const load = async () => {
    const session = getSession();
    const [signins, sessions, passkeys, , phones] = await Promise.all([
      request(SIGNINS_URL),
      request(SESSIONS_URL),
      session.passkeys === true ? request(PASSKEYS_URL) : Promise.resolve(null),
      session.scheduledSend === true ? refreshScheduled().catch(() => undefined) : Promise.resolve(),
      session.mobileDevices === true ? request(DEVICES_URL) : Promise.resolve(null),
    ]);
    const phoneSync = session.phoneSync === true ? await request(PHONE_SYNC_URL).catch(() => ({ passwords: null })) : null;
    if (disposed) return;
    state = { signins, sessions: sessions.sessions, passkeys: passkeys?.passkeys ?? null, phones: phones?.devices ?? null, phoneSync };
    paint();
  };

  const reload = async () => {
    showLoading(panel, 'Loading your security details');
    try {
      await load();
    } catch (error) {
      if (!disposed) showError(panel, error, () => void reload());
    }
  };

  const refresh = async () => {
    try {
      await load();
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };

  const labelOf = (element) => element.closest('[data-label]').dataset.label;
  const isCurrent = (label) => state.sessions.find((entry) => entry.label === label)?.current === true;

  const offs = [
    on(panel, 'click', '[data-end-session]', (_event, button) => {
      const label = labelOf(button);
      void (async () => {
        if (isCurrent(label)) {
          const confirmed = await confirmDialog({ title: 'Sign out of this device', message: 'You will be signed out here and returned to the sign-in page.', confirmLabel: 'Sign out' });
          if (confirmed) await logout();
          return;
        }
        const entry = state.sessions.find((candidate) => candidate.label === label);
        const confirmed = await confirmDialog({ title: 'Sign out this session', message: `${describeBrowser(entry)} will be signed out and can no longer open your mail.`, confirmLabel: 'Sign out', danger: true });
        if (!confirmed) return;
        try {
          await request(`${SESSIONS_URL}/${encodeURIComponent(label)}`, { method: 'DELETE' });
          toast('Session signed out.');
        } catch (error) {
          toast(errorMessage(error), 'error');
        }
        await refresh();
      })();
    }),
    on(panel, 'click', '[data-revoke-phone-sync]', (_event, button) => {
      const id = button.closest('[data-phone-sync]').dataset.phoneSync;
      void (async () => {
        const confirmed = await confirmDialog({
          title: 'Revoke this sync password',
          message: 'The password is deleted in mailcow. The iPhone that uses it stops syncing its calendar and contacts until you set it up again in the Astral Mail app.',
          confirmLabel: 'Revoke',
          danger: true,
        });
        if (!confirmed) return;
        try {
          await request(`${PHONE_SYNC_URL}/${encodeURIComponent(id)}`, { method: 'DELETE' });
          toast('Sync password revoked.');
        } catch (error) {
          toast(errorMessage(error), 'error');
        }
        await refresh();
      })();
    }),
    on(panel, 'click', '[data-remove-phone]', (_event, button) => {
      const id = button.closest('[data-device]').dataset.device;
      void (async () => {
        const confirmed = await confirmDialog({
          title: 'Remove this phone',
          message: 'It stops receiving notifications from this account. You can add it again by signing in on the phone.',
          confirmLabel: 'Remove',
          danger: true,
        });
        if (!confirmed) return;
        try {
          await request(`${DEVICES_URL}/${encodeURIComponent(id)}`, { method: 'DELETE' });
          toast('Phone removed.');
        } catch (error) {
          toast(errorMessage(error), 'error');
        }
        await refresh();
      })();
    }),
    on(panel, 'click', '[data-end-others]', () => {
      void (async () => {
        const confirmed = await confirmDialog({
          title: 'Sign out everywhere else',
          message: 'Every other browser signed in to this account is signed out. This device stays signed in. Saved mail on other devices is not erased by this: use Clear offline data there.',
          confirmLabel: 'Sign out others',
          danger: true,
        });
        if (!confirmed) return;
        try {
          const { ended } = await request(`${SESSIONS_URL}/revoke-others`, { method: 'POST' });
          toast(ended === 1 ? '1 session signed out.' : `${ended} sessions signed out.`);
        } catch (error) {
          toast(errorMessage(error), 'error');
        }
        await refresh();
      })();
    }),
    on(panel, 'click', '[data-dismiss-alert]', () => {
      void dismissSignInAlert().then(refresh, (error) => {
        toast(errorMessage(error), 'error');
      });
    }),
    on(panel, 'click', '[data-remove-app-password]', () => {
      void (async () => {
        const managed = scheduleCredential()?.source === 'app';
        const automatic = scheduleAutomatic();
        const stays = automatic ? ' This also turns off automatic setup for your account, so it is not set up again when you sign in.' : '';
        const confirmed = await confirmDialog({
          title: managed ? 'Remove the app password and delete it in mailcow' : 'Remove the app password from this server',
          message: managed
            ? `This deletes the app password in your mailcow account and forgets it here. Scheduled send stops working until you set it up again. Waiting scheduled messages are cancelled; their drafts stay in Drafts.${stays}`
            : `This server forgets the app password and scheduled send stops working until you add one again. Waiting scheduled messages are cancelled; their drafts stay in Drafts. To revoke the app password everywhere, also delete it in mailcow.${stays}`,
          confirmLabel: 'Remove',
          danger: true,
        });
        if (!confirmed) return;
        try {
          const notice = removalNotice(await removeScheduleCredential(), managed, automatic);
          toast(notice.text, notice.type);
        } catch (error) {
          toast(errorMessage(error), 'error');
        }
        await refresh();
      })();
    }),
  ];

  void reload();
  return () => {
    disposed = true;
    for (const off of offs) off();
  };
}
