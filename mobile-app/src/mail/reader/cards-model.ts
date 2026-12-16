/**
 * Validation of the answer to POST /api/cards (port of web/js/views/mail/cards/model.js and links.js). The answer is treated
 * as untrusted JSON even though this server wrote it: every field is checked for type and length, links must be http(s)
 * without credentials, the image must be a path of the server's own image proxy, arrays are capped, and a card that is not
 * well formed is dropped without a word. What comes out is plain data a screen can read without checks of its own.
 */
import { parseCardDate } from './card-format';

export const MAX_CARDS = 8;
const TYPE = /^[a-z][a-z-]{0,31}$/;
const IMAGE = /^\/api\/cards\/image\?[A-Za-z0-9._~%&=+-]{1,2500}$/;
const STATUSES = [
  'confirmed',
  'cancelled',
  'updated',
  'pending',
  'processing',
  'payment-due',
  'in-transit',
  'ready',
  'delivered',
  'returned',
  'problem',
] as const;
const SOURCES = ['jsonld', 'microdata', 'ical'] as const;
const FIELD_KINDS = ['text', 'money', 'date', 'datetime', 'link', 'list'] as const;
const ACTION_TYPES = ['link', 'rsvp', 'join', 'track'] as const;
const RESPONSES = ['accept', 'decline', 'tentative'] as const;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const LIMITS = {
  id: 300,
  title: 300,
  subtitle: 300,
  label: 120,
  value: 2000,
  listItems: 20,
  fields: 20,
  actions: 6,
  dates: 8,
  ids: 10,
  domain: 253,
  dataDepth: 5,
  dataKeys: 40,
  dataItems: 60,
  dataString: 4000,
  url: 2048,
};

export type CardStatus = (typeof STATUSES)[number];
export type CardSource = (typeof SOURCES)[number];
type FieldKind = (typeof FIELD_KINDS)[number];
type ActionType = (typeof ACTION_TYPES)[number];
export type RsvpResponse = (typeof RESPONSES)[number];

export interface CardField {
  label: string;
  kind: FieldKind;
  value: string | string[];
  currency?: string;
}

export interface CardAction {
  label: string;
  kind: 'primary' | 'secondary';
  type: ActionType;
  /** An absolute http(s) address, or null for an action the app performs itself (the RSVP answers). */
  url: string | null;
  host: string | null;
  sameDomain: boolean;
  response?: RsvpResponse;
}

export type CardData = Record<string, unknown>;

export interface Card {
  id: string;
  type: string;
  title: string;
  subtitle: string;
  status: CardStatus | null;
  dates: Record<string, string>;
  timeZone: string | null;
  allDay: boolean;
  fields: CardField[];
  /** A signed path of the server's image proxy, or null. */
  image: string | null;
  actions: CardAction[];
  source: CardSource;
  sources: CardSource[];
  ids: Record<string, string>;
  sender: { domain: string; matchesLinks: boolean };
  data: CardData;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.length <= max ? value : null;

const oneOf = <T extends string>(list: readonly T[], value: unknown): T | null =>
  typeof value === 'string' ? (list.find((entry) => entry === value) ?? null) : null;

const HTTP_URL = /^(https?):\/\/(?:([^/?#@]*)@)?([^/?#:]+)(?::\d+)?(?:[/?#]|$)/i;

/** The address when `value` is an absolute http or https URL without credentials and without control characters, else null. */
export function safeUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > LIMITS.url) return null;
  if (
    Array.from(value).some(
      (char) => char.charCodeAt(0) <= 32 || (char.charCodeAt(0) >= 127 && char.charCodeAt(0) <= 159),
    )
  )
    return null;
  const match = HTTP_URL.exec(value);
  return match && match[2] === undefined && (match[3] ?? '') !== '' ? value : null;
}

/** The lower-case host of an address safeUrl accepted. */
export const hostOf = (url: string): string => (HTTP_URL.exec(url)?.[3] ?? '').toLowerCase();

/** Meeting services whose join links open without a question. A host matches itself and any subdomain. */
const MEETING_HOSTS = [
  'meet.google.com',
  'zoom.us',
  'zoomgov.com',
  'teams.microsoft.com',
  'teams.live.com',
  'webex.com',
  'whereby.com',
  'meet.jit.si',
  'gotomeet.me',
  'gotomeeting.com',
];

const within = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

/** Whether a link may be opened without asking: a meeting service, or the sender's own domain. */
export function isTrustedHost(host: string, senderDomain: string): boolean {
  const name = host.toLowerCase();
  if (name === '') return false;
  if (MEETING_HOSTS.some((domain) => within(name, domain))) return true;
  const own = senderDomain.toLowerCase();
  return own !== '' && within(name, own);
}

function field(raw: unknown): CardField | null {
  if (!isRecord(raw)) return null;
  const label = text(raw.label, LIMITS.label);
  const kind = oneOf(FIELD_KINDS, raw.kind);
  if (label === null || kind === null) return null;
  let value: string | string[];
  if (Array.isArray(raw.value)) {
    const items = (raw.value as unknown[]).slice(0, LIMITS.listItems).map((entry) => text(entry, LIMITS.value));
    if (items.includes(null)) return null;
    value = items as string[];
  } else {
    const single = text(raw.value, LIMITS.value);
    if (single === null) return null;
    value = single;
  }
  const result: CardField = { label, kind, value };
  if (typeof raw.currency === 'string' && /^[A-Za-z]{3}$/.test(raw.currency))
    result.currency = raw.currency.toUpperCase();
  return result;
}

function action(raw: unknown): CardAction | null {
  if (!isRecord(raw)) return null;
  const label = text(raw.label, LIMITS.label);
  const type = oneOf(ACTION_TYPES, raw.type);
  if (label === null || label === '' || type === null) return null;
  const hasUrl = raw.url !== null && raw.url !== undefined;
  const url = hasUrl ? safeUrl(raw.url) : null;
  if (hasUrl && url === null) return null;
  if (type !== 'rsvp' && url === null) return null;
  const result: CardAction = {
    label,
    kind: raw.kind === 'primary' ? 'primary' : 'secondary',
    type,
    url,
    host: url === null ? null : hostOf(url),
    sameDomain: raw.sameDomain === true,
  };
  const response = oneOf(RESPONSES, raw.response);
  if (response) result.response = response;
  return result;
}

/** JSON of bounded depth, size and string length, without keys that could reach a prototype. */
function plain(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.slice(0, LIMITS.dataString);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  if (depth >= LIMITS.dataDepth) return null;
  if (Array.isArray(value))
    return (value as unknown[]).slice(0, LIMITS.dataItems).map((entry) => plain(entry, depth + 1));
  if (!isRecord(value)) return null;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value).slice(0, LIMITS.dataKeys)) {
    if (!FORBIDDEN_KEYS.has(key)) result[key] = plain(entry, depth + 1);
  }
  return result;
}

function strings(raw: unknown, max: number, limit: number): Record<string, string> {
  const result: Record<string, string> = {};
  if (!isRecord(raw)) return result;
  for (const [key, value] of Object.entries(raw).slice(0, limit)) {
    const clean = text(value, max);
    if (clean !== null && !FORBIDDEN_KEYS.has(key) && key.length <= 40) result[key] = clean;
  }
  return result;
}

function dates(raw: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!isRecord(raw)) return result;
  for (const [key, value] of Object.entries(raw).slice(0, LIMITS.dates)) {
    if (/^[a-zA-Z]{1,20}$/.test(key) && typeof value === 'string' && parseCardDate(value)) result[key] = value;
  }
  return result;
}

const present = <T>(value: T | null): value is T => value !== null;

/** One card, or null when it is not well formed. */
export function normalizeCard(raw: unknown): Card | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id, LIMITS.id);
  const title = text(raw.title, LIMITS.title);
  if (id === null || id === '' || title === null || title.trim() === '') return null;
  if (typeof raw.type !== 'string' || !TYPE.test(raw.type)) return null;
  const sources = (Array.isArray(raw.sources) ? (raw.sources as unknown[]) : [])
    .map((entry) => oneOf(SOURCES, entry))
    .filter(present)
    .slice(0, 3);
  const source = oneOf(SOURCES, raw.source) ?? sources[0] ?? null;
  if (source === null) return null;
  const sender = isRecord(raw.sender) ? raw.sender : {};
  return {
    id,
    type: raw.type,
    title,
    subtitle: text(raw.subtitle, LIMITS.subtitle) ?? '',
    status: oneOf(STATUSES, raw.status),
    dates: dates(raw.dates),
    timeZone: typeof raw.timeZone === 'string' && raw.timeZone.length <= 64 ? raw.timeZone : null,
    allDay: raw.allDay === true,
    fields: (Array.isArray(raw.fields) ? (raw.fields as unknown[]) : [])
      .slice(0, LIMITS.fields)
      .map(field)
      .filter(present),
    image: typeof raw.image === 'string' && IMAGE.test(raw.image) ? raw.image : null,
    actions: (Array.isArray(raw.actions) ? (raw.actions as unknown[]) : [])
      .slice(0, LIMITS.actions)
      .map(action)
      .filter(present),
    source,
    sources: sources.length > 0 ? sources : [source],
    ids: strings(raw.ids, LIMITS.value, LIMITS.ids),
    sender: { domain: text(sender.domain, LIMITS.domain) ?? '', matchesLinks: sender.matchesLinks === true },
    data: isRecord(raw.data) ? (plain(raw.data) as CardData) : {},
  };
}

/** The cards of a /api/cards answer that are well formed, at most MAX_CARDS of them. */
export function normalizeCards(answer: unknown): Card[] {
  const list = isRecord(answer) && Array.isArray(answer.cards) ? (answer.cards as unknown[]).slice(0, MAX_CARDS) : [];
  return list.map(normalizeCard).filter(present);
}

/** Card types this app draws. A card of another type is left out, as in the web app. */
export const CARD_TYPES = ['calendar', 'order', 'parcel'] as const;
export const isDrawnType = (type: string): boolean => (CARD_TYPES as readonly string[]).includes(type);

const MARKUP = /ld\+json|itemtype\s*=\s*["']?https?:\/\/schema\.org/i;

/** Whether the bodies carry structured data (JSON-LD or microdata): a good reason to expect a card while it loads. */
export const markupHint = (bodies: readonly { kind: string; html: string }[]): boolean =>
  bodies.some((body) => body.kind === 'html' && MARKUP.test(body.html));
