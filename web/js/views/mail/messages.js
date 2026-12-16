/**
 * Pure parsing of SOGo message list payloads and e-mail addresses.
 * Shapes: getUIDsAction / getHeadersAction in UI/MailerUI/UIxMailListActions.m and
 * Mailbox.service.js ($unwrap, $unwrapHeaders), Message.service.js ($formatFullAddresses).
 */

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
const ANGLE_ADDRESS = /^(.*?)<\s*([^<>]+?)\s*>\s*$/;
const PRIORITY_NORMAL = 3;

/** True for a plausible e-mail address (no display name). */
export function isValidEmail(value) {
  return EMAIL.test(String(value).trim());
}

function unquote(text) {
  const trimmed = text.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed.slice(1, -1).replace(/\\(.)/g, '$1').trim();
  return trimmed;
}

/** Splits "A <a@x.com>, b@y.com; "C, D" <c@z.com>" on commas and semicolons outside quotes and angle brackets. */
export function splitAddressList(text) {
  const parts = [];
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
export function parseAddress(text) {
  const value = String(text ?? '').trim();
  const angled = ANGLE_ADDRESS.exec(value);
  if (angled) return { name: unquote(angled[1] ?? ''), email: (angled[2] ?? '').trim() };
  return isValidEmail(value) ? { name: '', email: value } : { name: unquote(value), email: '' };
}

/** "Name <a@b.c>" (name quoted when it contains specials), or just the email. */
export function formatAddress({ name, email }) {
  if (!email) return name ?? '';
  if (!name || name === email) return email;
  const safe = /[",;<>@]/.test(name) ? `"${name.replace(/(["\\])/g, '\\$1')}"` : name;
  return `${safe} <${email}>`;
}

/** Shortest readable label for an address object. */
export function addressLabel(address) {
  return address.name || address.email || '';
}

function toAddresses(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({ name: String(entry.name ?? ''), email: String(entry.email ?? '') }));
}

function toPriority(value) {
  const level = Number(value?.level);
  return { level: Number.isFinite(level) ? level : PRIORITY_NORMAL, name: String(value?.name ?? '') };
}

/**
 * Turns SOGo's header table (first row = field names, then one row per message) into message objects.
 * Fields: To, hasAttachment, isFlagged, Subject, From, isRead, Priority, RelativeDate, Size, Flags, uid, isAnswered, isForwarded.
 */
export function parseHeaderRows(rows) {
  if (!Array.isArray(rows) || rows.length < 2 || !Array.isArray(rows[0])) return [];
  const keys = rows[0].map((key) => String(key).toLowerCase());
  const messages = [];
  for (const row of rows.slice(1)) {
    if (!Array.isArray(row)) continue;
    const record = Object.fromEntries(keys.map((key, index) => [key, row[index]]));
    if (record.uid === undefined || record.uid === null) continue;
    const labels = (Array.isArray(record.flags) ? record.flags : []).map(String);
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
export function parseUidList(uids, threaded) {
  if (!Array.isArray(uids)) return [];
  if (!threaded) return uids.map((uid) => ({ uid: Number(uid), level: 0, first: false, count: 1 }));
  const rows = uids.slice(1).filter(Array.isArray);
  const entries = rows.map(([uid, level, first]) => ({ uid: Number(uid), level: Number(level), first: Number(first) === 1, count: 1 }));
  entries.forEach((entry, index) => {
    if (!entry.first) return;
    let count = 1;
    while (entries[index + count] && entries[index + count].level >= 0 && !entries[index + count].first) count += 1;
    entry.count = count;
  });
  return entries;
}

/**
 * A view answer narrowed to the messages that a second answer for the same folder lists too, in the order of the first.
 * A threaded answer comes out flat: a thread that lost some of its messages has no shape left to draw.
 * @param {{uids?: unknown, threaded?: unknown}} first
 * @param {{uids?: unknown, threaded?: unknown}} second
 */
export function intersectViews(first, second) {
  const kept = new Set(parseUidList(second.uids, Boolean(second.threaded)).map((entry) => entry.uid));
  return { ...first, threaded: false, uids: parseUidList(first.uids, Boolean(first.threaded)).map((entry) => entry.uid).filter((uid) => kept.has(uid)) };
}

/** Hides replies of collapsed threads (Mailbox.updateVisibleMessages). `collapsed` holds root uids as strings. */
export function visibleEntries(entries, collapsed) {
  let hiding = false;
  return entries.filter((entry) => {
    if (entry.first) hiding = collapsed.has(String(entry.uid));
    else if (entry.level < 0) hiding = false;
    return entry.first || !hiding;
  });
}

/** Normalises SOGoMailLabelsColors ({"$label1": ["Important", "#F00"]}) into [{id, name, color}]. */
export function parseLabels(colors) {
  return Object.entries(colors ?? {})
    .filter(([, value]) => Array.isArray(value))
    .map(([id, value]) => ({ id, name: String(value[0] ?? id), color: String(value[1] ?? '#888888') }));
}
