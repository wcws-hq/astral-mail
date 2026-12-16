/**
 * DOM-free logic of SOGo's sharing dialog (acls / userRights / saveUserRights). Derived from
 * js/Common/Acl.service.js, js/Common/User.service.js, UI/Common/UIxAclEditor.m,
 * UI/Scheduler/UIxCalUserRightsEditor.m and UI/Contacts/UIxContactsUserRightsEditor.m.
 */

export const ANONYMOUS_UID = 'anonymous';
const PUBLIC_USER_CLASS = 'public-user';

/** Rights a person can have on a calendar for each classification, weakest first. */
const CALENDAR_LEVELS = ['None', 'DAndTViewer', 'Viewer', 'Responder', 'Modifier'];
/** Public access can only read (UIxCalUserRightsEditor.m objectRights). */
const ANONYMOUS_CALENDAR_LEVELS = CALENDAR_LEVELS.slice(0, 3);
export const CALENDAR_CLASSES = ['Public', 'Confidential', 'Private'];

/** Labels from SOGo's English Scheduler Localizable.strings (label_*). */
export const LEVEL_LABELS = {
  None: 'None',
  DAndTViewer: 'View the date and time',
  Viewer: 'View all',
  Responder: 'Respond to',
  Modifier: 'Modify',
};

const CALENDAR_FLAGS = [
  { key: 'canCreateObjects', label: 'Can create events and tasks in this calendar' },
  { key: 'canEraseObjects', label: 'Can erase events and tasks from this calendar' },
];
const CONTACT_FLAGS = [
  { key: 'canViewObjects', label: 'Can read the cards of this address book' },
  { key: 'canCreateObjects', label: 'Can add cards to this address book' },
  { key: 'canEditObjects', label: 'Can edit the cards of this address book' },
  { key: 'canEraseObjects', label: 'Can erase cards from this address book' },
];

/** Checkbox rights for each folder kind, in display order. */
function flagsFor(kind) {
  return kind === 'calendar' ? CALENDAR_FLAGS : CONTACT_FLAGS;
}

/** Flags that stay hidden for public (anonymous) access, which is read only. */
export function visibleFlags(kind, uid) {
  const flags = flagsFor(kind);
  if (uid !== ANONYMOUS_UID) return flags;
  return kind === 'calendar' ? [] : flags.filter((flag) => flag.key === 'canViewObjects');
}

/** Permission levels a user can be given for a calendar classification. */
export function levelsFor(uid) {
  return uid === ANONYMOUS_UID ? ANONYMOUS_CALENDAR_LEVELS : CALENDAR_LEVELS;
}

/**
 * Turns the userRights response into the normalised shape the dialog edits: flags become 0 or 1,
 * classification levels stay strings (missing ones are "None").
 */
export function normalizeRights(kind, raw) {
  const rights = {};
  for (const { key } of flagsFor(kind)) rights[key] = raw?.[key] ? 1 : 0;
  if (kind === 'calendar') {
    for (const type of CALENDAR_CLASSES) rights[type] = CALENDAR_LEVELS.includes(raw?.[type]) ? raw[type] : 'None';
  }
  return rights;
}

/**
 * Turns the acls response into a sorted list. SOGo's source builds `users` as a dictionary keyed by
 * uid (UIxAclEditor.m aclsAction) although its API doc says array; both are accepted.
 * @returns {Array<{uid: string, userClass: string, cn: string, c_email: string, isSubscribed: boolean, wasSubscribed: boolean, inactive: boolean}>}
 */
export function normalizeAclUsers(response) {
  const source = response?.users;
  const entries = Array.isArray(source) ? source : Object.values(source ?? {});
  return entries
    .filter((entry) => entry && typeof entry.uid === 'string' && entry.uid !== '')
    .map((entry) => normalizeUser(entry))
    .sort((a, b) => a.userClass.localeCompare(b.userClass) || a.cn.localeCompare(b.cn));
}

/** Normalises one user entry from acls or usersSearch. */
export function normalizeUser(entry) {
  const subscribed = Boolean(entry.isSubscribed);
  return {
    uid: entry.uid,
    userClass: entry.userClass ?? (entry.isGroup ? 'normal-group' : 'normal-user'),
    cn: entry.cn || entry.uid,
    c_email: entry.c_email ?? '',
    isSubscribed: subscribed,
    wasSubscribed: subscribed,
    inactive: Boolean(entry.inactive),
  };
}

export function isSpecialUser(user) {
  return user.userClass === PUBLIC_USER_CLASS;
}

export function isGroupUser(user) {
  return user.userClass === 'normal-group';
}

/** True when no right at all is given (Acl.service.js $hasNoRight). */
export function hasNoRight(rights) {
  return Object.values(rights).every((value) => value === 0 || value === 'None');
}

/** Keys of the rights a person can actually edit for this folder kind and user. */
function editableKeys(kind, uid) {
  const keys = visibleFlags(kind, uid).map((flag) => flag.key);
  return kind === 'calendar' ? [...CALENDAR_CLASSES, ...keys] : keys;
}

/** Selects every right, or clears them all when everything is already selected ($toggleAllRights). */
export function toggleAllRights(kind, rights, uid) {
  const level = levelsFor(uid).at(-1);
  const keys = editableKeys(kind, uid);
  const allOn = keys.every((key) => (typeof rights[key] === 'number' ? rights[key] === 1 : rights[key] === level));
  const next = { ...rights };
  for (const key of keys) {
    if (typeof rights[key] === 'number') next[key] = allOn ? 0 : 1;
    else next[key] = allOn ? 'None' : level;
  }
  return next;
}

export function rightsAreDirty(current, original) {
  return Object.keys(current).some((key) => current[key] !== original[key]);
}

/** Body of POST saveUserRights: the changed users with their full rights (UIxUserRightsEditor.m). */
export function buildSaveBody(users) {
  return users.map((user) => ({ uid: user.uid, rights: user.rights }));
}

/**
 * The warning SOGo shows before giving rights to everybody (User.service.js $confirmRights),
 * or an empty string when none applies.
 */
export function confirmationMessage(kind, folderName, user) {
  if (!user.rights || hasNoRight(user.rights)) return '';
  const noun = kind === 'calendar' ? 'calendar' : 'address book';
  if (user.uid === ANONYMOUS_UID) {
    return `Potentially anyone on the Internet will be able to access your ${noun} "${folderName}", even if they do not have an account on this system. Is this information suitable for the public Internet?`;
  }
  if (user.uid === 'anyone' || user.uid === '<default>') {
    return `Any user with an account on this system will be able to access your ${noun} "${folderName}". Are you certain you trust them all?`;
  }
  return '';
}
