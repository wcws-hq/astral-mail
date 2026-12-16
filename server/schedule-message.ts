import { randomUUID } from 'node:crypto';
import { domainToASCII } from 'node:url';
import MailComposer from 'nodemailer/lib/mail-composer';
import { z } from 'zod';

const MAX_ADDRESS_CHARS = 512;
const MAX_LOCAL_PART = 64;
const MAX_DOMAIN_CHARS = 253;
const MAX_RECIPIENTS = 200;
/** Matches the route's request size limit: the text may carry pasted pictures as data: URLs. */
const MAX_TEXT_CHARS = 10_485_760;
const MAX_SUBJECT_CHARS = 998;
const MAX_FILENAME_CHARS = 255;
const MAX_LISTED_RECIPIENTS = 20;
const MAX_LABEL_CHARS = 63;
// eslint-disable-next-line no-control-regex -- control characters are exactly what is being refused
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const ATOM = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+$/;
const LABEL_CHARS = /^[a-z0-9-]+$/;
const DATA_IMAGE = /(["'])data:(image\/(?:png|jpe?g|gif|webp|bmp));base64,([A-Za-z0-9+/=]+)\1/gi;
const MAX_INLINE_IMAGES = 50;
/** X-Priority and Importance headers for the composer's priority levels (SOGo writes the same X-Priority values). */
const PRIORITY_HEADERS: Readonly<Record<number, Readonly<Record<string, string>>>> = {
  1: { 'X-Priority': '1 (Highest)', Importance: 'high' },
  2: { 'X-Priority': '2 (High)', Importance: 'high' },
  4: { 'X-Priority': '4 (Low)', Importance: 'low' },
  5: { 'X-Priority': '5 (Lowest)', Importance: 'low' },
};
const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i;
const NAMED_ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** The fields the composer posts when it saves or sends a draft (compose-model.js savePayload). Anything else is refused. */
export const composedMessage = z.strictObject({
  from: z.string().min(1).max(MAX_ADDRESS_CHARS),
  replyTo: z.string().max(MAX_ADDRESS_CHARS).optional(),
  to: z.array(z.string().max(MAX_ADDRESS_CHARS)).max(MAX_RECIPIENTS),
  cc: z.array(z.string().max(MAX_ADDRESS_CHARS)).max(MAX_RECIPIENTS),
  bcc: z.array(z.string().max(MAX_ADDRESS_CHARS)).max(MAX_RECIPIENTS),
  subject: z.string().max(MAX_SUBJECT_CHARS),
  priority: z.number().int().min(1).max(5),
  receipt: z.boolean(),
  isHTML: z.boolean(),
  text: z.string().max(MAX_TEXT_CHARS),
});
export type ComposedMessage = z.infer<typeof composedMessage>;

export interface Mailbox {
  readonly name: string;
  readonly address: string;
}

export interface MessageAttachment {
  readonly filename: string;
  readonly contentType: string;
  readonly content: Buffer;
}

export type MessageProblem = 'invalid_from' | 'invalid_reply_to' | 'invalid_recipient' | 'no_recipient' | 'too_many_recipients' | 'invalid_subject' | 'invalid_attachment';

export class MessageError extends Error {
  public readonly problem: MessageProblem;

  public constructor(problem: MessageProblem) {
    super(problem);
    this.name = 'MessageError';
    this.problem = problem;
  }
}

export interface BuiltMessage {
  readonly raw: Buffer;
  readonly from: string;
  /** Every address the mail server must deliver to: To, Cc, Bcc (never written into the headers) and the optional copy to self. */
  readonly recipients: readonly string[];
  /** What the Scheduled list may show. */
  readonly summary: { readonly to: string[]; readonly subject: string };
}

function isDomainLabel(label: string): boolean {
  return label.length <= MAX_LABEL_CHARS && LABEL_CHARS.test(label) && !label.startsWith('-') && !label.endsWith('-');
}
/** Domain in its ASCII form when it is a plain host name of two or more labels, otherwise undefined. */
function asciiDomain(domain: string): string | undefined {
  const ascii = domainToASCII(domain.toLowerCase());
  if (ascii === '' || ascii.length > MAX_DOMAIN_CHARS) return undefined;
  const labels = ascii.split('.');
  return labels.length >= 2 && labels.every(isDomainLabel) ? ascii : undefined;
}

interface InlineImage {
  readonly filename: string;
  readonly content: Buffer;
  readonly contentType: string;
  readonly cid: string;
  readonly contentDisposition: 'inline';
}

/**
 * Pictures pasted into the composer arrive inside the HTML as data: URLs, which many mail programs refuse to show. They
 * become inline attachments referenced by cid:, the way mail programs expect. Only common image types are converted.
 */
function inlineImages(html: string): { html: string; images: InlineImage[] } {
  const images: InlineImage[] = [];
  const converted = html.replace(DATA_IMAGE, (whole, quote: string, type: string, data: string) => {
    if (images.length >= MAX_INLINE_IMAGES) return whole;
    const contentType = type.toLowerCase();
    const cid = `${randomUUID()}@inline`;
    images.push({ filename: `image-${images.length + 1}.${contentType.slice('image/'.length).replace('jpeg', 'jpg')}`, content: Buffer.from(data, 'base64'), contentType, cid, contentDisposition: 'inline' });
    return `${quote}cid:${cid}${quote}`;
  });
  return { html: converted, images };
}
/** Splits `name <address>`, `"name" <address>`, `<address>` or a bare address. Returns undefined for anything else. */
export function parseMailbox(value: string): Mailbox | undefined {
  const text = value.trim();
  if (text === '' || text.length > MAX_ADDRESS_CHARS || CONTROL_CHARS.test(text)) return undefined;
  let name = '';
  let address = text;
  if (text.endsWith('>')) {
    const open = text.lastIndexOf('<');
    if (open === -1) return undefined;
    address = text.slice(open + 1, -1).trim();
    name = text.slice(0, open).trim();
    // A quoted name must be quoted all the way; a bare name cannot contain a quote or an angle bracket.
    if (name.startsWith('"')) {
      if (name.length < 2 || !name.endsWith('"')) return undefined;
      name = name.slice(1, -1).replace(/\\(["\\])/g, '$1');
    } else if (name.includes('"')) {
      return undefined;
    }
    if (/[<>]/.test(name)) return undefined;
  }
  const at = address.lastIndexOf('@');
  if (at < 1 || address.length > MAX_ADDRESS_CHARS) return undefined;
  const local = address.slice(0, at);
  const domain = asciiDomain(address.slice(at + 1));
  if (local.length > MAX_LOCAL_PART || !local.split('.').every((atom) => ATOM.test(atom)) || domain === undefined) return undefined;
  return { name, address: `${local}@${domain}` };
}

/** A header value must be one line of plain text. */
function isHeaderSafe(value: string): boolean {
  return !CONTROL_CHARS.test(value.replace(/\t/g, ' '));
}

function mailboxOrThrow(value: string, problem: MessageProblem): Mailbox {
  const mailbox = parseMailbox(value);
  if (!mailbox) throw new MessageError(problem);
  return mailbox;
}

const HIDDEN_BLOCK_OPEN = /<(?:head|style|script|title)\b/iy;
const HIDDEN_BLOCK_CLOSE = /<\/(?:head|style|script|title)>/gi;
const LINE_BREAK_TAG = /<br\s*\/?>/iy;
const BLOCK_END_TAG = /<\/(?:p|div|li|tr|h[1-6]|blockquote|pre)>/iy;

function matchesAt(pattern: RegExp, text: string, index: number): RegExpExecArray | null {
  pattern.lastIndex = index;
  return pattern.exec(text);
}

/**
 * Removes tags in one pass over the text. Every step moves forward, and a missing closer is remembered, so the work is
 * linear in the input however the angle brackets are arranged (the composer's text is attacker controlled).
 */
function stripTags(html: string): string {
  const out: string[] = [];
  let position = 0;
  let noClosingBracket = false;
  let noHiddenBlockEnd = false;
  while (position < html.length) {
    const open = html.indexOf('<', position);
    if (open === -1) break;
    out.push(html.slice(position, open));
    if (!noHiddenBlockEnd && matchesAt(HIDDEN_BLOCK_OPEN, html, open)) {
      HIDDEN_BLOCK_CLOSE.lastIndex = open;
      const close = HIDDEN_BLOCK_CLOSE.exec(html);
      if (close) {
        position = close.index + close[0].length;
        continue;
      }
      noHiddenBlockEnd = true;
    }
    const lineBreak = matchesAt(LINE_BREAK_TAG, html, open);
    if (lineBreak) {
      out.push('\n');
      position = open + lineBreak[0].length;
      continue;
    }
    const blockEnd = matchesAt(BLOCK_END_TAG, html, open);
    if (blockEnd) {
      out.push('\n');
      position = open + blockEnd[0].length;
      continue;
    }
    const close = noClosingBracket ? -1 : html.indexOf('>', open);
    if (close === -1) {
      // No tag can end any more, so what is left is plain text.
      noClosingBracket = true;
      out.push('<');
      position = open + 1;
      continue;
    }
    position = close + 1;
  }
  out.push(html.slice(position));
  return out.join('');
}

function trimLineEnd(line: string): string {
  let end = line.length;
  while (end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) end -= 1;
  return end === line.length ? line : line.slice(0, end);
}

/** Turns the composer's HTML into the plain-text alternative that goes in the same message. */
export function htmlToText(html: string): string {
  const text = stripTags(html).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity.startsWith('#')) {
      const code = entity[1]?.toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? whole;
  });
  return text
    .split('\n')
    .map(trimLineEnd)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** A file name that is safe in a header and cannot carry a path. */
export function safeFilename(name: string): string | undefined {
  const cleaned = name.replace(/[\\/]/g, '-').trim();
  if (cleaned === '' || cleaned.length > MAX_FILENAME_CHARS || !isHeaderSafe(cleaned)) return undefined;
  return cleaned;
}

export function safeContentType(type: string): string {
  return CONTENT_TYPE.test(type) ? type.toLowerCase() : 'application/octet-stream';
}

/**
 * Builds the final RFC 5322 message from what the composer sent and the attachments fetched from the draft. The
 * message is made here, by nodemailer's MailComposer, from validated pieces only: every address is parsed and
 * rebuilt, every header value must be one line, and nothing from the browser is ever pasted into the output as text.
 * Bcc recipients and the copy to self go to the envelope and never into a header. The Date header is the send time.
 *
 * @throws MessageError naming the first problem found
 */
export async function buildMessage(input: {
  readonly message: ComposedMessage;
  readonly sendAt: number;
  readonly attachments: readonly MessageAttachment[];
  readonly copyTo?: string | undefined;
}): Promise<BuiltMessage> {
  const { message } = input;
  const from = mailboxOrThrow(message.from, 'invalid_from');
  const replyTo = message.replyTo === undefined || message.replyTo.trim() === '' ? undefined : mailboxOrThrow(message.replyTo, 'invalid_reply_to');
  const to = message.to.map((entry) => mailboxOrThrow(entry, 'invalid_recipient'));
  const cc = message.cc.map((entry) => mailboxOrThrow(entry, 'invalid_recipient'));
  const bcc = message.bcc.map((entry) => mailboxOrThrow(entry, 'invalid_recipient'));
  const listed = [...to, ...cc, ...bcc];
  if (listed.length === 0) throw new MessageError('no_recipient');
  if (listed.length > MAX_RECIPIENTS) throw new MessageError('too_many_recipients');
  if (!isHeaderSafe(message.subject)) throw new MessageError('invalid_subject');
  for (const attachment of input.attachments) if (safeFilename(attachment.filename) !== attachment.filename) throw new MessageError('invalid_attachment');

  const recipients = new Map<string, string>();
  for (const mailbox of [...listed, ...(input.copyTo ? [mailboxOrThrow(input.copyTo, 'invalid_from')] : [])]) {
    if (!recipients.has(mailbox.address.toLowerCase())) recipients.set(mailbox.address.toLowerCase(), mailbox.address);
  }

  const inline = message.isHTML ? inlineImages(message.text) : undefined;
  const plain = message.isHTML ? htmlToText(message.text) : message.text;
  const headers: Record<string, string> = {};
  if (message.receipt) headers['Disposition-Notification-To'] = `<${from.address}>`;
  const priority = PRIORITY_HEADERS[message.priority];
  if (priority) Object.assign(headers, priority);
  const composer = new MailComposer({
    from: { name: from.name, address: from.address },
    ...(replyTo ? { replyTo: { name: replyTo.name, address: replyTo.address } } : {}),
    to: to.map(toAddressObject),
    cc: cc.map(toAddressObject),
    subject: message.subject,
    text: plain,
    ...(inline ? { html: inline.html } : {}),
    date: new Date(input.sendAt),
    headers,
    attachments: [
      ...input.attachments.map((attachment) => ({
        filename: attachment.filename,
        content: attachment.content,
        contentType: safeContentType(attachment.contentType),
        contentDisposition: 'attachment' as const,
      })),
      ...(inline?.images ?? []),
    ],
  });
  const raw = await composer.compile().build();
  return {
    raw,
    from: from.address,
    recipients: [...recipients.values()],
    summary: {
      to: listed.slice(0, MAX_LISTED_RECIPIENTS).map((mailbox) => (mailbox.name === '' ? mailbox.address : `${mailbox.name} <${mailbox.address}>`)),
      subject: message.subject,
    },
  };
}

function toAddressObject(mailbox: Mailbox): { name: string; address: string } {
  return { name: mailbox.name, address: mailbox.address };
}
