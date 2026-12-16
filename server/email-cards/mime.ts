/**
 * The raw message source to what the extractors read: the HTML body, the calendar parts, and the sender's domain.
 * postal-mime does the MIME work (nested multiparts, quoted-printable, base64, the charsets of each part); the limits are
 * set here so a hostile message costs a bounded amount: nesting depth, part count, header bytes, and the size of what is kept.
 */
import PostalMime from 'postal-mime';
import type { Email } from 'postal-mime';
import type { CalendarPart } from './extractors/ical.ts';

/** The source is cut before it reaches the parser; a message larger than this is read as far as it goes. */
export const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_NESTING = 12;
const MAX_HEADERS_BYTES = 256 * 1024;
const MAX_PARTS = 200;
const MAX_CALENDAR_BYTES = 512 * 1024;
const MAX_CALENDARS = 8;
const CALENDAR_TYPES: readonly string[] = ['text/calendar', 'application/ics', 'text/x-vcalendar'];
const ICS_NAME = /\.ics$/i;

export interface ReadMessage {
  /** The domain of the From address, lower case, or ''. */
  readonly senderDomain: string;
  readonly html: string;
  readonly calendars: readonly CalendarPart[];
}

/** The message, or null when it cannot be read as mail at all. */
export async function readMessage(source: string | Uint8Array): Promise<ReadMessage | null> {
  let parsed: Email;
  try {
    parsed = await PostalMime.parse(source, {
      maxNestingDepth: MAX_NESTING,
      maxHeadersSize: MAX_HEADERS_BYTES,
      maxPartCount: MAX_PARTS,
      attachmentEncoding: 'arraybuffer',
      rfc822Attachments: false,
    });
  } catch {
    return null;
  }
  const address = parsed.from?.address ?? '';
  const calendars: CalendarPart[] = [];
  for (const attachment of parsed.attachments) {
    const type = attachment.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
    const named = attachment.filename !== null && ICS_NAME.test(attachment.filename);
    if (!CALENDAR_TYPES.includes(type) && !(named && (type === 'application/octet-stream' || type === ''))) continue;
    const bytes = typeof attachment.content === 'string' ? new TextEncoder().encode(attachment.content) : new Uint8Array(attachment.content);
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_CALENDAR_BYTES) continue;
    calendars.push({ text: new TextDecoder('utf-8').decode(bytes), method: attachment.method ?? null });
    if (calendars.length >= MAX_CALENDARS) break;
  }
  return { senderDomain: address.includes('@') ? (address.split('@').pop() ?? '').toLowerCase() : '', html: parsed.html ?? '', calendars };
}
