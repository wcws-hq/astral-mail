/**
 * The notice for someone signing in from a browser the account has not been used from before. The server decides
 * (server/audit.ts) and the Security centre shows it (views/settings/sections/security-centre.js); it is not a banner on
 * every page. This holds what the card needs: the wording helpers and telling the server the notice was seen. No email is
 * sent: the person sees it the next time they open the Security centre on a device that is signed in.
 */
import { request } from './api.js';

const DISMISS_URL = '/api/security/alert/dismiss';
const DATE_FORMAT = { dateStyle: 'medium', timeStyle: 'short' };

export const formatWhen = (timestamp) => new Intl.DateTimeFormat(undefined, DATE_FORMAT).format(new Date(timestamp));

/** "Firefox 128 on Windows" */
export const describeBrowser = (entry) => `${entry.browser} on ${entry.os}`;

/** Tells the server this session has seen the notice. */
export async function dismissSignInAlert() {
  await request(DISMISS_URL, { method: 'POST' });
}
