/** The values the native accounts screen shows for the system's CalDAV and CardDAV account forms. */
import type { DavAccount } from '../dav-account';

export interface ValueItem {
  /** What the row shows above the value. */
  label: string;
  /** What a screen reader and the "copied" message call it. */
  name: string;
  value: string;
}

export function accountRows(account: DavAccount): ValueItem[] {
  const rows: ValueItem[] = [{ label: 'Server', name: 'Server', value: account.host }];
  if (account.port !== undefined) rows.push({ label: 'Port', name: 'Port', value: String(account.port) });
  rows.push(
    { label: 'User name', name: 'User name', value: account.username },
    { label: 'CalDAV address', name: 'CalDAV address', value: account.caldavUrl },
    { label: 'CardDAV address', name: 'CardDAV address', value: account.carddavUrl },
  );
  return rows;
}

const count = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

/** "2 calendars, 1 address book": what the individual addresses list holds. */
export function individualSummary(account: DavAccount): string {
  return [
    account.calendarAddresses.length > 0 ? count(account.calendarAddresses.length, 'calendar', 'calendars') : null,
    account.bookAddresses.length > 0 ? count(account.bookAddresses.length, 'address book', 'address books') : null,
  ]
    .filter((part) => part !== null)
    .join(', ');
}

export const calendarItems = (account: DavAccount): ValueItem[] =>
  account.calendarAddresses.map((entry) => ({
    label: entry.name,
    name: `${entry.name} calendar address`,
    value: entry.url,
  }));

export const bookItems = (account: DavAccount): ValueItem[] =>
  account.bookAddresses.map((entry) => ({
    label: entry.name,
    name: `${entry.name} address book address`,
    value: entry.url,
  }));
