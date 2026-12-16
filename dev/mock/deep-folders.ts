import type { MockFolder } from './mail-data.ts';

/**
 * A large mailbox like the one that was reported ("not all subfolders show"): many folders under the inbox, some of them
 * six levels deep, with spaces, dots, quotes, percent signs, slash-like characters, accents and scripts that are not Latin,
 * the same display name under different parents, a folder called Archive under the inbox, numeric names, and a branch the
 * user is not subscribed to. Used by MOCK_DEEPFOLDERS=1 and by test/web/folder-tree.test.js.
 *
 * Paths are what SOGo reports: IMAP names in modified UTF-7 joined with "/" (SOGoMailAccount.m _insertFolder keeps
 * `path` encoded and decodes only `name`), so every path is plain ASCII.
 */

/** Everything outside printable ASCII is sent as UTF-16 in base64. */
const ENCODE_RUN = /[^\x20-\x7e]+/g;

/** Modified UTF-7 (RFC 3501 section 5.1.3), the way IMAP servers name folders: "Café" -> "Caf&AOk-". */
export function encodeMailboxName(name: string): string {
  return name.replaceAll('&', '&-').replace(ENCODE_RUN, (run) => {
    const bytes = Buffer.alloc(run.length * 2);
    for (let index = 0; index < run.length; index += 1) bytes.writeUInt16BE(run.charCodeAt(index), index * 2);
    return `&${bytes.toString('base64').replaceAll('/', ',').replaceAll('=', '')}-`;
  });
}

/** Names under the inbox that cover the awkward characters, each with a few children of its own on some of them. */
const AWKWARD = [
  'Café', '日本語', 'Zażółć gęślą', 'Привет мир', 'R&D', 'Q&A', 'v1.2 Release notes', 'dots.in.name', 'under_score', 'Plus+Minus',
  "O'Brien & Sons", 'Percent 100%', 'Hash #1', 'Question?', 'Sales ∕ EMEA', 'Back\\slash', 'Two  spaces', 'Ünïcödé Ärchive',
  '2023', '2024', '2025', 'Archive',
];

const INBOX_PLAIN = [
  'Accounts', 'Alerts', 'Banking', 'Clients', 'Contracts', 'Customers', 'Invoices', 'Newsletters', 'Personal', 'Projects (old)',
  'Reports', 'Support', 'Taxes', 'Team', 'Travel', 'Vendors',
];

/** Display names that exist under several parents. */
const REPEATED = ['Invoices', 'Contracts', 'Archive', 'Notes'];

export function deepFolders(): MockFolder[] {
  const out: MockFolder[] = [];
  const add = (parent: string, name: string, extra: Partial<MockFolder> = {}): string => {
    const path = `${parent}/${encodeMailboxName(name)}`;
    out.push({ path, type: 'folder', name, subscribed: true, ...extra });
    return path;
  };
  const chain = (parent: string, names: string[], extra: Partial<MockFolder> = {}): string[] => {
    const paths: string[] = [];
    let current = parent;
    for (const name of names) {
      current = add(current, name, extra);
      paths.push(current);
    }
    return paths;
  };

  for (const name of [...INBOX_PLAIN, ...AWKWARD]) add('INBOX', name);
  for (let index = 1; out.filter((folder) => folder.path.split('/').length === 2).length < 64; index += 1) add('INBOX', `Misc ${String(index).padStart(2, '0')}`);

  const clients = `INBOX/${encodeMailboxName('Clients')}`;
  const acme = add(clients, 'Acme Corp');
  chain(acme, ['Projects', 'Website redesign', 'Assets', 'Raw files']);
  chain(acme, ['Invoices', '2025']);
  for (const name of ['Globex', 'Initech', 'Umbrella', 'Hooli', 'Stark Industries', 'Wayne Enterprises', 'Soylent', 'Wonka']) {
    const client = add(clients, name);
    for (const repeated of REPEATED) add(client, repeated);
  }
  chain(`${clients}/Globex/Contracts`, ['2025', 'Signed']);
  chain(add(clients, 'Café Müller'), ['Médiathèque', 'Réunions']);

  const archive = 'INBOX/Archive';
  for (const year of ['2021', '2022', '2023', '2024']) {
    const yearPath = add(archive, year);
    for (const quarter of ['Q1', 'Q2', 'Q3', 'Q4']) add(yearPath, quarter);
  }

  const vendors = 'INBOX/Vendors';
  for (const repeated of REPEATED) add(vendors, repeated);
  for (const repeated of REPEATED) add('INBOX/Accounts', repeated);
  chain(`INBOX/${encodeMailboxName('日本語')}`, ['東京', '大阪', '京都']);
  chain(`INBOX/${encodeMailboxName('Zażółć gęślą')}`, ['Jaźń', 'Źdźbło']);

  // A branch that is not subscribed. With "show subscribed mailboxes only" SOGo leaves it out of the sidebar list
  // (SOGoMailAccount.m allFolderPaths asks LSUB); the one subscribed folder below it comes with unsubscribed parents.
  const legacy = add('INBOX', 'Legacy', { subscribed: false });
  for (const year of ['2018', '2019', '2020']) {
    const yearPath = add(legacy, year, { subscribed: false });
    add(yearPath, 'Q1', { subscribed: false });
    add(yearPath, 'Q2', { subscribed: false });
  }
  add(`${legacy}/2019`, 'Keep me', { subscribed: true });

  return out;
}

/** Folders that get unread mail in the mock: the deepest ones, the awkward names and the folders under Archive. */
export const DEEP_WITH_MAIL = [
  'INBOX/Clients/Acme Corp/Projects/Website redesign/Assets/Raw files',
  'INBOX/Clients/Acme Corp/Invoices/2025',
  'INBOX/Clients/Globex/Contracts/2025/Signed',
  'INBOX/Archive/2024/Q4',
  'INBOX/Archive/2021/Q1',
  `INBOX/${encodeMailboxName('Café')}`,
  ['日本語', '東京', '大阪', '京都'].reduce((path, name) => `${path}/${encodeMailboxName(name)}`, 'INBOX'),
  `INBOX/${encodeMailboxName("O'Brien & Sons")}`,
  'INBOX/Misc 26',
  'INBOX/Legacy/2019/Keep me',
];
