import { CookieJar, parseSetCookies } from './cookies';

const NOW = Date.parse('2026-11-15T12:00:00Z');

describe('parseSetCookies', () => {
  it('reads the server session cookie', () => {
    const [cookie] = parseSetCookies(
      '__Host-wm_sid=abc123; Path=/; Max-Age=43200; Expires=Mon, 16 Nov 2026 00:00:00 GMT; HttpOnly; Secure; SameSite=Strict',
      NOW,
    );
    expect(cookie).toEqual({ name: '__Host-wm_sid', value: 'abc123', expired: false });
  });
  it('splits cookies joined by commas without cutting an Expires date', () => {
    const cookies = parseSetCookies('a=1; Expires=Mon, 16 Nov 2026 00:00:00 GMT; Path=/, b=2; Path=/', NOW);
    expect(cookies.map((cookie) => [cookie.name, cookie.value])).toEqual([
      ['a', '1'],
      ['b', '2'],
    ]);
  });
  it('sees a cleared cookie', () => {
    expect(parseSetCookies('wm_sid=; Max-Age=0; Path=/', NOW)[0]?.expired).toBe(true);
    expect(parseSetCookies('wm_sid=x; Expires=Thu, 01 Jan 1970 00:00:00 GMT', NOW)[0]?.expired).toBe(true);
  });
  it('ignores nothing and garbage', () => {
    expect(parseSetCookies(null)).toEqual([]);
    expect(parseSetCookies('')).toEqual([]);
    expect(parseSetCookies('novalue')).toEqual([]);
  });
});

describe('CookieJar', () => {
  it('stores, sends and drops the session cookie', () => {
    const jar = new CookieJar();
    expect(jar.apply('wm_sid=abc; Path=/')).toBe(true);
    expect(jar.header()).toBe('wm_sid=abc');
    expect(jar.apply('wm_sid=abc; Path=/')).toBe(false);
    expect(jar.apply('wm_sid=def; Path=/')).toBe(true);
    expect(jar.header()).toBe('wm_sid=def');
    expect(jar.apply('wm_sid=; Max-Age=0')).toBe(true);
    expect(jar.isEmpty()).toBe(true);
  });
  it('restores a saved header', () => {
    const jar = new CookieJar();
    jar.load('__Host-wm_sid=abc');
    expect(jar.header()).toBe('__Host-wm_sid=abc');
    jar.clear();
    expect(jar.header()).toBe('');
  });
});
