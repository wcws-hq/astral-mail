import type { MockFolder } from './mail-data.ts';

/**
 * The folder list the way SOGo 5.12.13 builds it, so the sidebar is tested against its real shape:
 * - SoObjects/Mailer/SOGoMailAccount.m allFolderPaths: the six special folders first, then every other IMAP folder sorted
 *   case-insensitively. With "show subscribed mailboxes only" (mailShowSubscribedFoldersOnly) only subscribed folders are listed.
 * - _insertFolder: a folder whose parent is not in the list gets that parent made up, typed "additional" and flagged
 *   "noselect" (the reason a subscribed folder under an unsubscribed one still shows).
 * - UI/MailerUI/UIxMailAccountActions.m sortChildrenRecursively: children that are not plain folders first, the rest by
 *   name ignoring case. The top level keeps the order above.
 * - `subscribed` is only filled in by listAllMailboxes (viewAll); the normal list reports false for every folder.
 */

export type MockNode = {
  path: string;
  type: string;
  name: string;
  subscribed: boolean;
  flags: string[];
  sievePath: string;
  children: MockNode[];
};

const SPECIAL_ORDER = ['inbox', 'draft', 'sent', 'trash', 'junk', 'templates'];

export function buildTree(folders: MockFolder[], all: boolean, subscribedOnly: boolean): MockNode[] {
  const listed = folders.filter((folder) => all || !subscribedOnly || folder.subscribed || folder.type !== 'folder');
  const rank = (folder: MockFolder): number => {
    const index = SPECIAL_ORDER.indexOf(folder.type);
    return index === -1 ? SPECIAL_ORDER.length : index;
  };
  const ordered = [...listed].sort((a, b) => rank(a) - rank(b) || (rank(a) === SPECIAL_ORDER.length ? a.path.localeCompare(b.path, 'en', { sensitivity: 'base' }) : 0));
  const known = new Map(folders.map((folder) => [folder.path, folder]));
  const roots: MockNode[] = [];
  for (const folder of ordered) {
    let siblings = roots;
    const parts = folder.path.split('/');
    for (let index = 0; index < parts.length; index += 1) {
      const path = parts.slice(0, index + 1).join('/');
      let node = siblings.find((entry) => entry.path === path);
      if (!node) {
        const last = index === parts.length - 1;
        const own = last ? folder : known.get(path);
        node = {
          path,
          type: last ? folder.type : 'additional',
          name: own?.name ?? parts[index] ?? path,
          subscribed: all && (own?.subscribed ?? false),
          flags: last ? (folder.noselect ? ['noselect'] : []) : ['noselect'],
          sievePath: path,
          children: [],
        };
        siblings.push(node);
      }
      siblings = node.children;
    }
  }
  const sort = (nodes: MockNode[]): MockNode[] => {
    for (const node of nodes) node.children = sort(node.children);
    const special = nodes.filter((node) => node.type !== 'folder');
    const plain = nodes.filter((node) => node.type === 'folder').sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0));
    return [...special, ...plain];
  };
  return roots.map((root) => ({ ...root, children: sort(root.children) }));
}
