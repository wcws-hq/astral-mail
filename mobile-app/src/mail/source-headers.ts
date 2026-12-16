/**
 * Pure parsing of the header block at the top of a message's source, as SOGo's "viewsource" action returns it
 * (UIxMailSourceView.m viewSourceAction: the raw message, HTML-escaped, as text/plain). SOGo's own message list and
 * message view do not carry the Message-ID, In-Reply-To or References, so reading the source is the only way to learn them.
 */

const ENTITIES: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
};
const ADDRESS = /[^\s<>"',;()[\]]+@[^\s<>"',;()[\]]+/g;
const MESSAGE_ID = /<([^<>\s]+)>/g;
/** Largest header block read: a header larger than this is cut off, which only loses fields at its end. */
export const MAX_HEADER_BYTES = 32 * 1024;

/** Undoes the HTML escaping SOGo applies to the source. */
export function unescapeSource(text: unknown): string {
  return String(text).replace(/&(?:lt|gt|amp|quot|#39|#x27);/g, (entity) => ENTITIES[entity] ?? entity);
}

/** The header part of a source: everything before the first empty line. */
function headerBlockOf(source: unknown): string {
  const text = String(source);
  const end = text.search(/\r?\n\r?\n/);
  return end === -1 ? text : text.slice(0, end);
}

/** Header fields keyed by lower-case name, folded lines joined, the first of a repeated field kept. */
function parseHeaderBlock(block: unknown): Map<string, string> {
  const headers = new Map<string, string>();
  for (const line of String(block)
    .replace(/\r?\n[ \t]+/g, ' ')
    .split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim());
  }
  return headers;
}

/** Plain, lower-cased addresses in a header value: "Dana <Dana@X.test>, b@y.test" -> ["dana@x.test", "b@y.test"]. */
function addressesIn(value: unknown): string[] {
  return [...String(value ?? '').matchAll(ADDRESS)].map((match) => match[0].toLowerCase());
}

/** "<id@host>" for any spelling of a Message-ID, or '' when there is none. */
export function normalizeMessageId(value: unknown): string {
  const id = String(value ?? '')
    .trim()
    .replace(/^<+|>+$/g, '')
    .trim();
  return id === '' || /\s/.test(id) ? '' : `<${id}>`;
}

/** Decodes RFC 2047 encoded words ("=?utf-8?B?...?=" and "=?utf-8?Q?...?=") in a header value; anything it cannot decode stays as it was. */
export function decodeWords(value: unknown): string {
  return String(value)
    .replace(/(\?=)\s+(=\?)/g, '$1$2')
    .replace(/=\?([\w-]+)\?([bBqQ])\?([^?]*)\?=/g, (word: string, charset: string, encoding: string, data: string) => {
      try {
        const binary =
          encoding.toUpperCase() === 'B'
            ? atob(data)
            : data
                .replace(/_/g, ' ')
                .replace(/=([0-9A-F]{2})/gi, (_match: string, hex: string) =>
                  String.fromCharCode(Number.parseInt(hex, 16)),
                );
        return new TextDecoder(charset).decode(Uint8Array.from(binary, (character: string) => character.charCodeAt(0)));
      } catch {
        return word;
      }
    });
}

/** Every Message-ID in a References or In-Reply-To value. */
function messageIdsIn(value: unknown): string[] {
  return [...String(value ?? '').matchAll(MESSAGE_ID)].map((match) => `<${match[1]}>`);
}

export interface SourceHeaders {
  messageId: string;
  inReplyTo: string;
  references: string[];
  from: string[];
  to: string[];
  cc: string[];
  subject: string;
  date: number | null;
}

/**
 * What a reply check needs from a message source: {messageId, inReplyTo, references, from, to, cc, subject, date}.
 * `messageId` keeps the sender's spelling (it is searched for on the mail server); matching compares normalised ids.
 */
export function readSourceHeaders(source: unknown): SourceHeaders {
  const headers = parseHeaderBlock(headerBlockOf(unescapeSource(source)));
  const date = Date.parse(headers.get('date') ?? '');
  return {
    messageId: normalizeMessageId(headers.get('message-id')),
    inReplyTo: normalizeMessageId(headers.get('in-reply-to')),
    references: messageIdsIn(headers.get('references')),
    from: addressesIn(headers.get('from')),
    to: addressesIn(headers.get('to')),
    cc: addressesIn(headers.get('cc')),
    subject: decodeWords(headers.get('subject') ?? ''),
    date: Number.isFinite(date) ? date : null,
  };
}
