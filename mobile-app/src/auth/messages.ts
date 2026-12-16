/** What a person reads for each error code of the sign-in routes. Same words as web/js/login.js. */
export const SIGN_IN_MESSAGES: Record<string, string> = {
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

export const FALLBACK_SIGN_IN_MESSAGE = 'Sign in failed. Try again.';
export const OFFLINE_SIGN_IN_MESSAGE = 'The server could not be reached. Check your connection and the server address.';
export const STALE_PASSKEY_MESSAGE =
  'This passkey no longer unlocks your account, probably because your mailbox password changed. Sign in with your password, then remove the passkey in Settings and add it again.';
export const SESSION_ENDED_MESSAGE = 'Your session has ended. Sign in again.';

export function signInMessage(code: string | undefined): string {
  return (code !== undefined ? SIGN_IN_MESSAGES[code] : undefined) ?? FALLBACK_SIGN_IN_MESSAGE;
}
