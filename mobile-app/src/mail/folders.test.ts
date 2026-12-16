import { must } from './test-support';
import {
  applySpecialMailboxes,
  buildFolderTree,
  describeQuota,
  findArchive,
  findByType,
  flattenTree,
  moveTargets,
  orderRoots,
  parentChoices,
  refreshIntervalMs,
  unseenTargets,
  FILTER_MIN_FOLDERS,
  MAX_UNSEEN_IDS,
  acceptsChildren,
  ancestorsOf,
  displayName,
  expandAncestors,
  filterFolders,
  findByPath,
  folderTrail,
  iconFor,
  isEditable,
  isSelectable,
  junkFolder,
  matchRange,
  setAllExpanded,
  uncountedTargets,
} from './folders';

const PAYLOAD = {
  mailboxes: [
    { path: 'Trash', type: 'trash', name: 'Trash', flags: [], subscribed: true, children: [] },
    { path: 'INBOX', type: 'inbox', name: 'INBOX', flags: [], subscribed: true, children: [] },
    { path: 'Sent', type: 'sent', name: 'Sent', flags: [], subscribed: true, children: [] },
    { path: 'Archive', type: 'folder', name: 'Archive', flags: [], subscribed: true, children: [] },
    { path: 'Drafts', type: 'folder', name: 'Drafts', flags: [], subscribed: true, children: [] },
    {
      path: 'Projects',
      type: 'folder',
      name: 'Projects',
      flags: [],
      subscribed: true,
      children: [
        {
          path: 'Projects/My Team',
          type: 'folder',
          name: 'My Team',
          flags: ['noinferiors'],
          subscribed: false,
          children: [],
        },
      ],
    },
    { path: 'Shared', type: 'additional', name: 'Shared', flags: ['noselect'], subscribed: true, children: [] },
  ],
};

describe('folder tree', () => {
  const roots = orderRoots(applySpecialMailboxes(buildFolderTree('0', PAYLOAD), { Drafts: 'Drafts', Sent: 'Sent' }));

  it('builds nodes with ids and parents', () => {
    const all = flattenTree(roots, true);
    const team = must(
      all.find((node) => node.path === 'Projects/My Team'),
      'team',
    );
    expect(team?.id).toBe('0/folderProjects/folderMy_SP_Team');
    expect(team?.parent?.path).toBe('Projects');
    expect(team?.subscribed).toBe(false);
  });

  it('orders special folders first and maps configured special names', () => {
    expect(roots.slice(0, 4).map((node) => node.type)).toStrictEqual(['inbox', 'sent', 'draft', 'trash']);
    expect(findByType(roots, 'draft')?.path).toBe('Drafts');
  });

  it('only flattens expanded branches unless asked for all', () => {
    expect(flattenTree(roots).some((node) => node.path === 'Projects/My Team')).toBe(false);
    const projects = must(
      roots.find((node) => node.path === 'Projects'),
      'projects',
    );
    projects.expanded = true;
    expect(flattenTree(roots).some((node) => node.path === 'Projects/My Team')).toBe(true);
  });

  it('finds the Archive folder only when it exists', () => {
    expect(findArchive(roots)?.path).toBe('Archive');
    expect(findArchive(roots.filter((node) => node.path !== 'Archive'))).toBe(undefined);
  });

  it('lists move targets and parent choices', () => {
    const inbox = must(roots[0], 'inbox');
    const targets = moveTargets(roots, inbox.id).map((node) => node.path);
    expect(targets.includes('INBOX')).toBe(false);
    expect(targets.includes('Shared')).toBe(false);
    expect(targets.includes('Archive')).toBe(true);
    const projects = must(
      roots.find((node) => node.path === 'Projects'),
      'projects',
    );
    const parents = parentChoices(roots, projects).map((node) => node.path);
    expect(parents.includes('Projects')).toBe(false);
    expect(parents.includes('Projects/My Team')).toBe(false);
    expect(parents.includes('Archive')).toBe(true);
  });

  it('chooses unseen count targets: the inbox first, then the folders on screen, then any that already have a count', () => {
    const inbox = must(
      flattenTree(roots, true).find((node) => node.type === 'inbox'),
      'inbox',
    );
    inbox.unseen = 3;
    const archive = must(findArchive(roots), 'archive');
    archive.unseen = 1;
    const projects = must(
      roots.find((node) => node.path === 'Projects'),
      'projects',
    );
    const team = must(projects.children[0], 'team');
    projects.expanded = false;
    const trees = new Map([['0', roots]]);
    const collapsed = unseenTargets(trees, false);
    expect(collapsed[0]).toBe('0/folderINBOX');
    expect(collapsed.includes('0/folderArchive')).toBe(true);
    expect(collapsed.includes(team.id)).toBe(false);
    expect(collapsed.includes('0/folderShared')).toBe(false);
    projects.expanded = true;
    expect(unseenTargets(trees, false).includes(team.id)).toBe(true);
    projects.expanded = false;
    team.unseen = 2;
    expect(unseenTargets(trees, false).includes(team.id)).toBe(true);
    expect(unseenTargets(trees, true).includes('0/folderShared')).toBe(false);
    expect(unseenTargets(trees, true).includes('0/folderProjects')).toBe(true);
  });

  it('converts the refresh preference to milliseconds', () => {
    expect(refreshIntervalMs('manually')).toBe(0);
    expect(refreshIntervalMs(undefined)).toBe(0);
    expect(refreshIntervalMs('every_minute')).toBe(60_000);
    expect(refreshIntervalMs('every_5_minutes')).toBe(300_000);
    expect(refreshIntervalMs('once_per_hour')).toBe(3_600_000);
  });

  it('describes quotas', () => {
    expect(describeQuota({ usedSpace: 512, maxQuota: 2048 })).toStrictEqual({
      percent: 25,
      label: '0.5 MB of 2 MB used',
    });
    expect(describeQuota({ messagesCount: 50, maxMessages: 200 })).toStrictEqual({
      percent: 25,
      label: '50 of 200 messages',
    });
    expect(describeQuota(null)).toBe(null);
    expect(describeQuota({})).toBe(null);
  });
});

describe('folder helpers', () => {
  const mailbox = (path: string, type: string, flags: string[] = [], children: unknown[] = []) => ({
    path,
    type,
    name: path.split('/').at(-1) ?? path,
    flags,
    subscribed: true,
    children,
  });
  const load = () =>
    orderRoots(
      applySpecialMailboxes(
        buildFolderTree('0', {
          mailboxes: [
            mailbox(
              'INBOX',
              'inbox',
              [],
              [
                mailbox(
                  'INBOX/Clients',
                  'folder',
                  [],
                  [
                    mailbox(
                      'INBOX/Clients/Acme Corp',
                      'folder',
                      [],
                      [mailbox('INBOX/Clients/Acme Corp/Invoices', 'folder')],
                    ),
                  ],
                ),
                mailbox('INBOX/Banking', 'folder', ['noinferiors']),
              ],
            ),
            mailbox('Junk', 'junk'),
            mailbox('Archive', 'folder'),
            mailbox('Shared', 'shared', ['noselect']),
          ],
        }),
        {},
      ),
    );

  it('finds folders by path and the junk folder', () => {
    const roots = load();
    expect(findByPath(roots, 'INBOX/Banking')?.name).toBe('Banking');
    expect(findByPath(roots, 'No/Such')).toBe(undefined);
    expect(junkFolder(roots)?.path).toBe('Junk');
    expect(junkFolder(roots.filter((node) => node.type !== 'junk'))).toBe(undefined);
  });

  it('names the folders above a folder and draws the trail', () => {
    const roots = load();
    const invoices = must(findByPath(roots, 'INBOX/Clients/Acme Corp/Invoices'), 'invoices');
    expect(ancestorsOf(invoices).map((node) => node.name)).toStrictEqual(['INBOX', 'Clients', 'Acme Corp']);
    expect(folderTrail(invoices)).toBe('Inbox / Clients / Acme Corp / Invoices');
    expect(ancestorsOf(must(roots[0], 'inbox'))).toStrictEqual([]);
  });

  it('opens the branches above a deep folder and says whether it had to', () => {
    const roots = load();
    const path = 'INBOX/Clients/Acme Corp/Invoices';
    expect(flattenTree(roots).some((node) => node.path === path)).toBe(false);
    expect(expandAncestors(roots, path)).toBe(true);
    expect(flattenTree(roots).some((node) => node.path === path)).toBe(true);
    expect(expandAncestors(roots, path)).toBe(false);
    expect(expandAncestors(roots, 'No/Such/Folder')).toBe(false);
    const leaf = must(findByPath(roots, 'INBOX/Banking'), 'leaf');
    expect(expandAncestors(roots, leaf.path)).toBe(false);
    expect(expandAncestors(roots, leaf.path, true)).toBe(true);
    expect(leaf.expanded).toBe(true);
  });

  it('expands and collapses everything, reporting when nothing changed', () => {
    const roots = load();
    expect(setAllExpanded(roots, false)).toBe(false);
    expect(setAllExpanded(roots, true)).toBe(true);
    expect(flattenTree(roots).length).toBe(flattenTree(roots, true).length);
    expect(setAllExpanded(roots, true)).toBe(false);
    expect(setAllExpanded(roots, false)).toBe(true);
    expect(flattenTree(roots).length).toBe(roots.length);
  });

  it('classifies folders', () => {
    const roots = load();
    const banking = must(findByPath(roots, 'INBOX/Banking'), 'banking');
    const shared = must(findByPath(roots, 'Shared'), 'shared');
    const archive = must(findArchive(roots), 'archive');
    expect(isSelectable(banking)).toBe(true);
    expect(isSelectable(shared)).toBe(false);
    expect(acceptsChildren(banking)).toBe(false);
    expect(acceptsChildren(shared)).toBe(false);
    expect(acceptsChildren(archive)).toBe(true);
    expect(isEditable(archive)).toBe(true);
    expect(isEditable(must(roots[0], 'inbox'))).toBe(false);
    expect(displayName(must(roots[0], 'inbox'))).toBe('Inbox');
    expect(displayName(junkFolderOf(roots))).toBe('Spam');
    expect(displayName(archive)).toBe('Archive');
    expect(iconFor(must(roots[0], 'inbox'))).toBe('inbox');
    expect(iconFor(shared)).toBe('users');
    expect(iconFor(archive)).toBe('folder');
  });

  it('finds where a filter text occurs and keeps the folders above a match visible', () => {
    expect(matchRange('Acme Corp', 'corp')).toStrictEqual([5, 9]);
    expect(matchRange('Acme Corp', '  ')).toBe(null);
    expect(matchRange('Acme Corp', 'zzz')).toBe(null);
    const roots = load();
    expect(filterFolders(roots, '')).toBe(null);
    const found = must(filterFolders(roots, 'invoices'), 'filter');
    const invoices = must(findByPath(roots, 'INBOX/Clients/Acme Corp/Invoices'), 'invoices');
    expect([...found.matches]).toStrictEqual([invoices.id]);
    expect(found.shown.size).toBe(ancestorsOf(invoices).length + 1);
  });

  it('asks for the folders that just came into view and have no count, in one bounded list', () => {
    const roots = load();
    const trees = new Map([['0', roots]]);
    const inbox = must(roots[0], 'inbox');
    expect(uncountedTargets(trees).includes(inbox.id)).toBe(true);
    for (const node of flattenTree(roots)) node.unseen = 0;
    expect(uncountedTargets(trees)).toStrictEqual([]);
    inbox.expanded = true;
    const fresh = uncountedTargets(trees);
    expect(fresh.length).toBe(inbox.children.filter(isSelectable).length);
    expect(fresh.every((id) => id !== inbox.id)).toBe(true);
    expect(uncountedTargets(trees, 1).length).toBe(1);
  });

  it('keeps the limits the sidebar relies on', () => {
    expect(FILTER_MIN_FOLDERS).toBe(20);
    expect(MAX_UNSEEN_IDS).toBe(100);
  });
});

function junkFolderOf(roots: ReturnType<typeof buildFolderTree>) {
  return must(junkFolder(roots), 'junk');
}
