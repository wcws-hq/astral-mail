/** Formatting helpers that follow the user's SOGo language, time zone and date/time format preferences. */

const AVATAR_COLORS = ['purple', 'sage', 'coral', 'blue', 'yellow', 'mint', 'charcoal'];
const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
const BYTES_PER_UNIT = 1024;
const SOGO_LANGUAGE_TAGS: Record<string, string> = {
  English: 'en',
  French: 'fr',
  German: 'de',
  Spanish: 'es',
  Italian: 'it',
  Dutch: 'nl',
  Portuguese: 'pt',
  BrazilianPortuguese: 'pt-BR',
  Russian: 'ru',
  Polish: 'pl',
  Swedish: 'sv',
  Danish: 'da',
  NorwegianBokmal: 'nb',
  Finnish: 'fi',
  Czech: 'cs',
  Hungarian: 'hu',
  Ukrainian: 'uk',
  Turkish: 'tr',
  Japanese: 'ja',
  ChineseChina: 'zh-CN',
  ChineseTaiwan: 'zh-TW',
  Arabic: 'ar',
  Hebrew: 'he',
};

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

export interface FormatOptions {
  timeZone?: string | undefined;
  language?: string;
}

export interface FormatDefaults {
  SOGoLanguage?: string;
  SOGoTimeZone?: string;
  SOGoTimeFormat?: string;
  SOGoShortDateFormat?: string;
  SOGoLongDateFormat?: string;
}

export interface Formatter {
  language: string;
  timeZone: string | undefined;
  time: (date: Date) => string;
  shortDate: (date: Date) => string;
  longDate: (date: Date) => string;
  relative: (date: Date, now?: Date) => string;
  dateTime: (date: Date) => string;
}

/** Maps a SOGo language name (e.g. "BrazilianPortuguese") to a BCP 47 tag; unknown names fall back to English. */
export function languageTag(sogoLanguage: string | undefined): string {
  return (sogoLanguage === undefined ? undefined : SOGO_LANGUAGE_TAGS[sogoLanguage]) ?? 'en';
}

/** Human-readable size: 2457600 -> "2.3 MB". */
export function formatBytes(bytes: unknown): string {
  let value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return '';
  let unit = 0;
  while (value >= BYTES_PER_UNIT && unit < BYTE_UNITS.length - 1) {
    value /= BYTES_PER_UNIT;
    unit += 1;
  }
  const rounded = unit === 0 || value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${BYTE_UNITS[unit]}`;
}

const AGE_UNITS: readonly (readonly [string, number])[] = [
  ['minute', 60],
  ['hour', 3600],
  ['day', 86_400],
  ['week', 604_800],
  ['month', 2_592_000],
  ['year', 31_536_000],
];

/**
 * How long ago a message is, as shown next to the date: "just now", "14 hours ago", "2 weeks ago".
 * Empty when `then` is not a time (a date SOGo wrote in a form the browser cannot read) or is still ahead of `now`.
 * `then` and `now` are milliseconds since 1970.
 */
export function relativeAge(then: number, now: number = Date.now()): string {
  const seconds = Math.floor((now - then) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < (AGE_UNITS[0]?.[1] ?? 0)) return 'just now';
  const [name, size] = AGE_UNITS.findLast(([, unitSeconds]) => seconds >= unitSeconds) ??
    AGE_UNITS[0] ?? ['minute', 60];
  const count = Math.floor(seconds / size);
  return `${count} ${name}${count === 1 ? '' : 's'} ago`;
}

/** Up to two initials from a name or address: "Olivia Rhye" -> "OR". */
export function initials(text: unknown): string {
  const words = String(text ?? '')
    .replace(/<.*>/, '')
    .trim()
    .split(/[\s@.]+/)
    .filter(Boolean);
  const letters = words
    .slice(0, 2)
    .map((word) => word.charAt(0))
    .join('');
  return letters ? letters.toUpperCase() : '?';
}

/** Stable avatar colour class for a name or address. */
export function avatarColor(seed: unknown): string {
  let hash = 0;
  for (const char of String(seed ?? '')) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length] ?? '';
}

function pad(value: unknown, width = 2, fill = '0'): string {
  return String(value).padStart(width, fill);
}

/**
 * Parts of a date as seen in a time zone. Returns numeric fields plus the weekday index (0 = Sunday).
 * `timeZone` is an IANA zone, e.g. "America/New_York".
 */
export function zonedParts(date: Date, timeZone: string | undefined): ZonedParts {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      weekday: 'short',
    });
  } catch {
    formatter = new Intl.DateTimeFormat('en-US', {
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      weekday: 'short',
    });
  }
  const fields: Record<string, string> = {};
  for (const { type, value } of formatter.formatToParts(date)) fields[type] = value;
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return {
    year: Number(fields.year),
    month: Number(fields.month),
    day: Number(fields.day),
    hour: Number(fields.hour) % 24,
    minute: Number(fields.minute),
    second: Number(fields.second),
    weekday: weekdays.indexOf(fields.weekday ?? ''),
  };
}

/**
 * Formats a date with a strftime-style pattern, the notation SOGo uses for its date and time format
 * preferences (for example "%d/%m/%Y" or "%I:%M %p"). Supports %Y %y %m %d %e %b %B %a %A %H %I %M %S %p %%.
 */
export function strftime(date: Date, pattern: unknown, { timeZone, language = 'en' }: FormatOptions = {}): string {
  const parts = zonedParts(date, timeZone);
  const named = (options: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat(language, { timeZone, ...options }).format(date);
  const tokens: Record<string, () => string> = {
    Y: () => String(parts.year),
    y: () => pad(parts.year % 100),
    m: () => pad(parts.month),
    d: () => pad(parts.day),
    e: () => pad(parts.day, 2, ' '),
    b: () => named({ month: 'short' }),
    B: () => named({ month: 'long' }),
    a: () => named({ weekday: 'short' }),
    A: () => named({ weekday: 'long' }),
    H: () => pad(parts.hour),
    I: () => pad(parts.hour % 12 || 12),
    M: () => pad(parts.minute),
    S: () => pad(parts.second),
    p: () => (parts.hour < 12 ? 'AM' : 'PM'),
    '%': () => '%',
  };
  return String(pattern).replace(/%([A-Za-z%])/g, (match: string, key: string) => tokens[key]?.() ?? match);
}

/**
 * Builds formatting functions from the user's SOGo defaults (jsonDefaults).
 * "default" or missing format preferences use the locale's own conventions.
 */
export function makeFormatter(defaults: FormatDefaults = {}): Formatter {
  const language = languageTag(defaults.SOGoLanguage);
  const timeZone = defaults.SOGoTimeZone || undefined;
  const custom = (value: string | undefined): string | null => (value && value !== 'default' ? value : null);
  const timePattern = custom(defaults.SOGoTimeFormat);
  const shortPattern = custom(defaults.SOGoShortDateFormat);
  const longPattern = custom(defaults.SOGoLongDateFormat);
  const options: FormatOptions = { timeZone, language };

  const time = (date: Date): string =>
    timePattern
      ? strftime(date, timePattern, options)
      : new Intl.DateTimeFormat(language, { timeZone, hour: 'numeric', minute: '2-digit' }).format(date);
  const shortDate = (date: Date): string =>
    shortPattern
      ? strftime(date, shortPattern, options)
      : new Intl.DateTimeFormat(language, { timeZone, year: 'numeric', month: 'short', day: 'numeric' }).format(date);
  const longDate = (date: Date): string =>
    longPattern
      ? strftime(date, longPattern, options)
      : new Intl.DateTimeFormat(language, {
          timeZone,
          weekday: 'long',
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        }).format(date);

  /** Message-list style: time today, "Yesterday", weekday this week, otherwise short date. */
  const relative = (date: Date, now: Date = new Date()): string => {
    const dayOf = (d: Date): number => {
      const p = zonedParts(d, timeZone);
      return Date.UTC(p.year, p.month - 1, p.day);
    };
    const days = Math.round((dayOf(now) - dayOf(date)) / 86_400_000);
    if (days === 0) return time(date);
    if (days === 1) return 'Yesterday';
    if (days > 1 && days < 7) return new Intl.DateTimeFormat(language, { timeZone, weekday: 'short' }).format(date);
    return shortDate(date);
  };

  return {
    language,
    timeZone,
    time,
    shortDate,
    longDate,
    relative,
    dateTime: (date: Date): string => `${shortDate(date)} ${time(date)}`,
  };
}
