/**
 * What a phone needs to add the mailbox as a CalDAV and CardDAV account. Nothing here is guessed: the host, the port and
 * the DAV root all come from the addresses the server itself reports for the calendars and address books
 * (`https://host/SOGo/dav/<user>/Calendar/<id>/`). A person who has no such address gets `null`.
 */

export interface DavAddress {
  name: string;
  url: string;
}

export interface DavAccount {
  host: string;
  /** Only when the address names a port that is not the default of its scheme. */
  port?: number;
  /** `https://host[:port]/SOGo/dav/`, the place every user's home sits under. */
  davRoot: string;
  username: string;
  /** The signed-in user's own calendar home. */
  caldavUrl: string;
  /** The signed-in user's own address book home. */
  carddavUrl: string;
  /** Every calendar's own address, shared ones included, as the server reports it. */
  calendarAddresses: DavAddress[];
  bookAddresses: DavAddress[];
}

export interface DavAccountInput {
  calendars: readonly { name: string; urls: { calDavURL?: string } }[];
  books: readonly { name: string; urls: { cardDavURL?: string } }[];
  username: string;
}

type Kind = 'Calendar' | 'Contacts';

interface ParsedAddress {
  scheme: 'http' | 'https';
  host: string;
  port: number | undefined;
  /** Everything in front of the user segment, without a trailing slash: `/SOGo/dav`, or empty. */
  root: string;
  /** The user segment as it appears in the address. */
  user: string;
}

const ADDRESS = /^(https?):\/\/([^/?#]+)(\/[^?#]*)?(?:[?#].*)?$/i;
const AUTHORITY = /^(\[[0-9a-f:.]+\]|[a-z0-9._~-]+)(?::(\d{1,5}))?$/i;
const HOME_PATH = /^(.*)\/([^/]+)\/(Calendar|Contacts)\/[^/]+\/?$/;
const DEFAULT_PORT = { http: 80, https: 443 } as const;
const MAX_PORT = 65535;

function parseAddress(raw: string | undefined, kind: Kind): ParsedAddress | null {
  const match = ADDRESS.exec(raw?.trim() ?? '');
  if (!match) return null;
  const authority = AUTHORITY.exec(match[2] ?? '');
  const path = HOME_PATH.exec(match[3] ?? '');
  if (!authority || path?.[3] !== kind) return null;
  const scheme = match[1]?.toLowerCase() === 'http' ? 'http' : 'https';
  const rawPort = authority[2];
  const port = rawPort === undefined ? undefined : Number(rawPort);
  if (port !== undefined && (port < 1 || port > MAX_PORT)) return null;
  return {
    scheme,
    host: (authority[1] ?? '').toLowerCase(),
    port: port === DEFAULT_PORT[scheme] ? undefined : port,
    root: path[1] ?? '',
    user: path[2] ?? '',
  };
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

const originOf = (address: ParsedAddress): string =>
  `${address.scheme}://${address.host}${address.port === undefined ? '' : `:${String(address.port)}`}`;

/** The user's own address when there is one: a shared calendar carries its owner in the address, not the user. */
function choose(parsed: readonly ParsedAddress[], username: string): ParsedAddress | undefined {
  return parsed.find((address) => decode(address.user).toLowerCase() === username.toLowerCase()) ?? parsed[0];
}

function listed(items: readonly { name: string; url: string | undefined }[]): DavAddress[] {
  return items.flatMap(({ name, url }) => {
    const trimmed = url?.trim() ?? '';
    return /^https?:\/\/\S+$/i.test(trimmed) ? [{ name, url: trimmed }] : [];
  });
}

export function davAccountFrom({ calendars, books, username }: DavAccountInput): DavAccount | null {
  const calendarParsed = calendars.flatMap((calendar) => parseAddress(calendar.urls.calDavURL, 'Calendar') ?? []);
  const bookParsed = books.flatMap((book) => parseAddress(book.urls.cardDavURL, 'Contacts') ?? []);
  const user = username.trim();
  const calendarBase = choose(calendarParsed, user) ?? choose(bookParsed, user);
  const bookBase = choose(bookParsed, user) ?? choose(calendarParsed, user);
  if (!calendarBase || !bookBase) return null;
  const base = calendarBase;
  const login = user || decode(base.user);
  const segment = encodeURIComponent(login).replace(/%40/gi, '@');
  const home = (from: ParsedAddress, kind: Kind): string => `${originOf(from)}${from.root}/${segment}/${kind}/`;
  return {
    host: base.host,
    ...(base.port === undefined ? {} : { port: base.port }),
    davRoot: `${originOf(base)}${base.root}/`,
    username: login,
    caldavUrl: home(calendarBase, 'Calendar'),
    carddavUrl: home(bookBase, 'Contacts'),
    calendarAddresses: listed(calendars.map((calendar) => ({ name: calendar.name, url: calendar.urls.calDavURL }))),
    bookAddresses: listed(books.map((book) => ({ name: book.name, url: book.urls.cardDavURL }))),
  };
}
