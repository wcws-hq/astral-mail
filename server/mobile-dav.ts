const SOGO_DAV = '/SOGo/dav/';
const USER_AGENT = 'AstralMail-watch/1';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_COLLECTIONS = 50;
const MAX_XML_DEPTH = 32;
const MAX_XML_NODES = 50_000;

export type DavKind = 'Calendar' | 'Contacts';

/** One calendar or address book as the server lists it: its address and the two values that change when anything in it does. */
export interface DavCollection {
  /** The path of the collection on the server. */
  readonly href: string;
  readonly ctag: string | undefined;
  readonly syncToken: string | undefined;
}

/** What changed in one collection since a sync token. Counts only; the items themselves are never read. */
export interface DavChanges {
  readonly changed: number;
  readonly removed: number;
  /** The token to ask from next time. */
  readonly syncToken: string | undefined;
}

/** `auth`: the server refused the app password (or it has no calendar and contacts access). `token`: the sync token is not valid any more. */
export type DavFailureKind = 'auth' | 'token' | 'failed';

export class DavFailure extends Error {
  public readonly kind: DavFailureKind;

  public constructor(kind: DavFailureKind) {
    super(kind === 'auth' ? 'The server refused the app password for calendar and contacts.' : kind === 'token' ? 'The server no longer knows that sync token.' : 'The server could not be read.');
    this.name = 'DavFailure';
    this.kind = kind;
  }
}

/** What the watcher needs from the DAV server. Both methods reject with DavFailure. */
export interface DavProbe {
  collections(user: string, password: string, kind: DavKind): Promise<DavCollection[]>;
  changes(user: string, password: string, collection: string, sinceToken: string): Promise<DavChanges>;
}

export interface DavClientOptions {
  /** Origin of the mailcow web UI (the MAILCOW_URL origin): the only host this client talks to. */
  readonly origin: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/"><d:prop><d:resourcetype/><cs:getctag/><d:sync-token/></d:prop></d:propfind>`;

function syncBody(token: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<d:sync-collection xmlns:d="DAV:"><d:sync-token>${escapeXml(token)}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`;
}

function escapeXml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/** A user name as a path segment the way DAV clients write it: encoded, but with the @ of a mailbox address left alone. */
function userSegment(user: string): string {
  return encodeURIComponent(user).replaceAll('%40', '@');
}

/**
 * CalDAV and CardDAV read through SOGo's DAV endpoints (https://<mailcow>/SOGo/dav/<user>/Calendar/ and /Contacts/) with HTTP
 * Basic and the person's app password. It asks two things only: a PROPFIND (RFC 4918, Depth 1) for the collections with their
 * getctag (CalendarServer) and sync-token (RFC 6578) values, and, when one of those moved, a sync-collection REPORT (RFC 6578)
 * for how many members changed or went away. Event and contact bodies are never requested. Requests go to the mailcow origin only,
 * redirects are not followed, certificates are checked, answers are size limited and every address the server names is checked to
 * lie inside the person's own DAV home before it is used.
 */
export class DavClient implements DavProbe {
  private readonly origin: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  public constructor(options: DavClientOptions) {
    this.origin = options.origin;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  public async collections(user: string, password: string, kind: DavKind): Promise<DavCollection[]> {
    const home = `${SOGO_DAV}${userSegment(user)}/${kind}/`;
    const response = await this.call('PROPFIND', home, user, password, PROPFIND_BODY, { Depth: '1' });
    if (response.status === 404) return [];
    if (response.status !== 207) throw failureFor(response.status, response.body);
    const wanted = kind === 'Calendar' ? 'calendar' : 'addressbook';
    const found: DavCollection[] = [];
    for (const entry of childrenNamed(multistatus(response.body), 'response')) {
      const href = checkedHref(textOf(entry, 'href'), home, this.origin);
      if (href === undefined || href === home) continue;
      const props = okProps(entry);
      if (!props.some((prop) => prop.name === 'resourcetype' && prop.children.some((type) => type.name === wanted))) continue;
      found.push({ href, ctag: valueOf(props, 'getctag'), syncToken: valueOf(props, 'sync-token') });
      if (found.length >= MAX_COLLECTIONS) break;
    }
    return found;
  }

  public async changes(user: string, password: string, collection: string, sinceToken: string): Promise<DavChanges> {
    const home = `${SOGO_DAV}${userSegment(user)}/`;
    const target = checkedHref(collection, home, this.origin);
    if (target === undefined) throw new DavFailure('failed');
    const response = await this.call('REPORT', target, user, password, syncBody(sinceToken), { Depth: '0' });
    if (response.status !== 207) throw failureFor(response.status, response.body);
    const root = multistatus(response.body);
    let changed = 0;
    let removed = 0;
    for (const entry of childrenNamed(root, 'response')) {
      const statuses = [...childrenNamed(entry, 'status'), ...childrenNamed(entry, 'propstat').flatMap((stat) => childrenNamed(stat, 'status'))];
      if (statuses.some((status) => status.text.includes(' 404 '))) removed += 1;
      else changed += 1;
    }
    const token = childrenNamed(root, 'sync-token')[0]?.text.trim();
    return { changed, removed, syncToken: token === undefined || token === '' ? undefined : token };
  }

  private async call(method: string, path: string, user: string, password: string, body: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
    let response: Response;
    try {
      response = await this.fetchImpl(new URL(path, this.origin), {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
          'Content-Type': 'application/xml; charset=utf-8',
          Accept: 'application/xml',
          'User-Agent': USER_AGENT,
          ...headers,
        },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new DavFailure('failed');
    }
    return { status: response.status, body: await readCapped(response) };
  }
}

/** The parsed answer of a 207, after checking that it is a multistatus document: any other text (a login page, an error) is a failure, not an empty answer. */
function multistatus(text: string): XmlNode {
  const root = parseXml(text);
  if (root.children.length !== 1 || root.children[0]?.name !== 'multistatus') throw new DavFailure('failed');
  return root;
}

function failureFor(status: number, body: string): DavFailure {
  if (status === 401) return new DavFailure('auth');
  if (status === 403) return new DavFailure(body.includes('valid-sync-token') ? 'token' : 'auth');
  if (status === 409 || status === 404) return new DavFailure('token');
  return new DavFailure('failed');
}

async function readCapped(response: Response): Promise<string> {
  if (response.body === null) return '';
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new DavFailure('failed');
      }
      chunks.push(value);
    }
  } catch (error) {
    throw error instanceof DavFailure ? error : new DavFailure('failed');
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * The server's path for a collection, kept only when it lies inside `home`. An address may be a path or a full URL, but a full URL
 * only on `origin`; it is decoded and checked, never followed to another place, and one with a backslash (which URL parsing reads as a
 * slash), a query, a fragment or a dot segment is refused.
 */
function checkedHref(raw: string, home: string, origin: string): string | undefined {
  const text = raw.trim();
  let path: string;
  try {
    if (text.startsWith('/')) path = text;
    else {
      const url = new URL(text);
      if (url.origin !== new URL(origin).origin) return undefined;
      path = url.pathname;
    }
  } catch {
    return undefined;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return undefined;
  }
  const decodedHome = decodeURIComponent(home);
  const escapes = decoded.split('/').some((part) => part === '..' || part === '.') || /[?#\\]/.test(path) || /[?#\\]/.test(decoded);
  return decoded.startsWith(decodedHome) && !escapes ? path : undefined;
}

// ---- a small XML reader -------------------------------------------------------------------------------------------------------
// A DAV answer is well formed XML in a few namespaces. Names are compared without their prefix, which is enough for the handful of
// elements read here. Entities other than the five predefined and numeric ones, and document type declarations, are refused.

interface XmlNode {
  readonly name: string;
  readonly children: XmlNode[];
  text: string;
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-z]{2,4});/g, (whole, entity: string) => {
    if (entity.startsWith('#')) {
      const code = entity[1] === 'x' ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return ENTITIES[entity] ?? whole;
  });
}

function parseXml(source: string): XmlNode {
  const root: XmlNode = { name: '#document', children: [], text: '' };
  const stack: XmlNode[] = [root];
  let nodes = 0;
  let index = 0;
  while (index < source.length) {
    const open = source.indexOf('<', index);
    const top = stack.at(-1);
    if (top === undefined) throw new DavFailure('failed');
    if (open === -1) {
      top.text += decodeEntities(source.slice(index));
      break;
    }
    if (open > index) top.text += decodeEntities(source.slice(index, open));
    if (source.startsWith('<!--', open)) {
      const end = source.indexOf('-->', open + 4);
      if (end === -1) throw new DavFailure('failed');
      index = end + 3;
    } else if (source.startsWith('<![CDATA[', open)) {
      const end = source.indexOf(']]>', open + 9);
      if (end === -1) throw new DavFailure('failed');
      top.text += source.slice(open + 9, end);
      index = end + 3;
    } else if (source.startsWith('<?', open)) {
      const end = source.indexOf('?>', open + 2);
      if (end === -1) throw new DavFailure('failed');
      index = end + 2;
    } else if (source.startsWith('<!', open)) {
      throw new DavFailure('failed');
    } else {
      const end = tagEnd(source, open);
      const tag = source.slice(open + 1, end);
      index = end + 1;
      if (tag.startsWith('/')) {
        if (stack.length < 2) throw new DavFailure('failed');
        stack.pop();
        continue;
      }
      const selfClosing = tag.endsWith('/');
      const name = /^[^\s/]+/.exec(tag)?.[0];
      if (name === undefined) throw new DavFailure('failed');
      const node: XmlNode = { name: (name.includes(':') ? name.slice(name.indexOf(':') + 1) : name).toLowerCase(), children: [], text: '' };
      nodes += 1;
      if (nodes > MAX_XML_NODES || stack.length > MAX_XML_DEPTH) throw new DavFailure('failed');
      top.children.push(node);
      if (!selfClosing) stack.push(node);
    }
  }
  if (stack.length !== 1) throw new DavFailure('failed');
  return root;
}

/** The index of the `>` that ends the tag opening at `from`, skipping any inside a quoted attribute value. */
function tagEnd(source: string, from: number): number {
  let quote = '';
  for (let at = from + 1; at < source.length; at += 1) {
    const char = source.charAt(at);
    if (quote !== '') {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      return at;
    }
  }
  throw new DavFailure('failed');
}

/** The descendants called `name`, found by looking at the children of the document element and, when it is a wrapper, one level down. */
function childrenNamed(node: XmlNode, name: string): XmlNode[] {
  const direct = node.children.filter((child) => child.name === name);
  if (direct.length > 0) return direct;
  return node.children.flatMap((child) => child.children.filter((grandchild) => grandchild.name === name));
}

function textOf(node: XmlNode, name: string): string {
  return node.children.find((child) => child.name === name)?.text ?? '';
}

/** The properties of an answer's propstat blocks that the server marked 200. */
function okProps(entry: XmlNode): XmlNode[] {
  return entry.children
    .filter((child) => child.name === 'propstat' && child.children.some((part) => part.name === 'status' && part.text.includes(' 200 ')))
    .flatMap((stat) => stat.children.filter((part) => part.name === 'prop').flatMap((prop) => prop.children));
}

function valueOf(props: readonly XmlNode[], name: string): string | undefined {
  const value = props.find((prop) => prop.name === name)?.text.trim();
  return value === undefined || value === '' ? undefined : value;
}
