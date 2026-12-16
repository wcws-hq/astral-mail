import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { FROM_PAGE, GOOD_PASSWORD, GOOD_USER, loginPosts, signIn, startApp, TOTP_CODE, TOTP_USER, type TestApp } from './helpers.ts';

describe('auth', () => {
  let test: TestApp;
  before(async () => {
    test = await startApp({ LOGIN_MAX_FAILURES_PER_IP: '3', LOGIN_MAX_FAILURES_PER_USER: '50', LOGIN_MAX_FAILURES_GLOBAL: '50' });
  });
  after(async () => {
    await test.close();
  });

  it('signs in, returns a CSRF token, and sets an httpOnly strict session cookie', async () => {
    const response = await test.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: GOOD_USER, password: GOOD_PASSWORD },
    });
    assert.equal(response.statusCode, 200);
    const body = response.json<Record<string, string>>();
    assert.equal(body['displayName'], 'Alice Example');
    assert.ok(body['csrfToken']);
    const cookie = response.cookies[0];
    assert.equal(cookie?.name, 'wm_sid');
    assert.equal(cookie?.httpPrefix ?? cookie?.httpOnly, true);
    assert.equal(cookie?.sameSite, 'Strict');
    assert.ok(!JSON.stringify(body).includes(GOOD_PASSWORD));
  });

  it('answers wrong passwords with 401 and then throttles the IP before mailcow sees more', async () => {
    const attempt = () =>
      test.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'x@example.test', password: 'nope' } });
    const before = loginPosts(test.upstream);
    for (let i = 0; i < 3; i += 1) assert.equal((await attempt()).statusCode, 401);
    const blocked = await attempt();
    assert.equal(blocked.statusCode, 429);
    assert.ok(Number(blocked.headers['retry-after']) >= 1);
    const after = loginPosts(test.upstream);
    assert.equal(after - before, 3, 'the blocked attempt never reached mailcow');
  });

  it('rejects malformed login bodies', async () => {
    const response = await test.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: '', password: '' } });
    assert.equal(response.statusCode, 400);
  });
});

describe('two-factor sign-in', () => {
  let test: TestApp;
  before(async () => {
    test = await startApp();
  });
  after(async () => {
    await test.close();
  });

  it('asks for a code without creating a session or counting a failure, then accepts the right code', async () => {
    const first = await test.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: TOTP_USER, password: GOOD_PASSWORD } });
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.json(), { status: 'totp_required' });
    assert.equal(first.cookies.length, 0);

    const wrong = await test.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: TOTP_USER, password: GOOD_PASSWORD, verificationCode: '000000' },
    });
    assert.equal(wrong.statusCode, 401);
    assert.equal(wrong.json<{ error: string }>().error, 'invalid_totp');

    const right = await test.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: TOTP_USER, password: GOOD_PASSWORD, verificationCode: TOTP_CODE },
    });
    assert.equal(right.statusCode, 200);
    assert.equal(right.cookies.length, 1);
  });
});

describe('proxy', () => {
  let test: TestApp;
  before(async () => {
    test = await startApp();
  });
  after(async () => {
    await test.close();
  });

  it('refuses unauthenticated requests', async () => {
    const response = await test.app.inject({ method: 'GET', url: '/api/sogo/me/jsonDefaults' });
    assert.equal(response.statusCode, 401);
  });

  it('replays the mailcow session cookies on every request and keeps renewed cookies', async () => {
    const { cookie } = await signIn(test);
    const response = await test.app.inject({ method: 'GET', url: '/api/sogo/me/Mail/0/folderINBOX/changes?x=1', headers: { cookie, ...FROM_PAGE } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'private, no-store');
    const hit = test.upstream.seen.at(-1);
    assert.equal(hit?.path, '/SOGo/so/alice%40example.test/Mail/0/folderINBOX/changes?x=1');
    assert.match(hit?.cookie ?? '', /MCSESSID=[0-9a-f]{32}/);
    assert.doesNotMatch(hit?.cookie ?? '', /XSRF|0xHIGHFLY/);

    await test.app.inject({ method: 'GET', url: '/api/sogo/me/Mail/0', headers: { cookie, ...FROM_PAGE } });
    await test.app.inject({ method: 'GET', url: '/api/sogo/me/Mail/0', headers: { cookie, ...FROM_PAGE } });
    assert.match(test.upstream.seen.at(-1)?.cookie ?? '', /Renewed=[2-9]/, 'cookies from earlier answers are replayed');
    assert.match(test.upstream.seen.at(-1)?.cookie ?? '', /MCSESSID=/, 'the mailcow session stays in the jar');
  });

  it('requires the CSRF token on writes and passes the body through', async () => {
    const { cookie, csrf } = await signIn(test);
    const url = '/api/sogo/me/Preferences/save';
    const missing = await test.app.inject({ method: 'POST', url, headers: { cookie }, payload: { defaults: {} } });
    assert.equal(missing.statusCode, 403);
    const wrong = await test.app.inject({ method: 'POST', url, headers: { cookie, 'x-csrf-token': 'nope' }, payload: { defaults: {} } });
    assert.equal(wrong.statusCode, 403);
    const crossSite = await test.app.inject({
      method: 'POST',
      url,
      headers: { cookie, 'x-csrf-token': csrf, 'sec-fetch-site': 'cross-site' },
      payload: { defaults: {} },
    });
    assert.equal(crossSite.statusCode, 403);
    const foreignOrigin = await test.app.inject({
      method: 'POST',
      url,
      headers: { cookie, 'x-csrf-token': csrf, origin: 'https://evil.example' },
      payload: { defaults: {} },
    });
    assert.equal(foreignOrigin.statusCode, 403);

    const ok = await test.app.inject({ method: 'POST', url, headers: { cookie, 'x-csrf-token': csrf }, payload: { defaults: { a: 1 } } });
    assert.equal(ok.statusCode, 200);
    assert.equal(test.upstream.seen.at(-1)?.body, '{"defaults":{"a":1}}');
  });

  it('blocks paths outside the allowed SOGo areas without contacting mailcow', async () => {
    const { cookie } = await signIn(test);
    const count = test.upstream.seen.length;
    for (const url of ['/api/sogo/me/ControlPanel/x', '/api/sogo/me/Mail/..%2f..%2fAdministration', '/api/sogo/me']) {
      const response = await test.app.inject({ method: 'GET', url, headers: { cookie } });
      assert.equal(response.statusCode, 400, url);
    }
    assert.equal(test.upstream.seen.length, count);
  });

  it('serves non-JSON upstream content inert, so attachments cannot run script on our origin', async () => {
    const { cookie } = await signIn(test);
    const response = await test.app.inject({ method: 'GET', url: '/api/sogo/me/Mail/page', headers: { cookie, ...FROM_PAGE } });
    assert.match(String(response.headers['content-security-policy']), /^sandbox;/);
  });

  it('ends our session when mailcow says the SOGo session is gone', async () => {
    for (const target of ['expired', 'redirect']) {
      const { cookie } = await signIn(test);
      const response = await test.app.inject({ method: 'GET', url: `/api/sogo/me/Mail/${target}`, headers: { cookie, ...FROM_PAGE } });
      assert.equal(response.statusCode, 401, target);
      assert.equal(response.json<{ error: string }>().error, 'session_expired');
      const after = await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } });
      assert.equal(after.statusCode, 401, `${target}: session destroyed`);
    }
  });

  it('logs out: needs CSRF, ends the upstream session, and invalidates the cookie', async () => {
    const { cookie, csrf } = await signIn(test);
    const open = test.upstream.mailcow.signedIn;
    assert.equal((await test.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } })).statusCode, 403);
    const response = await test.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie, 'x-csrf-token': csrf } });
    assert.equal(response.statusCode, 204);
    assert.ok(test.upstream.seen.some((entry) => entry.method === 'POST' && entry.path === '/' && entry.body === 'logout='));
    assert.equal(test.upstream.mailcow.signedIn, open - 1, 'that mailcow session is gone');
    assert.equal((await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } })).statusCode, 401);
  });
});

describe('platform', () => {
  let test: TestApp;
  before(async () => {
    test = await startApp();
  });
  after(async () => {
    await test.close();
  });

  it('reports liveness and readiness', async () => {
    assert.equal((await test.app.inject({ url: '/healthz' })).statusCode, 200);
    assert.equal((await test.app.inject({ url: '/readyz' })).statusCode, 200);
  });

  it('sends a strict CSP and does not expose upstream or framework details', async () => {
    const response = await test.app.inject({ url: '/' });
    assert.equal(response.statusCode, 200);
    const csp = String(response.headers['content-security-policy']);
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /script-src 'self'/);
    assert.equal(response.headers['x-powered-by'], undefined);
  });

  it('returns JSON 404s for unknown API routes', async () => {
    const response = await test.app.inject({ url: '/api/nope' });
    assert.equal(response.statusCode, 404);
    assert.equal(response.json<{ error: string }>().error, 'not_found');
  });
});

describe('read-only actions', () => {
  it('rejects writes to read-only user actions without contacting mailcow', async () => {
    const test = await startApp();
    try {
      const { cookie, csrf } = await signIn(test);
      const count = test.upstream.seen.length;
      const response = await test.app.inject({
        method: 'POST',
        url: '/api/sogo/me/usersSearch',
        headers: { cookie, 'x-csrf-token': csrf },
        payload: {},
      });
      assert.equal(response.statusCode, 405);
      assert.equal(test.upstream.seen.length, count);
      const read = await test.app.inject({ method: 'GET', url: '/api/sogo/me/usersSearch?search=bo', headers: { cookie, ...FROM_PAGE } });
      assert.equal(read.statusCode, 200);
    } finally {
      await test.close();
    }
  });
});

describe('web calendar reload', () => {
  it('passes SOGo\'s need-auth answer through without ending the session, but still ends it for a real 401', async () => {
    const test = await startApp();
    try {
      const { cookie } = await signIn(test);
      const needAuth = await test.app.inject({ method: 'GET', url: '/api/sogo/me/Calendar/web/reload', headers: { cookie, ...FROM_PAGE } });
      assert.equal(needAuth.statusCode, 401);
      assert.equal(needAuth.json<{ error: string }>().error, 'need-auth');
      assert.equal((await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } })).statusCode, 200);

      const gone = await test.app.inject({ method: 'GET', url: '/api/sogo/me/Calendar/gone/reload', headers: { cookie, ...FROM_PAGE } });
      assert.equal(gone.json<{ error: string }>().error, 'session_expired');
      assert.equal((await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } })).statusCode, 401);
    } finally {
      await test.close();
    }
  });
});

describe('sign-in page address', () => {
  it('serves the page at /login and sends /login.html there', async () => {
    const test = await startApp();
    try {
      const page = await test.app.inject({ url: '/login' });
      assert.equal(page.statusCode, 200);
      assert.match(page.body, /sign in/);
      const old = await test.app.inject({ url: '/login.html' });
      assert.equal(old.statusCode, 301);
      assert.equal(old.headers.location, '/login');
    } finally {
      await test.close();
    }
  });
});

describe('hardening', () => {
  it('refuses unauthenticated uploads before reading the body', async () => {
    const test = await startApp();
    try {
      const response = await test.app.inject({
        method: 'POST',
        url: '/api/sogo/me/Mail/0/folderDrafts/x/saveAttachment',
        headers: { 'content-type': 'application/octet-stream' },
        payload: Buffer.alloc(1024 * 1024),
      });
      assert.equal(response.statusCode, 401);
      assert.equal(test.upstream.seen.length, 0);
    } finally {
      await test.close();
    }
  });

  it('only lets this page use the API: same-site and cross-site requests are rejected, even GETs', async () => {
    const test = await startApp();
    try {
      const { cookie } = await signIn(test);
      for (const site of ['same-site', 'cross-site']) {
        const response = await test.app.inject({ method: 'GET', url: '/api/sogo/me/jsonDefaults', headers: { cookie, 'sec-fetch-site': site } });
        assert.equal(response.statusCode, 403, site);
      }
      const own = await test.app.inject({ method: 'GET', url: '/api/sogo/me/jsonDefaults', headers: { cookie, ...FROM_PAGE } });
      assert.equal(own.statusCode, 200);
      assert.equal(own.headers['cache-control'], 'private, no-store');
      const session = await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } });
      assert.equal(session.headers['cache-control'], 'no-store');
    } finally {
      await test.close();
    }
  });

  it('forces unknown or active content types to download and keeps plain images inline', async () => {
    const test = await startApp();
    try {
      const { cookie } = await signIn(test);
      const html = await test.app.inject({ method: 'GET', url: '/api/sogo/me/Mail/page', headers: { cookie, ...FROM_PAGE } });
      assert.equal(html.headers['content-type'], 'application/octet-stream');
      assert.equal(html.headers['content-disposition'], 'attachment');
      const image = await test.app.inject({ method: 'GET', url: '/api/sogo/me/Mail/image', headers: { cookie, ...FROM_PAGE } });
      assert.equal(image.headers['content-type'], 'image/png');
      assert.equal(image.headers['content-disposition'], undefined);
    } finally {
      await test.close();
    }
  });

  describe('attachment previews', () => {
    const PART = '/api/sogo/me/Mail/0/folderINBOX/12/2.1';
    let test: TestApp;
    let cookie: string;
    before(async () => {
      test = await startApp();
      ({ cookie } = await signIn(test));
    });
    after(async () => {
      await test.close();
    });
    const get = (name: string, dest?: string) =>
      test.app.inject({ method: 'GET', url: `${PART}/file-${name}`, headers: { cookie, ...(dest ? { 'sec-fetch-dest': dest, 'sec-fetch-site': 'same-origin' } : {}) } });

    it('lets only a PDF requested by an <iframe> render: no sandbox, only this origin may frame it, shown inline', async () => {
      const framed = await get('pdf', 'iframe');
      assert.equal(framed.statusCode, 200);
      assert.equal(framed.headers['content-type'], 'application/pdf');
      assert.equal(framed.headers['content-security-policy'], "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'");
      assert.equal(framed.headers['content-disposition'], 'inline; filename="Report Q3.pdf"');
      assert.equal(framed.headers['x-content-type-options'], 'nosniff');
      assert.equal(framed.headers['x-frame-options'], 'SAMEORIGIN');
      assert.equal((await get('pdfparams', 'iframe')).headers['content-security-policy'], framed.headers['content-security-policy'], 'type match ignores case and parameters');
      assert.equal((await get('pdfparams', 'iframe')).headers['content-disposition'], 'inline', 'a frame always gets inline, even when SOGo sent no disposition');
    });

    it('keeps a PDF that anything else requests sandboxed, with the download disposition SOGo sent', async () => {
      for (const dest of [undefined, 'document', 'empty', 'image', 'object', 'embed', 'frame']) {
        const response = await get('pdf', dest);
        assert.match(String(response.headers['content-security-policy']), /^sandbox; default-src 'none'/, String(dest));
        assert.equal(response.headers['content-disposition'], 'attachment; filename="Report Q3.pdf"', String(dest));
        assert.equal(response.headers['content-type'], 'application/pdf', String(dest));
      }
    });

    it('frames nothing but application/pdf: other types in an <iframe> stay sandboxed downloads', async () => {
      for (const name of ['fakepdf', 'csv', 'svg']) {
        const response = await get(name, 'iframe');
        assert.match(String(response.headers['content-security-policy']), /^sandbox;/, name);
      }
      const csv = await get('csv', 'iframe');
      assert.equal(csv.headers['content-type'], 'application/octet-stream');
      assert.equal(csv.headers['content-disposition'], 'attachment; filename="data.csv"');
      const fake = await get('fakepdf', 'iframe');
      assert.equal(fake.headers['content-type'], 'application/octet-stream');
      assert.equal(fake.headers['content-disposition'], 'attachment');
    });

    it('does not frame a PDF from anywhere but a message part, or for another site', async () => {
      const other = await test.app.inject({ method: 'GET', url: '/api/sogo/me/Mail/0/folderINBOX/12/accept', headers: { cookie, 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-origin' } });
      assert.equal(other.statusCode, 403);
      const crossSite = await test.app.inject({ method: 'GET', url: `${PART}/file-pdf`, headers: { cookie, 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'cross-site' } });
      assert.equal(crossSite.statusCode, 403);
    });

    it('serves SVG as an inline image, still sandboxed so it cannot run script on its own', async () => {
      const svg = await get('svg', 'image');
      assert.equal(svg.headers['content-type'], 'image/svg+xml');
      assert.equal(svg.headers['content-disposition'], undefined);
      assert.match(String(svg.headers['content-security-policy']), /^sandbox;/);
    });

    it('still forces text that is not plain text (CSV, JSON, markdown) to download', async () => {
      const csv = await get('csv');
      assert.equal(csv.headers['content-type'], 'application/octet-stream');
      assert.equal(csv.headers['content-disposition'], 'attachment; filename="data.csv"');
    });
  });

  it('does not let mail or preferences be addressed to another user', async () => {
    const test = await startApp();
    try {
      const { cookie } = await signIn(test);
      for (const url of ['/api/sogo/bob@example.test/Mail/0/folderINBOX', '/api/sogo/bob@example.test/Preferences/save']) {
        const response = await test.app.inject({ method: 'GET', url, headers: { cookie } });
        assert.equal(response.statusCode, 400, url);
      }
    } finally {
      await test.close();
    }
  });
});

describe('sub-resource requests', () => {
  it('does not let an image tag trigger SOGo actions, but allows message parts', async () => {
    const test = await startApp();
    try {
      const { cookie } = await signIn(test);
      const action = await test.app.inject({ method: 'GET', url: '/api/sogo/me/Mail/0/folderINBOX/12/2/accept', headers: { cookie, 'sec-fetch-dest': 'image' } });
      assert.equal(action.statusCode, 403);
      const part = await test.app.inject({ method: 'GET', url: '/api/sogo/me/Mail/0/folderINBOX/12/2', headers: { cookie, 'sec-fetch-dest': 'image' } });
      assert.equal(part.statusCode, 200);
      const plainName = await test.app.inject({ method: 'GET', url: '/api/sogo/me/Mail/0/folderINBOX/12/2/README', headers: { cookie, 'sec-fetch-dest': 'image' } });
      assert.equal(plainName.statusCode, 200, 'an attachment literally named README is fine');
      const viaFetch = await test.app.inject({ method: 'GET', url: '/api/sogo/me/Mail/0/folderINBOX/12/2/accept', headers: { cookie, 'sec-fetch-dest': 'empty' } });
      assert.equal(viaFetch.statusCode, 200);

      const load = (rest: string, headers: Record<string, string>) => test.app.inject({ method: 'GET', url: `/api/sogo/me/${rest}`, headers: { cookie, ...headers } });
      assert.equal((await load('Mail/0/folderINBOX/emptyTrash', { 'sec-fetch-dest': 'image' })).statusCode, 403);
      assert.equal((await load('Mail/0/folderINBOX/12/2/invite.ics/accept', { 'sec-fetch-dest': 'image' })).statusCode, 403);
      assert.equal((await load('Contacts/personal/x/photo', { 'sec-fetch-dest': 'image' })).statusCode, 200);
      assert.equal((await load('Calendar/personal/x/delete', { 'sec-fetch-mode': 'no-cors' })).statusCode, 403, 'a prefetch is not a fetch call');
      assert.equal((await load('Calendar/personal/x/delete', { 'sec-fetch-dest': 'iframe' })).statusCode, 403);
      assert.equal((await load('Mail/0/folderINBOX/12/2', { 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'empty' })).statusCode, 200);
      assert.equal((await load('Mail/0/folderINBOX/exportFolder', { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' })).statusCode, 400, 'a folder zip is not offered');
      assert.equal((await load('Mail/0/folderINBOX/12/archiveAttachments', { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' })).statusCode, 200);
      assert.equal((await load('Calendar/personal/x/delete', { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' })).statusCode, 200, 'the app\'s own calls use fetch');
    } finally {
      await test.close();
    }
  });

  it('does not let a navigation or an unlabelled request run a SOGo action: those may only read a part or one of the app\'s downloads', async () => {
    const test = await startApp();
    try {
      const { cookie, csrf } = await signIn(test);
      const get = (rest: string, headers: Record<string, string>) => test.app.inject({ method: 'GET', url: `/api/sogo/me/${rest}`, headers: { cookie, ...headers } });
      const ways: Record<string, Record<string, string>> = {
        'an address typed or opened from another program': { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-user': '?1' },
        'a link on the app\'s own page': { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
        'a download link': { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'empty' },
        'a browser that labels nothing': {},
      };
      const actions = ['Mail/0/folderINBOX/markRead', 'Mail/0/folderTrash/emptyTrash', 'Mail/0/folderOld/delete', 'Mail/0/folderINBOX/12/markMessageRead', 'Calendar/personal/delete', 'Contacts/personal/x.vcf/removeCertificate', 'Preferences', 'jsonDefaults'];
      const downloads = ['Mail/0/folderINBOX/12/2/Report.pdf', 'Mail/0/folderINBOX/12/export', 'Mail/0/folderINBOX/12/archiveAttachments', 'Calendar/personal.ics/export', 'Contacts/personal/mobileconfig'];
      for (const [way, headers] of Object.entries(ways)) {
        const sent = test.upstream.seen.length;
        for (const action of actions) assert.equal((await get(action, headers)).statusCode, 403, `${action} by ${way}`);
        assert.equal(test.upstream.seen.length, sent, `mailcow saw nothing by ${way}`);
        for (const download of downloads) assert.equal((await get(download, headers)).statusCode, 200, `${download} by ${way}`);
      }
      // An element may load a part, never a download action; the app's fetch calls reach everything, labelled or (old browsers) with the token.
      assert.equal((await get('Mail/0/folderINBOX/12/export', { 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' })).statusCode, 403);
      assert.equal((await get('Calendar/personal.ics/export', { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' })).statusCode, 403);
      for (const action of actions) {
        assert.equal((await get(action, FROM_PAGE)).statusCode, 200, `${action} by fetch`);
        assert.equal((await get(action, { 'x-csrf-token': csrf })).statusCode, 200, `${action} with the token and no labels`);
      }
      assert.equal((await get('Mail/0/folderINBOX/markRead', { 'x-csrf-token': 'A'.repeat(csrf.length) })).statusCode, 403, 'a wrong token is no token');
      assert.equal((await get('Mail/0/folderINBOX/markRead', { 'x-csrf-token': csrf, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' })).statusCode, 403, 'the label decides when there is one');
    } finally {
      await test.close();
    }
  });
});
