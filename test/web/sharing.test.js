import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildFolderTree } from '../../web/js/views/mail/folders.js';
import {
  GUIDE_STATUSES, STATUS, buildDelegation, buildRecord, buildScanTargets, chipFor, collectSharedMailboxes, describeSharedBook, describeSharedCalendar, exposureChip, exposureOf,
  mailboxVisibility, mergeRecords, normalizeFor, ownMailFolders, plural, principalName, principalOf, shortList, sharingEntries, shownEntries, subscribedOnly, summarizeRights, summarizeScan,
} from '../../web/js/views/settings/model/sharing.js';
import { SCAN_LIMITS, runScan } from '../../web/js/views/settings/model/sharing-scan.js';

const NO_SLEEP = () => Promise.resolve();
const ids = (summary) => summary.chips.map((chip) => chip.id);
const person = (uid, extra = {}) => ({ uid, cn: uid.split('@')[0], c_email: uid, userClass: 'normal-user', isSubscribed: false, ...extra });
const ANYONE = { uid: 'anyone', cn: 'Any Authenticated User', userClass: 'public-user' };
const DEFAULT = { uid: '<default>', cn: 'Any Authenticated User', userClass: 'public-user' };
const PUBLIC = { uid: 'anonymous', cn: 'Public Access', userClass: 'public-user' };
const cal = (Public, Confidential = 'None', Private = 'None', flags = {}) => ({ Public, Confidential, Private, canCreateObjects: 0, canEraseObjects: 0, ...flags });

describe('summarizeRights', () => {
  it('words mail rights', () => {
    assert.deepEqual(ids(summarizeRights('mail', { userCanViewFolder: 1, userCanReadMails: 1 })), ['read-only']);
    assert.deepEqual(ids(summarizeRights('mail', { userCanViewFolder: 1, userCanReadMails: 1, userCanMarkMailsRead: 1 })), ['read-only']);
    assert.deepEqual(ids(summarizeRights('mail', { userCanReadMails: 1, userCanWriteMails: 1 })), ['can-edit']);
    assert.deepEqual(ids(summarizeRights('mail', { userCanReadMails: 1, userCanInsertMails: 1, userCanEraseMails: 1 })), ['can-edit', 'can-delete']);
    assert.deepEqual(ids(summarizeRights('mail', { userCanReadMails: 1, userIsAdministrator: 1 })), ['manage-sharing']);
    assert.deepEqual(ids(summarizeRights('mail', { userCanInsertMails: 1 })), ['add-only']);
    assert.deepEqual(ids(summarizeRights('mail', { userCanViewFolder: 1 })), ['folder-only']);
    assert.deepEqual(ids(summarizeRights('mail', {})), ['no-access']);
    assert.equal(summarizeRights('mail', {}).none, true);
    assert.equal(summarizeRights('mail', { userCanReadMails: 1 }).none, false);
  });

  it('lists what is allowed in a sentence', () => {
    assert.equal(summarizeRights('mail', { userCanViewFolder: 1, userCanReadMails: 1, userCanEraseMails: 1 }).text, 'Allowed: See the folder, read messages, delete messages.');
    assert.equal(summarizeRights('mail', {}).text, '');
  });

  it('words calendar rights by the strongest level', () => {
    assert.deepEqual(ids(summarizeRights('calendar', cal('Viewer'))), ['read-only']);
    assert.deepEqual(ids(summarizeRights('calendar', cal('DAndTViewer', 'DAndTViewer', 'DAndTViewer'))), ['times-only']);
    assert.deepEqual(ids(summarizeRights('calendar', cal('Responder'))), ['can-respond']);
    assert.deepEqual(ids(summarizeRights('calendar', cal('Viewer', 'None', 'None', { canCreateObjects: 1 }))), ['can-edit']);
    assert.deepEqual(ids(summarizeRights('calendar', cal('Modifier'))), ['can-edit']);
    assert.deepEqual(ids(summarizeRights('calendar', cal('Viewer', 'None', 'None', { canCreateObjects: 1, canEraseObjects: 1 }))), ['can-edit', 'can-delete']);
    assert.deepEqual(ids(summarizeRights('calendar', cal('None'))), ['no-access']);
    assert.equal(summarizeRights('calendar', cal('Viewer', 'DAndTViewer', 'None', { canCreateObjects: 1 })).text, 'Public events: see everything. Confidential events: see date and time only. Private events: no access. Can add events and tasks.');
  });

  it('words address book rights', () => {
    assert.deepEqual(ids(summarizeRights('contact', { canViewObjects: 1 })), ['read-only']);
    assert.deepEqual(ids(summarizeRights('contact', { canViewObjects: 1, canEditObjects: 1 })), ['can-edit']);
    assert.deepEqual(ids(summarizeRights('contact', { canViewObjects: 1, canEraseObjects: 1 })), ['can-delete']);
    assert.deepEqual(ids(summarizeRights('contact', { canCreateObjects: 1 })), ['add-only']);
    assert.deepEqual(ids(summarizeRights('contact', {})), ['no-access']);
    assert.equal(summarizeRights('contact', { canViewObjects: 1, canCreateObjects: 1 }).text, 'Can read and add cards.');
  });

  it('normalises raw rights for each kind', () => {
    assert.equal(normalizeFor('mail', { userCanReadMails: true }).userCanReadMails, 1);
    assert.equal(normalizeFor('mail', {}).userIsAdministrator, 0);
    assert.equal(normalizeFor('calendar', { Public: 'Modifier', Private: 'bogus' }).Private, 'None');
    assert.equal(normalizeFor('contact', { canViewObjects: 1 }).canEraseObjects, 0);
  });
});

describe('who an entry is', () => {
  it('tells people, groups and the two public entries apart', () => {
    assert.equal(principalOf(person('a@x.test')), 'person');
    assert.equal(principalOf({ uid: '@staff', userClass: 'normal-group' }), 'group');
    assert.equal(principalOf(ANYONE), 'everyone');
    assert.equal(principalOf(DEFAULT), 'everyone');
    assert.equal(principalOf(PUBLIC), 'internet');
    assert.equal(principalName(PUBLIC), 'Anyone on the internet');
    assert.equal(principalName(DEFAULT), 'All users of this server');
    assert.equal(principalName(person('a@x.test', { cn: 'Ana' })), 'Ana');
    assert.equal(principalName({ uid: 'z', userClass: 'normal-user' }), 'z');
  });
});

describe('exposureOf', () => {
  it('stays quiet for people and for empty public entries', () => {
    assert.deepEqual(exposureOf('mail', person('a@x.test'), { userCanReadMails: 1 }), { audience: null, risk: 'none', text: '' });
    assert.equal(exposureOf('mail', ANYONE, {}).risk, 'none');
    assert.equal(exposureOf('calendar', PUBLIC, cal('None')).risk, 'none');
  });

  it('warns about anything for the internet', () => {
    const open = exposureOf('calendar', PUBLIC, cal('Viewer'));
    assert.equal(open.risk, 'warning');
    assert.equal(open.audience, 'internet');
    assert.match(open.text, /Anyone on the internet/);
    assert.equal(exposureChip(open).id, 'open-internet');
    assert.match(exposureOf('contact', PUBLIC, { canViewObjects: 1, canEditObjects: 1 }).text, /change this address book/);
  });

  it('warns when all users can read mail or cards or change anything', () => {
    assert.equal(exposureOf('mail', ANYONE, { userCanReadMails: 1 }).risk, 'warning');
    assert.equal(exposureChip(exposureOf('mail', ANYONE, { userCanReadMails: 1 })).id, 'open-everyone');
    assert.equal(exposureOf('contact', DEFAULT, { canViewObjects: 1 }).risk, 'warning');
    assert.equal(exposureOf('calendar', DEFAULT, cal('Viewer', 'None', 'None', { canCreateObjects: 1 })).risk, 'warning');
  });

  it('treats times only and the public events view as information, not a warning', () => {
    const times = exposureOf('calendar', DEFAULT, cal('DAndTViewer', 'DAndTViewer', 'DAndTViewer'));
    assert.equal(times.risk, 'info');
    assert.equal(exposureChip(times), null);
    assert.equal(exposureOf('calendar', DEFAULT, cal('Viewer', 'DAndTViewer', 'DAndTViewer')).risk, 'info');
    assert.equal(exposureOf('calendar', DEFAULT, cal('Viewer', 'Viewer', 'None')).risk, 'warning');
    assert.match(exposureOf('calendar', DEFAULT, cal('Viewer', 'Viewer', 'None')).text, /private or confidential/);
  });
});

function tree() {
  const folder = (path, name, extra = {}) => ({ path, type: 'folder', name, flags: [], subscribed: false, children: [], ...extra });
  return buildFolderTree('0', {
    mailboxes: [
      folder('INBOX', 'INBOX', { type: 'inbox', subscribed: true }),
      folder('Projects', 'Projects', { subscribed: true, children: [folder('Projects/Astral', 'Astral', { subscribed: true })] }),
      folder('Archive', 'Archive', { flags: ['noselect'] }),
      folder('Other Users', 'Other users', {
        type: 'otherUsers',
        flags: ['noselect'],
        children: [
          folder('Other Users/alice@x.test', 'Alice Archer', {
            type: 'additional',
            flags: ['noselect'],
            children: [
              folder('Other Users/alice@x.test/INBOX', 'INBOX', { subscribed: true }),
              folder('Other Users/alice@x.test/Team', 'Team', { children: [folder('Other Users/alice@x.test/Team/Plans', 'Plans')] }),
              folder('Other Users/alice@x.test/Drop', 'Drop', { type: 'dropbox', flags: ['noselect'] }),
              folder('Other Users/alice@x.test/Hidden', 'Hidden', { flags: ['noselect'] }),
            ],
          }),
          folder('Other Users/empty@x.test', 'Empty Person', { type: 'additional', flags: ['noselect'] }),
        ],
      }),
      folder('Shared', 'Shared', { type: 'shared', flags: ['noselect'], children: [folder('Shared/Helpdesk', 'Helpdesk', { subscribed: true })] }),
    ],
  });
}

describe('collectSharedMailboxes', () => {
  it('groups folders by the person who shared them', () => {
    const groups = collectSharedMailboxes(tree(), { showSubscribedOnly: false });
    assert.deepEqual(groups.map((group) => group.label), ['Alice Archer', 'Shared']);
    const alice = groups[0];
    assert.equal(alice.owner, true);
    assert.deepEqual(alice.folders.map((folder) => folder.label), ['INBOX', 'Team', 'Team / Plans', 'Drop', 'Hidden']);
    assert.equal(alice.subscribed, 1);
    assert.equal(alice.pending, 2, 'dropbox and unreadable folders cannot be subscribed to, so they are not pending');
    assert.equal(groups[1].owner, false);
    assert.equal(groups[1].folders[0].label, 'Helpdesk');
  });

  it('says what each folder is and which chips apply', () => {
    const [alice] = collectSharedMailboxes(tree(), { showSubscribedOnly: false });
    const by = Object.fromEntries(alice.folders.map((folder) => [folder.label, folder]));
    assert.deepEqual(by.INBOX.chips.map((chip) => chip.id), ['active']);
    assert.deepEqual(by.Team.chips.map((chip) => chip.id), ['pending']);
    assert.deepEqual(by.Drop.chips.map((chip) => chip.id), ['add-only']);
    assert.deepEqual(by.Hidden.chips.map((chip) => chip.id), ['unreadable']);
    assert.equal(by.Team.canOpen, true);
    assert.equal(by.Drop.canOpen, false);
    assert.equal(by.Hidden.canSubscribe, false);
  });

  it('knows which folders reach the sidebar', () => {
    const subscribedOnly = collectSharedMailboxes(tree(), { showSubscribedOnly: true })[0];
    assert.deepEqual(subscribedOnly.folders.filter((folder) => folder.inSidebar).map((folder) => folder.label), ['INBOX']);
    const everything = collectSharedMailboxes(tree(), { showSubscribedOnly: false })[0];
    assert.ok(everything.folders.every((folder) => folder.inSidebar));
  });

  it('gives nothing for a mailbox without shared roots', () => {
    assert.deepEqual(collectSharedMailboxes(tree().filter((node) => node.type !== 'otherUsers' && node.type !== 'shared'), { showSubscribedOnly: false }), []);
  });
});

describe('ownMailFolders', () => {
  it('keeps the readable folders of the personal namespace', () => {
    assert.deepEqual(ownMailFolders(tree()).map((node) => node.path), ['INBOX', 'Projects', 'Projects/Astral']);
  });
});

describe('buildScanTargets', () => {
  const calendars = { own: [{ id: 'personal', name: 'Personal' }, { id: 'work', name: 'Work' }] };
  const books = [{ id: 'personal', name: 'Personal Address Book', isOwned: true }, { id: 'alice_personal', name: 'Alice', isOwned: false }, { id: 'gal', name: 'GAL', isOwned: false }];

  it('lists calendars, then address books, then mail folders, own ones only', () => {
    const targets = buildScanTargets({ roots: tree(), calendars, books });
    assert.deepEqual(targets.map((target) => target.key), ['calendar:personal', 'calendar:work', 'contact:personal', 'mail:INBOX', 'mail:Projects', 'mail:Projects/Astral']);
    assert.equal(targets.at(-1).name, 'Projects / Astral');
    assert.equal(targets.at(-1).accountId, '0');
  });

  it('skips a source that failed to load', () => {
    assert.deepEqual(buildScanTargets({ roots: null, calendars, books: null }).map((target) => target.kind), ['calendar', 'calendar']);
    assert.deepEqual(buildScanTargets({ roots: null, calendars: null, books: null }), []);
  });
});

describe('shared calendars and address books', () => {
  it('words a calendar subscription from the two rights SOGo reports', () => {
    const base = { id: 'c1', name: 'Team', owner: 'bob@x.test', color: '#111111', active: true, canCreate: false, canErase: false };
    assert.deepEqual(describeSharedCalendar(base).chips.map((chip) => chip.id), ['active', 'read-only']);
    assert.deepEqual(describeSharedCalendar({ ...base, canCreate: true, canErase: true }).chips.map((chip) => chip.id), ['active', 'can-edit', 'can-delete']);
    assert.deepEqual(describeSharedCalendar({ ...base, active: false }).chips.map((chip) => chip.id), ['not-shown', 'read-only']);
  });

  it('words an address book subscription', () => {
    const base = { id: 'b1', name: 'Clients', owner: 'bob@x.test', can: { create: false, edit: false, erase: false } };
    assert.deepEqual(describeSharedBook(base).chips.map((chip) => chip.id), ['active', 'read-only']);
    assert.deepEqual(describeSharedBook({ ...base, can: { create: false, edit: true, erase: true } }).chips.map((chip) => chip.id), ['active', 'can-edit', 'can-delete']);
  });
});

describe('buildDelegation', () => {
  const prefs = {
    defaults: {
      SOGoMailShowSubscribedFoldersOnly: 1,
      AuxiliaryMailAccounts: [{
        delegates: [{ uid: 'alice@x.test', cn: 'Alice', c_email: 'alice@x.test' }, { uid: 'bob@x.test' }],
        identities: [
          { email: 'me@x.test', fullName: 'Me' },
          { email: 'alias@x.test', fullName: 'Me', isReadOnly: true },
          { email: 'boss@x.test', fullName: 'The Boss', isReadOnly: true },
        ],
      }],
    },
    settings: { Mail: { DelegateFrom: ['boss@x.test', 'boss@x.test', ''] } },
  };

  it('lists delegates, delegators and the addresses delegation added', () => {
    const result = buildDelegation(prefs, ['me@x.test', 'ALIAS@x.test']);
    assert.deepEqual(result.delegates, [{ uid: 'alice@x.test', name: 'Alice', email: 'alice@x.test' }, { uid: 'bob@x.test', name: 'bob@x.test', email: '' }]);
    assert.deepEqual(result.delegators, ['boss@x.test']);
    assert.deepEqual(result.delegatorAddresses, [{ name: 'The Boss', email: 'boss@x.test' }]);
  });

  it('reports nothing when SOGo reports nothing', () => {
    const result = buildDelegation({ defaults: {}, settings: {} }, []);
    assert.deepEqual(result, { delegates: [], delegators: [], delegatorAddresses: [] });
  });

  it('does not guess delegator addresses when nobody delegates to the user', () => {
    const result = buildDelegation({ defaults: prefs.defaults, settings: { Mail: {} } }, ['me@x.test']);
    assert.deepEqual(result.delegatorAddresses, []);
  });

  it('reads the show-subscribed-only preference', () => {
    assert.equal(subscribedOnly(prefs), true);
    assert.equal(subscribedOnly({ defaults: { SOGoMailShowSubscribedFoldersOnly: 0 } }), false);
    assert.equal(subscribedOnly({ defaults: { SOGoMailShowSubscribedFoldersOnly: true } }), true);
    assert.equal(subscribedOnly({ defaults: {} }), false);
  });
});

function acls(...users) {
  return { users: Object.fromEntries(users.map((user) => [user.uid, user])) };
}

function loaders(aclsByKey, rightsByKey, log = []) {
  return {
    acls: async (target) => {
      log.push(`acls ${target.key}`);
      const value = aclsByKey[target.key];
      if (value instanceof Error) throw value;
      return value ?? acls(ANYONE);
    },
    rights: async (target, uid) => {
      log.push(`rights ${target.key} ${uid}`);
      const value = rightsByKey[`${target.key} ${uid}`];
      if (value instanceof Error) throw value;
      return value ?? {};
    },
  };
}

const T = (key, kind = 'mail') => ({ key, kind, name: key.split(':')[1] });

describe('runScan', () => {
  it('asks one request at a time and pauses between them', async () => {
    const log = [];
    const sleeps = [];
    const run = await runScan({
      targets: [T('mail:INBOX'), T('calendar:work', 'calendar')],
      loaders: loaders({ 'mail:INBOX': acls(person('a@x.test'), ANYONE) }, { 'mail:INBOX a@x.test': { userCanReadMails: 1 } }, log),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    assert.deepEqual(log, ['acls mail:INBOX', 'rights mail:INBOX a@x.test', 'rights mail:INBOX anyone', 'acls calendar:work', 'rights calendar:work anyone']);
    assert.equal(run.requests, 5);
    assert.equal(sleeps.length, 4, 'a pause before every request except the first');
    assert.ok(sleeps.every((ms) => ms === SCAN_LIMITS.pauseMs));
    assert.equal(run.stopped, '');
    assert.deepEqual(run.records.map((record) => record.state), ['ok', 'ok']);
  });

  it('attaches rights, summaries and exposure to the entries', async () => {
    const { records } = await runScan({
      targets: [T('mail:INBOX')],
      loaders: loaders({ 'mail:INBOX': acls(person('a@x.test'), ANYONE) }, { 'mail:INBOX a@x.test': { userCanReadMails: 1 }, 'mail:INBOX anyone': { userCanReadMails: 1 } }),
      sleep: NO_SLEEP,
    });
    const [record] = records;
    const entry = record.entries.find((item) => item.uid === 'a@x.test');
    assert.deepEqual(entry.summary.chips.map((chip) => chip.id), ['read-only']);
    assert.equal(entry.exposure.risk, 'none');
    const everyone = record.entries.find((item) => item.uid === 'anyone');
    assert.equal(everyone.exposure.risk, 'warning');
    assert.equal(sharingEntries(record).length, 2);
  });

  it('does not ask for the rights of people who left the directory', async () => {
    const log = [];
    const { records } = await runScan({ targets: [T('mail:INBOX')], loaders: loaders({ 'mail:INBOX': acls({ uid: 'gone@x.test', userClass: 'normal-user', inactive: true }) }, {}, log), sleep: NO_SLEEP });
    assert.deepEqual(log, ['acls mail:INBOX']);
    assert.equal(records[0].entries[0].inactive, true);
    assert.equal(records[0].entries[0].rights, null);
  });

  it('keeps going when one rights request fails and says which entry', async () => {
    const { records } = await runScan({
      targets: [T('mail:INBOX')],
      loaders: loaders({ 'mail:INBOX': acls(person('a@x.test'), person('b@x.test')) }, { 'mail:INBOX a@x.test': new Error('Forbidden'), 'mail:INBOX b@x.test': { userCanReadMails: 1 } }),
      sleep: NO_SLEEP,
    });
    const [first, second] = records[0].entries;
    assert.equal(first.rightsError, 'Forbidden');
    assert.equal(first.rights, null);
    assert.equal(first.summary, null);
    assert.equal(second.rightsError, '');
    assert.equal(second.rights.userCanReadMails, 1);
  });

  it('records a folder whose acls could not be read and carries on', async () => {
    const { records, stopped } = await runScan({ targets: [T('mail:A'), T('mail:B')], loaders: loaders({ 'mail:A': new Error('Not allowed') }, {}), sleep: NO_SLEEP });
    assert.deepEqual(records.map((record) => record.state), ['error', 'ok']);
    assert.equal(records[0].error, 'Not allowed');
    assert.equal(stopped, '');
  });

  it('gives up after several failures in a row', async () => {
    const failing = Object.fromEntries(['A', 'B', 'C', 'D'].map((name) => [`mail:${name}`, new Error('down')]));
    const log = [];
    const { records, stopped } = await runScan({ targets: ['A', 'B', 'C', 'D', 'E', 'F'].map((name) => T(`mail:${name}`)), loaders: loaders(failing, {}, log), sleep: NO_SLEEP });
    assert.equal(stopped, 'errors');
    assert.equal(log.length, 4);
    assert.deepEqual(records.map((record) => record.state), ['error', 'error', 'error', 'error', 'skipped', 'skipped']);
  });

  it('a success resets the failure streak', async () => {
    const results = { 'mail:A': new Error('x'), 'mail:B': new Error('x'), 'mail:C': new Error('x') };
    const targets = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((name) => T(`mail:${name}`));
    results['mail:E'] = new Error('x');
    results['mail:F'] = new Error('x');
    const { stopped } = await runScan({ targets, loaders: loaders(results, {}), sleep: NO_SLEEP });
    assert.equal(stopped, '');
  });

  it('stops at the request budget and says so', async () => {
    const log = [];
    const { records, stopped, requests } = await runScan({
      targets: ['A', 'B', 'C', 'D'].map((name) => T(`mail:${name}`)),
      loaders: loaders({}, {}, log),
      limits: { maxRequests: 5, pauseMs: 0, maxFailuresInRow: 4 },
      sleep: NO_SLEEP,
    });
    assert.equal(stopped, 'limit');
    assert.ok(requests <= 5);
    assert.equal(log.length, requests);
    assert.deepEqual(records.map((record) => record.state), ['ok', 'ok', 'ok', 'skipped']);
    assert.match(records[2].entries[0].rightsError, /request limit/);
  });

  it('marks rights it could not afford instead of showing them as empty', async () => {
    const { records } = await runScan({
      targets: [T('mail:A')],
      loaders: loaders({ 'mail:A': acls(person('a@x.test'), person('b@x.test')) }, { 'mail:A a@x.test': { userCanReadMails: 1 } }),
      limits: { maxRequests: 2, pauseMs: 0, maxFailuresInRow: 4 },
      sleep: NO_SLEEP,
    });
    const [first, second] = records[0].entries;
    assert.equal(first.rights.userCanReadMails, 1);
    assert.match(second.rightsError, /request limit/);
  });

  it('can be cancelled between requests', async () => {
    const controller = new AbortController();
    const log = [];
    const base = loaders({}, {}, log);
    const { records, stopped } = await runScan({
      targets: ['A', 'B', 'C'].map((name) => T(`mail:${name}`)),
      loaders: { ...base, rights: async (...args) => { controller.abort(); return base.rights(...args); } },
      signal: controller.signal,
      sleep: NO_SLEEP,
    });
    assert.equal(stopped, 'cancelled');
    assert.deepEqual(records.map((record) => record.state), ['ok', 'skipped', 'skipped']);
    assert.equal(log.filter((line) => line.startsWith('acls')).length, 1);
  });

  it('reports progress', async () => {
    const seen = [];
    await runScan({ targets: [T('mail:A'), T('mail:B')], loaders: loaders({}, {}), onProgress: (progress) => seen.push(progress), sleep: NO_SLEEP });
    assert.deepEqual(seen.map((progress) => [progress.done, progress.total, progress.name]), [[0, 2, 'A'], [1, 2, 'B'], [2, 2, '']]);
  });

  it('accepts acls as an array too', async () => {
    const { records } = await runScan({ targets: [T('mail:A')], loaders: loaders({ 'mail:A': { users: [person('a@x.test')] } }, {}), sleep: NO_SLEEP });
    assert.deepEqual(records[0].entries.map((entry) => entry.uid), ['a@x.test']);
  });
});

function record(key, kind, entries) {
  const users = entries.map(([user]) => user);
  const fetched = new Map(entries.map(([user, rights]) => [user.uid, rights === null ? { error: 'failed' } : { rights }]));
  return buildRecord({ key, kind, name: key.split(':')[1] }, users, fetched);
}

describe('summarizeScan', () => {
  const records = [
    record('mail:INBOX', 'mail', [[person('a@x.test'), { userCanReadMails: 1 }], [ANYONE, {}]]),
    record('mail:Projects', 'mail', [[person('a@x.test'), { userCanReadMails: 1, userCanWriteMails: 1 }], [person('b@x.test'), { userCanViewFolder: 1 }], [ANYONE, { userCanReadMails: 1 }]]),
    record('mail:Quiet', 'mail', [[ANYONE, {}]]),
    record('calendar:work', 'calendar', [[DEFAULT, cal('Viewer', 'DAndTViewer', 'DAndTViewer')], [PUBLIC, cal('None')], [person('c@x.test'), cal('Modifier')]]),
    record('contact:book', 'contact', [[PUBLIC, { canViewObjects: 1 }]]),
    { key: 'mail:Bad', kind: 'mail', name: 'Bad', state: 'error', error: 'nope', entries: [] },
    { key: 'mail:Late', kind: 'mail', name: 'Late', state: 'skipped', error: '', entries: [] },
  ];

  it('counts shared, quiet, failed and skipped folders', () => {
    const summary = summarizeScan(records);
    assert.equal(summary.shared.length, 4);
    assert.equal(summary.notShared, 1);
    assert.equal(summary.failed.length, 1);
    assert.equal(summary.skipped, 1);
  });

  it('puts folders with warnings first, then by kind and name', () => {
    assert.deepEqual(summarizeScan(records).shared.map((item) => item.key), ['contact:book', 'mail:Projects', 'calendar:work', 'mail:INBOX']);
  });

  it('collects the warnings and counts people across folders', () => {
    const summary = summarizeScan(records);
    assert.deepEqual(summary.warnings.map((item) => `${item.record.key} ${item.entry.uid}`), ['contact:book anonymous', 'mail:Projects anyone']);
    assert.deepEqual(summary.people.map((item) => [item.uid, item.count]), [['a@x.test', 2], ['b@x.test', 1], ['c@x.test', 1]]);
  });

  it('does not count an empty public entry as sharing', () => {
    const quiet = records.find((item) => item.key === 'mail:Quiet');
    assert.deepEqual(sharingEntries(quiet), []);
  });

  it('does not count public grants that only match the usual server defaults, but still shows them', () => {
    const defaults = record('calendar:plain', 'calendar', [[DEFAULT, cal('Viewer', 'DAndTViewer', 'DAndTViewer')], [PUBLIC, cal('None')]]);
    assert.deepEqual(sharingEntries(defaults), []);
    assert.deepEqual(shownEntries(defaults).map((entry) => entry.uid), ['<default>']);
    assert.equal(summarizeScan([defaults]).shared.length, 0);
    assert.equal(summarizeScan([defaults]).notShared, 1);
  });

  it('keeps a public entry whose rights failed to load, because it may be open', () => {
    const unknown = record('mail:Odd', 'mail', [[ANYONE, null]]);
    assert.equal(sharingEntries(unknown).length, 1);
    assert.equal(unknown.entries[0].rightsError, 'failed');
  });
});

describe('mailboxVisibility', () => {
  const records = [
    record('mail:INBOX', 'mail', [[person('a@x.test'), { userCanReadMails: 1 }], [person('b@x.test'), { userCanInsertMails: 1 }]]),
    record('mail:Projects', 'mail', [[person('a@x.test'), { userCanReadMails: 1 }], [ANYONE, { userCanReadMails: 1 }]]),
    record('mail:Broken', 'mail', [[person('c@x.test'), null]]),
    record('calendar:work', 'calendar', [[person('d@x.test'), cal('Viewer')]]),
  ];

  it('lists who can read, who everyone is, and what is unknown', () => {
    const result = mailboxVisibility(records);
    assert.equal(result.scannedFolders, 3);
    assert.deepEqual(result.readers.map((reader) => [reader.uid, reader.folders]), [['a@x.test', ['INBOX', 'Projects']]]);
    assert.deepEqual(result.everyone, [{ folder: 'Projects', who: 'All users of this server', canRead: true }]);
    assert.deepEqual(result.unknown, [{ folder: 'Broken', who: 'c' }]);
  });

  it('reads nothing from an empty scan', () => {
    assert.deepEqual(mailboxVisibility([]), { scannedFolders: 0, readers: [], everyone: [], unknown: [] });
  });
});

describe('wording', () => {
  it('has a chip for every status and writes no em-dashes', () => {
    for (const [id, entry] of Object.entries(STATUS)) {
      assert.equal(chipFor(id).label, entry.label);
      assert.ok(!entry.label.includes('\u2014') && !entry.help.includes('\u2014'), id);
      assert.ok(entry.help.length > 10, id);
    }
    for (const id of GUIDE_STATUSES) assert.ok(STATUS[id], id);
    assert.ok(!exposureOf('calendar', PUBLIC, cal('Viewer')).text.includes('\u2014'));
  });

  it('pluralises', () => {
    assert.equal(plural(1, 'folder'), '1 folder');
    assert.equal(plural(3, 'folder'), '3 folders');
    assert.equal(plural(0, 'person', 'people'), '0 people');
  });
});

describe('small helpers', () => {
  it('shortens a list inside a sentence', () => {
    assert.equal(shortList([]), '');
    assert.equal(shortList(['a']), 'a');
    assert.equal(shortList(['a', 'b']), 'a and b');
    assert.equal(shortList(['a', 'b', 'c']), 'a, b and c');
    assert.equal(shortList(['a', 'b', 'c', 'd', 'e']), 'a, b, c and 2 more');
  });

  it('keeps the earlier result for folders a cut-short scan did not reach', () => {
    const before = [{ key: 'mail:A', state: 'ok', marker: 'old A' }, { key: 'mail:B', state: 'ok', marker: 'old B' }];
    const next = [{ key: 'mail:A', state: 'ok', marker: 'new A' }, { key: 'mail:B', state: 'skipped' }, { key: 'mail:C', state: 'skipped' }];
    assert.deepEqual(mergeRecords(before, next).map((record) => record.marker ?? record.state), ['new A', 'old B', 'skipped']);
  });
});
