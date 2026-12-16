/**
 * Thin wrappers over SOGo's Mail HTTP API (all paths are relative to /SOGo/so/<uid>/Mail/). Each function names the
 * SOGo source it was derived from; none of the shapes were checked against a live server.
 */
import { sogo, sogoUrl } from '../../core/api.js';
import { csrfToken } from '../../core/session.js';
import { mailboxSegments, messageSegments } from './paths.js';
import { deleteBody, flagBody, transferBody } from './query.js';

const MAIL = 'Mail';

/** {accountId, path} -> path segments below the Mail module. */
function box(ref) {
  return [MAIL, ...mailboxSegments(ref.accountId, ref.path)];
}

function message(ref, uid) {
  return [MAIL, ...messageSegments(ref.accountId, ref.path, uid)];
}

/** Mail account list with identities and special mailbox names (UIxMailMainFrame mailAccountsAction). */
export const listAccounts = () => sogo.get([MAIL, 'mailAccounts']);

/** Folder tree of one account; `all` lists unsubscribed folders too (UIxMailAccountActions listMailboxes / listAllMailboxes). */
export const listFolders = (accountId, all = false) => sogo.get([MAIL, accountId, all ? 'viewAll' : 'view']);

/** Unseen counts keyed by mailbox id (UIxMailMainFrame unseenCountAction). */
export const unseenCounts = (ids) => sogo.post([MAIL, 'unseenCount'], { mailboxes: ids });

/** Persists which folders are expanded in the tree (UIxMailMainFrame saveFoldersStateAction). */
export const saveFoldersState = (expanded) => sogo.post([MAIL, 'saveFoldersState'], expanded);

/** UID list plus the first headers (UIxMailListActions getUIDsAction). */
export const viewFolder = (ref, body, options) => sogo.post([...box(ref), 'view'], body, options);

/** Changes since a sync token (UIxMailListActions getChangesAction). */
export const folderChanges = (ref, body) => sogo.post([...box(ref), 'changes'], body);

/** Header rows for specific UIDs (UIxMailListActions getHeadersAction). */
export const loadHeaders = (ref, uids, options) => sogo.post([...box(ref), 'headers'], { uids }, options);

/** Adds or removes an IMAP flag or label on messages (UIxMailFolderActions addOrRemoveLabelAction). */
export const setFlag = (ref, uids, flag, operation) => sogo.post([...box(ref), 'addOrRemoveLabel'], flagBody(uids, flag, operation));

/** Marks every message of a folder as read (markFolderReadAction). */
export const markFolderRead = (ref) => sogo.post([...box(ref), 'markRead']);

export const moveMessages = (ref, uids, destination) => sogo.post([...box(ref), 'moveMessages'], transferBody(uids, destination));
export const copyMessages = (ref, uids, destination) => sogo.post([...box(ref), 'copyMessages'], transferBody(uids, destination));
export const deleteMessages = (ref, uids, withoutTrash) => sogo.post([...box(ref), 'batchDelete'], deleteBody(uids, withoutTrash));
export const markJunk = (ref, uids, junk) => sogo.post([...box(ref), junk ? 'markMessagesAsJunk' : 'markMessagesAsNotJunk'], { uids });

/** Creates a folder under a parent mailbox (or at the account root when `parent` has no path) (createFolderAction). */
export const createFolder = (parent, name) => sogo.post([...box(parent), 'createFolder'], { name });

/** Renames a folder (renameFolderAction, route "save"). Resolves to the new {path, sievePath}. */
export const renameFolder = (ref, name) => sogo.post([...box(ref), 'save'], { name });

/** Moves a folder below another one (moveFolderAction). `parentPath` is the IMAP path of the new parent. */
export const moveFolder = (ref, parentPath) => sogo.post([...box(ref), 'move'], { parent: parentPath });

export const deleteFolder = (ref, withoutTrash) => sogo.post([...box(ref), 'delete'], withoutTrash ? { withoutTrash: 1 } : {});
export const emptyFolder = (ref, type) => sogo.post([...box(ref), type === 'junk' ? 'emptyJunk' : 'emptyTrash']);
export const expungeFolder = (ref) => sogo.post([...box(ref), 'expunge']);
export const setSubscribed = (ref, subscribed) => sogo.post([...box(ref), subscribed ? 'subscribe' : 'unsubscribe']);
export const cleanFolder = (ref, body) => sogo.post([...box(ref), 'cleanMailbox'], body);

/** Sharing (UIxAclEditor acls, UIxMailUserRightsEditor userRights/saveUserRights, UIxObjectActions add/removeUser). */
export const folderAcls = (ref) => sogo.get([...box(ref), 'acls']);
export const folderUserRights = (ref, uid) => sogo.get([...box(ref), 'userRights'], { uid });
export const addAclUser = (ref, uid) => sogo.get([...box(ref), 'addUserInAcls'], { uid });
export const removeAclUser = (ref, uid) => sogo.get([...box(ref), 'removeUserFromAcls'], { uid });
export const saveAclRights = (ref, users) => sogo.post([...box(ref), 'saveUserRights'], users);
export const subscribeAclUsers = (ref, uids) => sogo.get([...box(ref), 'subscribeUsers'], { uids: uids.join(',') });
/** User directory search used by the sharing dialog (UIxUserFoldersActions usersSearch). */
export const searchUsers = (search) => sogo.get(['usersSearch'], { search });

/** Rendered message with parts (UIxMailView view:). */
export const viewMessage = (ref, uid) => sogo.get([...message(ref, uid), 'view']);
/**
 * Asks for a message only to keep a saved copy for later ("Open mail faster"). SOGo marks a message read as it serves it when the
 * mark-as-read delay is 0, so callers only warm messages that are already read or when the delay is not 0.
 */
export const warmMessage = (ref, uid) => sogo.get([...message(ref, uid), 'view'], undefined, { warm: true });
export const viewSource = (ref, uid) => sogo.get([...message(ref, uid), 'viewsource'], undefined, { expect: 'text' });
export const markRead = (ref, uid) => sogo.get([...message(ref, uid), 'markMessageRead']);
export const sendMdn = (ref, uid) => sogo.post([...message(ref, uid), 'sendMDN']);
export const attachmentsZipUrl = (ref, uid) => sogoUrl([...message(ref, uid), 'archiveAttachments']);
export const exportMessageUrl = (ref, uid) => sogoUrl([...message(ref, uid), 'export']);

/** Performs an iMIP action; `segments` are the path below the message, e.g. ['2', 'invite.ics', 'accept']. */
export const imipAction = (ref, uid, segments, data) => sogo.post([...message(ref, uid), ...segments], data);

/** Starts a draft: kind is reply, replyall, forward or compose (UIxMailActions). Resolves to {accountId, mailboxPath, draftId}. */
export const startFromMessage = (ref, uid, kind) => sogo.get([...message(ref, uid), kind]);

/** Opens an existing Drafts message for editing; resolves to {draftId} (UIxMailActions editAction). */
export const editDraftMessage = (ref, uid) => sogo.get([...message(ref, uid), 'edit']);

/** Starts a new draft in an account (UIxMailAccountActions composeAction). */
export const startNewDraft = (accountId, query) => sogo.get([MAIL, accountId, 'compose'], query);

function draft(accountId, mailboxPath, draftId) {
  return [MAIL, ...messageSegments(accountId, mailboxPath, draftId)];
}

export const readDraft = (d) => sogo.get([...draft(d.accountId, d.mailboxPath, d.draftId), 'edit']);
export const saveDraft = (d, payload) => sogo.post([...draft(d.accountId, d.mailboxPath, d.draftId), 'save'], payload);
export const sendDraft = (d, payload) => sogo.post([...draft(d.accountId, d.mailboxPath, d.draftId), 'send'], payload);
export const discardDraft = (d) => sogo.get([...draft(d.accountId, d.mailboxPath, d.draftId), 'delete']);
export const removeDraftAttachment = (d, filename) => sogo.get([...draft(d.accountId, d.mailboxPath, d.draftId), 'deleteAttachment'], { filename });

/**
 * Uploads one file to a draft (multipart field "attachments" posted to <draft>/save, as SOGo's FileUploader does).
 * Uses XMLHttpRequest because fetch cannot report upload progress.
 * @returns {Promise<{uid: string, lastAttachmentAttrs: object[]}>}
 */
export function uploadDraftAttachment(d, file, onProgress) {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('attachments', file, file.name);
    const request = new XMLHttpRequest();
    request.open('POST', sogoUrl([...draft(d.accountId, d.mailboxPath, d.draftId), 'save']));
    request.setRequestHeader('X-CSRF-Token', csrfToken());
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    });
    request.addEventListener('load', () => {
      let body = null;
      try {
        body = JSON.parse(request.responseText);
      } catch {
        // an error page: reported below
      }
      if (request.status >= 200 && request.status < 300 && body) resolve(body);
      else reject(new Error(body?.message ?? `The file could not be uploaded (${request.status}).`));
    });
    request.addEventListener('error', () => {
      reject(new Error('The file could not be uploaded. Check your connection.'));
    });
    request.send(form);
  });
}

/** Address autocomplete over all address books (UIxContactFoldersView allContactSearchAction). */
export const searchContacts = (search, signal) => sogo.get(['Contacts', 'allContactSearch'], { search, excludeLists: 1, priority: 'gcs' }, { signal });
