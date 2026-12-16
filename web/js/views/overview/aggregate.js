/**
 * DOM-free aggregation for the Overview: day buckets, weekday profile, ranked senders and folders. Dates are "civil
 * dates" (UTC midnight standing for a calendar day, see calendar/dates.js) so nothing shifts with the viewer's zone.
 */
import { addDays, isoDay } from '../calendar/dates.js';
import { DAY_COUNT } from './queries.js';

const WEEK = 7;
const HEAT_LEVELS = 4;

/** The `count` days ending on `today`, oldest first, with the ISO strings the date filter needs. */
export function windowDays(today, count = DAY_COUNT) {
  return Array.from({ length: count }, (_, index) => {
    const date = addDays(today, index - (count - 1));
    return { index, date, iso: isoDay(date), next: isoDay(addDays(date, 1)), weekday: date.getUTCDay() };
  });
}

/**
 * Joins each day with the uids SOGo returned for it and with the set of uids that are still unread.
 * @param {ReturnType<typeof windowDays>} days
 * @param {number[][]} uidLists uids per day, same order as days
 * @param {Set<number>} unreadUids
 */
export function bucketDays(days, uidLists, unreadUids) {
  return days.map((day, index) => {
    const uids = uidLists[index] ?? [];
    const unread = uids.reduce((sum, uid) => sum + (unreadUids.has(uid) ? 1 : 0), 0);
    return { ...day, uids, total: uids.length, unread, read: uids.length - unread };
  });
}

/** Sum of `total` over buckets[from, to). */
export function sumTotals(buckets, from, to) {
  let sum = 0;
  for (let index = Math.max(0, from); index < Math.min(buckets.length, to); index += 1) sum += buckets[index]?.total ?? 0;
  return sum;
}

/**
 * The last 7 days against the 7 before them. Needs at least 14 days of buckets, otherwise null.
 * @returns {{current: number, previous: number, delta: number} | null}
 */
export function weekComparison(buckets) {
  if (buckets.length < WEEK * 2) return null;
  const current = sumTotals(buckets, buckets.length - WEEK, buckets.length);
  const previous = sumTotals(buckets, buckets.length - WEEK * 2, buckets.length - WEEK);
  return { current, previous, delta: current - previous };
}

/** The day with the most messages (the latest one on a tie), or null when no day has any. */
export function busiestDay(buckets) {
  let best = null;
  for (const bucket of buckets) {
    if (bucket.total > 0 && (best === null || bucket.total >= best.total)) best = bucket;
  }
  return best;
}

/** A 0 to 4 intensity for a value against the largest value. 0 only for 0. */
export function heatLevel(value, max) {
  if (!(value > 0) || !(max > 0)) return 0;
  return Math.min(HEAT_LEVELS, Math.max(1, Math.ceil((value / max) * HEAT_LEVELS)));
}

/**
 * Average messages per weekday over the buckets, in display order starting at `firstDay` (0 = Sunday). `peak` marks the
 * weekday(s) with the highest average (none when there is no mail).
 */
export function weekdayProfile(buckets, firstDay = 1) {
  const sums = Array.from({ length: WEEK }, () => ({ total: 0, days: 0 }));
  for (const bucket of buckets) {
    const slot = sums[bucket.weekday];
    if (slot) {
      slot.total += bucket.total;
      slot.days += 1;
    }
  }
  const rows = Array.from({ length: WEEK }, (_, offset) => {
    const weekday = (firstDay + offset) % WEEK;
    const { total, days } = sums[weekday] ?? { total: 0, days: 0 };
    return { weekday, total, days, average: days > 0 ? total / days : 0 };
  });
  const max = Math.max(0, ...rows.map((row) => row.average));
  return rows.map((row) => ({ ...row, level: heatLevel(row.average, max), peak: max > 0 && row.average === max }));
}

function senderKey(from) {
  const email = (from?.email ?? '').trim().toLowerCase();
  return email || (from?.name ?? '').trim().toLowerCase();
}

/**
 * Ranks senders of the given messages. Messages from the user's own addresses are left out. The display name is the
 * one used most often with that address.
 * @param {{from: {name: string, email: string}[], read: boolean}[]} messages
 * @param {Set<string>} ownEmails lower-case addresses
 * @param {number} limit
 * @returns {{key: string, email: string, name: string, count: number, unread: number}[]}
 */
export function rankSenders(messages, ownEmails, limit = 5) {
  const groups = new Map();
  for (const message of messages) {
    const from = message.from[0];
    const key = senderKey(from);
    if (!key || ownEmails.has((from?.email ?? '').toLowerCase())) continue;
    const group = groups.get(key) ?? { key, email: from?.email ?? '', names: new Map(), count: 0, unread: 0 };
    group.count += 1;
    if (!message.read) group.unread += 1;
    const name = (from?.name ?? '').trim();
    if (name) group.names.set(name, (group.names.get(name) ?? 0) + 1);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => {
      const [bestName] = [...group.names.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? [''];
      return { key: group.key, email: group.email, name: bestName || group.email, count: group.count, unread: group.unread };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/**
 * The most frequent sender among messages that arrived in the last `days` days, taken from the uid sets of the day
 * buckets. Returns null unless every message of that period is among `messages`, so the answer is never partial.
 * @returns {{name: string, email: string, count: number, total: number} | null}
 */
export function topSenderInDays(messages, buckets, days, ownEmails) {
  const recent = new Set(buckets.slice(-days).flatMap((bucket) => bucket.uids));
  if (recent.size === 0) return null;
  const known = new Set(messages.map((message) => message.uid));
  for (const uid of recent) if (!known.has(uid)) return null;
  const inPeriod = messages.filter((message) => recent.has(message.uid));
  const [top] = rankSenders(inPeriod, ownEmails, 1);
  return top ? { name: top.name, email: top.email, count: top.count, total: inPeriod.length } : null;
}

/** Messages with attachments among the given ones. Null when there are no messages. */
export function attachmentShare(messages) {
  if (messages.length === 0) return null;
  const count = messages.filter((message) => message.hasAttachment).length;
  return { count, total: messages.length, percent: Math.round((count / messages.length) * 100) };
}

/**
 * Ranks folders by message count and scales the bars against the largest. Folders whose count could not be read
 * (`total` null) are left out and counted in `unreadable`.
 * @param {{id: string, name: string, type: string, total: number | null, unseen: number | null}[]} entries
 */
export function rankFolders(entries) {
  const known = entries.filter((entry) => entry.total !== null);
  const max = Math.max(1, ...known.map((entry) => entry.total));
  const rows = known
    .map((entry, order) => ({ ...entry, order }))
    .sort((a, b) => b.total - a.total || a.order - b.order)
    .map((entry) => {
      const unseen = Math.min(entry.unseen ?? 0, entry.total);
      return { ...entry, unseen, width: entry.total / max, unseenWidth: unseen / max };
    });
  return { rows, unreadable: entries.length - known.length };
}

/** Lower-case addresses of the user's identities, for leaving their own mail out of sender rankings. */
export function ownAddresses(accountsList) {
  const out = new Set();
  for (const account of accountsList) {
    for (const identity of account.identities ?? []) {
      if (identity?.email) out.add(String(identity.email).toLowerCase());
    }
  }
  return out;
}
