/**
 * Passkeys card: add a passkey for signing in without typing the password, rename it, refresh it after a password
 * change, or remove it. Enrolling asks for the mailbox password once; it is checked by the server, wrapped in this
 * browser with a key only the passkey can recreate, and never stored in readable form (see docs/reference.md).
 */
import { request } from '../../../core/api.js';
import { $, $$, html, on, render } from '../../../core/dom.js';
import { iconize } from '../../../core/icons.js';
import { createPasskey, passkeysSupported } from '../../../core/passkey.js';
import { getSession } from '../../../core/session.js';
import { confirmDialog, errorMessage, openModal, showError, showLoading, toast } from '../../../core/ui.js';

const LIST_URL = '/api/passkeys';
const DATE_FORMAT = { dateStyle: 'medium' };
const MAX_NAME_CHARS = 60;

const formatDate = (timestamp) => new Intl.DateTimeFormat(undefined, DATE_FORMAT).format(new Date(timestamp));

/** A starting name from the device type, so several passkeys are easy to tell apart. */
function suggestedName(existing) {
  const platform = globalThis.navigator?.userAgentData?.platform ?? globalThis.navigator?.platform ?? '';
  const base = platform.trim() === '' ? 'Passkey' : `Passkey on ${platform.trim()}`;
  const taken = new Set(existing.map((passkey) => passkey.name));
  if (!taken.has(base)) return base;
  let count = 2;
  while (taken.has(`${base} ${count}`)) count += 1;
  return `${base} ${count}`;
}

function listMarkup(state) {
  const { passkeys, max } = state;
  const supported = passkeysSupported();
  return html`
    ${supported ? '' : html`<div class="passkey-note"><p><b>This browser cannot add passkeys.</b> It needs WebAuthn with the PRF extension: Chrome or Edge, Safari 18 or later, or a Firefox version that supports it. You can still remove passkeys you added elsewhere.</p></div>`}
    ${passkeys.length === 0
      ? html`<p class="section-note">No passkeys yet. Sign in with your password as usual, or add a passkey to sign in with your fingerprint, face or a security key.</p>`
      : html`<ul class="passkey-list" aria-label="Your passkeys">${passkeys.map((passkey) => html`
          <li class="passkey-item" data-id="${passkey.id}">
            <span class="passkey-icon" aria-hidden="true"><span data-icon="key"></span></span>
            <div class="passkey-main">
              <span class="passkey-name">${passkey.name}</span>
              <span class="passkey-meta">Added ${formatDate(passkey.createdAt)} &middot; ${passkey.lastUsedAt === null ? 'Never used' : `Last used ${formatDate(passkey.lastUsedAt)}`}</span>
            </div>
            <div class="passkey-actions">
              <button type="button" class="btn small" data-rename>Rename</button>
              ${supported ? html`<button type="button" class="btn small" data-refresh>Refresh</button>` : ''}
              <button type="button" class="btn small danger" data-remove>Remove</button>
            </div>
          </li>`)}</ul>`}
    <div class="list-actions start">
      <button type="button" class="btn primary small" data-add ${supported && passkeys.length < max ? '' : 'disabled'}><span data-icon="plus" class="sm"></span> Add a passkey</button>
    </div>
    <div class="passkey-note">
      <p><b>If you change your mailbox password,</b> your passkeys stop working, because they unlock the old password. Sign in with your new password, then choose Refresh on each passkey (or remove it and add it again).</p>
      <p>A passkey is an extra way to sign in on this page. Your password keeps working, and sign-in still goes through the mail server's own checks, including its time-based verification code if you use one. You can add up to ${max}.</p>
    </div>`;
}

/**
 * The dialog that adds a passkey, or refreshes `replace` (an existing entry), after checking the mailbox password.
 * `onDone` runs after it succeeded, to reload the list.
 */
function openEnrollDialog({ passkeys, replace, onDone }) {
  const email = getSession().username;
  const refreshing = replace !== undefined;
  const body = html`
    <p class="modal-message">${refreshing ? 'Enter your current mailbox password to refresh this passkey.' : 'Enter your mailbox password. Your browser locks it with the passkey; this server only keeps a copy it cannot read.'}</p>
    <div class="field"><label class="field-label" for="passkeyPassword">Mailbox password</label>
      <input class="text-field" id="passkeyPassword" type="password" autocomplete="current-password" required></div>
    <div class="field" data-code-field hidden><label class="field-label" for="passkeyCode">Verification code</label>
      <input class="text-field" id="passkeyCode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6-digit code">
      <small class="field-hint">From your authenticator app, as when you sign in.</small></div>
    ${refreshing ? '' : html`<div class="field"><label class="field-label" for="passkeyName">Name</label>
      <input class="text-field" id="passkeyName" type="text" maxlength="${MAX_NAME_CHARS}" value="${suggestedName(passkeys)}" autocomplete="off"></div>`}`;
  const holder = document.createElement('div');
  holder.innerHTML = String(body);
  const codeField = $('[data-code-field]', holder);
  const message = $('.modal-message', holder);
  // Step one checks the password and fetches the challenge. Step two, a separate click, asks the browser for the passkey:
  // some browsers only allow that straight after a click, not after waiting for the server.
  let pending = null;

  openModal({
    title: refreshing ? 'Refresh passkey' : 'Add a passkey',
    body: holder,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Continue',
        kind: 'primary',
        closes: false,
        onClick: async (_event, dialog) => {
          if (!pending) {
            const password = $('#passkeyPassword', holder).value;
            if (password.length === 0) throw new Error('Enter your mailbox password.');
            const code = $('#passkeyCode', holder).value.trim();
            const checked = await request(`${LIST_URL}/register/options`, {
              method: 'POST',
              json: { password, ...(code === '' ? {} : { verificationCode: code }), ...(refreshing ? { replaceId: replace.id } : {}) },
            });
            if (checked?.status === 'totp_required') {
              codeField.hidden = false;
              $('#passkeyCode', holder).focus();
              throw new Error('Enter the verification code from your authenticator app.');
            }
            pending = { options: checked.options, password };
            for (const input of $$('#passkeyPassword, #passkeyCode', holder)) input.disabled = true;
            message.textContent = 'Password checked. Choose Create passkey, then confirm with your fingerprint, face, PIN or security key when your browser asks.';
            $('button[type="submit"]', dialog.form).textContent = 'Create passkey';
            return false;
          }
          const created = await createPasskey({ options: pending.options, email, password: pending.password });
          const name = refreshing ? undefined : $('#passkeyName', holder).value.trim();
          await request(`${LIST_URL}/register/verify`, {
            method: 'POST',
            json: { challenge: pending.options.challenge, response: created.response, salt: created.salt, wrapped: created.wrapped, ...(name ? { name } : {}) },
          });
          dialog.close();
          toast(refreshing ? 'Passkey refreshed.' : 'Passkey added.');
          await onDone();
          return false;
        },
      },
    ],
  });
}

function openRenameDialog({ passkey, onDone }) {
  const holder = document.createElement('div');
  holder.innerHTML = String(html`<div class="field"><label class="field-label" for="passkeyRename">Name</label>
    <input class="text-field" id="passkeyRename" type="text" maxlength="${MAX_NAME_CHARS}" value="${passkey.name}" autocomplete="off"></div>`);
  openModal({
    title: 'Rename passkey',
    body: holder,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Save',
        kind: 'primary',
        onClick: async () => {
          const name = $('#passkeyRename', holder).value.trim();
          if (name === '') throw new Error('Enter a name.');
          await request(`${LIST_URL}/${encodeURIComponent(passkey.id)}`, { method: 'PATCH', json: { name } });
          toast('Passkey renamed.');
          await onDone();
        },
      },
    ],
  });
}

/** Fills the Passkeys section. Returns a cleanup function. */
export function mountPasskeys(panel) {
  let state = { passkeys: [], max: 10 };
  let disposed = false;

  const paint = () => {
    if (disposed) return;
    render(panel, listMarkup(state));
    iconize(panel);
  };
  const load = async () => {
    try {
      state = await request(LIST_URL);
      paint();
    } catch (error) {
      if (!disposed) showError(panel, error, () => void reload());
    }
  };
  const reload = async () => {
    showLoading(panel, 'Loading passkeys');
    await load();
  };
  const find = (item) => state.passkeys.find((passkey) => passkey.id === item.dataset.id);

  const offs = [
    on(panel, 'click', '[data-add]', () => {
      openEnrollDialog({ passkeys: state.passkeys, onDone: load });
    }),
    on(panel, 'click', '[data-refresh]', (_event, button) => {
      openEnrollDialog({ passkeys: state.passkeys, replace: find(button.closest('[data-id]')), onDone: load });
    }),
    on(panel, 'click', '[data-rename]', (_event, button) => {
      openRenameDialog({ passkey: find(button.closest('[data-id]')), onDone: load });
    }),
    on(panel, 'click', '[data-remove]', (_event, button) => {
      const passkey = find(button.closest('[data-id]'));
      void (async () => {
        const confirmed = await confirmDialog({
          title: 'Remove passkey',
          message: `Remove "${passkey.name}"? Its saved copy of your password is deleted from the server, and you will not be able to sign in with it any more.`,
          confirmLabel: 'Remove',
          danger: true,
        });
        if (!confirmed) return;
        try {
          await request(`${LIST_URL}/${encodeURIComponent(passkey.id)}`, { method: 'DELETE' });
          toast('Passkey removed.');
          await load();
        } catch (error) {
          toast(errorMessage(error), 'error');
        }
      })();
    }),
  ];

  void reload();
  return () => {
    disposed = true;
    for (const off of offs) off();
  };
}
