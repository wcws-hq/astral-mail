import assert from 'node:assert/strict';
import { after, afterEach, describe, it } from 'node:test';
import { DavClient, DavFailure, type DavFailureKind } from '../server/mobile-dav.ts';
import { startFakeDav, type FakeDav, type RecordedDavRequest } from '../dev/fake-dav.ts';

const USER = 'alice@example.test';
const PASSWORD = 'app:password with "odd" chars';
const PLUS_USER = 'a+b@example.test';
const BOB = 'bob@example.test';

const accounts = new Map<string, string>([
  [USER, PASSWORD],
  [PLUS_USER, 'plus-password'],
  [BOB, 'bob-password'],
]);

const everything: RecordedDavRequest[] = [];
const stops: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

after(() => {
  assert.ok(everything.length > 0);
  for (const request of everything) {
    assert.ok(request.method === 'PROPFIND' || request.method === 'REPORT', `unexpected ${request.method} ${request.path}`);
    // Only the property names and the sync token ever go out, never a request for an item's content.
    const names = [...request.body.replace(/<(\/?)[\w-]+:/g, '<$1').matchAll(/<\/?([\w-]+)/g)].map((match) => match[1]);
    for (const name of names) assert.ok(['propfind', 'prop', 'resourcetype', 'getctag', 'sync-token', 'sync-collection', 'sync-level', 'getetag', 'xml'].includes(name ?? ''), `unexpected element ${String(name)}`);
    assert.doesNotMatch(request.body, /calendar-data|address-data|getcontenttype|displayname/i);
    for (const text of request.body.split(/<[^>]*>/).map((part) => part.trim())) assert.match(text, /^[\w&;:=.-]*$/);
  }
});

async function start(authenticate?: (user: string, password: string) => 'ok' | 'denied' | 'no_access'): Promise<FakeDav> {
  const dav = await startFakeDav({
    authenticate:
      authenticate ??
      ((user, password) => {
        if (user === 'noaccess@example.test') return password === 'pw' ? 'no_access' : 'denied';
        return accounts.get(user) === password ? 'ok' : 'denied';
      }),
  });
  stops.push(async () => {
    everything.push(...dav.requests);
    await dav.close();
  });
  return dav;
}

const client = (dav: FakeDav, timeoutMs = 3000, fetchImpl?: typeof fetch): DavClient => new DavClient({ origin: dav.url, timeoutMs, ...(fetchImpl === undefined ? {} : { fetchImpl }) });

async function kindOf(promise: Promise<unknown>): Promise<DavFailureKind | 'none'> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof DavFailure);
    return error.kind;
  }
  return 'none';
}

describe('collections', () => {
  it('lists only calendars for Calendar and only address books for Contacts, ignoring home, inbox, outbox and strays', async () => {
    const dav = await start();
    dav.addCollection(USER, 'Calendar', 'personal');
    dav.addCollection(USER, 'Calendar', 'work');
    dav.addCollection(USER, 'Contacts', 'personal');
    dav.behavior.strayType = true;
    const dav1 = client(dav);
    const calendars = await dav1.collections(USER, PASSWORD, 'Calendar');
    assert.deepEqual(
      calendars.map((entry) => entry.href),
      [`/SOGo/dav/${USER}/Calendar/personal/`, `/SOGo/dav/${USER}/Calendar/work/`],
    );
    const books = await dav1.collections(USER, PASSWORD, 'Contacts');
    assert.deepEqual(
      books.map((entry) => entry.href),
      [`/SOGo/dav/${USER}/Contacts/personal/`],
    );
  });

  it('returns the ctag and the sync token, and undefined for a token the server does not report', async () => {
    const dav = await start();
    dav.addCollection(USER, 'Calendar', 'personal');
    dav.change(USER, 'Calendar', 'personal', { added: 2 });
    const [entry] = await client(dav).collections(USER, PASSWORD, 'Calendar');
    assert.match(entry?.ctag ?? '', /^ctag-\d+$/);
    assert.match(entry?.syncToken ?? '', /^\d+$/);
    dav.behavior.omitSyncToken = true;
    const [bare] = await client(dav).collections(USER, PASSWORD, 'Calendar');
    assert.equal(bare?.syncToken, undefined);
    assert.equal(bare?.ctag, entry?.ctag);
  });

  it('writes the user in the path with the @ unescaped and handles a + in the name', async () => {
    const dav = await start();
    dav.addCollection(USER, 'Calendar', 'personal');
    dav.addCollection(PLUS_USER, 'Calendar', 'personal');
    await client(dav).collections(USER, PASSWORD, 'Calendar');
    const plus = await client(dav).collections(PLUS_USER, 'plus-password', 'Calendar');
    assert.deepEqual(
      dav.requests.map((request) => request.path),
      [`/SOGo/dav/${USER}/Calendar/`, '/SOGo/dav/a%2Bb@example.test/Calendar/'],
    );
    assert.equal(plus.length, 1);
    assert.equal(plus[0]?.href, '/SOGo/dav/a%2Bb@example.test/Calendar/personal/');
  });

  it('sends user:password as Basic credentials, Depth 1, and nothing but a PROPFIND for the three properties', async () => {
    const dav = await start();
    dav.addCollection(USER, 'Calendar', 'personal');
    let header: string | undefined;
    const spy: typeof fetch = (input, init) => {
      header = new Headers(init?.headers).get('authorization') ?? undefined;
      return fetch(input, init);
    };
    await client(dav, 3000, spy).collections(USER, PASSWORD, 'Calendar');
    assert.equal(header, `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`);
    assert.equal(dav.requests.length, 1);
    const [request] = dav.requests;
    assert.equal(request?.method, 'PROPFIND');
    assert.equal(request?.depth, '1');
    assert.equal(request?.user, USER);
    assert.match(request?.body ?? '', /resourcetype/);
    assert.match(request?.body ?? '', /getctag/);
    assert.match(request?.body ?? '', /sync-token/);
  });

  it('maps 401 (wrong password and no DAV access) and a user path mismatch to auth', async () => {
    const dav = await start();
    dav.addCollection(USER, 'Calendar', 'personal');
    assert.equal(await kindOf(client(dav).collections(USER, 'wrong', 'Calendar')), 'auth');
    assert.equal(await kindOf(client(dav).collections('noaccess@example.test', 'pw', 'Calendar')), 'auth');
    const asBob: typeof fetch = (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('authorization', `Basic ${Buffer.from(`${BOB}:bob-password`).toString('base64')}`);
      return fetch(input, { ...init, headers });
    };
    assert.equal(await kindOf(client(dav, 3000, asBob).collections(USER, PASSWORD, 'Calendar')), 'auth');
    const last = dav.requests.at(-1);
    assert.equal(last?.user, BOB);
  });

  it('answers an empty list when the home does not exist', async () => {
    const dav = await start();
    dav.behavior.noHome = true;
    assert.deepEqual(await client(dav).collections(USER, PASSWORD, 'Calendar'), []);
  });

  it('fails on a server error, a redirect (not followed), a huge answer, an HTML page, malformed XML and a DOCTYPE', async () => {
    const faults = ['server-error', 'redirect', 'huge', 'not-xml', 'malformed', 'doctype'] as const;
    for (const fault of faults) {
      const dav = await start();
      dav.addCollection(USER, 'Calendar', 'personal');
      dav.behavior.fault = fault;
      assert.equal(await kindOf(client(dav).collections(USER, PASSWORD, 'Calendar')), 'failed', fault);
      assert.equal(dav.requests.length, 1, fault);
    }
  });

  it('gives up on a server that never answers', async () => {
    const dav = await start();
    dav.behavior.fault = 'hang';
    assert.equal(await kindOf(client(dav, 150).collections(USER, PASSWORD, 'Calendar')), 'failed');
  });

  it('skips collection addresses outside the home the server names', async () => {
    const dav = await start();
    dav.addCollection(USER, 'Calendar', 'personal');
    dav.behavior.foreignHrefs = [
      `/SOGo/dav/${BOB}/Calendar/theirs/`,
      `/SOGo/dav/${USER}/Calendar/../../${BOB}/Calendar/theirs/`,
      `/SOGo/dav/${USER}/Calendar/%2e%2e/%2e%2e/${BOB}/Calendar/theirs/`,
      `/SOGo/dav/${USER}/Calendar2/sibling/`,
      '/elsewhere/',
    ];
    const found = await client(dav).collections(USER, PASSWORD, 'Calendar');
    assert.deepEqual(
      found.map((entry) => entry.href),
      [`/SOGo/dav/${USER}/Calendar/personal/`],
    );
  });

  it('reads entities and percent-encoded characters in addresses', async () => {
    const dav = await start();
    dav.addCollection(USER, 'Calendar', 'a&b <c>');
    dav.addCollection(USER, 'Calendar', 'caf\u00e9 1');
    const found = await client(dav).collections(USER, PASSWORD, 'Calendar');
    assert.deepEqual(
      found.map((entry) => entry.href),
      [`/SOGo/dav/${USER}/Calendar/a&b%20%3Cc%3E/`, `/SOGo/dav/${USER}/Calendar/caf%C3%A9%201/`],
    );
  });

  it('tolerates comments and CDATA', async () => {
    const dav = await start();
    dav.addCollection(USER, 'Calendar', 'personal');
    dav.behavior.noise = true;
    const found = await client(dav).collections(USER, PASSWORD, 'Calendar');
    assert.deepEqual(
      found.map((entry) => entry.href),
      [`/SOGo/dav/${USER}/Calendar/personal/`],
    );
  });

  it('ignores the namespace prefixes the server picks', async () => {
    const results: unknown[] = [];
    for (const prefixes of ['sogo', 'lower', 'plain'] as const) {
      const dav = await start();
      dav.behavior.prefixes = prefixes;
      dav.addCollection(USER, 'Contacts', 'personal');
      dav.change(USER, 'Contacts', 'personal', { added: 2, removed: 1 });
      const [book] = await client(dav).collections(USER, PASSWORD, 'Contacts');
      assert.ok(book);
      const since = String(Number(book.syncToken) - 3);
      const changes = await client(dav).changes(USER, PASSWORD, book.href, since);
      assert.deepEqual({ changed: changes.changed, removed: changes.removed, syncToken: changes.syncToken }, { changed: 2, removed: 1, syncToken: book.syncToken });
      results.push({ href: book.href, changed: changes.changed, removed: changes.removed });
    }
    assert.equal(new Set(results.map((result) => JSON.stringify(result))).size, 1);
  });
});

describe('changes', () => {
  async function setup(): Promise<{ dav: FakeDav; href: string; token: string }> {
    const dav = await start();
    dav.addCollection(USER, 'Calendar', 'personal');
    const [entry] = await client(dav).collections(USER, PASSWORD, 'Calendar');
    assert.ok(entry?.syncToken !== undefined);
    return { dav, href: entry.href, token: entry.syncToken };
  }

  it('counts changed and removed members and returns the new token', async () => {
    const { dav, href, token } = await setup();
    dav.change(USER, 'Calendar', 'personal', { added: 3, modified: 2, removed: 1 });
    const changes = await client(dav).changes(USER, PASSWORD, href, token);
    const [now] = await client(dav).collections(USER, PASSWORD, 'Calendar');
    assert.deepEqual(changes, { changed: 5, removed: 1, syncToken: now?.syncToken });
    assert.ok(Number(changes.syncToken) > Number(token));
    const report = dav.requests.at(-2);
    assert.equal(report?.method, 'REPORT');
    assert.equal(report?.depth, '0');
    assert.equal(report?.path, href);
    assert.match(report?.body ?? '', /sync-level>1</);
  });

  it('counts only what is newer than the token', async () => {
    const { dav, href, token } = await setup();
    dav.change(USER, 'Calendar', 'personal', { added: 2 });
    const middle = (await client(dav).changes(USER, PASSWORD, href, token)).syncToken ?? '';
    dav.change(USER, 'Calendar', 'personal', { removed: 2 });
    const changes = await client(dav).changes(USER, PASSWORD, href, middle);
    assert.equal(changes.changed, 0);
    assert.equal(changes.removed, 2);
  });

  it('reports zero changes when only the ctag moved', async () => {
    const { dav, href, token } = await setup();
    const [before] = await client(dav).collections(USER, PASSWORD, 'Calendar');
    dav.setCtagOnly(USER, 'Calendar', 'personal');
    const [after] = await client(dav).collections(USER, PASSWORD, 'Calendar');
    assert.notEqual(after?.ctag, before?.ctag);
    const changes = await client(dav).changes(USER, PASSWORD, href, token);
    assert.equal(changes.changed, 0);
    assert.equal(changes.removed, 0);
    assert.equal(changes.syncToken, after?.syncToken);
  });

  it('works for address books', async () => {
    const dav = await start();
    dav.addCollection(USER, 'Contacts', 'personal');
    const [book] = await client(dav).collections(USER, PASSWORD, 'Contacts');
    dav.change(USER, 'Contacts', 'personal', { added: 1 });
    const changes = await client(dav).changes(USER, PASSWORD, book?.href ?? '', book?.syncToken ?? '');
    assert.equal(changes.changed, 1);
  });

  it('maps a token the server did not issue (403 valid-sync-token) and a 409 to token', async () => {
    const { dav, href } = await setup();
    assert.equal(await kindOf(client(dav).changes(USER, PASSWORD, href, '999999')), 'token');
    assert.equal(await kindOf(client(dav).changes(USER, PASSWORD, href, 'a&b<c>"d"')), 'token');
    assert.match(dav.requests.at(-1)?.body ?? '', /a&amp;b&lt;c&gt;&quot;d&quot;/);
    dav.behavior.fault = 'conflict';
    const [entry] = await client(dav).collections(USER, PASSWORD, 'Calendar');
    assert.equal(await kindOf(client(dav).changes(USER, PASSWORD, href, entry?.syncToken ?? '')), 'token');
  });

  it('maps 401 to auth and other failures to failed', async () => {
    const { dav, href, token } = await setup();
    assert.equal(await kindOf(client(dav).changes(USER, 'wrong', href, token)), 'auth');
    dav.behavior.fault = 'server-error';
    assert.equal(await kindOf(client(dav).changes(USER, PASSWORD, href, token)), 'failed');
    dav.behavior.fault = 'malformed';
    assert.equal(await kindOf(client(dav).changes(USER, PASSWORD, href, token)), 'failed');
    dav.behavior.fault = 'doctype';
    assert.equal(await kindOf(client(dav).changes(USER, PASSWORD, href, token)), 'failed');
    dav.behavior.fault = 'huge';
    assert.equal(await kindOf(client(dav).changes(USER, PASSWORD, href, token)), 'failed');
    dav.behavior.fault = 'hang';
    assert.equal(await kindOf(client(dav, 150).changes(USER, PASSWORD, href, token)), 'failed');
  });

  it('handles entities in member addresses and tolerates comments and CDATA', async () => {
    const dav = await start();
    dav.addCollection(USER, 'Calendar', 'a&b');
    const [entry] = await client(dav).collections(USER, PASSWORD, 'Calendar');
    assert.equal(entry?.href, `/SOGo/dav/${USER}/Calendar/a&b/`);
    dav.change(USER, 'Calendar', 'a&b', { added: 1, removed: 1 });
    for (const noise of [false, true]) {
      dav.behavior.noise = noise;
      const changes = await client(dav).changes(USER, PASSWORD, entry?.href ?? '', entry?.syncToken ?? '');
      assert.equal(changes.changed, 1);
      assert.equal(changes.removed, 1);
    }
  });

  it('refuses a collection outside the user home and sends nothing', async () => {
    const { dav, token } = await setup();
    const other = await start();
    other.addCollection(USER, 'Calendar', 'x');
    const sent = dav.requests.length;
    const refused = [
      `/SOGo/dav/${BOB}/Calendar/theirs/`,
      `/SOGo/dav/${USER}/Calendar/../../${BOB}/Calendar/theirs/`,
      `/SOGo/dav/${USER}/Calendar/%2e%2e/%2e%2e/${BOB}/Calendar/theirs/`,
      `/SOGo/dav/${USER}/Calendar/personal/?x=1`,
      '/elsewhere/',
      `${other.url}/SOGo/dav/${USER}/Calendar/x/`,
      `http://127.0.0.1:1/SOGo/dav/${USER}/Calendar/personal/`,
    ];
    for (const href of refused) assert.equal(await kindOf(client(dav).changes(USER, PASSWORD, href, token)), 'failed', href);
    assert.equal(dav.requests.length, sent);
    assert.equal(other.requests.length, 0);
  });
});
