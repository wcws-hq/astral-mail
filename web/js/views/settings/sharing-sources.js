/**
 * Every request behind Settings, Sharing and delegation. Each function names the SOGo 5.12.13 source it was derived from.
 * Nothing here reads more than the page asks for: the lists load when the page opens, the scan of the user's own folders
 * runs only on request (see model/sharing-scan.js), and rights are read one folder at a time.
 */
import { sogo } from '../../core/api.js';
import { fetchCalendars, unsubscribeCalendar } from '../calendar/api.js';
import { groupCalendars } from '../calendar/calendars.js';
import { fetchBooks, unsubscribeBook } from '../contacts/requests.js';
import { openAclDialog } from '../dav/acl-dialog.js';
import { buildSaveBody } from '../dav/acl-model.js';
import { searchUsers, subscribeToFolder } from '../dav/users.js';
import { buildFolderTree } from '../mail/folders.js';
import { openSharing } from '../mail/folder-dialogs.js';
import { rightsBody } from '../mail/query.js';
import { folderAcls, folderUserRights, listAccounts, listFolders, removeAclUser, saveAclRights, setSubscribed } from '../mail/service.js';
import { reloadAccount } from '../mail/store.js';
import { normalizeFor } from './model/sharing.js';

/** SOGo's main account is always account 0; its other-users namespace is the only place shared mailboxes appear. */
const MAIN_ACCOUNT = '0';
const MAX_NAME_LOOKUPS = 12;

const DAV_ROOTS = { calendar: 'Calendar', contact: 'Contacts' };

/**
 * The accounts in the sidebar (Mail/mailAccounts) and the main account's folders including unsubscribed ones
 * (Mail/0/viewAll, UIxMailAccountActions listAllMailboxes). `accounts` is null when only that list failed.
 */
export async function loadMailSharing() {
  const [accounts, payload] = await Promise.all([listAccounts().catch(() => null), listFolders(MAIN_ACCOUNT, true)]);
  return {
    accounts: Array.isArray(accounts) ? accounts.map((account, index) => ({ id: String(index), name: String(account.name ?? `Account ${index + 1}`) })) : null,
    roots: buildFolderTree(MAIN_ACCOUNT, payload),
  };
}

/** Calendar/calendarslist (UIxCalendarSelector.m calendarsListAction), grouped by kind. */
export async function loadCalendarSharing(login) {
  return groupCalendars(await fetchCalendars(), login);
}

/** Contacts/addressbooksList (UIxContactFoldersView.m addressbooksListAction). */
export function loadBookSharing(login) {
  return fetchBooks(login);
}

/**
 * Mail IMAP subscription (UIxMailFolderActions subscribe and unsubscribe). The sidebar's own copy of the tree is refreshed
 * afterwards if it was loaded; a failure of that refresh does not undo the subscription, so it is not reported.
 */
export async function setMailSubscription(path, subscribed) {
  await setSubscribed({ accountId: MAIN_ACCOUNT, path }, subscribed);
  await reloadAccount(MAIN_ACCOUNT).catch(() => undefined);
}

/** Stops following a calendar or address book someone shared (GET Calendar/<id>/unsubscribe, Contacts/<id>/unsubscribe). */
export function unsubscribeShared(kind, id) {
  return kind === 'calendar' ? unsubscribeCalendar(id) : unsubscribeBook(id);
}

/** Subscribes to a folder found in the existing subscribe dialog (GET <owner>/<folder>/subscribe). */
export function subscribeFound(folder) {
  return subscribeToFolder(folder);
}

/** Looks a login up in the directory so a name can be shown (usersSearch). Resolves to the uid itself when nothing matches. */
const names = new Map();
export async function lookupPeople(uids) {
  for (const uid of uids.slice(0, MAX_NAME_LOOKUPS)) {
    if (names.has(uid)) continue;
    try {
      const found = (await searchUsers(uid)).find((user) => user.uid === uid);
      names.set(uid, found ? { name: found.cn || uid, email: found.c_email ?? '' } : { name: uid, email: '' });
    } catch {
      return names;
    }
  }
  return names;
}

export function knownPerson(uid) {
  return names.get(uid) ?? { name: uid, email: '' };
}

/** Mail delegation (UIxMailAccountActions addDelegate and removeDelegate, main account only). */
export const addDelegate = (uid) => sogo.get(['Mail', 0, 'addDelegate'], { uid }, { expect: 'text' });
export const removeDelegate = (uid) => sogo.get(['Mail', 0, 'removeDelegate'], { uid }, { expect: 'text' });

/* ---------- Sharing of the user's own folders ---------- */

function davPath(target) {
  return [DAV_ROOTS[target.kind], target.id];
}

const mailRef = (target) => ({ accountId: target.accountId, path: target.path });

/** Reads for the scan: acls (UIxAclEditor) and userRights (UIxMailUserRightsEditor, UIxCalUserRightsEditor, UIxContactsUserRightsEditor). */
export const scanLoaders = {
  acls: (target) => (target.kind === 'mail' ? folderAcls(mailRef(target)) : sogo.get([...davPath(target), 'acls'])),
  rights: (target, uid) => (target.kind === 'mail' ? folderUserRights(mailRef(target), uid) : sogo.get([...davPath(target), 'userRights'], { uid })),
};

/**
 * Opens the existing rights editor for a folder. Resolves when it closes.
 * @param {{kind: 'mail' | 'calendar' | 'contact', name: string, node?: object, id?: string}} target
 */
export function openRightsEditor(target) {
  if (target.kind === 'mail') return openSharing(target.node);
  return openAclDialog({ kind: target.kind, title: target.name, folderPath: davPath(target) });
}

/**
 * Takes a person off a folder (removeUserFromAcls), or, for "all users" and "the internet", switches every right off
 * with saveUserRights, which is what the rights editors do (those two entries cannot be removed, only emptied).
 */
export function stopSharing(target, entry) {
  const isPublic = entry.principal === 'internet' || entry.principal === 'everyone';
  if (!isPublic) return target.kind === 'mail' ? removeAclUser(mailRef(target), entry.uid) : sogo.get([...davPath(target), 'removeUserFromAcls'], { uid: entry.uid }, { expect: 'text' });
  const none = normalizeFor(target.kind, {});
  if (target.kind === 'mail') return saveAclRights(mailRef(target), rightsBody([{ uid: entry.uid, rights: none }]));
  return sogo.post([...davPath(target), 'saveUserRights'], buildSaveBody([{ uid: entry.uid, rights: none }]), { expect: 'text' });
}
