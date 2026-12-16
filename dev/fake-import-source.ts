/**
 * The "other provider" of the mail import in the dev stack and the end-to-end suite: a fake IMAP server holding one Gmail-like
 * account (labels as folders, the system folders under "[Gmail]" with their special-use attributes, "[Gmail]" itself not
 * selectable) and the same data as the fake mailcow's sync jobs copy from. Nothing leaves this machine: the app reaches it
 * through IMPORT_DEV_TARGETS, which makes the names of real providers answer here (see dev/stack.ts).
 *
 * Any of ACCOUNTS signs in with PASSWORD; every other name or password is refused, as a provider refuses a wrong one.
 */
import { startFakeImap, type FakeImap } from './fake-mail.ts';
import type { RemoteFolder } from './fake-syncjobs.ts';

/** The app password the fake provider accepts (it is not a secret). */
export const SOURCE_PASSWORD = 'abcdefghijklmnop';
/** The accounts that sign in. The `late-` ones sign in fine but make the copy fail afterwards (dev/fake-syncjobs.ts). */
export const SOURCE_ACCOUNTS = ['casey.rivera@gmail.com', 'late-auth.casey@gmail.com', 'late-quota.casey@gmail.com', 'late-partial.casey@gmail.com'];

/** Folder, special-use attribute (if any) and how many messages it holds. */
const FOLDERS: readonly (readonly [string, string, number])[] = [
  ['INBOX', '', 64],
  ['Family', '', 14],
  ['Work', '', 22],
  ['[Gmail]', '\\Noselect \\HasChildren', 0],
  ['[Gmail]/All Mail', '\\All', 118],
  ['[Gmail]/Drafts', '\\Drafts', 2],
  ['[Gmail]/Important', '\\Important', 31],
  ['[Gmail]/Sent Mail', '\\Sent', 19],
  ['[Gmail]/Spam', '\\Junk', 4],
  ['[Gmail]/Starred', '\\Flagged', 6],
  ['[Gmail]/Trash', '\\Trash', 7],
];

export interface FakeImportSource {
  readonly imap: FakeImap;
  /** What the account holds, for the fake mailcow's sync jobs; undefined for a name that does not sign in. */
  remote(host: string, user: string): readonly RemoteFolder[] | undefined;
  close(): Promise<void>;
}

export async function startFakeImportSource(options: { readonly implicitTls: { readonly key: string; readonly cert: string }; readonly port?: number }): Promise<FakeImportSource> {
  const folderFlags = Object.fromEntries(FOLDERS.filter(([, flags]) => flags !== '').map(([name, flags]) => [name, flags]));
  const imap = await startFakeImap({
    authenticate: (user, password) => SOURCE_ACCOUNTS.includes(user) && password === SOURCE_PASSWORD,
    folders: FOLDERS.map(([name]) => name),
    folderFlags,
    implicitTls: options.implicitTls,
    ...(options.port === undefined ? {} : { port: options.port }),
  });
  for (const [name, , count] of FOLDERS) {
    for (let number = 1; number <= count; number += 1) imap.deliver(name, `From: sender${number}@example.test\r\nTo: ${SOURCE_ACCOUNTS[0] ?? ''}\r\nSubject: Message ${number} in ${name}\r\nMessage-ID: <${number}.${name.length}@example.test>\r\n\r\nHello ${number}\r\n`);
  }
  return {
    imap,
    remote: (_host, user) => (SOURCE_ACCOUNTS.includes(user) ? FOLDERS.filter(([, flags]) => !flags.includes('\\Noselect')).map(([path, , messages]) => ({ path, messages })) : undefined),
    close: () => imap.close(),
  };
}
