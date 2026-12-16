/**
 * Links out of a card. The server only sends http(s) addresses, and this module checks again: a card never opens
 * anything else. Leaving the app asks first, unless the address is the sender's own site or a well-known meeting
 * service (those are the "Join" buttons people press every day).
 */
import { confirmDialog } from '../../../core/ui.js';

const MAX_URL = 2048;
/** Meeting services whose join links open without a question. A host matches itself and any subdomain. */
const MEETING_HOSTS = ['meet.google.com', 'zoom.us', 'zoomgov.com', 'teams.microsoft.com', 'teams.live.com', 'webex.com', 'whereby.com', 'meet.jit.si', 'gotomeet.me', 'gotomeeting.com'];

const within = (host, domain) => host === domain || host.endsWith(`.${domain}`);

/** The normalised address when `value` is an absolute http or https URL without credentials, else null. */
export function safeUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_URL || Array.from(value).some((char) => char.charCodeAt(0) <= 32 || (char.charCodeAt(0) >= 127 && char.charCodeAt(0) <= 159))) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.password !== '' || url.hostname === '') return null;
  return url.href;
}

/** Whether a host may be opened without asking: a meeting service, or the sender's own domain (`sender.domain`). */
export function isTrustedHost(host, sender) {
  const name = String(host ?? '').toLowerCase();
  if (name === '') return false;
  if (MEETING_HOSTS.some((domain) => within(name, domain))) return true;
  const own = String(sender?.domain ?? '').toLowerCase();
  return own !== '' && within(name, own);
}

/**
 * Opens the address of a card action in a new tab. Resolves true when it was opened.
 * @param {{url: string|null, sameDomain?: boolean}} action
 * @param {{sender?: {domain?: string}, confirm?: typeof confirmDialog, open?: (url: string, target: string, features: string) => unknown}} [options]
 */
export async function openAction(action, { sender, confirm = confirmDialog, open = (...args) => window.open(...args) } = {}) {
  const url = safeUrl(action?.url);
  if (!url) return false;
  const { hostname } = new URL(url);
  if (!action.sameDomain && !isTrustedHost(hostname, sender)) {
    const ok = await confirm({ title: 'Open this link?', message: `This opens ${hostname} in a new tab. The sender and that site may see your visit.`, confirmLabel: 'Open' });
    if (!ok) return false;
  }
  open(url, '_blank', 'noopener,noreferrer');
  return true;
}
