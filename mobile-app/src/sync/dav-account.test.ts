import { davAccountFrom } from './dav-account';

const cal = (name: string, calDavURL?: string) => ({ name, urls: calDavURL === undefined ? {} : { calDavURL } });
const book = (name: string, cardDavURL?: string) => ({ name, urls: cardDavURL === undefined ? {} : { cardDavURL } });

const HOME = 'https://mail.example.com/SOGo/dav/dana@example.com';

describe('davAccountFrom', () => {
  it('derives the account from the addresses the server reports', () => {
    const account = davAccountFrom({
      calendars: [cal('Personal', `${HOME}/Calendar/personal/`), cal('Work', `${HOME}/Calendar/work/`)],
      books: [book('Personal', `${HOME}/Contacts/personal/`)],
      username: 'dana@example.com',
    });
    expect(account).toEqual({
      host: 'mail.example.com',
      davRoot: 'https://mail.example.com/SOGo/dav/',
      username: 'dana@example.com',
      caldavUrl: `${HOME}/Calendar/`,
      carddavUrl: `${HOME}/Contacts/`,
      calendarAddresses: [
        { name: 'Personal', url: `${HOME}/Calendar/personal/` },
        { name: 'Work', url: `${HOME}/Calendar/work/` },
      ],
      bookAddresses: [{ name: 'Personal', url: `${HOME}/Contacts/personal/` }],
    });
  });

  it('keeps a port that is not the default and drops one that is', () => {
    const odd = davAccountFrom({
      calendars: [cal('A', 'https://dav.example.net:8443/SOGo/dav/me/Calendar/a/')],
      books: [],
      username: 'me',
    });
    expect(odd?.port).toBe(8443);
    expect(odd?.davRoot).toBe('https://dav.example.net:8443/SOGo/dav/');
    expect(odd?.caldavUrl).toBe('https://dav.example.net:8443/SOGo/dav/me/Calendar/');
    const normal = davAccountFrom({
      calendars: [cal('A', 'https://dav.example.net:443/SOGo/dav/me/Calendar/a/')],
      books: [],
      username: 'me',
    });
    expect(normal).not.toBeNull();
    expect(normal && 'port' in normal).toBe(false);
    expect(normal?.davRoot).toBe('https://dav.example.net/SOGo/dav/');
  });

  it('reads plain http, upper case hosts, ip hosts and a bracketed ipv6 host', () => {
    expect(
      davAccountFrom({
        calendars: [cal('A', 'http://Mail.Example.COM:80/SOGo/dav/me/Calendar/a/')],
        books: [],
        username: 'me',
      }),
    ).toMatchObject({
      host: 'mail.example.com',
      davRoot: 'http://mail.example.com/SOGo/dav/',
    });
    expect(
      davAccountFrom({
        calendars: [cal('A', 'http://192.168.1.20:8080/SOGo/dav/me/Calendar/a/')],
        books: [],
        username: 'me',
      }),
    ).toMatchObject({
      host: '192.168.1.20',
      port: 8080,
    });
    expect(
      davAccountFrom({
        calendars: [cal('A', 'https://[::1]:9443/SOGo/dav/me/Calendar/a/')],
        books: [],
        username: 'me',
      }),
    ).toMatchObject({
      host: '[::1]',
      port: 9443,
    });
  });

  it('keeps another path prefix of a reverse proxy', () => {
    const account = davAccountFrom({
      calendars: [cal('A', 'https://h.example.org/groupware/SOGo/dav/me/Calendar/a/')],
      books: [],
      username: 'me',
    });
    expect(account?.davRoot).toBe('https://h.example.org/groupware/SOGo/dav/');
    expect(account?.caldavUrl).toBe('https://h.example.org/groupware/SOGo/dav/me/Calendar/');
  });

  it('accepts a percent-encoded user segment and writes the user the way the person signs in', () => {
    const account = davAccountFrom({
      calendars: [cal('A', 'https://h.example.org/SOGo/dav/dana%40example.com/Calendar/a/')],
      books: [book('B', 'https://h.example.org/SOGo/dav/dana%40example.com/Contacts/b/')],
      username: 'Dana@Example.com',
    });
    expect(account?.caldavUrl).toBe('https://h.example.org/SOGo/dav/Dana@Example.com/Calendar/');
    expect(account?.carddavUrl).toBe('https://h.example.org/SOGo/dav/Dana@Example.com/Contacts/');
    expect(account?.calendarAddresses[0]?.url).toBe('https://h.example.org/SOGo/dav/dana%40example.com/Calendar/a/');
  });

  it('encodes a user name with characters that do not belong in a path', () => {
    const account = davAccountFrom({
      calendars: [cal('A', 'https://h.example.org/SOGo/dav/a%20b%2Fc/Calendar/a/')],
      books: [],
      username: 'a b/c',
    });
    expect(account?.caldavUrl).toBe('https://h.example.org/SOGo/dav/a%20b%2Fc/Calendar/');
    expect(account?.username).toBe('a b/c');
  });

  it('uses the signed-in user home for a shared calendar and still lists the shared address', () => {
    const shared = 'https://h.example.org/SOGo/dav/ann@example.com/Calendar/shared/';
    const account = davAccountFrom({
      calendars: [cal('Shared', shared), cal('Mine', 'https://h.example.org/SOGo/dav/dana@example.com/Calendar/mine/')],
      books: [],
      username: 'dana@example.com',
    });
    expect(account?.caldavUrl).toBe('https://h.example.org/SOGo/dav/dana@example.com/Calendar/');
    expect(account?.calendarAddresses.map((entry) => entry.url)).toContain(shared);
  });

  it('builds the home from a shared address when it is all there is', () => {
    const account = davAccountFrom({
      calendars: [cal('Shared', 'https://h.example.org/SOGo/dav/ann@example.com/Calendar/shared/')],
      books: [],
      username: 'dana@example.com',
    });
    expect(account?.caldavUrl).toBe('https://h.example.org/SOGo/dav/dana@example.com/Calendar/');
    expect(account?.username).toBe('dana@example.com');
  });

  it('borrows the host from the other kind when only one kind has addresses', () => {
    const account = davAccountFrom({
      calendars: [],
      books: [book('B', `${HOME}/Contacts/b/`)],
      username: 'dana@example.com',
    });
    expect(account?.caldavUrl).toBe(`${HOME}/Calendar/`);
    expect(account?.carddavUrl).toBe(`${HOME}/Contacts/`);
    expect(account?.calendarAddresses).toEqual([]);
  });

  it('falls back to the user in the address when the sign-in name is empty', () => {
    expect(davAccountFrom({ calendars: [cal('A', `${HOME}/Calendar/a/`)], books: [], username: ' ' })?.username).toBe(
      'dana@example.com',
    );
  });

  it.each([
    ['empty input', [], []],
    ['calendars without an address', [cal('A'), cal('B', '')], [book('C')]],
    ['a web calendar address only', [cal('A', 'https://h.example.org/feed.ics')], []],
    ['a scheme that is not http', [cal('A', 'webcal://h.example.org/SOGo/dav/me/Calendar/a/')], []],
    ['no host', [cal('A', 'https:///SOGo/dav/me/Calendar/a/')], []],
    ['a host with credentials', [cal('A', 'https://me:pw@h.example.org/SOGo/dav/me/Calendar/a/')], []],
    ['a port out of range', [cal('A', 'https://h.example.org:70000/SOGo/dav/me/Calendar/a/')], []],
    ['a calendar address in the contacts slot', [], [book('A', `${HOME}/Calendar/a/`)]],
    ['text that is not an address', [cal('A', 'not a url')], [book('B', '/SOGo/dav/me/Contacts/b/')]],
  ] as const)('returns null for %s', (_label, calendars, books) => {
    expect(davAccountFrom({ calendars, books, username: 'me' })).toBeNull();
  });

  it('lists only the addresses that are usable', () => {
    const account = davAccountFrom({
      calendars: [cal('A', `${HOME}/Calendar/a/`), cal('No address'), cal('Feed', 'webcal://x/y.ics')],
      books: [],
      username: 'dana@example.com',
    });
    expect(account?.calendarAddresses).toEqual([{ name: 'A', url: `${HOME}/Calendar/a/` }]);
  });
});
