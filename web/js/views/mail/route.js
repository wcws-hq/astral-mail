/**
 * Mail route encoding. Routes look like:
 *   #/mail/INBOX                 folder of the primary account (path segments are the IMAP path)
 *   #/mail/INBOX/Sub             nested folder
 *   #/mail/INBOX/12              message 12 in INBOX (a trailing number that is not itself a folder)
 *   #/mail/@1/INBOX              folder of the second (external) account: a leading "@<id>" segment
 *   #/mail/~starred              flagged messages from all folders of the primary account
 *   #/mail/~scheduled            sends waiting for their time (kept by this app's backend, not a SOGo folder)
 *   #/mail/~scheduled/<id>       one of them on its own page (the reading pane, where there is no room for it beside the list)
 *   #/mail/~reminders            snoozed messages and follow-ups (kept by this app's backend or in the settings, not a SOGo folder)
 *   #/mail/~reminders/<id>       one of them on its own page
 */

export const STARRED = '~starred';
export const SCHEDULED = '~scheduled';
export const REMINDERS = '~reminders';
const ACCOUNT_SEGMENT = /^@(\d+)$/;
const UID_SEGMENT = /^\d+$/;
export const PRIMARY_ACCOUNT = '0';

/** Segments after "#/mail/" for a folder. */
export function folderSegments(accountId, path) {
  const prefix = String(accountId) === PRIMARY_ACCOUNT ? [] : [`@${accountId}`];
  return [...prefix, ...String(path).split('/').filter(Boolean)];
}

export function messageRouteSegments(accountId, path, uid) {
  return [...folderSegments(accountId, path), String(uid)];
}

/**
 * Interprets mail route segments.
 * @param {string[]} segments
 * @param {(accountId: string, path: string) => boolean} isFolder tells whether a folder exists
 * @returns {{kind: 'starred'} | {kind: 'scheduled', id: string | null} | {kind: 'reminders', id: string | null} | {kind: 'folder', accountId: string, path: string} | {kind: 'message', accountId: string, path: string, uid: number} | {kind: 'unknown', accountId: string, path: string}}
 */
export function parseMailRoute(segments, isFolder) {
  if (segments[0] === STARRED) return { kind: 'starred' };
  if (segments[0] === SCHEDULED) return { kind: 'scheduled', id: segments[1] ?? null };
  if (segments[0] === REMINDERS) return { kind: 'reminders', id: segments[1] ?? null };
  let accountId = PRIMARY_ACCOUNT;
  let rest = segments;
  const account = segments[0] ? ACCOUNT_SEGMENT.exec(segments[0]) : null;
  if (account) {
    accountId = account[1] ?? PRIMARY_ACCOUNT;
    rest = segments.slice(1);
  }
  if (rest.length === 0) return { kind: 'folder', accountId, path: 'INBOX' };
  const full = rest.join('/');
  if (isFolder(accountId, full)) return { kind: 'folder', accountId, path: full };
  const last = rest.at(-1) ?? '';
  const parent = rest.slice(0, -1).join('/');
  if (rest.length > 1 && UID_SEGMENT.test(last) && isFolder(accountId, parent)) {
    return { kind: 'message', accountId, path: parent, uid: Number(last) };
  }
  return { kind: 'unknown', accountId, path: full };
}
