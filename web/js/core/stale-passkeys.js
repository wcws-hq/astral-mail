/**
 * Passkeys whose saved password the mail server already refused in this tab. The login page does not send such a
 * passkey's password again on its own: every try is a failed sign-in on the server's shared budget. Typing a password
 * clears the list, so the person stays in control.
 */
const KEY = 'astral.stalePasskeys';
const MAX_IDS = 20;

/** @param {Storage} storage @returns {string[]} */
function read(storage) {
  try {
    const parsed = JSON.parse(storage.getItem(KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

/** @param {string} credentialId @param {Storage} storage */
export function isStalePasskey(credentialId, storage = window.sessionStorage) {
  return read(storage).includes(credentialId);
}

/** @param {string} credentialId @param {Storage} storage */
export function markStalePasskey(credentialId, storage = window.sessionStorage) {
  const ids = [...read(storage).filter((entry) => entry !== credentialId), credentialId].slice(-MAX_IDS);
  try {
    storage.setItem(KEY, JSON.stringify(ids));
  } catch {
    // Storage is blocked: the worst case is one more failed try, as before.
  }
}

/** @param {Storage} storage */
export function clearStalePasskeys(storage = window.sessionStorage) {
  try {
    storage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}
