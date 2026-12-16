/** DOM-free shaping of cross-folder search answers into groups the page can list. */
import { addressLabel } from '../mail/messages.js';

/** Rows shown per folder before "Show all", and the most rows ever listed for one folder. */
export const PREVIEW_ROWS = 3;
export const EXPANDED_ROWS = 25;

function who(message, folderType) {
  const outgoing = folderType === 'sent' || folderType === 'draft';
  const list = outgoing && message.to.length > 0 ? message.to : message.from;
  const text = list.map(addressLabel).filter(Boolean).join(', ');
  if (text === '') return '(unknown sender)';
  return outgoing && message.to.length > 0 ? `To ${text}` : text;
}

/**
 * Keeps folders with matches. `total` is how many messages matched; `rows` are the first matches in server order for
 * which SOGo returned headers (it prefetches 100 per answer), so a group can have a larger total than it can list.
 * @param {{id: string, name: string, type: string, accountId: string, path: string, uids: number[], messages: object[], failed?: boolean}[]} results
 */
export function groupResults(results) {
  const groups = [];
  let failed = 0;
  for (const result of results) {
    if (result.failed) failed += 1;
    if (result.uids.length === 0) continue;
    const byUid = new Map(result.messages.map((message) => [message.uid, message]));
    const rows = result.uids
      .slice(0, EXPANDED_ROWS)
      .map((uid) => byUid.get(uid))
      .filter(Boolean)
      .map((message) => ({
        uid: message.uid,
        subject: message.subject || '(no subject)',
        who: who(message, result.type),
        date: message.date,
        unread: !message.read,
        hasAttachment: message.hasAttachment,
      }));
    groups.push({ folder: { id: result.id, name: result.name, accountId: result.accountId, path: result.path }, total: result.uids.length, rows });
  }
  groups.sort((a, b) => b.total - a.total);
  return { groups, failed, total: groups.reduce((sum, group) => sum + group.total, 0) };
}
