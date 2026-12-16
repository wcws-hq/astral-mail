import { davAccountFrom, type DavAccount } from '../dav-account';
import { accountRows, bookItems, calendarItems, individualSummary } from './native-model';

const HOME = 'https://mail.example.com:8443/SOGo/dav/dana@example.com';

function account(): DavAccount {
  const found = davAccountFrom({
    calendars: [
      { name: 'Personal', urls: { calDavURL: `${HOME}/Calendar/personal/` } },
      { name: 'Team', urls: { calDavURL: 'https://mail.example.com:8443/SOGo/dav/ann@example.com/Calendar/team/' } },
    ],
    books: [{ name: 'Work', urls: { cardDavURL: `${HOME}/Contacts/work/` } }],
    username: 'dana@example.com',
  });
  if (!found) throw new Error('expected an account');
  return found;
}

describe('accountRows', () => {
  it('lists the values of the account form, with the port when there is one', () => {
    expect(accountRows(account())).toEqual([
      { label: 'Server', name: 'Server', value: 'mail.example.com' },
      { label: 'Port', name: 'Port', value: '8443' },
      { label: 'User name', name: 'User name', value: 'dana@example.com' },
      { label: 'CalDAV address', name: 'CalDAV address', value: `${HOME}/Calendar/` },
      { label: 'CardDAV address', name: 'CardDAV address', value: `${HOME}/Contacts/` },
    ]);
  });

  it('leaves the port out on the default port', () => {
    const plain = davAccountFrom({
      calendars: [{ name: 'A', urls: { calDavURL: 'https://h.example.org/SOGo/dav/me/Calendar/a/' } }],
      books: [],
      username: 'me',
    });
    expect(plain && accountRows(plain).map((row) => row.label)).toEqual([
      'Server',
      'User name',
      'CalDAV address',
      'CardDAV address',
    ]);
  });
});

describe('individual addresses', () => {
  it('summarises and names them', () => {
    const found = account();
    expect(individualSummary(found)).toBe('2 calendars, 1 address book');
    expect(calendarItems(found)[1]).toEqual({
      label: 'Team',
      name: 'Team calendar address',
      value: 'https://mail.example.com:8443/SOGo/dav/ann@example.com/Calendar/team/',
    });
    expect(bookItems(found)).toEqual([
      { label: 'Work', name: 'Work address book address', value: `${HOME}/Contacts/work/` },
    ]);
  });

  it('summarises one kind only', () => {
    expect(
      individualSummary({
        ...account(),
        bookAddresses: [],
        calendarAddresses: account().calendarAddresses.slice(0, 1),
      }),
    ).toBe('1 calendar');
    expect(individualSummary({ ...account(), bookAddresses: [], calendarAddresses: [] })).toBe('');
  });
});
