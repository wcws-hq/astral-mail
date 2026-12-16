import type { MockHandler } from '../mock-sogo.ts';

/**
 * Directory of other users plus the shared folders they offer for subscription.
 * Shapes follow UI/MainUI/SOGoUserHomePage.m (usersSearchAction, foldersSearchAction),
 * SoObjects/SOGo/SOGoUserFolder.m (_subFoldersFromFolder) and UI/Common/UIxFolderActions.m
 * (_subscribeAction) from SOGo 5.12.13.
 */
export const DEMO_UID = 'demo@example.test';

export interface DirectoryUser {
  uid: string;
  cn: string;
  c_email: string;
  isGroup: boolean;
}

export const DIRECTORY: readonly DirectoryUser[] = [
  { uid: 'alice@example.test', cn: 'Alice Martin', c_email: 'alice@example.test', isGroup: false },
  { uid: 'bob@example.test', cn: 'Bob Keller', c_email: 'bob@example.test', isGroup: false },
  { uid: 'team@example.test', cn: 'Team', c_email: 'team@example.test', isGroup: true },
  { uid: 'busy@example.test', cn: 'Busy Person', c_email: 'busy@example.test', isGroup: false },
];

export type FolderKind = 'calendar' | 'contact';

/**
 * A folder another user shares with the demo user.
 * `name` is the path foldersSearchAction returns ('/Calendar/personal'), `folderName` the last segment
 * (SOGo's nameInContainer), `id` the identifier of the subscription in the subscriber's folder lists
 * (_subscribeAction: <owner asCSSIdentifier>_<nameInContainer>).
 */
export interface SharedFolder {
  id: string;
  name: string;
  folderName: string;
  owner: string;
  displayName: string;
  type: 'Appointment' | 'Contact';
}

/** NSString+Utilities.m asCSSIdentifier (the character table of _setupCSSEscaping). */
export function asCssIdentifier(value: string): string {
  const escapes: Record<string, string> = {
    _: '_U_',
    '.': '_D_',
    '#': '_H_',
    '@': '_A_',
    '*': '_S_',
    ':': '_C_',
    ';': '_SC_',
    ',': '_CO_',
    ' ': '_SP_',
    "'": '_SQ_',
    '"': '_DQ_',
    '(': '_LP_',
    ')': '_RP_',
    '[': '_LS_',
    ']': '_RS_',
    '{': '_LC_',
    '}': '_RC_',
    '&': '_AM_',
    '+': '_P_',
    $: '_DS_',
  };
  let out = /^\d/.test(value) ? '_' : '';
  for (const char of value) out += escapes[char] ?? char;
  return out;
}

function shared(owner: string, kind: FolderKind, folderName: string, displayName: string): SharedFolder {
  const parent = kind === 'calendar' ? 'Calendar' : 'Contacts';
  return {
    id: `${asCssIdentifier(owner)}_${folderName}`,
    name: `/${parent}/${folderName}`,
    folderName,
    owner,
    displayName,
    type: kind === 'calendar' ? 'Appointment' : 'Contact',
  };
}

/** Folders each directory user shares with the demo user. */
export const SHARED_FOLDERS: Readonly<Record<string, readonly SharedFolder[]>> = {
  'alice@example.test': [
    shared('alice@example.test', 'calendar', 'personal', 'Personal Calendar'),
    shared('alice@example.test', 'contact', 'personal', 'Personal Address Book'),
  ],
  'bob@example.test': [shared('bob@example.test', 'calendar', 'team', 'Team Calendar')],
};

export function isFolderKind(kind: string): kind is FolderKind {
  return kind === 'calendar' || kind === 'contact';
}

/** Subscriptions of the demo user, shared with the Calendar and Contacts mocks. */
export const subscriptions: Record<FolderKind, SharedFolder[]> = {
  calendar: [],
  contact: [],
};

export function findSharedFolder(kind: FolderKind, owner: string, folderName: string): SharedFolder | undefined {
  const type = kind === 'calendar' ? 'Appointment' : 'Contact';
  return SHARED_FOLDERS[owner]?.find((folder) => folder.type === type && folder.folderName === folderName);
}

/** Register a subscription once and return the stored folder. */
export function subscribe(kind: FolderKind, folder: SharedFolder): SharedFolder {
  const existing = subscriptions[kind].find((item) => item.id === folder.id);
  if (existing) return existing;
  subscriptions[kind].push(folder);
  return folder;
}

export function unsubscribe(kind: FolderKind, id: string): boolean {
  const index = subscriptions[kind].findIndex((item) => item.id === id);
  if (index < 0) return false;
  subscriptions[kind].splice(index, 1);
  return true;
}

/**
 * Response of GET <owner>/<Calendar|Contacts>/<name>/subscribe (UIxFolderActions.m _subscribeAction):
 * the same object for calendars and address books, with read-only ACLs for shared folders.
 */
export function subscriptionEntry(_kind: FolderKind, folder: SharedFolder): Record<string, unknown> {
  return {
    id: folder.id,
    owner: folder.owner,
    name: folder.displayName,
    isEditable: 1,
    isRemote: 0,
    acls: { objectCreator: 0, objectEditor: 0, objectEraser: 0 },
  };
}

/** Exact uid lookup in the mock directory (used by ACL editors, attendee resolution and the subscribe routes). */
export function findDirectoryUser(uid: string): DirectoryUser | undefined {
  return DIRECTORY.find((user) => user.uid === uid);
}

function matches(user: DirectoryUser, needle: string): boolean {
  const lowered = needle.toLowerCase();
  return [user.cn, user.uid, user.c_email].some((field) => field.toLowerCase().includes(lowered));
}

export const handle: MockHandler = (req, _res, ctx, url) => {
  if (req.method !== 'GET') return false;
  const [first, second, third] = ctx.segments;

  // UI/MainUI/SOGoUserHomePage.m usersSearchAction
  if (ctx.segments.length === 1 && first === 'usersSearch') {
    const search = url.searchParams.get('search') ?? '';
    if (!search) {
      ctx.json(400, { error: 'Missing search parameter' });
      return true;
    }
    const users = DIRECTORY.filter((user) => user.uid !== ctx.owner && matches(user, search))
      .sort((a, b) => a.cn.localeCompare(b.cn, 'en', { sensitivity: 'base' }))
      .map((user) => ({ uid: user.uid, cn: user.cn, c_email: user.c_email, isGroup: user.isGroup ? 1 : 0 }));
    ctx.json(200, { users });
    return true;
  }

  // UI/MainUI/SOGoUserHomePage.m foldersSearchAction + SoObjects/SOGo/SOGoUserFolder.m _subFoldersFromFolder
  if (ctx.segments.length === 1 && first === 'foldersSearch') {
    const requested = url.searchParams.get('type') ?? '';
    const types: string[] = requested ? [requested] : ['calendar', 'contact'];
    const folders = (ctx.owner === DEMO_UID ? [] : (SHARED_FOLDERS[ctx.owner] ?? []))
      .filter((folder) => types.includes(folder.type === 'Appointment' ? 'calendar' : 'contact'))
      .map((folder) => ({ displayName: folder.displayName, name: folder.name, owner: folder.owner, type: folder.type }));
    ctx.json(200, { folders });
    return true;
  }

  // UI/Common/UIxFolderActions.m subscribeAction (client: js/Scheduler/Calendar.service.js, js/Contacts/AddressBook.service.js)
  if (ctx.segments.length === 3 && third === 'subscribe' && (first === 'Calendar' || first === 'Contacts')) {
    if (ctx.owner === DEMO_UID || !findDirectoryUser(ctx.owner) || !second) return false;
    const kind: FolderKind = first === 'Calendar' ? 'calendar' : 'contact';
    const folder = findSharedFolder(kind, ctx.owner, second);
    if (!folder) {
      ctx.empty(404);
      return true;
    }
    ctx.json(200, subscriptionEntry(kind, subscribe(kind, folder)));
    return true;
  }
  return false;
};
