/**
 * The mailboxes behind dev/fake-mail.ts's fake IMAP server: folders of messages with uids, flags and internal dates, and
 * just enough of RFC 3501 (SELECT, UID SEARCH, UID FETCH, UID STORE, UID COPY and MOVE, EXPUNGE) for imapflow to move
 * a message between folders and look for replies. Messages are ASCII; search values are matched as case-insensitive substrings.
 */

export interface StoredMessage {
  readonly uid: number;
  flags: Set<string>;
  readonly raw: string;
  readonly internalDate: Date;
}

interface Folder {
  readonly uidValidity: number;
  nextUid: number;
  highestModseq: number;
  messages: StoredMessage[];
}

/** What happened to a folder: `sequence` and `exists` are as a server tells them (the count after the change), `flags` those of the message. */
export interface MailboxChange {
  readonly folder: string;
  readonly kind: 'exists' | 'flags' | 'expunge';
  readonly sequence: number;
  readonly exists: number;
  readonly uid: number;
  readonly flags: readonly string[];
}

type ChangeListener = (event: MailboxChange) => void;

export interface AddOptions {
  readonly flags?: readonly string[];
  readonly internalDate?: Date;
}

const CRLF = '\r\n';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export class FakeMailboxes {
  private readonly folders = new Map<string, Folder>();
  private readonly listeners = new Set<ChangeListener>();

  public constructor(names: readonly string[]) {
    for (const name of names) this.create(name);
  }

  public names(): string[] {
    return [...this.folders.keys()];
  }

  public has(name: string): boolean {
    return this.folders.has(name);
  }

  public create(name: string): void {
    if (!this.folders.has(name)) this.folders.set(name, { uidValidity: 1_000 + this.folders.size, nextUid: 1, highestModseq: 1, messages: [] });
  }

  /** Calls `listener` for every message added, re-flagged or removed in any folder; returns the function that stops it. */
  public onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Files a message and returns its uid. */
  public add(name: string, raw: string, options: AddOptions = {}): number {
    const folder = this.folder(name);
    const uid = folder.nextUid;
    folder.nextUid += 1;
    folder.highestModseq += 1;
    const message: StoredMessage = { uid, flags: new Set(options.flags ?? []), raw, internalDate: options.internalDate ?? new Date() };
    folder.messages.push(message);
    this.emit(name, 'exists', folder.messages.length, folder.messages.length, message);
    return uid;
  }

  /** Replaces the flags of a message; false when there is no such message. */
  public setFlags(name: string, uid: number, flags: readonly string[]): boolean {
    const folder = this.folder(name);
    const index = folder.messages.findIndex((message) => message.uid === uid);
    const message = folder.messages[index];
    if (message === undefined) return false;
    message.flags = new Set(flags);
    folder.highestModseq += 1;
    this.emit(name, 'flags', index + 1, folder.messages.length, message);
    return true;
  }

  public messages(name: string): readonly StoredMessage[] {
    return this.folder(name).messages;
  }

  public info(name: string): { uidValidity: number; nextUid: number; exists: number; highestModseq: number } {
    const folder = this.folder(name);
    return { uidValidity: folder.uidValidity, nextUid: folder.nextUid, exists: folder.messages.length, highestModseq: folder.highestModseq };
  }

  /** Moves or copies the messages with these uids; returns [old uid, new uid] pairs, or undefined when the target folder does not exist. */
  public transfer(source: string, target: string, uids: readonly number[], move: boolean): [number, number][] | undefined {
    if (!this.folders.has(target)) return undefined;
    const from = this.folder(source);
    const moving = from.messages.filter((entry) => uids.includes(entry.uid));
    const pairs: [number, number][] = [];
    for (const message of moving) {
      pairs.push([message.uid, this.add(target, message.raw, { flags: [...message.flags], internalDate: message.internalDate })]);
    }
    if (move) this.remove(source, (message) => uids.includes(message.uid));
    return pairs;
  }

  /** Removes the messages flagged \Deleted (from the given uids when set); returns their sequence numbers, highest first. */
  public expunge(name: string, only?: readonly number[]): number[] {
    return this.remove(name, (message) => message.flags.has('\\Deleted') && (only === undefined || only.includes(message.uid)));
  }

  /** Removes the messages that match, one at a time from the highest sequence number down (so each announced number is still valid). */
  private remove(name: string, matches: (message: StoredMessage) => boolean): number[] {
    const folder = this.folder(name);
    const gone: number[] = [];
    for (let index = folder.messages.length - 1; index >= 0; index -= 1) {
      const message = folder.messages[index];
      if (message === undefined || !matches(message)) continue;
      folder.messages.splice(index, 1);
      folder.highestModseq += 1;
      gone.push(index + 1);
      this.emit(name, 'expunge', index + 1, folder.messages.length, message);
    }
    return gone;
  }

  private emit(folder: string, kind: MailboxChange['kind'], sequence: number, exists: number, message: StoredMessage): void {
    const event: MailboxChange = { folder, kind, sequence, exists, uid: message.uid, flags: [...message.flags] };
    for (const listener of this.listeners) listener(event);
  }

  private folder(name: string): Folder {
    const folder = this.folders.get(name);
    if (!folder) throw new Error(`no folder ${name}`);
    return folder;
  }
}

// ---- parsing -----------------------------------------------------------------------------------------------------

/** Splits arguments on spaces outside quotes and parentheses; a quoted string loses its quotes, a group keeps its parentheses. */
export function tokens(text: string): string[] {
  const out: string[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text.charAt(index);
    if (char === ' ') {
      index += 1;
    } else if (char === '"') {
      let value = '';
      index += 1;
      while (index < text.length && text.charAt(index) !== '"') {
        if (text.charAt(index) === '\\') index += 1;
        value += text.charAt(index);
        index += 1;
      }
      index += 1;
      out.push(value);
    } else if (char === '(') {
      let depth = 0;
      let end = index;
      for (; end < text.length; end += 1) {
        if (text.charAt(end) === '(') depth += 1;
        if (text.charAt(end) === ')') depth -= 1;
        if (depth === 0) break;
      }
      out.push(text.slice(index, end + 1));
      index = end + 1;
    } else {
      let end = index;
      while (end < text.length && text.charAt(end) !== ' ') end += 1;
      out.push(text.slice(index, end));
      index = end;
    }
  }
  return out;
}

/** A uid or sequence set such as "5", "1,3", "2:4" or "7:*", as the numbers it selects among `all`. */
export function expandSet(set: string, all: readonly number[]): number[] {
  const last = all.at(-1) ?? 0;
  const picked = new Set<number>();
  for (const part of set.split(',')) {
    const [from = '', to] = part.split(':');
    const low = from === '*' ? last : Number(from);
    const high = to === undefined ? low : to === '*' ? last : Number(to);
    for (const value of all) if (value >= Math.min(low, high) && value <= Math.max(low, high)) picked.add(value);
  }
  return [...picked];
}

function headerBlock(raw: string): string {
  const end = raw.search(/\r?\n\r?\n/);
  return end === -1 ? raw : raw.slice(0, end);
}

/** Header fields of a raw message, folded lines joined; every occurrence is kept, in order. */
function headerFields(raw: string): { name: string; value: string }[] {
  return headerBlock(raw)
    .replace(/\r?\n[ \t]+/g, ' ')
    .split(/\r?\n/)
    .filter((line) => line.includes(':'))
    .map((line) => ({ name: line.slice(0, line.indexOf(':')).trim(), value: line.slice(line.indexOf(':') + 1).trim() }));
}

function headerValue(raw: string, name: string): string | undefined {
  return headerFields(raw).find((field) => field.name.toLowerCase() === name.toLowerCase())?.value;
}

function parseDay(text: string): number {
  const [day = '', month = '', year = ''] = text.split('-');
  return Date.UTC(Number(year), MONTHS.indexOf(month.toLowerCase()), Number(day));
}

type Predicate = (message: StoredMessage, sequence: number) => boolean;

/** Search keys of RFC 3501 that the dev and test code needs; an unknown key matches nothing. */
function compile(list: string[], position: { at: number }, uids: readonly number[]): Predicate {
  const rawKey = list[position.at] ?? '';
  const key = rawKey.toUpperCase();
  position.at += 1;
  const next = (): string => {
    const value = list[position.at] ?? '';
    position.at += 1;
    return value;
  };
  const contains = (header: string): Predicate => {
    const wanted = next().toLowerCase();
    return (message) => (headerValue(message.raw, header) ?? '').toLowerCase().includes(wanted);
  };
  switch (key) {
    case 'ALL':
      return () => true;
    case 'SEEN':
      return (message) => message.flags.has('\\Seen');
    case 'UNSEEN':
      return (message) => !message.flags.has('\\Seen');
    case 'FLAGGED':
      return (message) => message.flags.has('\\Flagged');
    case 'UNFLAGGED':
      return (message) => !message.flags.has('\\Flagged');
    case 'DELETED':
      return (message) => message.flags.has('\\Deleted');
    case 'UNDELETED':
      return (message) => !message.flags.has('\\Deleted');
    case 'SINCE': {
      const day = parseDay(next());
      return (message) => Date.UTC(message.internalDate.getUTCFullYear(), message.internalDate.getUTCMonth(), message.internalDate.getUTCDate()) >= day;
    }
    case 'BEFORE': {
      const day = parseDay(next());
      return (message) => Date.UTC(message.internalDate.getUTCFullYear(), message.internalDate.getUTCMonth(), message.internalDate.getUTCDate()) < day;
    }
    case 'FROM':
    case 'TO':
    case 'CC':
    case 'BCC':
    case 'SUBJECT':
      return contains(key);
    case 'HEADER': {
      const name = next();
      const wanted = next().toLowerCase();
      return (message) => headerFields(message.raw).some((field) => field.name.toLowerCase() === name.toLowerCase() && field.value.toLowerCase().includes(wanted));
    }
    case 'BODY':
    case 'TEXT': {
      const wanted = next().toLowerCase();
      return (message) => message.raw.toLowerCase().includes(wanted);
    }
    case 'UID': {
      const chosen = new Set(expandSet(next(), uids));
      return (message) => chosen.has(message.uid);
    }
    case 'NOT': {
      const inner = compile(list, position, uids);
      return (message, sequence) => !inner(message, sequence);
    }
    case 'OR': {
      const left = compile(list, position, uids);
      const right = compile(list, position, uids);
      return (message, sequence) => left(message, sequence) || right(message, sequence);
    }
    default:
      return rawKey.startsWith('(') ? conjunction(tokens(rawKey.slice(1, -1)), uids) : () => false;
  }
}

function conjunction(list: string[], uids: readonly number[]): Predicate {
  const position = { at: 0 };
  const parts: Predicate[] = [];
  while (position.at < list.length) parts.push(compile(list, position, uids));
  return (message, sequence) => parts.every((part) => part(message, sequence));
}

/** Uids of the messages that match a SEARCH argument such as `SINCE 1-Jan-2030 OR HEADER References "<a@x>" FROM "bob@x"`. */
export function searchUids(messages: readonly StoredMessage[], criteria: string): number[] {
  let list = tokens(criteria);
  if (list[0]?.toUpperCase() === 'CHARSET') list = list.slice(2);
  const matches = conjunction(list.length === 0 ? ['ALL'] : list, messages.map((message) => message.uid));
  return messages.filter((message, index) => matches(message, index + 1)).map((message) => message.uid);
}

// ---- FETCH -------------------------------------------------------------------------------------------------------

const quote = (value: string | undefined): string => (value === undefined || value === '' ? 'NIL' : `"${value.replace(/(["\\])/g, '\\$1')}"`);

/** An address list as IMAP writes it: (("name" NIL "mailbox" "host") ...) or NIL. */
function envelopeAddresses(value: string | undefined): string {
  if (value === undefined || value.trim() === '') return 'NIL';
  const entries = value.split(',').map((entry) => {
    // eslint-disable-next-line security/detect-unsafe-regex -- dev fake; test input only
    const match = /^\s*(?:"?([^"<]*?)"?\s*)?<([^<>]+)>\s*$/.exec(entry) ?? /^\s*()(\S+)\s*$/.exec(entry);
    const address = match?.[2] ?? entry.trim();
    const [mailbox = '', host = ''] = address.split('@');
    return `(${quote(match?.[1]?.trim())} NIL ${quote(mailbox)} ${quote(host)})`;
  });
  return `(${entries.join('')})`;
}

function envelope(raw: string): string {
  const from = envelopeAddresses(headerValue(raw, 'From'));
  return `(${[
    quote(headerValue(raw, 'Date')),
    quote(headerValue(raw, 'Subject')),
    from,
    from,
    envelopeAddresses(headerValue(raw, 'Reply-To') ?? headerValue(raw, 'From')),
    envelopeAddresses(headerValue(raw, 'To')),
    envelopeAddresses(headerValue(raw, 'Cc')),
    envelopeAddresses(headerValue(raw, 'Bcc')),
    quote(headerValue(raw, 'In-Reply-To')),
    quote(headerValue(raw, 'Message-ID')),
  ].join(' ')})`;
}

const imapDate = (date: Date): string =>
  `${String(date.getUTCDate()).padStart(2, '0')}-${(MONTHS[date.getUTCMonth()] ?? 'jan').replace(/^./, (letter) => letter.toUpperCase())}-${date.getUTCFullYear()} ${date.toISOString().slice(11, 19)} +0000`;

/** One `* <seq> FETCH (...)` response for a message and the items asked for (the text inside the parentheses of the command). */
export function fetchResponse(message: StoredMessage, sequence: number, items: string): string {
  const parts: string[] = [`UID ${message.uid}`];
  if (/\bFLAGS\b/i.test(items)) parts.push(`FLAGS (${[...message.flags].join(' ')})`);
  if (/\bINTERNALDATE\b/i.test(items)) parts.push(`INTERNALDATE "${imapDate(message.internalDate)}"`);
  if (/\bRFC822\.SIZE\b/i.test(items)) parts.push(`RFC822.SIZE ${message.raw.length}`);
  if (/\bENVELOPE\b/i.test(items)) parts.push(`ENVELOPE ${envelope(message.raw)}`);
  const fields = /BODY(?:\.PEEK)?\[HEADER\.FIELDS \(([^)]*)\)\]/i.exec(items);
  if (fields) {
    const wanted = (fields[1] ?? '').split(/\s+/).filter(Boolean);
    const lines = headerFields(message.raw).filter((field) => wanted.some((name) => name.toLowerCase() === field.name.toLowerCase()));
    const text = `${lines.map((field) => `${field.name}: ${field.value}${CRLF}`).join('')}${CRLF}`;
    parts.push(`BODY[HEADER.FIELDS (${wanted.join(' ')})] {${text.length}}${CRLF}${text}`);
  }
  // The whole header block, optionally only the first bytes of it (BODY.PEEK[HEADER]<0.n>), as a real server answers.
  if (/BODY(?:\.PEEK)?\[HEADER\]/i.test(items)) {
    const range = /<(\d+)\.(\d+)>/.exec(items);
    const end = message.raw.indexOf(`${CRLF}${CRLF}`);
    const whole = end === -1 ? message.raw : message.raw.slice(0, end + CRLF.length * 2);
    const start = Number(range?.[1] ?? 0);
    const text = range?.[2] === undefined ? whole : whole.slice(start, start + Number(range[2]));
    parts.push(`BODY[HEADER]${range === null ? '' : `<${start}>`} {${text.length}}${CRLF}${text}`);
  }
  if (/BODY(?:\.PEEK)?\[\]/i.test(items)) parts.push(`BODY[] {${message.raw.length}}${CRLF}${message.raw}`);
  return `* ${sequence} FETCH (${parts.join(' ')})`;
}
