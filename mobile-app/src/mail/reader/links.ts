/**
 * What a tap inside the message page does. The page has no script and no network of its own, so every navigation it asks
 * for is decided here: the first document is allowed, web links go to the in-app browser, mailto: opens the composer,
 * tel: opens the phone, and everything else (data:, javascript:, file:, intent:, other apps) is refused.
 */

export interface ComposeParams {
  mode: 'new';
  to: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  body?: string;
}

export type Navigation =
  | { kind: 'allow' }
  | { kind: 'block' }
  | { kind: 'browser'; url: string }
  | { kind: 'compose'; params: ComposeParams }
  | { kind: 'phone'; url: string };

const WEB = /^https?:\/\/[^\s/?#]+/i;
const TEL = /^tel:[+\d\s().#*;,-]{1,40}$/i;
const MAX_URL = 4096;

/** Percent-decodes; text that cannot be decoded stays as it was. `plus` reads "+" as a space (query values only). */
function decode(value: string, plus: boolean): string {
  try {
    return decodeURIComponent(plus ? value.replace(/\+/g, ' ') : value);
  } catch {
    return value;
  }
}

/** A mailto: link as composer parameters. Null when it names no address at all. */
export function parseMailto(url: string): ComposeParams | null {
  if (!/^mailto:/i.test(url)) return null;
  const rest = url.slice('mailto:'.length);
  const [recipient = '', query = ''] = rest.split('?', 2);
  // The address list is before the query, where "+" is a plus (a plus-address), not a space.
  const params: Record<string, string> = {};
  for (const pair of query.split('&')) {
    const [name = '', value = ''] = pair.split('=', 2);
    if (name !== '') params[name.toLowerCase()] = decode(value, true);
  }
  const to = [decode(recipient, false), params.to ?? ''].filter((entry) => entry !== '').join(',');
  const cc = params.cc ?? '';
  const bcc = params.bcc ?? '';
  if (to === '' && cc === '' && bcc === '') return null;
  const result: ComposeParams = { mode: 'new', to };
  if (cc !== '') result.cc = cc;
  if (bcc !== '') result.bcc = bcc;
  if (params.subject) result.subject = params.subject;
  if (params.body) result.body = params.body;
  return result;
}

/** The first document of the page, and jumps inside it. */
export const isOwnDocument = (url: string): boolean => url === 'about:blank' || url.startsWith('about:blank#');

export function decideNavigation(request: { url: string; isTopFrame?: boolean }): Navigation {
  const { url } = request;
  if (url.length > MAX_URL) return { kind: 'block' };
  if (isOwnDocument(url)) return { kind: 'allow' };
  if (request.isTopFrame === false) return { kind: 'block' };
  if (WEB.test(url)) return { kind: 'browser', url };
  if (TEL.test(url)) return { kind: 'phone', url };
  const compose = parseMailto(url);
  return compose ? { kind: 'compose', params: compose } : { kind: 'block' };
}
