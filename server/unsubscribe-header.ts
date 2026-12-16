/**
 * Reads the List-Unsubscribe and List-Unsubscribe-Post headers of a message (RFC 2369, RFC 8058) from its raw source
 * and turns them into the few ways this app is willing to act on them. Pure: no network, no SOGo.
 */
import { isIP } from 'node:net';

const MAX_HEADER_BYTES = 256 * 1024;
const MAX_ENTRIES = 8;
const MAX_URL_LENGTH = 2048;
const MAX_ADDRESSES = 5;
const MAX_SUBJECT = 200;
const MAX_BODY = 1000;
const HTTPS_PORT = '443';
const ONE_CLICK = /^\s*List-Unsubscribe=One-Click\s*$/i;
const ENTRY = /<([^<>]*)>/g;
const COMMENT = /\([^()]*\)/g;
const isControl = (code: number): boolean => code < 0x20 || code === 0x7f;
const hasControl = (text: string): boolean => stripControl(text, false).length !== text.length;

export interface UnsubscribeMailto {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly subject: string;
  readonly body: string;
}

interface UnsubscribeOptions {
  /** The server can perform RFC 8058 one-click unsubscribe against this host, so the browser never visits the sender. */
  readonly oneClick: { readonly host: string } | undefined;
  /** An address the person can send an unsubscribe message to. */
  readonly mailto: UnsubscribeMailto | undefined;
  /** A page the person can open after confirming that it leaves this app. */
  readonly web: { readonly url: string; readonly host: string; readonly secure: boolean } | undefined;
}

export type ListUnsubscribeEntry = { readonly kind: 'mailto' | 'http' | 'https'; readonly url: string };

/** The header block of a raw message, with folded lines joined. Stops at the first blank line or after a size limit. */
export function unfoldedHeaders(source: string): string[] {
  const head = source.slice(0, MAX_HEADER_BYTES);
  const end = /\r?\n\r?\n/.exec(head);
  const block = end ? head.slice(0, end.index) : head;
  return block.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/);
}

/** Every value of header `name` (case-insensitive), in order. */
export function headerValues(lines: readonly string[], name: string): string[] {
  const prefix = `${name.toLowerCase()}:`;
  return lines.filter((line) => line.toLowerCase().startsWith(prefix)).map((line) => line.slice(prefix.length).trim());
}

/**
 * The URLs of a List-Unsubscribe field: every <...> group, whitespace inside it removed (a long URL may be folded),
 * comments outside the brackets ignored. Anything that is not an absolute http, https or mailto URL is dropped, as is
 * everything past the eighth entry.
 */
export function parseListUnsubscribe(value: string): ListUnsubscribeEntry[] {
  const entries: ListUnsubscribeEntry[] = [];
  for (const match of value.replace(COMMENT, ' ').matchAll(ENTRY)) {
    if (entries.length >= MAX_ENTRIES) break;
    const url = (match[1] ?? '').replace(/\s+/g, '');
    if (url === '' || url.length > MAX_URL_LENGTH || hasControl(url)) continue;
    const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(url)?.[1]?.toLowerCase();
    if (scheme === 'mailto' || scheme === 'http' || scheme === 'https') entries.push({ kind: scheme, url });
  }
  return entries;
}

/** True for a web address that may carry a one-click POST: https, no credentials, a real host name, the default port. */
export function isOneClickUrl(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && usableHost(url) && (url.port === '' || url.port === HTTPS_PORT);
}

function usableHost(url: URL): boolean {
  const host = url.hostname;
  if (url.username !== '' || url.password !== '' || host === '' || host.length > 253) return false;
  return isIP(host.replace(/^\[|\]$/g, '')) === 0 && host.includes('.');
}

function decode(text: string): string | undefined {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

const LOCAL_PART = /^[^\s@<>(),;:\\"[\]]{1,64}$/;
const DOMAIN_LABEL = /^[A-Za-z0-9-]{1,63}$/;

function isAddress(text: string): boolean {
  const at = text.lastIndexOf('@');
  if (at < 1 || text.length > 254 || !LOCAL_PART.test(text.slice(0, at))) return false;
  const labels = text.slice(at + 1).split('.');
  return labels.length >= 2 && labels.every((label) => DOMAIN_LABEL.test(label)) && (labels.at(-1)?.length ?? 0) >= 2;
}

function addresses(text: string): string[] {
  const found: string[] = [];
  for (const piece of text.split(',')) {
    const address = (decode(piece) ?? '').trim();
    if (isAddress(address) && !found.includes(address)) found.push(address);
    if (found.length >= MAX_ADDRESSES) break;
  }
  return found;
}

function stripControl(text: string, keepNewline: boolean): string {
  let kept = '';
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (!isControl(code) || (keepNewline && code === 0x0a)) kept += text.charAt(index);
  }
  return kept;
}
const cleanLine = (text: string, limit: number): string => stripControl(text.replace(/[\r\n\t]+/g, ' '), false).slice(0, limit);
const cleanBody = (text: string): string => stripControl(text.replace(/\r\n?/g, '\n'), true).slice(0, MAX_BODY);

/**
 * A mailto: URL (RFC 6068) as the pieces the composer needs. Only to, cc, subject and body are read; every other
 * header (bcc, from, in-reply-to and so on) is ignored. Returns undefined when no valid address remains.
 */
export function parseMailto(url: string): UnsubscribeMailto | undefined {
  const rest = url.replace(/^mailto:/i, '');
  const split = rest.indexOf('?');
  const target = split === -1 ? rest : rest.slice(0, split);
  const query = split === -1 ? '' : rest.slice(split + 1);
  const to = addresses(target);
  let cc: string[] = [];
  let subject = '';
  let body = '';
  for (const pair of query.split('&')) {
    const equals = pair.indexOf('=');
    if (equals === -1) continue;
    const key = pair.slice(0, equals).toLowerCase();
    const raw = pair.slice(equals + 1);
    if (key === 'to') to.push(...addresses(raw).filter((address) => !to.includes(address)));
    else if (key === 'cc') cc = addresses(raw);
    else if (key === 'subject') subject = cleanLine(decode(raw) ?? '', MAX_SUBJECT);
    else if (key === 'body') body = cleanBody(decode(raw) ?? '');
  }
  if (to.length === 0) return undefined;
  return { to: to.slice(0, MAX_ADDRESSES), cc, subject, body };
}

export interface UnsubscribeOffer {
  readonly options: UnsubscribeOptions;
  /** The address the server may POST to, present exactly when options.oneClick is. Never sent to the browser. */
  readonly oneClickUrl: string | undefined;
}

/**
 * What can be done to unsubscribe from the message with this raw source, or undefined when it offers nothing usable.
 * A message with more than one List-Unsubscribe or List-Unsubscribe-Post header is not trusted for one-click, and one
 * with more than one List-Unsubscribe header is refused altogether: nobody can say which one is meant.
 */
export function readUnsubscribe(source: string): UnsubscribeOffer | undefined {
  const lines = unfoldedHeaders(source);
  const fields = headerValues(lines, 'List-Unsubscribe');
  const [field] = fields;
  if (fields.length !== 1 || field === undefined) return undefined;
  const entries = parseListUnsubscribe(field);
  const posts = headerValues(lines, 'List-Unsubscribe-Post');
  const oneClickAllowed = posts.length === 1 && ONE_CLICK.test(posts[0] ?? '');

  const oneClickUrl = oneClickAllowed ? entries.find((entry) => entry.kind === 'https' && isOneClickUrl(entry.url))?.url : undefined;
  const mailtoEntry = entries.find((entry) => entry.kind === 'mailto' && parseMailto(entry.url) !== undefined);
  const mailto = mailtoEntry ? parseMailto(mailtoEntry.url) : undefined;
  const page = entries.find((entry) => entry.kind === 'https') ?? entries.find((entry) => entry.kind === 'http');
  const web = page && webTarget(page.url);
  if (!oneClickUrl && !mailto && !web) return undefined;
  return { options: { oneClick: oneClickUrl ? { host: new URL(oneClickUrl).hostname } : undefined, mailto, web }, oneClickUrl };
}

function webTarget(url: string): { url: string; host: string; secure: boolean } | undefined {
  try {
    const parsed = new URL(url);
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username !== '' || parsed.password !== '' || parsed.hostname === '') return undefined;
    return { url: parsed.href, host: parsed.hostname, secure: parsed.protocol === 'https:' };
  } catch {
    return undefined;
  }
}
