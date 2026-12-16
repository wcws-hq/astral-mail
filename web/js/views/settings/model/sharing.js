/**
 * DOM-free logic of Settings, Sharing and delegation: what a set of rights means in plain words, which grants are
 * wide open, what is shared with the signed-in user, who may send as them, and how a scan of their own folders is
 * summarised. Shapes come from SOGo 5.12.13:
 *   - mail folder rights: UI/MailerUI/UIxMailUserRightsEditor.m (userRightsForObject), listing in SoObjects/Mailer/SOGoMailAccount.m
 *     (_insertFolder, _folderType: a folder without the IMAP "r" right is flagged noselect, with "i" it is typed dropbox),
 *   - calendar and address book rights: UI/Scheduler/UIxCalUserRightsEditor.m, UI/Contacts/UIxContactsUserRightsEditor.m,
 *   - the acls list: UI/Common/UIxAclEditor.m (always adds "Any Authenticated User" and, for calendars and address
 *     books when public access is on, "Public Access", whether or not they hold any right),
 *   - delegation: SoObjects/SOGo/SOGoUser.m (_appendSystemMailAccountWithDelegatedIdentities), SoObjects/Mailer/SOGoMailAccount.m
 *     (addDelegates, removeDelegates). A delegate only gets the delegator's identities added to their own From list.
 */
import { ANONYMOUS_UID, CALENDAR_CLASSES, normalizeRights } from '../../dav/acl-model.js';
import { flattenTree } from '../../mail/folders.js';
import { MAIL_RIGHTS } from '../../mail/query.js';

/** The uid of "Any Authenticated User" in mail folders and in calendars and address books. */
const EVERYONE_UIDS = new Set(['anyone', '<default>']);
const LEVEL_ORDER = ['None', 'DAndTViewer', 'Viewer', 'Responder', 'Modifier'];
const OTHER_USERS = 'otherUsers';
const SHARED = 'shared';

/** Every status chip, with the plain explanation shown in the status guide and as the chip's tooltip. */
export const STATUS = {
  active: { label: 'Active', tone: 'ok', help: 'You are subscribed. It appears in your lists and you can use it.' },
  pending: { label: 'Pending subscription', tone: 'pending', help: 'Shared with you, but you have not subscribed. Subscribe to add it to your folder list.' },
  'not-shown': { label: 'Not shown', tone: 'neutral', help: 'You are subscribed, but the calendar is switched off in the Calendar view.' },
  'read-only': { label: 'Read only', tone: 'neutral', help: 'You can look but not add, change or delete anything.' },
  'can-edit': { label: 'Can edit', tone: 'accent', help: 'You can add or change items.' },
  'can-delete': { label: 'Can delete', tone: 'strong', help: 'You can delete items.' },
  'manage-sharing': { label: 'Manages sharing', tone: 'strong', help: 'You can change who else has access.' },
  'can-respond': { label: 'Can respond', tone: 'accent', help: 'Can answer invitations on events, but not change them.' },
  'times-only': { label: 'Times only', tone: 'neutral', help: 'Sees when you are busy, but not the details.' },
  'add-only': { label: 'Add only', tone: 'neutral', help: 'Can put items in, but cannot read what is there.' },
  'folder-only': { label: 'Sees the folder only', tone: 'neutral', help: 'Knows the folder exists, but cannot read it.' },
  'no-access': { label: 'No access', tone: 'neutral', help: 'Listed, but no right is switched on.' },
  unreadable: { label: 'No read access', tone: 'neutral', help: 'The mail server lists this folder, but you are not allowed to read it.' },
  unknown: { label: 'Rights not loaded', tone: 'neutral', help: 'The rights for this entry could not be read.' },
  'open-everyone': { label: 'Open to all users', tone: 'risk', help: 'Every person with an account on this server can use it this way.' },
  'open-internet': { label: 'Open to the internet', tone: 'risk', help: 'Anyone with the link can use it, even without an account on this server.' },
};

/** The statuses explained in the status guide, in reading order. */
export const GUIDE_STATUSES = ['active', 'pending', 'read-only', 'can-edit', 'can-delete'];

/** @param {keyof typeof STATUS} id */
export function chipFor(id) {
  const entry = STATUS[id];
  return { id, label: entry.label, tone: entry.tone, help: entry.help };
}

export function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/** "a", "a and b", "a, b and 2 more": a short list inside a sentence. */
export function shortList(items, max = 3) {
  if (items.length <= 1) return items.join('');
  if (items.length <= max) return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
  return `${items.slice(0, max).join(', ')} and ${items.length - max} more`;
}

/* ---------- Who an entry is ---------- */

/** @returns {'internet' | 'everyone' | 'group' | 'person'} */
export function principalOf(entry) {
  if (entry.uid === ANONYMOUS_UID) return 'internet';
  if (EVERYONE_UIDS.has(entry.uid) || entry.userClass === 'public-user') return 'everyone';
  return entry.userClass === 'normal-group' ? 'group' : 'person';
}

export function principalName(entry) {
  const kind = principalOf(entry);
  if (kind === 'internet') return 'Anyone on the internet';
  if (kind === 'everyone') return 'All users of this server';
  return entry.cn || entry.uid;
}

/* ---------- What a set of rights allows ---------- */

/** Rights in one shape per kind: mail flags as 0 or 1, calendar levels as strings, address book flags as 0 or 1. */
export function normalizeFor(kind, raw) {
  if (kind === 'mail') return Object.fromEntries(MAIL_RIGHTS.map(({ key }) => [key, raw?.[key] ? 1 : 0]));
  return normalizeRights(kind, raw);
}

function levelIndex(level) {
  return Math.max(0, LEVEL_ORDER.indexOf(level));
}

/**
 * What the rights let a person do, kind by kind.
 * view: none | times | full (calendar times means "date and time only").
 */
function capabilities(kind, rights) {
  if (kind === 'mail') {
    const edit = Boolean(rights.userCanWriteMails || rights.userCanInsertMails || rights.userCanPostMails || rights.userCanCreateSubfolders);
    return {
      view: rights.userCanReadMails ? 'full' : 'none',
      edit,
      remove: Boolean(rights.userCanRemoveFolder || rights.userCanEraseMails || rights.userCanExpungeFolder),
      manage: Boolean(rights.userIsAdministrator),
      respond: false,
      addOnly: Boolean(rights.userCanInsertMails) && !rights.userCanReadMails,
      folderOnly: Boolean(rights.userCanViewFolder) && !rights.userCanReadMails,
      markRead: Boolean(rights.userCanMarkMailsRead),
    };
  }
  if (kind === 'calendar') {
    const best = Math.max(...CALENDAR_CLASSES.map((type) => levelIndex(rights[type])));
    const view = best >= levelIndex('Viewer') ? 'full' : best === levelIndex('DAndTViewer') ? 'times' : 'none';
    return {
      view,
      edit: best === levelIndex('Modifier') || Boolean(rights.canCreateObjects),
      remove: Boolean(rights.canEraseObjects),
      manage: false,
      respond: best >= levelIndex('Responder'),
      addOnly: false,
      folderOnly: false,
      markRead: false,
    };
  }
  return {
    view: rights.canViewObjects ? 'full' : 'none',
    edit: Boolean(rights.canCreateObjects || rights.canEditObjects),
    remove: Boolean(rights.canEraseObjects),
    manage: false,
    respond: false,
    addOnly: Boolean(rights.canCreateObjects) && !rights.canViewObjects && !rights.canEditObjects,
    folderOnly: false,
    markRead: false,
  };
}

function hasAnyAccess(caps) {
  return caps.view !== 'none' || caps.edit || caps.remove || caps.manage || caps.respond || caps.folderOnly;
}

/** Chip ids for what a person can do, strongest facts first. */
function chipIds(caps) {
  if (!hasAnyAccess(caps)) return ['no-access'];
  const ids = [];
  if (caps.manage) ids.push('manage-sharing');
  if (caps.addOnly) ids.push('add-only');
  else if (caps.edit) ids.push('can-edit');
  if (caps.remove) ids.push('can-delete');
  if (caps.respond && !caps.edit) ids.push('can-respond');
  if (ids.length === 0) {
    if (caps.view === 'full') ids.push('read-only');
    else if (caps.view === 'times') ids.push('times-only');
    else ids.push('folder-only');
  }
  return ids;
}

const CALENDAR_LEVEL_TEXT = {
  None: 'no access',
  DAndTViewer: 'see date and time only',
  Viewer: 'see everything',
  Responder: 'see everything and respond to invitations',
  Modifier: 'see and change',
};
const CALENDAR_VERBS = { canCreateObjects: 'add', canEraseObjects: 'delete' };
const CONTACT_VERBS = { canViewObjects: 'read', canCreateObjects: 'add', canEditObjects: 'change', canEraseObjects: 'delete' };

function lowerFirst(text) {
  return text === '' ? text : `${text[0]?.toLowerCase()}${text.slice(1)}`;
}

/** The granted rights as one plain sentence. */
function allowedText(kind, rights) {
  if (kind === 'mail') {
    const labels = MAIL_RIGHTS.filter(({ key }) => rights[key]).map(({ label }) => label);
    return labels.length === 0 ? '' : `Allowed: ${labels.map((label, index) => (index === 0 ? label : lowerFirst(label))).join(', ')}.`;
  }
  const verbsOf = (verbs) => Object.entries(verbs).filter(([key]) => rights[key]).map(([, verb]) => verb);
  const join = (verbs) => `${verbs.slice(0, -1).join(', ')}${verbs.length > 1 ? ' and ' : ''}${verbs.at(-1)}`;
  if (kind === 'calendar') {
    const levels = CALENDAR_CLASSES.map((type) => `${type} events: ${CALENDAR_LEVEL_TEXT[rights[type]] ?? 'no access'}`);
    const verbs = verbsOf(CALENDAR_VERBS);
    return `${levels.join('. ')}.${verbs.length > 0 ? ` Can ${join(verbs)} events and tasks.` : ''}`;
  }
  const verbs = verbsOf(CONTACT_VERBS);
  return verbs.length === 0 ? '' : `Can ${join(verbs)} cards.`;
}

/**
 * Plain-language summary of one person's rights on one folder.
 * @param {'mail' | 'calendar' | 'contact'} kind
 * @param {object} raw the userRights response (or anything already normalised)
 * @returns {{none: boolean, chips: ReturnType<typeof chipFor>[], text: string}}
 */
export function summarizeRights(kind, raw) {
  const rights = normalizeFor(kind, raw);
  const caps = capabilities(kind, rights);
  const ids = chipIds(caps);
  return { none: !hasAnyAccess(caps), chips: ids.map(chipFor), text: allowedText(kind, rights) };
}

/* ---------- Wide-open grants ---------- */

/** True when a calendar grants the public only the plain "Public events" view (SOGo's usual server default). */
function publicEventsOnly(rights) {
  return levelIndex(rights.Public) >= levelIndex('Viewer') && levelIndex(rights.Confidential) <= levelIndex('DAndTViewer') && levelIndex(rights.Private) <= levelIndex('DAndTViewer');
}

const NOUN = { mail: 'folder', calendar: 'calendar', contact: 'address book' };

/**
 * Whether a grant to "all users" or to "anyone on the internet" deserves a warning.
 * risk is none (nothing granted or not a public entry), info (times or public events only, usually the server
 * default) or warning (anything that exposes details or lets people write).
 * @returns {{audience: 'internet' | 'everyone' | null, risk: 'none' | 'info' | 'warning', text: string}}
 */
export function exposureOf(kind, entry, raw) {
  const audience = principalOf(entry);
  if (audience !== 'internet' && audience !== 'everyone') return { audience: null, risk: 'none', text: '' };
  const rights = normalizeFor(kind, raw);
  const caps = capabilities(kind, rights);
  if (!hasAnyAccess(caps)) return { audience, risk: 'none', text: '' };
  const noun = NOUN[kind];
  const who = audience === 'internet' ? 'Anyone on the internet, even without an account here,' : 'Every user of this server';
  const writes = caps.edit || caps.remove || caps.manage;
  if (audience === 'internet') {
    return { audience, risk: 'warning', text: `${who} can ${writes ? 'change' : 'read'} this ${noun}.` };
  }
  if (writes) return { audience, risk: 'warning', text: `${who} can change this ${noun}.` };
  if (kind === 'calendar') {
    if (caps.view === 'times') return { audience, risk: 'info', text: 'Every user of this server can see when this calendar is busy.' };
    if (publicEventsOnly(rights)) return { audience, risk: 'info', text: 'Every user of this server can see the events you marked Public. This is often the server default.' };
    return { audience, risk: 'warning', text: `${who} can read the details of private or confidential events.` };
  }
  return { audience, risk: 'warning', text: `${who} can read this ${noun}.` };
}

/** The chip shown next to a wide-open entry, or null. */
export function exposureChip(exposure) {
  if (exposure.risk !== 'warning') return null;
  return chipFor(exposure.audience === 'internet' ? 'open-internet' : 'open-everyone');
}

/* ---------- Shared with me: mail ---------- */

function leafLabel(node, group) {
  const names = [];
  for (let current = node; current && current !== group; current = current.parent) names.unshift(current.name);
  return names.join(' / ');
}

function folderKind(node) {
  if (node.type === 'dropbox') return 'dropbox';
  return node.flags.includes('noselect') ? 'unreadable' : 'readable';
}

function sharedFolder(node, group, showSubscribedOnly) {
  const kind = folderKind(node);
  const subscription = node.subscribed ? [chipFor('active')] : kind === 'readable' ? [chipFor('pending')] : [];
  const chips = [...subscription, ...(kind === 'dropbox' ? [chipFor('add-only')] : []), ...(kind === 'unreadable' ? [chipFor('unreadable')] : [])];
  return {
    id: node.id,
    path: node.path,
    accountId: node.accountId,
    label: leafLabel(node, group),
    subscribed: node.subscribed,
    kind,
    canOpen: kind === 'readable',
    canSubscribe: kind === 'readable',
    inSidebar: !showSubscribedOnly || node.subscribed,
    chips,
  };
}

function groupFrom(node, folders, label) {
  return {
    id: node.id,
    label,
    folders,
    subscribed: folders.filter((folder) => folder.subscribed).length,
    pending: folders.filter((folder) => !folder.subscribed && folder.canSubscribe).length,
  };
}

/**
 * Mailboxes and folders other people shared with the user. SOGo shows them under two special roots of the main account:
 * "Other users" (one child per person) and "Shared" (public folders). Everything below them was shared with the user.
 * @param {object[]} roots folder tree of the main account listed with every folder, not only the subscribed ones
 * @param {{showSubscribedOnly: boolean}} options SOGoMailShowSubscribedFoldersOnly
 */
export function collectSharedMailboxes(roots, { showSubscribedOnly }) {
  const groups = [];
  for (const root of roots.filter((node) => node.type === OTHER_USERS || node.type === SHARED)) {
    const leaves = (container, group) => flattenTree(container.children, true).filter((node) => node.type !== 'additional').map((node) => sharedFolder(node, group, showSubscribedOnly));
    if (root.type === OTHER_USERS) {
      for (const person of root.children) {
        const folders = leaves(person, person);
        if (folders.length > 0) groups.push({ ...groupFrom(person, folders, person.name), owner: true });
      }
    } else {
      const folders = leaves(root, root);
      if (folders.length > 0) groups.push({ ...groupFrom(root, folders, root.name), owner: false });
    }
  }
  return groups;
}

/** The folders of the user's own mailbox that can carry sharing settings (not the special roots, not unreadable entries). */
export function ownMailFolders(roots) {
  return roots
    .filter((node) => node.type !== OTHER_USERS && node.type !== SHARED)
    .flatMap((node) => flattenTree([node], true))
    .filter((node) => node.type !== 'additional' && !node.flags.includes('noselect'));
}

/**
 * What the scan asks about: the user's own calendars (not web calendars), own address books and the folders of their own
 * mailbox. Calendars and address books come first because there are few of them and they are the likeliest to be public.
 * @param {{roots: object[], calendars: {own: object[]} | null, books: object[] | null}} sources a source that failed to load is null
 */
export function buildScanTargets({ roots, calendars, books }) {
  const targets = [];
  for (const calendar of calendars?.own ?? []) targets.push({ key: `calendar:${calendar.id}`, kind: 'calendar', id: calendar.id, name: calendar.name });
  for (const book of (books ?? []).filter((entry) => entry.isOwned)) targets.push({ key: `contact:${book.id}`, kind: 'contact', id: book.id, name: book.name });
  for (const node of roots ? ownMailFolders(roots) : []) targets.push({ key: `mail:${node.path}`, kind: 'mail', path: node.path, accountId: node.accountId, name: leafLabel(node, null), node });
  return targets;
}

/* ---------- Shared with me: calendars and address books ---------- */

/** A calendar the user subscribed to. SOGo reports only the right to add and to delete (UIxCalendarSelector.m). */
export function describeSharedCalendar(calendar) {
  const chips = [chipFor(calendar.active ? 'active' : 'not-shown')];
  if (calendar.canCreate) chips.push(chipFor('can-edit'));
  if (calendar.canErase) chips.push(chipFor('can-delete'));
  if (!calendar.canCreate && !calendar.canErase) chips.push(chipFor('read-only'));
  return { id: calendar.id, name: calendar.name, owner: calendar.owner, color: calendar.color, chips };
}

/** An address book the user subscribed to (acls.objectCreator, objectEditor and objectEraser from addressbooksList). */
export function describeSharedBook(book) {
  const chips = [chipFor('active')];
  if (book.can.create || book.can.edit) chips.push(chipFor('can-edit'));
  if (book.can.erase) chips.push(chipFor('can-delete'));
  if (!book.can.create && !book.can.edit && !book.can.erase) chips.push(chipFor('read-only'));
  return { id: book.id, name: book.name, owner: book.owner, chips };
}

/* ---------- Delegation ---------- */

/** SOGoMailShowSubscribedFoldersOnly: when on, the sidebar lists only subscribed folders. */
export function subscribedOnly(prefs) {
  const value = prefs.defaults?.SOGoMailShowSubscribedFoldersOnly;
  return value === true || Number(value) === 1;
}

/**
 * A rescan that was cut short keeps what the previous scan knew about the folders it did not reach.
 * @param {object[]} previous
 * @param {object[]} next
 */
export function mergeRecords(previous, next) {
  const before = new Map(previous.map((record) => [record.key, record]));
  return next.map((record) => (record.state === 'skipped' && before.has(record.key) ? before.get(record.key) : record));
}

/**
 * Both directions of delegation. Delegates come from the main account (AuxiliaryMailAccounts[0].delegates). The people the
 * user is a delegate for are in settings.Mail.DelegateFrom (login names only); their identities are the read-only ones of
 * the main account that are not the user's own addresses.
 * @param {{defaults: object, settings: object}} prefs
 * @param {string[]} ownEmails the user's own addresses
 */
export function buildDelegation(prefs, ownEmails) {
  const account = (prefs.defaults?.AuxiliaryMailAccounts ?? [])[0] ?? {};
  const own = new Set(ownEmails.map((email) => String(email).toLowerCase()));
  const from = prefs.settings?.Mail?.DelegateFrom;
  const delegators = Array.isArray(from) ? [...new Set(from.map(String).filter(Boolean))] : [];
  const identities = Array.isArray(account.identities) ? account.identities : [];
  return {
    delegates: (Array.isArray(account.delegates) ? account.delegates : []).map((delegate) => ({ uid: String(delegate.uid), name: delegate.cn || String(delegate.uid), email: delegate.c_email ?? '' })),
    delegators,
    delegatorAddresses: delegators.length === 0
      ? []
      : identities.filter((identity) => identity.isReadOnly && identity.email && !own.has(String(identity.email).toLowerCase())).map((identity) => ({ name: identity.fullName ?? '', email: identity.email })),
  };
}

/* ---------- Shared by me: scan results ---------- */

/**
 * One scanned folder: its entries with rights, summary and exposure attached.
 * @param {{key: string, kind: 'mail' | 'calendar' | 'contact', name: string}} target
 * @param {{uid: string, cn: string, c_email: string, userClass: string, inactive: boolean, isSubscribed: boolean}[]} users
 * @param {Map<string, {rights?: object, error?: string}>} fetched rights by uid
 */
export function buildRecord(target, users, fetched) {
  const entries = users.map((user) => {
    const result = fetched.get(user.uid);
    const rights = result?.rights ? normalizeFor(target.kind, result.rights) : null;
    return {
      uid: user.uid,
      name: principalName(user),
      email: user.c_email,
      principal: principalOf(user),
      inactive: user.inactive,
      subscribed: user.isSubscribed,
      rights,
      rightsError: result?.error ?? '',
      summary: rights ? summarizeRights(target.kind, rights) : null,
      exposure: rights ? exposureOf(target.kind, user, rights) : { audience: null, risk: 'none', text: '' },
    };
  });
  return { ...target, state: 'ok', error: '', entries };
}

/**
 * An entry counts as sharing when a named person or group is in the list, or when a public entry grants something
 * that deserves a warning, or when a public entry could not be read (so it may be open). SOGo always lists the two public
 * entries, and its server defaults usually give all users the busy times or the Public events of a calendar, so those
 * grants alone do not make a folder "shared".
 */
function isSharingEntry(entry) {
  if (entry.principal === 'person' || entry.principal === 'group') return true;
  return entry.exposure.risk === 'warning' || entry.rightsError !== '';
}

export function sharingEntries(record) {
  return record.entries.filter(isSharingEntry);
}

/** The entries shown for a shared folder: the sharing ones, plus public grants that only match the usual server defaults. */
export function shownEntries(record) {
  return record.entries.filter((entry) => isSharingEntry(entry) || entry.exposure.risk === 'info');
}

const KIND_ORDER = { calendar: 0, contact: 1, mail: 2 };
export const KIND_LABELS = { mail: 'Mail folders', calendar: 'Calendars', contact: 'Address books' };

function hasWarning(record) {
  return sharingEntries(record).some((entry) => entry.exposure.risk === 'warning');
}

/**
 * Totals and lists for the Shared by me section.
 * @param {object[]} records
 */
export function summarizeScan(records) {
  const shared = records
    .filter((record) => record.state === 'ok' && sharingEntries(record).length > 0)
    .sort((a, b) => Number(hasWarning(b)) - Number(hasWarning(a)) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name));
  const people = new Map();
  const warnings = [];
  for (const record of shared) {
    for (const entry of sharingEntries(record)) {
      if (entry.principal === 'person' || entry.principal === 'group') {
        const known = people.get(entry.uid) ?? { uid: entry.uid, name: entry.name, email: entry.email, count: 0 };
        known.count += 1;
        people.set(entry.uid, known);
      }
      if (entry.exposure.risk === 'warning') warnings.push({ record, entry });
    }
  }
  return {
    shared,
    notShared: records.filter((record) => record.state === 'ok' && sharingEntries(record).length === 0).length,
    failed: records.filter((record) => record.state === 'error'),
    skipped: records.filter((record) => record.state === 'skipped').length,
    people: [...people.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    warnings,
  };
}

/**
 * Who can see the user's mail, from the scan of their mail folders and their delegates.
 * Delegates are listed apart: a delegate can send as the user but does not read the mailbox because of that.
 * @param {object[]} records scan records (any kind; only mail is read)
 */
export function mailboxVisibility(records) {
  const mail = records.filter((record) => record.kind === 'mail' && record.state === 'ok');
  const readers = new Map();
  const everyone = [];
  const unknown = [];
  for (const record of mail) {
    for (const entry of sharingEntries(record)) {
      if (!entry.rights) {
        unknown.push({ folder: record.name, who: entry.name });
        continue;
      }
      const canRead = entry.rights.userCanReadMails === 1;
      if (entry.principal === 'internet' || entry.principal === 'everyone') {
        if (canRead || entry.exposure.risk === 'warning') everyone.push({ folder: record.name, who: entry.name, canRead });
        continue;
      }
      if (!canRead) continue;
      const known = readers.get(entry.uid) ?? { uid: entry.uid, name: entry.name, email: entry.email, folders: [] };
      known.folders.push(record.name);
      readers.set(entry.uid, known);
    }
  }
  return {
    scannedFolders: mail.length,
    readers: [...readers.values()].sort((a, b) => b.folders.length - a.folders.length || a.name.localeCompare(b.name)),
    everyone,
    unknown,
  };
}
