/** Sign-in page. Posts to the backend, which signs in to the mail server (mailcow) on the person's behalf. */
import { $, $$, debounce } from './core/dom.js';
import { iconize } from './core/icons.js';
import { PasskeyError, getAssertion, passkeysSupported } from './core/passkey.js';
import { normalizeEmail } from './core/passkey-codec.js';
import { finishPendingWipe } from './core/offline-reads.js';
import { clearStalePasskeys, isStalePasskey, markStalePasskey } from './core/stale-passkeys.js';
import { applyTheme, setTheme } from './core/shell.js';

const MESSAGES = {
  invalid_credentials: 'Incorrect email address or password.',
  invalid_totp: 'That verification code is not valid.',
  too_many_attempts: 'Too many sign-in attempts. Please wait a few minutes and try again.',
  upstream_unavailable: 'The mail server is not reachable right now. Try again shortly.',
  try_again_later: 'The mail server asked for a pause. Try again in a few minutes.',
  tfa_unsupported:
    'This mailbox uses a second step that Astral Mail cannot ask for (a security key, a Yubikey or another type). Add a time-based code (authenticator app) in the mail server account page, or ask your administrator, then sign in with that code.',
  webmail_not_allowed: 'This mailbox is not allowed to use webmail. Ask your administrator to turn on SOGo access.',
  account_setup_required:
    'The mail server needs you to finish a step first, such as setting up two-step verification or changing your password. Do that in the mail server account page, then sign in here again.',
  invalid_request: 'Enter your email address and password.',
  passkey_failed: 'That passkey could not be used. Try again or sign in with your password.',
  passkey_unavailable: 'Passkey sign-in is not available right now. Use your password.',
};
const FALLBACK_MESSAGE = 'Sign in failed. Try again.';
const STALE_PASSKEY_MESSAGE =
  'This passkey no longer unlocks your account, probably because your mailbox password changed. Sign in with your password, then remove the passkey in Settings and add it again.';
const WIPE_FAILED_MESSAGE = 'Mail saved for offline reading could not be erased from this browser. Clear the data for this website in your browser settings.';
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOOKUP_DELAY_MS = 600;
/** The server's challenge lives for two minutes; ask for a new one before it is close to running out. */
const OFFER_MAX_AGE_MS = 90_000;
const PASSKEY_LABEL = 'Sign in with passkey';

applyTheme();
iconize();
for (const el of $$('[data-footer-year]')) el.textContent = String(new Date().getFullYear());
for (const button of $$('[data-theme-toggle]')) {
  button.addEventListener('click', () => {
    setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  });
}

const form = $('#loginForm');
const errorBox = $('#loginError');
const submit = $('#loginSubmit');

// A sign-out that could not finish erasing saved mail runs again here; if it still fails the person is told.
void finishPendingWipe().then((result) => {
  if (result === 'failed') errorBox.textContent = WIPE_FAILED_MESSAGE;
});
const totpField = $('#totpField');
const codeInput = $('#loginCode');
const emailInput = $('#loginEmail');
const passwordInput = $('#loginPassword');
const passkeyOffer = $('#passkeyOffer');
const passkeyButton = $('#passkeyButton');
const passkeyLabel = $('#passkeyLabel');

$('#showPassword').addEventListener('click', () => {
  const reveal = passwordInput.type === 'password';
  passwordInput.type = reveal ? 'text' : 'password';
  $('#showPassword').innerHTML = '<span data-icon="' + (reveal ? 'eye-off' : 'eye') + '"></span>';
  iconize($('#showPassword'));
});

/**
 * Posts the sign-in form. `passkeyId` is set when the password field was filled from that passkey, so a wrong password
 * most likely means the passkey is out of date, and it is not tried again on its own.
 */
async function signIn(passkeyId = null) {
  const viaPasskey = passkeyId !== null;
  const body = { username: emailInput.value, password: passwordInput.value };
  if (!totpField.hidden && codeInput.value.trim() !== '') body.verificationCode = codeInput.value.trim();

  const response = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));

  if (response.ok && result.status === 'totp_required') {
    totpField.hidden = false;
    codeInput.focus();
    errorBox.textContent = 'Enter the verification code from your authenticator app.';
    return;
  }
  if (response.ok) {
    window.location.replace('/');
    return;
  }
  if (viaPasskey) passwordInput.value = '';
  if (viaPasskey && result.error === 'invalid_credentials') markStalePasskey(passkeyId);
  errorBox.textContent = viaPasskey && result.error === 'invalid_credentials' ? STALE_PASSKEY_MESSAGE : (MESSAGES[result.error] ?? FALLBACK_MESSAGE);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  // With a passkey on offer, Enter in the email field (nothing typed as a password yet) continues with the passkey.
  if (offer && passwordInput.value === '') {
    void signInWithPasskey();
    return;
  }
  errorBox.textContent = '';
  setBusy(true);
  try {
    await signIn();
  } catch {
    errorBox.textContent = MESSAGES.upstream_unavailable;
  } finally {
    setBusy(false);
  }
});

// ---------- Passkeys ----------
// The password form above is always the baseline. A passkey button appears under the email field only when the server
// says this address has one. Everything after the button is the same password sign-in, with the password coming from
// the passkey instead of the keyboard.

/** What the server offered for the address in the field: {email, options, salts, fetchedAt}, or null. */
let offer = null;
let lookupCount = 0;
let passkeysOff = !passkeysSupported();

function setBusy(busy) {
  submit.disabled = busy;
  passkeyButton.disabled = busy;
}

function showOffer(visible) {
  passkeyOffer.classList.toggle('is-open', visible);
  passkeyOffer.inert = !visible;
}

async function requestOffer(email) {
  const response = await fetch('/api/passkey/options', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  if (response.status === 404) {
    passkeysOff = true; // the server does not have passkeys turned on
    return null;
  }
  const body = response.ok ? await response.json().catch(() => null) : null;
  return body?.available === true && body.options ? { email, options: body.options, salts: body.salts ?? {}, fetchedAt: Date.now() } : null;
}

async function lookupPasskey() {
  const email = normalizeEmail(emailInput.value);
  lookupCount += 1;
  const mine = lookupCount;
  if (passkeysOff || !EMAIL_SHAPE.test(email)) {
    offer = null;
    showOffer(false);
    return;
  }
  if (offer?.email === email && Date.now() - offer.fetchedAt < OFFER_MAX_AGE_MS) return;
  let found = null;
  try {
    found = await requestOffer(email);
  } catch {
    // Offline or the server is busy: the password form still works, so say nothing.
  }
  if (mine !== lookupCount) return;
  offer = found;
  showOffer(found !== null);
}

passwordInput.addEventListener('input', () => {
  clearStalePasskeys();
});

const lookupSoon = debounce(() => void lookupPasskey(), LOOKUP_DELAY_MS);

emailInput.addEventListener('input', () => {
  if (offer && offer.email !== normalizeEmail(emailInput.value)) {
    offer = null;
    showOffer(false);
  }
  lookupSoon();
});
emailInput.addEventListener('change', () => {
  lookupSoon.cancel();
  void lookupPasskey();
});
if (emailInput.value !== '') void lookupPasskey();

async function signInWithPasskey() {
  errorBox.textContent = '';
  setBusy(true);
  passkeyLabel.textContent = 'Waiting for your passkey...';
  try {
    if (!offer || Date.now() - offer.fetchedAt >= OFFER_MAX_AGE_MS) {
      offer = await requestOffer(normalizeEmail(emailInput.value));
      if (!offer) throw new PasskeyError('failed', MESSAGES.passkey_failed);
    }
    const { email, options, salts } = offer;
    offer = { ...offer, fetchedAt: 0 }; // the challenge is single use: the next click asks for a new one
    const { response, unlock } = await getAssertion({ options, salts, email });
    // This passkey's saved password was already refused: sending it again would only add a failed sign-in.
    if (isStalePasskey(response.id)) throw new PasskeyError('stale', STALE_PASSKEY_MESSAGE);
    const verified = await fetch('/api/passkey/verify', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge: options.challenge, response }),
    });
    const result = await verified.json().catch(() => ({}));
    if (!verified.ok) throw new PasskeyError('failed', MESSAGES[result.error] ?? MESSAGES.passkey_failed);
    let password;
    try {
      password = await unlock(result.wrapped);
    } catch {
      throw new PasskeyError('stale', STALE_PASSKEY_MESSAGE);
    }
    passwordInput.value = password;
    await signIn(response.id);
  } catch (error) {
    passwordInput.value = '';
    errorBox.textContent = error instanceof PasskeyError ? error.message : MESSAGES.upstream_unavailable;
  } finally {
    passkeyLabel.textContent = PASSKEY_LABEL;
    setBusy(false);
  }
}

passkeyButton.addEventListener('click', () => {
  void signInWithPasskey();
});
