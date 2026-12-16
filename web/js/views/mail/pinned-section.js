/**
 * The Pinned section of a list: turning stored pins into rows, and the section's heading. The list (list.js) draws
 * the rows with its own row template, so a pinned row looks like any other row.
 */
import { html } from '../../core/dom.js';
import { groupByFolder, pinKey } from './pinned.js';

const snapshotOf = (message) => ({ subject: message.subject, from: message.from[0]?.name || message.from[0]?.email || '' });

/**
 * Finds the message of every pin. Pins of the open folder are checked against its UID list and use the headers the
 * list already has; pins of other folders cost one headers request per folder. A message that is not there any more
 * is reported in `checks` so the caller can drop its pin; a request that fails reports nothing and keeps the pin.
 * @param {object} options
 * @param {object[]} options.pins the pins to show, in order
 * @param {{accountId: string, path: string}} options.target the open folder
 * @param {Set<number>} options.openUids every UID of the open folder
 * @param {(folder: object, uid: number) => string} options.keyOf the list's row key
 * @param {(key: string) => object | undefined} options.known a header the list already holds
 * @param {(accountId: string, path: string) => object | undefined} options.nodeOf folder node of a pin's folder
 * @param {(accountId: string) => boolean} options.hasTree whether the account's folders are loaded
 * @param {(folder: object, uids: number[]) => Promise<object[]>} options.fetchHeaders parsed headers of some messages
 * @returns {Promise<{entries: object[], fetched: Map<string, object>, checks: Array<{scope: object, seen: Map<number, object | null>}>}>}
 */
export async function resolvePinned({ pins, target, openUids, keyOf, known, nodeOf, hasTree, fetchHeaders }) {
  const fetched = new Map();
  const checks = [];
  const found = new Map();
  await Promise.all(groupByFolder(pins).map(async (group) => {
    const scope = { accountId: group.accountId, path: group.path };
    const own = group.accountId === target.accountId && group.path === target.path;
    const folder = own ? target : nodeOf(group.accountId, group.path);
    const seen = new Map();
    if (!folder) {
      if (hasTree(group.accountId)) for (const pin of group.pins) seen.set(pin.uid, null);
      checks.push({ scope, seen });
      return;
    }
    const need = [];
    for (const pin of group.pins) {
      if (own && !openUids.has(pin.uid)) {
        seen.set(pin.uid, null);
        continue;
      }
      const message = known(keyOf(folder, pin.uid));
      if (message) {
        seen.set(pin.uid, snapshotOf(message));
        found.set(pinKey(group.accountId, group.path, pin.uid), { folder, message });
      } else {
        need.push(pin.uid);
      }
    }
    if (need.length > 0) {
      try {
        const messages = new Map((await fetchHeaders(folder, need)).map((message) => [message.uid, message]));
        for (const uid of need) {
          const message = messages.get(uid);
          seen.set(uid, message ? snapshotOf(message) : null);
          if (!message) continue;
          fetched.set(keyOf(folder, uid), message);
          found.set(pinKey(group.accountId, group.path, uid), { folder, message });
        }
      } catch {
        // The folder could not be read now: its pins stay as they are and show once it can be.
      }
    }
    checks.push({ scope, seen });
  }));
  const entries = [];
  for (const pin of pins) {
    const row = found.get(pinKey(pin.accountId, pin.path, pin.uid));
    if (row) entries.push({ uid: pin.uid, level: 0, first: false, count: 1, folder: row.folder, key: keyOf(row.folder, pin.uid), pinned: true });
  }
  return { entries, fetched, checks };
}

/** The heading of the section: a button that collapses it, the title and the number of pinned messages shown. */
export function sectionHead(count, collapsed) {
  return html`<button type="button" class="pinned-head" data-pinned-toggle aria-expanded="${!collapsed}" aria-controls="pinnedRows"><span data-icon="chevron-down" class="sm pinned-chevron"></span><span data-icon="pin" class="sm pinned-glyph"></span><span class="pinned-title">Pinned</span><span class="pinned-count">${count}</span></button>`;
}
