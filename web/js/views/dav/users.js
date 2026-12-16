/**
 * User and shared-folder lookups used by the sharing and subscribe dialogs of the calendar and
 * contacts areas.
 */
import { sogo } from '../../core/api.js';

/**
 * Shortest search SOGo accepts. SOGo reads it from SOGoSearchMinimumWordLength (UI/SOGoUI/UIxComponent.m,
 * minimumSearchLength); its default is 2 (SoObjects/SOGo/SOGoDefaults.plist). The server value is not
 * exposed as JSON, so the default is used.
 */
export const MIN_USER_SEARCH_LENGTH = 2;

/**
 * Searches users and groups by name or address.
 * Derived from UI/MainUI/SOGoUserHomePage.m (usersSearchAction) and js/Common/User.service.js ($filter).
 * @param {string} term
 * @returns {Promise<Array<{uid: string, cn: string, c_email: string, isGroup: boolean, c_info?: string}>>}
 */
export async function searchUsers(term) {
  const response = await sogo.get('usersSearch', { search: term });
  return Array.isArray(response?.users) ? response.users : [];
}

/**
 * Lists the folders another user has made available to the signed-in user.
 * Derived from UI/MainUI/SOGoUserHomePage.m (foldersSearchAction) and js/Common/User.service.js ($folders).
 * @param {string} uid
 * @param {'contact'|'calendar'} type
 * @returns {Promise<Array<{name: string, displayName: string, owner: string, type: string}>>}
 */
export async function listUserFolders(uid, type) {
  const response = await sogo.get('foldersSearch', { type }, { owner: uid });
  return Array.isArray(response?.folders) ? response.folders : [];
}

/**
 * Subscribes the signed-in user to a folder returned by listUserFolders(). Resolves to the folder
 * description SOGo returns (the same object calendarslist / addressbooksList entries have).
 * Derived from js/Scheduler/Calendar.service.js ($subscribe) and js/Contacts/AddressBook.service.js ($subscribe):
 * GET /SOGo/so/<owner>/<folder name>/subscribe, where the folder name is like "/Calendar/personal".
 * @param {{name: string, owner: string}} folder
 */
export function subscribeToFolder(folder) {
  const segments = folder.name.split('/').filter(Boolean);
  return sogo.get([...segments, 'subscribe'], undefined, { owner: folder.owner });
}
