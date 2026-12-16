/**
 * Validation of the answer to POST /api/cards. The answer is treated as untrusted JSON even though this server wrote it:
 * every field is checked for type and length, links must be http(s), the image must be a path of this server's own
 * image proxy, arrays are capped, and a card that is not well formed is dropped without a word. What comes out is plain
 * data a renderer can read without checks of its own for the shape of the card (not for the per-type `data`, which is
 * only reduced to JSON of bounded size).
 */
import { parseCardDate } from './format.js';
import { safeUrl } from './links.js';

export const MAX_CARDS = 8;
const TYPE = /^[a-z][a-z-]{0,31}$/;
const IMAGE = /^\/api\/cards\/image\?[A-Za-z0-9._~%&=+-]{1,2500}$/;
const STATUSES = new Set(['confirmed', 'cancelled', 'updated', 'pending', 'processing', 'payment-due', 'in-transit', 'ready', 'delivered', 'returned', 'problem']);
const SOURCES = new Set(['jsonld', 'microdata', 'ical']);
const FIELD_KINDS = new Set(['text', 'money', 'date', 'datetime', 'link', 'list']);
const ACTION_TYPES = new Set(['link', 'rsvp', 'join', 'track']);
const RESPONSES = new Set(['accept', 'decline', 'tentative']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const LIMITS = { id: 300, title: 300, subtitle: 300, label: 120, value: 2000, listItems: 20, fields: 20, actions: 6, dates: 8, ids: 10, domain: 253, dataDepth: 5, dataKeys: 40, dataItems: 60, dataString: 4000 };

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value, max) => (typeof value === 'string' && value.length <= max ? value : null);

function field(raw) {
  if (!isRecord(raw)) return null;
  const label = text(raw.label, LIMITS.label);
  if (label === null || !FIELD_KINDS.has(raw.kind)) return null;
  let value;
  if (Array.isArray(raw.value)) {
    value = raw.value.slice(0, LIMITS.listItems).map((entry) => text(entry, LIMITS.value));
    if (value.includes(null)) return null;
  } else {
    value = text(raw.value, LIMITS.value);
    if (value === null) return null;
  }
  const result = { label, kind: raw.kind, value };
  if (typeof raw.currency === 'string' && /^[A-Za-z]{3}$/.test(raw.currency)) result.currency = raw.currency.toUpperCase();
  return result;
}

function action(raw) {
  if (!isRecord(raw)) return null;
  const label = text(raw.label, LIMITS.label);
  if (label === null || label === '' || !ACTION_TYPES.has(raw.type)) return null;
  const url = raw.url === null || raw.url === undefined ? null : safeUrl(raw.url);
  if (raw.url !== null && raw.url !== undefined && url === null) return null;
  if (raw.type !== 'rsvp' && url === null) return null;
  const result = { label, kind: raw.kind === 'primary' ? 'primary' : 'secondary', type: raw.type, url, host: url === null ? null : new URL(url).hostname, sameDomain: raw.sameDomain === true };
  if (RESPONSES.has(raw.response)) result.response = raw.response;
  return result;
}

/** JSON of bounded depth, size and string length, without keys that could reach a prototype. */
function plain(value, depth = 0) {
  if (typeof value === 'string') return value.slice(0, LIMITS.dataString);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  if (depth >= LIMITS.dataDepth) return null;
  if (Array.isArray(value)) return value.slice(0, LIMITS.dataItems).map((entry) => plain(entry, depth + 1));
  if (!isRecord(value)) return null;
  const result = {};
  for (const [key, entry] of Object.entries(value).slice(0, LIMITS.dataKeys)) {
    if (!FORBIDDEN_KEYS.has(key)) result[key] = plain(entry, depth + 1);
  }
  return result;
}

function strings(raw, max, limit) {
  const result = {};
  if (!isRecord(raw)) return result;
  for (const [key, value] of Object.entries(raw).slice(0, limit)) {
    const clean = text(value, max);
    if (clean !== null && !FORBIDDEN_KEYS.has(key) && key.length <= 40) result[key] = clean;
  }
  return result;
}

function dates(raw) {
  const result = {};
  if (!isRecord(raw)) return result;
  for (const [key, value] of Object.entries(raw).slice(0, LIMITS.dates)) {
    if (/^[a-zA-Z]{1,20}$/.test(key) && typeof value === 'string' && parseCardDate(value)) result[key] = value;
  }
  return result;
}

/** One card, or null when it is not well formed. */
export function normalizeCard(raw) {
  if (!isRecord(raw)) return null;
  const id = text(raw.id, LIMITS.id);
  const title = text(raw.title, LIMITS.title);
  if (id === null || id === '' || title === null || title.trim() === '' || typeof raw.type !== 'string' || !TYPE.test(raw.type)) return null;
  const sources = Array.isArray(raw.sources) ? raw.sources.filter((source) => SOURCES.has(source)).slice(0, 3) : [];
  const source = SOURCES.has(raw.source) ? raw.source : (sources[0] ?? null);
  if (source === null) return null;
  const sender = isRecord(raw.sender) ? raw.sender : {};
  return {
    id,
    type: raw.type,
    title,
    subtitle: text(raw.subtitle, LIMITS.subtitle) ?? '',
    status: STATUSES.has(raw.status) ? raw.status : null,
    dates: dates(raw.dates),
    timeZone: typeof raw.timeZone === 'string' && raw.timeZone.length <= 64 ? raw.timeZone : null,
    allDay: raw.allDay === true,
    fields: (Array.isArray(raw.fields) ? raw.fields.slice(0, LIMITS.fields) : []).map(field).filter(Boolean),
    image: typeof raw.image === 'string' && IMAGE.test(raw.image) ? raw.image : null,
    actions: (Array.isArray(raw.actions) ? raw.actions.slice(0, LIMITS.actions) : []).map(action).filter(Boolean),
    source,
    sources: sources.length > 0 ? sources : [source],
    ids: strings(raw.ids, LIMITS.value, LIMITS.ids),
    sender: { domain: text(sender.domain, LIMITS.domain) ?? '', matchesLinks: sender.matchesLinks === true },
    data: isRecord(raw.data) ? plain(raw.data) : {},
  };
}

/** The cards of a /api/cards answer that are well formed, at most MAX_CARDS of them. */
export function normalizeCards(answer) {
  const list = isRecord(answer) && Array.isArray(answer.cards) ? answer.cards.slice(0, MAX_CARDS) : [];
  return list.map(normalizeCard).filter(Boolean);
}
