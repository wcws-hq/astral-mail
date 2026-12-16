/** First path segment meaning "the signed-in user"; replaced with the real SOGo uid. */
const SELF_SEGMENT = 'me';

const MODULES: Readonly<Record<string, true>> = { Mail: true, Calendar: true, Contacts: true, Preferences: true };
/**
 * Single-segment, read-only user actions (SOGo's UI/MainUI and UI/PreferencesUI product.plist).
 * `foreign` means the action may address another user's folder (foldersSearch lists that user's shareable folders).
 */
const USER_ACTIONS: Readonly<Record<string, { readonly foreign: boolean }>> = {
  jsonDefaults: { foreign: false },
  jsonSettings: { foreign: false },
  activeExternalSieveScripts: { foreign: false },
  usersSearch: { foreign: false },
  foldersSearch: { foreign: true },
};
const FOREIGN_UID = /^[A-Za-z0-9._@+-]{1,254}$/;
const FREEBUSY_AREA = 'freebusy.ifb';
const FREEBUSY_ACTION = 'ajaxRead';
const MAX_SEGMENTS = 24;
const MAX_PATH_LENGTH = 2048;
// eslint-disable-next-line no-control-regex -- control characters are exactly what we reject
const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f]/;
/** What may separate the levels of a path for a server on the way: a slash that arrived encoded, or a backslash (a mail folder can have one in its name). */
const LEVEL_SEPARATOR = /[/\\]/;

export type ResolvedPath =
  | { readonly ok: true; readonly path: string; readonly readOnly: boolean }
  | { readonly ok: false; readonly reason: string };

/**
 * Maps the part of an /api/sogo/... URL after the prefix to the upstream
 * /SOGo/so/<uid>/... path. Only SOGo's mail, calendar, contacts and preferences
 * endpoints (plus a few read-only user actions) are reachable; every segment is decoded,
 * checked and re-encoded so a crafted URL cannot escape that area.
 */
export function resolveSogoPath(rawRest: string, ownUid: string): ResolvedPath {
  if (rawRest.length === 0 || rawRest.length > MAX_PATH_LENGTH) return reject('invalid path length');
  const rawSegments = rawRest.split('/');
  const hasTrailingSlash = rawSegments.length > 1 && rawSegments.at(-1) === '';
  if (hasTrailingSlash) rawSegments.pop();
  if (rawSegments.length < 2 || rawSegments.length > MAX_SEGMENTS) return reject('invalid path depth');

  const decoded: string[] = [];
  for (const raw of rawSegments) {
    const segment = decodeSegment(raw);
    if (segment === undefined) return reject('invalid path segment');
    decoded.push(segment);
  }

  // Downloading a whole folder as a zip is deliberately not offered: no menu item exists and the proxy refuses the call,
  // however the name is dressed up (other case, an encoded slash around it, a path parameter, trailing dots or spaces).
  if (decoded.some((segment) => methodNames(segment).includes('exportfolder'))) return reject('folder export is not offered');
  const [owner, area] = decoded as [string, string, ...string[]];
  if (owner !== SELF_SEGMENT && !FOREIGN_UID.test(owner)) return reject('invalid user');
  const action = userAction(decoded, area);
  if (!action && !Object.hasOwn(MODULES, area)) return reject('area not allowed');
  if (action && owner !== SELF_SEGMENT && !action.foreign) return reject('area not allowed');
  // Other users' folders are only shared through the calendar and contacts areas; mail and preferences are always the caller's own.
  if (!action && owner !== SELF_SEGMENT && area !== 'Calendar' && area !== 'Contacts') return reject('area not allowed');

  const upstreamSegments = decoded.map((segment, index) =>
    encodeURIComponent(index === 0 && segment === SELF_SEGMENT ? ownUid : segment),
  );
  const suffix = hasTrailingSlash ? '/' : '';
  return { ok: true, path: `/SOGo/so/${upstreamSegments.join('/')}${suffix}`, readOnly: action !== undefined };
}

function decodeSegment(raw: string): string | undefined {
  let segment: string;
  try {
    segment = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  if (segment.length === 0 || FORBIDDEN_CHARS.test(segment)) return undefined;
  if (segment.split(LEVEL_SEPARATOR).some((part) => part === '.' || part === '..')) return undefined;
  return segment;
}

/** Read-only actions addressed by exact path: <uid>/<action> or the attendee free/busy lookup <uid>/freebusy.ifb/ajaxRead. */
function userAction(decoded: readonly string[], area: string): { readonly foreign: boolean } | undefined {
  if (decoded.length === 2 && Object.hasOwn(USER_ACTIONS, area)) return USER_ACTIONS[area];
  if (decoded.length === 3 && area === FREEBUSY_AREA && decoded[2] === FREEBUSY_ACTION) return { foreign: true };
  return undefined;
}

function reject(reason: string): ResolvedPath {
  return { ok: false, reason };
}

/**
 * The names a path segment could be taken for by anything between this server and SOGo: each piece around a slash
 * that arrived encoded or a backslash, without a path parameter and without the dots and spaces a server may drop, in lower case.
 */
function methodNames(segment: string): string[] {
  return segment.split(LEVEL_SEPARATOR).map((piece) => (piece.split(';')[0] ?? '').replace(/^\s+|[\s.]+$/g, '').toLowerCase());
}

/**
 * Action names SOGo exposes on messages, folders and body parts (its product.plist method lists, plus the
 * iMIP invitation actions). A sub-resource load such as <img src> must never end in one of these.
 */
const SOGO_ACTIONS: ReadonlySet<string> = new Set(
  (
    'accept decline tentative delegate updateUserStatus addToCalendar deleteFromCalendar rsvpAppointment ' +
    'addDelegate removeDelegate addOrRemoveLabel removeAllLabels archiveAttachments batchDelete changes ' +
    'cleanMailbox copy copyMessages createFolder delete deleteAttachment emptyJunk emptyTrash expunge ' +
    'exportFolder forward forwardMessages importCertificate import junk markMessagesAsJunk markMessagesAsNotJunk ' +
    'markMessageFlagged markMessageRead markMessageUnflagged markMessageUnread markMessageCollapse ' +
    'markMessageUncollapse markRead move moveMessages removeCertificate reply replyall save saveMessages ' +
    'saveAsAppointment saveAsTask saveUserRights sendMDN send setAsDraftsFolder setAsJunkFolder setAsSentFolder ' +
    'setAsTemplatesFolder setAsTrashFolder subscribe unsubscribe reload adjust addWebCalendar saveDragHandleState ' +
    'saveSelectedList saveListState saveFoldersOrder saveFoldersState saveColumnsState saveAcls addUserInAcls ' +
    'removeUserFromAcls activateFolder deactivateFolder subscribeUsers saveFoldersActivation'
  )
    .toLowerCase()
    .split(' '),
);

function isSogoActionName(segment: string): boolean {
  return methodNames(segment).some((name) => SOGO_ACTIONS.has(name));
}

const PART_NUMBER = /^\d{1,6}$/;
/** A body part id such as `2` or `2.1`. */
function isPartId(value: string): boolean {
  return value.split('.').every((number) => PART_NUMBER.test(number));
}
const FOLDER_SEGMENT = /^folder.{1,200}$/s;
const MAX_FOLDER_DEPTH = 8;

/** The decoded segments after /SOGo/so/<uid>/<area>, or undefined when the path is not one of those or names a folder (a trailing slash). */
function areaPath(upstreamPath: string): { readonly area: string; readonly rest: readonly string[] } | undefined {
  if (upstreamPath.endsWith('/')) return undefined;
  let segments: string[];
  try {
    segments = upstreamPath.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return undefined;
  }
  const [sogo, so, , area, ...rest] = segments; // SOGo / so / <uid> / <area> / ...
  return sogo === 'SOGo' && so === 'so' && area !== undefined ? { area, rest } : undefined;
}

/** What follows the uid in <account>/<folder>.../<uid>/..., or undefined when the segments do not start with one message. */
function afterMessage(rest: readonly string[]): readonly string[] | undefined {
  const [account, ...tail] = rest;
  if (account === undefined || !/^\d{1,3}$/.test(account)) return undefined;
  let i = 0;
  while (i < tail.length && FOLDER_SEGMENT.test(tail[i] ?? '')) i += 1;
  if (i === 0 || i > MAX_FOLDER_DEPTH || !/^\d{1,12}$/.test(tail[i] ?? '')) return undefined;
  return tail.slice(i + 1);
}

/**
 * Paths an element (<img>, <audio>, <video>, <embed>, ...) or a no-cors request may load: message parts and contact
 * photos. Everything else (SOGo actions, calendar, preferences, folder operations) must go through fetch.
 */
export function isEmbeddablePath(upstreamPath: string): boolean {
  const found = areaPath(upstreamPath);
  if (found?.area === 'Contacts') return found.rest.length === 3 && found.rest[2] === 'photo';
  const parts = found?.area === 'Mail' ? afterMessage(found.rest) : undefined; // <part id>... [<filename>]
  const last = parts?.at(-1);
  if (parts === undefined || last === undefined) return false;
  if (isPartId(last)) return parts.every(isPartId);
  const ids = parts.slice(0, -1);
  return ids.length >= 1 && ids.every(isPartId) && !isSogoActionName(last);
}

const MESSAGE_DOWNLOADS: readonly string[] = ['export', 'archiveAttachments'];

/**
 * The downloads the app links to, which a navigation may load besides the embeddable paths. Each one only reads: a message
 * as a file, the attachments of a message as a zip, a calendar as .ics and the device profile of an address book.
 */
export function isDownloadPath(upstreamPath: string): boolean {
  const found = areaPath(upstreamPath);
  if (!found) return false;
  const { area, rest } = found;
  if (area === 'Calendar') return rest.length === 2 && (rest[0] ?? '').endsWith('.ics') && rest[1] === 'export';
  if (area === 'Contacts') return rest.length === 2 && rest[1] === 'mobileconfig';
  const action = area === 'Mail' ? afterMessage(rest) : undefined;
  return action?.length === 1 && MESSAGE_DOWNLOADS.includes(action[0] ?? '');
}
