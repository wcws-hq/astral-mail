/** Wording and small decisions for the Security centre card, kept apart from the markup so they can be tested. */

const METHOD_LABELS = { password: 'Password', passkey: 'Passkey' };
const MOBILE_SYSTEMS = new Set(['Android', 'iOS', 'iPadOS']);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const methodLabel = (method) => METHOD_LABELS[method] ?? 'Password';

export const deviceIcon = (os) => (MOBILE_SYSTEMS.has(os) ? 'smartphone' : 'monitor');

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago". */
export function relativeTime(then, now = Date.now()) {
  const gap = Math.max(0, now - then);
  if (gap < MINUTE) return 'just now';
  const plural = (count, unit) => `${count} ${unit}${count === 1 ? '' : 's'} ago`;
  if (gap < HOUR) return plural(Math.floor(gap / MINUTE), 'minute');
  if (gap < DAY) return plural(Math.floor(gap / HOUR), 'hour');
  return plural(Math.floor(gap / DAY), 'day');
}

/**
 * One line of the recent sign-ins list.
 * @returns {{tone: 'ok' | 'warn', title: string}}
 */
export function describeSignIn(event) {
  if (event.result === 'success') return { tone: 'ok', title: event.newBrowser ? 'Signed in from a new browser' : 'Signed in' };
  const times = event.count > 1 ? `${event.count} times` : 'once';
  if (event.result === 'blocked') return { tone: 'warn', title: `Sign-in blocked by the attempt limits (${times})` };
  return { tone: 'warn', title: event.count > 1 ? `Wrong password or code, ${times}` : 'Wrong password or code' };
}

const ACTION_TITLES = {
  app_password_created: { tone: 'ok', title: 'App password created for scheduled send' },
  app_password_rotated: { tone: 'ok', title: 'App password replaced with a new one' },
  app_password_removed: { tone: 'ok', title: 'App password deleted in mailcow' },
  app_password_removal_pending: { tone: 'warn', title: 'An app password could not be deleted in mailcow yet and is waiting to be retried' },
  device_added: { tone: 'ok', title: 'Phone added for notifications' },
  device_removed: { tone: 'ok', title: 'Phone removed' },
  device_token_dropped: { tone: 'warn', title: 'A phone stopped accepting notifications and its registration was cleared' },
  phone_sync_created: { tone: 'ok', title: 'Calendar and contacts sync password created for a phone' },
  phone_sync_revoked: { tone: 'ok', title: 'Calendar and contacts sync password for a phone revoked' },
  device_resume_enabled: { tone: 'ok', title: 'A phone was set to stay signed in' },
  device_resume_reuse: { tone: 'warn', title: 'A phone sign-in token was used twice, so the phone was removed and its saved sign-in deleted' },
  import_started: { tone: 'ok', title: "Mail import started: the other provider's password is held by a mailcow sync job until it is removed" },
  import_finished: { tone: 'ok', title: 'Mail import finished' },
  import_failed: { tone: 'warn', title: 'Mail import ended with an error' },
  import_cancelled: { tone: 'ok', title: 'Mail import cancelled and its saved connection removed' },
};

/**
 * One line of the security changes list.
 * @returns {{tone: 'ok' | 'warn', title: string}}
 */
export function describeAction(action) {
  return ACTION_TITLES[action.kind] ?? { tone: 'ok', title: 'Security setting changed' };
}

const PLATFORM_LABELS = { ios: 'iPhone', android: 'Android phone' };

/** The name of a registered phone with its kind, for example "iPhone: Sam's phone". */
export function phoneTitle(device) {
  const kind = PLATFORM_LABELS[device.platform] ?? 'Phone';
  return device.name ? `${kind}: ${device.name}` : kind;
}

/** The name of a phone sync password (an app password in mailcow named "astral-mail phone sync <date>"), for example "Calendar and contacts sync from 2026-11-16". */
export function phoneSyncTitle(password) {
  const day = /^astral-mail phone sync (\d{4}-\d{2}-\d{2})/.exec(password.name)?.[1];
  return day ? `Calendar and contacts sync from ${day}` : 'Calendar and contacts sync';
}

/** Whether a registered phone is set up to receive notifications. */
export function pushStatus(device) {
  return device.push === 'registered' ? { on: true, label: 'Notifications on' } : { on: false, label: 'Notifications off' };
}

/** Where the list of sign-ins is kept, in plain words. */
export function retentionNote(persistent) {
  return persistent
    ? 'The server keeps your last 30 sign-ins and 20 failed attempts, with the network (not the full address), browser and system. It never keeps passwords or codes.'
    : 'This server keeps the list in memory only: a restart empties it. It holds your last 30 sign-ins and 20 failed attempts, with the network (not the full address), browser and system. It never keeps passwords or codes.';
}

/**
 * The checklist at the top of the card. Each item says what is known, and says so plainly when it is not.
 * @param {{passkeysAvailable: boolean, passkeyCount: number, scheduledAvailable: boolean, credential: object | null}} facts
 * @returns {{id: string, label: string, status: 'yes' | 'no' | 'unknown' | 'off', text: string}[]}
 */
export function checklist({ passkeysAvailable, passkeyCount, scheduledAvailable, credential }) {
  const items = [
    {
      id: 'two-step',
      label: 'Two-step verification',
      status: 'unknown',
      text: 'Managed on the mail server, which asks for it when you sign in here. This page cannot tell whether it is on; check it on the mail server account page.',
    },
  ];
  if (!passkeysAvailable) {
    items.push({ id: 'passkey', label: 'Passkey added', status: 'off', text: 'Passkeys are not turned on for this webmail.' });
  } else if (passkeyCount > 0) {
    items.push({ id: 'passkey', label: 'Passkey added', status: 'yes', text: passkeyCount === 1 ? '1 passkey can sign you in here.' : `${passkeyCount} passkeys can sign you in here.` });
  } else {
    items.push({ id: 'passkey', label: 'Passkey added', status: 'no', text: 'No passkey yet. Your password is the only way in.' });
  }
  if (!scheduledAvailable) {
    items.push({ id: 'app-password', label: 'App password for scheduled send', status: 'off', text: 'Scheduled send is not turned on for this webmail, so no app password is stored.' });
  } else if (credential?.configured === true) {
    const broken = credential.state === 'rejected' || credential.state === 'unreadable';
    items.push({
      id: 'app-password',
      label: 'App password for scheduled send',
      status: 'yes',
      text: broken ? 'Stored on this server, but it is not working right now. Check Scheduled send.' : 'Stored encrypted on this server. It can send mail as you while you are away.',
    });
  } else {
    items.push({ id: 'app-password', label: 'App password for scheduled send', status: 'no', text: 'None stored on this server.' });
  }
  return items;
}
