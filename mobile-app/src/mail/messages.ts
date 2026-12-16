/**
 * Pure parsing of SOGo message list payloads and e-mail addresses.
 * Shapes: getUIDsAction / getHeadersAction in UI/MailerUI/UIxMailListActions.m and
 * Mailbox.service.js ($unwrap, $unwrapHeaders), Message.service.js ($formatFullAddresses).
 */

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
const ANGLE_ADDRESS = /^(.*?)<\s*([^<>]+?)\s*>\s*$/;
const PRIORITY_NORMAL = 3;

export interface Address {
  name: string;
  email: string;
}

export interface Priority {
  level: number;
  name: string;
}

export interface MessageSummary {
  uid: number;
  subject: string;
  from: Address[];
  to: Address[];
  read: boolean;
  flagged: boolean;
  hasAttachment: boolean;
  answered: boolean;
  forwarded: boolean;
  priority: Priority;
  date: string;
  size: string;
  labels: string[];
}

export interface UidEntry {
  uid: number;
  level: number;
  first: boolean;
  count: number;
}

export interface ViewAnswer {
  uids?: unknown;
  threaded?: unknown;
}

export interface Label {
  id: string;
  name: string;
  color: string;
}

/** True for a plausible e-mail address (no display name). */
export function isValidEmail(value: unknown): boolean {
  return EMAIL.test(String(value).trim());
}

function unquote(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"'))
    return trimmed.slice(1, -1).replace(/\\(.)/g, '$1').trim();
  return trimmed;
}

/** Splits "A <a@x.com>, b@y.com; "C, D" <c@z.com>" on commas and semicolons outside quotes and angle brackets. */
export function splitAddressList(text: unknown): string[] {
  const parts: string[] = [];
  let current = '';
  let quoted = false;
  let angle = false;
  for (const char of String(text ?? '')) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === '<') angle = true;
    else if (!quoted && char === '>') angle = false;
    if ((char === ',' || char === ';') && !quoted && !angle) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

/**
 * Parses one address into {name, email}; `email` is '' when none could be found.
 * Accepts "Name <a@b.c>", "<a@b.c>" and "a@b.c".
 */
export function parseAddress(text: unknown): Address {
  const value = String(text ?? '').trim();
  const angled = ANGLE_ADDRESS.exec(value);
  if (angled) return { name: unquote(angled[1] ?? ''), email: (angled[2] ?? '').trim() };
  return isValidEmail(value) ? { name: '', email: value } : { name: unquote(value), email: '' };
}

/** "Name <a@b.c>" (name quoted when it contains specials), or just the email. */
export function formatAddress({ name, email }: { name?: string | null; email?: string | null }): string {
  if (!email) return name ?? '';
  if (!name || name === email) return email;
  const safe = /[",;<>@]/.test(name) ? `"${name.replace(/(["\\])/g, '\\$1')}"` : name;
  return `${safe} <${email}>`;
}

/** Shortest readable label for an address object. */
export function addressLabel(address: { name?: string; email?: string }): string {
  return address.name || address.email || '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function toAddresses(value: unknown): Address[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[])
    .filter(isRecord)
    .map((entry) => ({ name: String(entry.name ?? ''), email: String(entry.email ?? '') }));
}

function toPriority(value: unknown): Priority {
  const record = isRecord(value) ? value : {};
  const level = Number(record.level);
  return { level: Number.isFinite(level) ? level : PRIORITY_NORMAL, name: String(record.name ?? '') };
}

/**
 * Turns SOGo's header table (first row = field names, then one row per message) into message objects.
 * Fields: To, hasAttachment, isFlagged, Subject, From, isRead, Priority, RelativeDate, Size, Flags, uid, isAnswered, isForwarded.
 */
export function parseHeaderRows(rows: unknown): MessageSummary[] {
  if (!Array.isArray(rows) || rows.length < 2 || !Array.isArray(rows[0])) return [];
  const table = rows as unknown[];
  const keys = (table[0] as unknown[]).map((key) => String(key).toLowerCase());
  const messages: MessageSummary[] = [];
  for (const row of table.slice(1)) {
    if (!Array.isArray(row)) continue;
    const record: Record<string, unknown> = Object.fromEntries(
      keys.map((key, index) => [key, (row as unknown[])[index]]),
    );
    if (record.uid === undefined || record.uid === null) continue;
    const labels = (Array.isArray(record.flags) ? (record.flags as unknown[]) : []).map(String);
    messages.push({
      uid: Number(record.uid),
      subject: String(record.subject ?? ''),
      from: toAddresses(record.from),
      to: toAddresses(record.to),
      read: Boolean(record.isread),
      flagged: Boolean(record.isflagged),
      hasAttachment: Boolean(record.hasattachment),
      answered: Boolean(record.isanswered),
      forwarded: Boolean(record.isforwarded),
      priority: toPriority(record.priority),
      date: String(record.relativedate ?? ''),
      size: String(record.size ?? ''),
      labels,
    });
  }
  return messages;
}

/**
 * Parses the `uids` array of a view/changes response into list entries {uid, level, first, count}.
 * Unthreaded: a flat list of numbers. Threaded (SOGoMailSortByThreads): the first row holds the column
 * names ["uid", "level", "first"], each following row is [uid, level, first] (UIxMailListActions threadedUIDs).
 */
export function parseUidList(uids: unknown, threaded: boolean): UidEntry[] {
  if (!Array.isArray(uids)) return [];
  const list = uids as unknown[];
  if (!threaded) return list.map((uid) => ({ uid: Number(uid), level: 0, first: false, count: 1 }));
  const rows = list.slice(1).filter((row): row is unknown[] => Array.isArray(row));
  const entries: UidEntry[] = rows.map(([uid, level, first]) => ({
    uid: Number(uid),
    level: Number(level),
    first: Number(first) === 1,
    count: 1,
  }));
  entries.forEach((entry, index) => {
    if (!entry.first) return;
    let count = 1;
    for (let next = entries[index + count]; next && next.level >= 0 && !next.first; next = entries[index + count])
      count += 1;
    entry.count = count;
  });
  return entries;
}

/**
 * A view answer narrowed to the messages that a second answer for the same folder lists too, in the order of the first.
 * A threaded answer comes out flat: a thread that lost some of its messages has no shape left to draw.
 */
export function intersectViews<T extends ViewAnswer>(
  first: T,
  second: ViewAnswer,
): Omit<T, 'threaded' | 'uids'> & { threaded: false; uids: number[] } {
  const kept = new Set(parseUidList(second.uids, Boolean(second.threaded)).map((entry) => entry.uid));
  return {
    ...first,
    threaded: false,
    uids: parseUidList(first.uids, Boolean(first.threaded))
      .map((entry) => entry.uid)
      .filter((uid) => kept.has(uid)),
  };
}

/** Hides replies of collapsed threads (Mailbox.updateVisibleMessages). `collapsed` holds root uids as strings. */
export function visibleEntries(entries: UidEntry[], collapsed: ReadonlySet<string>): UidEntry[] {
  let hiding = false;
  return entries.filter((entry) => {
    if (entry.first) hiding = collapsed.has(String(entry.uid));
    else if (entry.level < 0) hiding = false;
    return entry.first || !hiding;
  });
}

/** Normalises SOGoMailLabelsColors ({"$label1": ["Important", "#F00"]}) into [{id, name, color}]. */
export function parseLabels(colors: Record<string, unknown> | null | undefined): Label[] {
  return Object.entries(colors ?? {})
    .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))
    .map(([id, value]) => ({ id, name: String(value[0] ?? id), color: String(value[1] ?? '#888888') }));
}
