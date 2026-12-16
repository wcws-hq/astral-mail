/**
 * Where the pictures of a signature are fetched from. A signature carries absolute addresses, because it is read in a
 * mail program on someone else's computer: they have to be this site's public https address. The server says which one
 * that is (PUBLIC_URL, when it is https); without it the address this page was opened at is the best there is.
 *
 * DOM-free apart from the page's own location, so the node tests can run it.
 */
import { getSession } from '../../core/session.js';

const PRIVATE_HOST = /^(?:localhost|.*\.(?:local|lan|internal|localdomain|home\.arpa))$/i;
const PRIVATE_IPV4 = /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.)/;

/** The address to put in front of /sig/... in the signature HTML. */
export const signatureOrigin = () => getSession()?.publicOrigin ?? globalThis.location?.origin ?? '';

/** The addresses whose /sig/ pictures the composer may load while it edits: no server other than this one is contacted. */
export const ownPictureOrigins = () => [globalThis.location?.origin, getSession()?.publicOrigin].filter((origin) => typeof origin === 'string' && origin !== '');

/**
 * Whether a recipient's mail program can be expected to reach `origin`: https, and a name or address that is not only
 * known on this computer or this network. A signature built for any other address shows a missing picture to everyone else.
 */
export function reachableByRecipients(origin) {
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host.includes(':') || PRIVATE_HOST.test(host) || PRIVATE_IPV4.test(host)) return false;
  return host.includes('.');
}
