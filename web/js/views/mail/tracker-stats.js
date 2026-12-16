/**
 * The rolling privacy report: which tracking services showed up in the mail this person opened, and which senders
 * embed them. DOM-free. Stored in SOGo settings under settings.AstralMail.trackerStats (core/astral-settings.js), so it
 * follows the account to other devices; nothing is ever sent anywhere else.
 *
 * Shape: {v: 1, weeks: {"2026-11-09": {n, t: {domain: count}, s: {senderDomain: count}}}, seen: [messageKey]}
 * `n` messages with trackers opened that week, `t` tracker hits per tracking domain, `s` such messages per sender domain.
 * Weekly buckets keep the stored size small: the report covers the last 90 days to the nearest week. The record is
 * capped in every dimension (weeks, entries per week, remembered message keys, total size), so it cannot grow without
 * limit, and a stored value that does not fit the shape is ignored, never trusted.
 */

export const STATS_PATH = 'trackerStats';
const DAY_MS = 86_400_000;
export const WINDOW_DAYS = 90;
const MAX_WEEKS = 14;
const MAX_ENTRIES_PER_WEEK = 30;
const MAX_SEEN = 300;
const MAX_JSON_CHARS = 24_000;
const MAX_COUNT = 1_000_000;
const DOMAIN = /^[a-z0-9][a-z0-9.-]{0,78}$/;
const WEEK_KEY = /^\d{4}-\d{2}-\d{2}$/;
const SEEN_KEY = /^[0-9a-f]{8}$/;

/** A statistics record with nothing in it. */
export const emptyStats = () => ({ v: 1, weeks: {}, seen: [] });

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The Monday (UTC) of the week `time` falls in, as YYYY-MM-DD. */
export function weekStart(time) {
  const date = new Date(time);
  const sinceMonday = (date.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - sinceMonday)).toISOString().slice(0, 10);
}

/** A short stable key for a message (its mailbox and uid), so opening it twice counts once. FNV-1a, 8 hex digits. */
export function messageKey(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function cleanCounts(raw) {
  const counts = {};
  if (!isRecord(raw)) return counts;
  for (const [domain, count] of Object.entries(raw)) {
    if (DOMAIN.test(domain) && Number.isInteger(count) && count > 0) counts[domain] = Math.min(count, MAX_COUNT);
  }
  return keepTop(counts, MAX_ENTRIES_PER_WEEK);
}

/** The `limit` biggest entries of a {name: count} record. */
function keepTop(counts, limit) {
  const entries = Object.entries(counts);
  if (entries.length <= limit) return counts;
  return Object.fromEntries(entries.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit));
}

/** Trims the record to its limits: newest weeks, biggest entries, newest keys, and finally whole old weeks until it fits. */
function fit(stats) {
  const weeks = Object.keys(stats.weeks).sort().slice(-MAX_WEEKS);
  let next = { v: 1, weeks: Object.fromEntries(weeks.map((week) => [week, stats.weeks[week]])), seen: stats.seen.slice(-MAX_SEEN) };
  while (JSON.stringify(next).length > MAX_JSON_CHARS && Object.keys(next.weeks).length > 1) {
    const [oldest] = Object.keys(next.weeks).sort();
    const rest = { ...next.weeks };
    delete rest[oldest];
    next = { ...next, weeks: rest };
  }
  return next;
}

/** A stored value as a valid record; anything unexpected is dropped, and a value that is not a record becomes empty. */
export function normalizeStats(raw) {
  if (!isRecord(raw) || raw.v !== 1 || !isRecord(raw.weeks)) return emptyStats();
  const weeks = {};
  for (const [week, entry] of Object.entries(raw.weeks)) {
    if (!WEEK_KEY.test(week) || Number.isNaN(Date.parse(week)) || !isRecord(entry)) continue;
    const n = Number.isInteger(entry.n) && entry.n > 0 ? Math.min(entry.n, MAX_COUNT) : 0;
    weeks[week] = { n, t: cleanCounts(entry.t), s: cleanCounts(entry.s) };
  }
  const seen = Array.isArray(raw.seen) ? raw.seen.filter((key) => typeof key === 'string' && SEEN_KEY.test(key)) : [];
  return fit({ v: 1, weeks, seen });
}

/**
 * The record after one opened message with trackers. A message already counted (same key) changes nothing, and the
 * same record is returned so the caller can skip saving.
 * @param {object} stats a normalized record
 * @param {{key: string, sender: string, hits: {domain: string, count: number}[], now: number}} message
 *   `sender` is the sender's domain, `hits` the trackers found
 */
export function recordMessage(stats, { key, sender, hits, now }) {
  if (hits.length === 0 || stats.seen.includes(key)) return stats;
  const week = weekStart(now);
  const current = stats.weeks[week] ?? { n: 0, t: {}, s: {} };
  const t = { ...current.t };
  for (const { domain, count } of hits) {
    if (DOMAIN.test(domain)) t[domain] = Math.min((t[domain] ?? 0) + count, MAX_COUNT);
  }
  const s = { ...current.s };
  const from = String(sender).toLowerCase();
  if (DOMAIN.test(from)) s[from] = Math.min((s[from] ?? 0) + 1, MAX_COUNT);
  const entry = { n: Math.min(current.n + 1, MAX_COUNT), t: keepTop(t, MAX_ENTRIES_PER_WEEK), s: keepTop(s, MAX_ENTRIES_PER_WEEK) };
  return fit({ v: 1, weeks: { ...stats.weeks, [week]: entry }, seen: [...stats.seen, key] });
}

const ranked = (counts) => Object.entries(counts).map(([domain, count]) => ({ domain, count })).sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain));

/**
 * The report for the last 90 days: totals, trackers by hits, senders by messages with trackers.
 * @returns {{messages: number, hits: number, trackers: {domain: string, count: number}[], senders: {domain: string, count: number}[], since: string | null}}
 */
export function summarize(stats, now) {
  const oldest = now - WINDOW_DAYS * DAY_MS;
  const trackers = {};
  const senders = {};
  let messages = 0;
  let since = null;
  for (const [week, entry] of Object.entries(stats.weeks).sort()) {
    if (Date.parse(week) + 7 * DAY_MS <= oldest) continue;
    since ??= week;
    messages += entry.n;
    for (const [domain, count] of Object.entries(entry.t)) trackers[domain] = (trackers[domain] ?? 0) + count;
    for (const [domain, count] of Object.entries(entry.s)) senders[domain] = (senders[domain] ?? 0) + count;
  }
  const byTracker = ranked(trackers);
  return { messages, hits: byTracker.reduce((total, entry) => total + entry.count, 0), trackers: byTracker, senders: ranked(senders), since };
}
