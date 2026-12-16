import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

/**
 * A small in-process stand-in for SOGo's DAV endpoints behind mailcow's nginx (https://<mailcow>/SOGo/dav/<user>/Calendar/ and
 * /Contacts/), written from RFC 4918 (PROPFIND), RFC 6578 (sync-collection REPORT), the CalendarServer getctag extension and
 * what SOGo answers:
 *
 *   PROPFIND  /SOGo/dav/<user>/<Calendar|Contacts>/[<collection>/]   Depth 0 or 1, answers 207
 *   REPORT    /SOGo/dav/<user>/<Calendar|Contacts>/<collection>/     sync-collection, answers 207
 *
 * HTTP Basic is required. A wrong password and an app password without DAV access are both 401 (mailcow's nginx refuses the
 * latter before SOGo sees it); a path of another user than the authenticated one is 403. Sync tokens are numeric strings that
 * grow with every change, and so does the ctag. The Calendar home also lists the schedule inbox and outbox, which are not
 * calendars. The fake never answers a GET: it has no items to give.
 */

export type FakeDavKind = 'Calendar' | 'Contacts';

export interface RecordedDavRequest {
  readonly method: string;
  readonly path: string;
  readonly depth: string | undefined;
  /** The user named in the Basic header, whether or not it was accepted. */
  readonly user: string | undefined;
  readonly body: string;
}

/** Things to go wrong or to look different, set from a test. */
export interface FakeDavBehavior {
  /** Answer every request in a way that is not what SOGo does. `hang` never answers; `conflict` answers REPORT with 409; `doctype` and `malformed` spoil the XML of a 207. */
  fault: 'none' | 'server-error' | 'hang' | 'redirect' | 'huge' | 'not-xml' | 'conflict' | 'doctype' | 'malformed';
  /** How element names are written: `sogo` D:/C:/CS:, `lower` d:/c:/cs:, `plain` a default namespace on every element. */
  prefixes: 'sogo' | 'lower' | 'plain';
  /** The collections do not report a sync-token (it goes in a 404 propstat). */
  omitSyncToken: boolean;
  /** The home does not exist (404). */
  noHome: boolean;
  /** Each home also lists a collection of the other kind (an address book among calendars, a calendar among address books). */
  strayType: boolean;
  /** Extra collection addresses the home lists as if they were ordinary collections. */
  foreignHrefs: string[];
  /** Comments around the answer and CDATA around the addresses. */
  noise: boolean;
}

export interface FakeDavChange {
  readonly added?: number;
  readonly modified?: number;
  readonly removed?: number;
}

export interface FakeDavOptions {
  /** `denied`: wrong credentials. `no_access`: right credentials, but the app password has no DAV access. */
  readonly authenticate: (user: string, password: string) => 'ok' | 'denied' | 'no_access';
  readonly port?: number;
}

export interface FakeDav {
  readonly url: string;
  readonly port: number;
  readonly requests: RecordedDavRequest[];
  readonly behavior: FakeDavBehavior;
  addCollection(user: string, kind: FakeDavKind, name: string): void;
  removeCollection(user: string, kind: FakeDavKind, name: string): void;
  /** Adds, modifies and removes members: the sync token and the ctag both move. */
  change(user: string, kind: FakeDavKind, name: string, change: FakeDavChange): void;
  /** Moves the ctag and the sync token without any member changing. */
  setCtagOnly(user: string, kind: FakeDavKind, name: string): void;
  close(): Promise<void>;
}

interface Event {
  readonly seq: number;
  readonly member: string;
  readonly removed: boolean;
}

interface Collection {
  readonly created: number;
  token: number;
  ctag: number;
  readonly events: Event[];
}

type Ns = 'dav' | 'caldav' | 'carddav' | 'cs';

interface Entry {
  readonly href: string;
  readonly types: readonly { readonly ns: Ns; readonly name: string }[];
  readonly collection: Collection | undefined;
}

const MAX_HUGE = 3 * 1024 * 1024;

function nsUri(ns: Ns): string {
  switch (ns) {
    case 'dav':
      return 'DAV:';
    case 'caldav':
      return 'urn:ietf:params:xml:ns:caldav';
    case 'carddav':
      return 'urn:ietf:params:xml:ns:carddav';
    case 'cs':
      return 'http://calendarserver.org/ns/';
  }
}

const escapeXml = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** The XML with the namespace prefixes taken off the element names, so the parts asked about can be found by their local names. */
const unprefixed = (xml: string): string => xml.replace(/<(\/?)[\w-]+:/g, '<$1');

const unescapeXml = (text: string): string => text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&');

/** A path segment the way DAV clients write it: encoded, but with the @ and & left alone. */
const segment = (text: string): string => encodeURIComponent(text).replaceAll('%40', '@').replaceAll('%26', '&');

function writer(mode: FakeDavBehavior['prefixes'], kindNs: Ns): { tag: (ns: Ns, name: string, inner?: string, attrs?: string) => string; declarations: string } {
  const prefix = (ns: Ns): string => {
    const sogo = ns === 'dav' ? 'D' : ns === 'cs' ? 'CS' : 'C';
    return mode === 'lower' ? sogo.toLowerCase() : sogo;
  };
  const tag = (ns: Ns, name: string, inner?: string, attrs = ''): string => {
    const qualified = mode === 'plain' ? name : `${prefix(ns)}:${name}`;
    const own = mode === 'plain' ? ` xmlns="${nsUri(ns)}"` : '';
    return inner === undefined ? `<${qualified}${own}${attrs}/>` : `<${qualified}${own}${attrs}>${inner}</${qualified}>`;
  };
  const declarations = mode === 'plain' ? '' : (['dav', kindNs, 'cs'] as const).map((ns) => ` xmlns:${prefix(ns)}="${nsUri(ns)}"`).join('');
  return { tag, declarations };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function basicCredentials(header: string | undefined): { user: string; password: string } | undefined {
  if (header === undefined || !header.startsWith('Basic ')) return undefined;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  return colon === -1 ? undefined : { user: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
}

export async function startFakeDav(options: FakeDavOptions): Promise<FakeDav> {
  const requests: RecordedDavRequest[] = [];
  const sockets = new Set<Socket>();
  const homes = new Map<string, Map<string, Collection>>();
  const behavior: FakeDavBehavior = { fault: 'none', prefixes: 'sogo', omitSyncToken: false, noHome: false, strayType: false, foreignHrefs: [], noise: false };
  let clock = 0;

  const homeOf = (user: string, kind: FakeDavKind): Map<string, Collection> => {
    const key = `${user}\u0000${kind}`;
    let home = homes.get(key);
    if (home === undefined) {
      home = new Map();
      homes.set(key, home);
    }
    return home;
  };
  const collectionOf = (user: string, kind: FakeDavKind, name: string): Collection => {
    const found = homeOf(user, kind).get(name);
    if (found === undefined) throw new Error(`fake dav: no collection ${name}`);
    return found;
  };
  const tick = (collection: Collection): void => {
    clock += 1;
    collection.token = clock;
    collection.ctag = clock;
  };

  const render = (kind: FakeDavKind, entries: readonly Entry[], asked: ReadonlySet<string>): string => {
    const kindNs: Ns = kind === 'Calendar' ? 'caldav' : 'carddav';
    const { tag, declarations } = writer(behavior.prefixes, kindNs);
    const href = (value: string): string => (behavior.noise ? `<![CDATA[${value}]]>` : escapeXml(value));
    const propstat = (props: readonly string[], status: string): string => (props.length === 0 ? '' : tag('dav', 'propstat', tag('dav', 'prop', props.join('')) + tag('dav', 'status', status)));
    const responses = entries.map((entry) => {
      const ok: string[] = [];
      const missing: string[] = [];
      if (asked.has('resourcetype')) ok.push(tag('dav', 'resourcetype', entry.types.map((type) => tag(type.ns, type.name)).join('')));
      if (asked.has('getctag')) (entry.collection === undefined ? missing : ok).push(tag('cs', 'getctag', entry.collection === undefined ? undefined : `ctag-${entry.collection.ctag}`));
      if (asked.has('sync-token')) (entry.collection === undefined || behavior.omitSyncToken ? missing : ok).push(tag('dav', 'sync-token', entry.collection === undefined || behavior.omitSyncToken ? undefined : String(entry.collection.token)));
      return tag('dav', 'response', tag('dav', 'href', href(entry.href)) + propstat(ok, 'HTTP/1.1 200 OK') + propstat(missing, 'HTTP/1.1 404 Not Found'));
    });
    return document(tag('dav', 'multistatus', responses.join(''), declarations));
  };

  const document = (root: string): string => {
    const prolog = '<?xml version="1.0" encoding="utf-8"?>\n';
    if (behavior.fault === 'doctype') return `${prolog}<!DOCTYPE multistatus [<!ENTITY owned "x">]>\n${root}`;
    if (behavior.fault === 'malformed') return `${prolog}${root.slice(0, Math.floor(root.length / 2))}`;
    return `${prolog}${behavior.noise ? '<!-- generated by the fake -->\n' : ''}${root}`;
  };

  const multistatus = (res: ServerResponse, text: string): void => {
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(text);
  };

  const propfind = (res: ServerResponse, user: string, kind: FakeDavKind, name: string | undefined, depth: string | undefined, body: string): void => {
    const asked = new Set([...unprefixed(body).matchAll(/<(resourcetype|getctag|sync-token)\b/g)].map((match) => match[1] ?? ''));
    const kindNs: Ns = kind === 'Calendar' ? 'caldav' : 'carddav';
    const type = kind === 'Calendar' ? 'calendar' : 'addressbook';
    const home = `/SOGo/dav/${segment(user)}/${kind}/`;
    const collection = (member: string, found: Collection): Entry => ({ href: `${home}${segment(member)}/`, types: [{ ns: 'dav', name: 'collection' }, { ns: kindNs, name: type }], collection: found });
    if (name !== undefined) {
      const found = homeOf(user, kind).get(name);
      if (found === undefined) {
        res.writeHead(404).end();
        return;
      }
      multistatus(res, render(kind, [collection(name, found)], asked));
      return;
    }
    const entries: Entry[] = [{ href: home, types: [{ ns: 'dav', name: 'collection' }], collection: undefined }];
    if (depth === '1') {
      if (kind === 'Calendar') {
        entries.push(
          { href: `${home}inbox/`, types: [{ ns: 'dav', name: 'collection' }, { ns: 'caldav', name: 'schedule-inbox' }], collection: { created: 0, token: 1, ctag: 1, events: [] } },
          { href: `${home}outbox/`, types: [{ ns: 'dav', name: 'collection' }, { ns: 'caldav', name: 'schedule-outbox' }], collection: { created: 0, token: 1, ctag: 1, events: [] } },
        );
      }
      for (const [member, found] of homeOf(user, kind)) entries.push(collection(member, found));
      if (behavior.strayType) {
        const strayNs: Ns = kind === 'Calendar' ? 'carddav' : 'caldav';
        entries.push({ href: `${home}stray/`, types: [{ ns: 'dav', name: 'collection' }, { ns: strayNs, name: kind === 'Calendar' ? 'addressbook' : 'calendar' }], collection: { created: 0, token: 1, ctag: 1, events: [] } });
      }
      for (const foreign of behavior.foreignHrefs) entries.push({ href: foreign, types: [{ ns: 'dav', name: 'collection' }, { ns: kindNs, name: type }], collection: { created: 0, token: 1, ctag: 1, events: [] } });
    }
    multistatus(res, render(kind, entries, asked));
  };

  const report = (res: ServerResponse, user: string, kind: FakeDavKind, name: string, body: string): void => {
    const found = homeOf(user, kind).get(name);
    if (found === undefined || !/sync-collection\b/.test(body)) {
      res.writeHead(found === undefined ? 404 : 400).end();
      return;
    }
    if (behavior.fault === 'conflict') {
      res.writeHead(409).end();
      return;
    }
    const plain = unprefixed(body);
    const level = /<sync-level\b[^>]*>([^<]*)</.exec(plain)?.[1]?.trim();
    if (level !== '1') {
      res.writeHead(400).end();
      return;
    }
    const raw = /<sync-token\b[^>]*>([^<]*)</.exec(plain)?.[1] ?? '';
    const token = unescapeXml(raw).trim();
    const since = /^\d+$/.test(token) ? Number(token) : -1;
    if (since < found.created || since > found.token) {
      res.writeHead(403, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(`<?xml version="1.0" encoding="utf-8"?>\n<D:error xmlns:D="DAV:"><D:valid-sync-token/></D:error>`);
      return;
    }
    const kindNs: Ns = kind === 'Calendar' ? 'caldav' : 'carddav';
    const { tag, declarations } = writer(behavior.prefixes, kindNs);
    const home = `/SOGo/dav/${segment(user)}/${kind}/${segment(name)}/`;
    const href = (value: string): string => (behavior.noise ? `<![CDATA[${value}]]>` : escapeXml(value));
    const responses = found.events
      .filter((event) => event.seq > since)
      .map((event) => {
        const member = tag('dav', 'href', href(`${home}${event.member}`));
        return tag('dav', 'response', event.removed ? member + tag('dav', 'status', 'HTTP/1.1 404 Not Found') : member + tag('dav', 'propstat', tag('dav', 'prop', tag('dav', 'getetag', `&quot;etag-${event.seq}&quot;`)) + tag('dav', 'status', 'HTTP/1.1 200 OK')));
      });
    multistatus(res, document(tag('dav', 'multistatus', responses.join('') + tag('dav', 'sync-token', String(found.token)), declarations)));
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readBody(req);
    const method = req.method ?? '';
    const path = (req.url ?? '').split('?')[0] ?? '';
    const header = (name: string): string | undefined => (typeof req.headers[name] === 'string' ? req.headers[name] : undefined);
    const credentials = basicCredentials(header('authorization'));
    requests.push({ method, path, depth: header('depth'), user: credentials?.user, body });

    if (behavior.fault === 'hang') return;
    if (behavior.fault === 'redirect') {
      res.writeHead(302, { Location: 'http://127.0.0.1:1/elsewhere' }).end();
      return;
    }
    if (behavior.fault === 'server-error') {
      res.writeHead(500).end('oops');
      return;
    }
    if (behavior.fault === 'huge') {
      res.writeHead(207, { 'Content-Type': 'application/xml' }).end(`<?xml version="1.0" encoding="utf-8"?><multistatus xmlns="DAV:">${' '.repeat(MAX_HUGE)}</multistatus>`);
      return;
    }
    if (behavior.fault === 'not-xml') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html><body>please sign in</body></html>');
      return;
    }

    if (credentials === undefined || options.authenticate(credentials.user, credentials.password) !== 'ok') {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="SOGo"' }).end();
      return;
    }
    // ['', 'SOGo', 'dav', <user>, <kind>, ''] for a home and ['', 'SOGo', 'dav', <user>, <kind>, <collection>, ''] for a collection.
    const [lead, root, dav, userPart, kindPart, namePart, tail, extra] = path.split('/');
    const isHome = namePart === '' && tail === undefined;
    const isCollection = namePart !== undefined && namePart !== '' && tail === '' && extra === undefined;
    if (lead !== '' || root !== 'SOGo' || dav !== 'dav' || (kindPart !== 'Calendar' && kindPart !== 'Contacts') || userPart === undefined || userPart === '' || (!isHome && !isCollection)) {
      res.writeHead(404).end();
      return;
    }
    let pathUser: string;
    let name: string | undefined;
    try {
      pathUser = decodeURIComponent(userPart);
      name = isCollection ? decodeURIComponent(namePart) : undefined;
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (pathUser !== credentials.user) {
      res.writeHead(403).end();
      return;
    }
    const kind: FakeDavKind = kindPart;
    if (behavior.noHome) {
      res.writeHead(404).end();
      return;
    }
    if (method === 'PROPFIND') propfind(res, pathUser, kind, name, header('depth'), body);
    else if (method === 'REPORT' && name !== undefined) report(res, pathUser, kind, name, body);
    else res.writeHead(405).end();
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    behavior,
    addCollection: (user, kind, name) => {
      clock += 1;
      homeOf(user, kind).set(name, { created: clock, token: clock, ctag: clock, events: [] });
    },
    removeCollection: (user, kind, name) => {
      homeOf(user, kind).delete(name);
    },
    change: (user, kind, name, change) => {
      const collection = collectionOf(user, kind, name);
      const extension = kind === 'Calendar' ? 'ics' : 'vcf';
      const record = (count: number | undefined, removed: boolean): void => {
        for (let index = 0; index < (count ?? 0); index += 1) {
          tick(collection);
          collection.events.push({ seq: collection.token, member: `${removed ? 'gone' : 'item'}-${collection.token}.${extension}`, removed });
        }
      };
      record(change.added, false);
      record(change.modified, false);
      record(change.removed, true);
    },
    setCtagOnly: (user, kind, name) => {
      tick(collectionOf(user, kind, name));
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
