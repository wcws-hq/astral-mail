/**
 * Message operations shared by the list, the preview and the full message view. Items are {folder, uid, read?}
 * where `folder` is a folder node ({accountId, path, type, id}).
 */
import { confirmDialog } from '../../core/ui.js';
import { destinationFolder } from './paths.js';
import { FLAG_FLAGGED, FLAG_SEEN } from './query.js';
import { copyMessages, deleteMessages, markJunk, moveMessages, setFlag } from './service.js';
import { forgetPinned } from './pinned-store.js';
import { adjustUnseen, setQuota, setUnseen } from './store.js';

/** Groups items by folder id so one request is made per folder. */
function groupByFolder(items) {
  const groups = new Map();
  for (const item of items) {
    const group = groups.get(item.folder.id) ?? { folder: item.folder, uids: [] };
    group.uids.push(item.uid);
    groups.set(item.folder.id, group);
  }
  return [...groups.values()];
}

async function eachFolder(items, task) {
  await Promise.all(groupByFolder(items).map((group) => task(group.folder, group.uids)));
}

function applyCounts(folder, result) {
  if (result && typeof result === 'object') {
    if (result.quotas) setQuota(result.quotas);
    if (result.unseenCount !== undefined) setUnseen(folder.accountId, folder.path, Number(result.unseenCount));
  }
}

/** Marks messages read or unread. `unreadDelta` is the number of messages whose state really changes. */
export async function setRead(items, read) {
  await eachFolder(items, (folder, uids) => setFlag(folder, uids, FLAG_SEEN, read ? 'add' : 'remove'));
  for (const group of groupByFolder(items.filter((item) => item.read !== read))) adjustUnseen(group.folder.accountId, group.folder.path, read ? -group.uids.length : group.uids.length);
}

export async function setStarred(items, starred) {
  await eachFolder(items, (folder, uids) => setFlag(folder, uids, FLAG_FLAGGED, starred ? 'add' : 'remove'));
}

export async function setLabel(items, labelId, add) {
  await eachFolder(items, (folder, uids) => setFlag(folder, uids, labelId, add ? 'add' : 'remove'));
}

export async function moveItems(items, target) {
  await eachFolder(items, async (folder, uids) => {
    if (folder.id === target.id) return;
    applyCounts(folder, await moveMessages(folder, uids, destinationFolder(target.accountId, target.path)));
  });
  forgetPinned(items.filter((item) => item.folder.id !== target.id));
}

export async function copyItems(items, target) {
  await eachFolder(items, async (folder, uids) => {
    applyCounts(folder, await copyMessages(folder, uids, destinationFolder(target.accountId, target.path)));
  });
}

/**
 * Deletes messages: into the trash folder normally, permanently when they are already in the trash. If SOGo cannot
 * reach the trash folder the person is asked whether to delete immediately, as SOGo's own UI does.
 * @returns {Promise<boolean>} false when the person declined
 */
export async function deleteItems(items) {
  try {
    await eachFolder(items, async (folder, uids) => applyCounts(folder, await deleteMessages(folder, uids, folder.type === 'trash')));
    forgetPinned(items);
    return true;
  } catch (error) {
    if (!(error instanceof Error) || items.some((item) => item.folder.type === 'trash')) throw error;
    const immediate = await confirmDialog({
      title: 'Delete immediately?',
      message: 'The messages could not be moved to the trash folder. Delete them immediately instead?',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!immediate) return false;
    await eachFolder(items, async (folder, uids) => applyCounts(folder, await deleteMessages(folder, uids, true)));
    forgetPinned(items);
    return true;
  }
}

/** Marks messages as junk or not junk. SOGo only sets the filter flag; the move to the Junk folder or inbox is ours (MailboxController.js). */
export async function junkItems(items, junk, destination) {
  await eachFolder(items, async (folder, uids) => {
    await markJunk(folder, uids, junk);
    if (destination && destination.id !== folder.id) applyCounts(folder, await moveMessages(folder, uids, destinationFolder(destination.accountId, destination.path)));
  });
  if (destination) forgetPinned(items.filter((item) => item.folder.id !== destination.id));
}
