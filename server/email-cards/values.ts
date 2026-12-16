/**
 * Everything a card says comes from a message anybody can send, so each value is cleaned here before it goes into a card:
 * text loses control, bidirectional-override and invisible characters and is length-capped, addresses must be http(s),
 * amounts and dates must be well-formed and plausible. A value that fails comes back as undefined and the normalizer decides
 * whether the card can do without it.
 */

/** Longest raw string looked at before cleaning, so a megabyte value costs nothing. */
const RAW_SLICE_FACTOR = 4;
const MAX_URL_LENGTH = 2048;
const MIN_YEAR = 1990;
const MAX_YEAR = 2100;
const MAX_AMOUNT = 1_000_000_000;
const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

// C0 and C1 controls, line and paragraph separators, bidirectional embeddings, overrides and isolates and their marks,
// zero-width characters, word joiner, soft hyphen, the byte order mark, interlinear annotation and the object replacement
// character. Tab and line feed are handled before this runs.
// eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffc]/g;
const SPACES = /[\t\n\r\f\v \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+/g;

/** Cuts to `max` code points, ending with an ellipsis when something was cut. */
function cap(text: string, max: number): string {
  if (text.length <= max) return text;
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, Math.max(0, max - 1)).join('')}\u2026`;
}

/** One line of plain text: invisible characters removed, runs of spaces collapsed, at most `max` characters. Undefined when nothing is left. */
export function cleanText(value: unknown, max = 200): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const text = String(value).slice(0, max * RAW_SLICE_FACTOR).replace(INVISIBLE, '').replace(SPACES, ' ').trim();
  return text === '' ? undefined : cap(text, max);
}

/** Several lines of plain text (an event description): invisible characters removed, blank runs collapsed, at most `maxLines` lines and `max` characters. */
export function cleanParagraphs(value: unknown, max = 600, maxLines = 12): string | undefined {
  if (typeof value !== 'string') return undefined;
  const lines = value
    .slice(0, max * RAW_SLICE_FACTOR)
    .replace(/\r\n?|\u2028|\u2029/g, '\n')
    .split('\n')
    .map((line) => line.replace(INVISIBLE, '').replace(SPACES, ' ').trim());
  const kept: string[] = [];
  for (const line of lines) {
    if (line === '' && (kept.length === 0 || kept.at(-1) === '')) continue;
    kept.push(line);
    if (kept.length >= maxLines) break;
  }
  const text = kept.join('\n').trim();
  return text === '' ? undefined : cap(text, max);
}

/** An absolute http or https address without credentials, or undefined. A relative address is resolved against `base` when there is one. */
export function cleanUrl(value: unknown, base?: string | null): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.slice(0, MAX_URL_LENGTH + 1).trim();
  if (text === '' || text.length > MAX_URL_LENGTH) return undefined;
  // Whitespace and controls inside an address are how "java\tscript:" gets through some parsers; none are accepted, nor are
  // the braces of an unfilled URL template.
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is refused
  if (/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\\{}]/.test(text)) return undefined;
  let url: URL;
  try {
    url = base ? new URL(text, base) : new URL(text);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username !== '' || url.password !== '' || url.hostname === '' || url.hostname.length > 253) return undefined;
  return url.href;
}

/** The lower-case host of an address `cleanUrl` accepted. */
export function hostOf(url: string): string {
  return new URL(url).hostname.toLowerCase();
}

/** An image address: https only (the image proxy fetches nothing else), so an http address is upgraded. */
export function cleanImageUrl(value: unknown, base?: string | null): string | undefined {
  const url = cleanUrl(value, base);
  if (url === undefined) return undefined;
  return url.startsWith('http:') ? cleanUrl(`https:${url.slice('http:'.length)}`) : url;
}

const SECOND_LEVEL: Readonly<Record<string, true>> = { co: true, com: true, org: true, net: true, ac: true, gov: true, edu: true, ltd: true, plc: true, or: true, ne: true, go: true };

/**
 * The part of a host that names its owner: "mail.shop.example.co.uk" gives "example.co.uk". Without a public-suffix list this
 * knows the usual two-part endings (co.uk, com.au, ...) and is otherwise the last two labels. It decides only whether the page
 * asks before opening a link, so a miss errs on asking.
 */
export function registrableDomain(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const [tld = '', second = ''] = [labels.at(-1), labels.at(-2)];
  const threeLabel = tld.length === 2 && Object.hasOwn(SECOND_LEVEL, second);
  return labels.slice(threeLabel ? -3 : -2).join('.');
}

/** True when `host` belongs to the same owner as `senderDomain`. */
export function sameOwner(host: string, senderDomain: string): boolean {
  return senderDomain !== '' && registrableDomain(host) === registrableDomain(senderDomain);
}

/** A money amount as a plain decimal string ("1299.50") and an ISO 4217 code, or undefined when either is not believable. */
export function cleanMoney(amount: unknown, currency: unknown): { readonly amount: string; readonly currency: string } | undefined {
  const code = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/.test(code)) return undefined;
  const parsed = parseAmount(amount);
  return parsed === undefined ? undefined : { amount: parsed, currency: code };
}

const WHOLE_DIGITS = /^\d{1,12}$/;
const FRACTION_DIGITS = /^\d{1,4}$/;
const DIGITS = /^\d+$/;
const SHORT_DIGITS = /^\d{1,2}$/;
const THOUSANDS_HEAD = /^\d{1,3}$/;
const THOUSANDS_GROUP = /^\d{3}$/;

/** "12,5" is 12.5 and "1,299.00" is 1299.00; any other comma is left in place and refused by the digit checks. */
function normalizeSeparators(text: string): string {
  const [head = '', ...tail] = text.split(',');
  if (tail.length === 0) return text;
  if (tail.length === 1 && DIGITS.test(head) && SHORT_DIGITS.test(tail[0] ?? '')) return `${head}.${tail[0] ?? ''}`;
  const [lastGroup = '', ...afterPoint] = (tail.at(-1) ?? '').split('.');
  const groups = [...tail.slice(0, -1), lastGroup];
  if (!THOUSANDS_HEAD.test(head) || !groups.every((group) => THOUSANDS_GROUP.test(group)) || afterPoint.length > 1) return text;
  return `${head}${groups.join('')}${afterPoint.length === 1 ? `.${afterPoint[0] ?? ''}` : ''}`;
}

function parseAmount(value: unknown): string | undefined {
  let text: string;
  if (typeof value === 'number') text = Number.isFinite(value) ? String(value) : '';
  else if (typeof value === 'string') text = normalizeSeparators(value.trim().slice(0, 32).replace(/[ \u00a0]/g, ''));
  else return undefined;
  const [whole = '', fraction, ...extra] = text.split('.');
  if (extra.length > 0 || !WHOLE_DIGITS.test(whole) || (fraction !== undefined && !FRACTION_DIGITS.test(fraction))) return undefined;
  const number = Number(text);
  if (!Number.isFinite(number) || number < 0 || number >= MAX_AMOUNT) return undefined;
  return fraction === undefined ? whole : `${whole}.${fraction}`.replace(/0+$/, '').replace(/\.$/, '') || '0';
}

export interface ParsedDate {
  /** ISO text: whole day `2026-11-20`, UTC `...Z`, an offset `...+01:00`, or floating (no suffix). Seconds are always present for times. */
  readonly iso: string;
  readonly allDay: boolean;
  readonly floating: boolean;
  /** Milliseconds since the epoch for a time with a zone; for the other two shapes the wall clock read as UTC (good for comparing only). */
  readonly ms: number;
}

const DATE_START = /^(\d{4})-(\d{2})-(\d{2})/;
const CLOCK_START = /^[Tt ](\d{2}):(\d{2})/;
const SECONDS_START = /^:(\d{2})/;
const FRACTION_START = /^\.\d{1,9}/;
const OFFSET = /^\s?([+-])(\d{2})(\d{0,2})$/;
const UTC_MARK = /^\s?[Zz]$/;

/** Reads an ISO 8601 date or date-time as schema.org writes them. Anything else, an impossible date or a year outside 1990 to 2100 gives undefined. */
export function parseIsoDate(value: unknown): ParsedDate | undefined {
  if (typeof value !== 'string') return undefined;
  let rest = value.trim().slice(0, 48);
  const date = DATE_START.exec(rest);
  if (!date) return undefined;
  const [y = '', mo = '', d = ''] = date.slice(1);
  const [year, month, day] = [Number(y), Number(mo), Number(d)];
  if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12 || day < 1) return undefined;
  rest = rest.slice(date[0].length);
  const datePart = `${y}-${mo}-${d}`;
  if (rest === '') {
    const wall = Date.UTC(year, month - 1, day);
    return new Date(wall).getUTCDate() === day ? { iso: datePart, allDay: true, floating: false, ms: wall } : undefined;
  }
  const clock = CLOCK_START.exec(rest);
  if (!clock) return undefined;
  const [h = '', mi = ''] = clock.slice(1);
  rest = rest.slice(clock[0].length);
  const seconds = SECONDS_START.exec(rest);
  const s = seconds?.[1] ?? '00';
  if (seconds) rest = rest.slice(seconds[0].length);
  const fraction = seconds ? FRACTION_START.exec(rest) : null;
  if (fraction) rest = rest.slice(fraction[0].length);
  const [hour, minute, second] = [Number(h), Number(mi), Number(s)];
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  if (hour > 23 || minute > 59 || second > 59 || new Date(wall).getUTCDate() !== day) return undefined;
  const local = `${datePart}T${h}:${mi}:${s}`;
  if (rest === '') return { iso: local, allDay: false, floating: true, ms: wall };
  if (UTC_MARK.test(rest)) return { iso: `${local}Z`, allDay: false, floating: false, ms: wall };
  const offset = OFFSET.exec(rest.replace(':', ''));
  if (!offset || (offset[3] ?? '').length === 1) return undefined;
  const [hours, minutes] = [Number(offset[2]), Number(offset[3] || 0)];
  const sign = offset[1] === '-' ? -1 : 1;
  if (hours * 60 + minutes > 14 * 60 || minutes > 59) return undefined;
  const written = `${offset[1] ?? '+'}${pad2(hours)}:${pad2(minutes)}`;
  return { iso: `${local}${written}`, allDay: false, floating: false, ms: wall - sign * (hours * 60 + minutes) * MS_PER_MINUTE };
}

const pad2 = (value: number): string => String(value).padStart(2, '0');

/** The ISO date one day before `iso` (a `YYYY-MM-DD` value): the inclusive last day of an iCalendar whole-day span. */
export function previousDay(iso: string): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) - MS_PER_DAY).toISOString().slice(0, 10);
}

/** A non-negative whole number (a quantity), or undefined. */
export function cleanCount(value: unknown, max = 9999): number | undefined {
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,6}$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
  return Number.isInteger(number) && number >= 0 && number <= max ? number : undefined;
}
