import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addRecipients, collectIdentities, fingerprint, mailtoPrefill, pickIdentity, replyCaretOffset, savePayload, signatureApplies, stripHtmlWrappers, swapSignature, validateForSend } from '../../web/js/views/mail/compose-model.js';
import {
  applySpecialMailboxes,
  buildFolderTree,
  describeQuota,
  findArchive,
  findByType,
  flattenTree,
  moveTargets,
  orderRoots,
  parentChoices,
  refreshIntervalMs,
  unseenTargets,
} from '../../web/js/views/mail/folders.js';
import { addressLabel, formatAddress, intersectViews, isValidEmail, parseAddress, parseHeaderRows, parseLabels, parseUidList, splitAddressList, visibleEntries } from '../../web/js/views/mail/messages.js';
import { asCssIdentifier, destinationFolder, isAttachmentProxyUrl, mailboxId, mailboxSegments, messageSegments, toProxyUrl } from '../../web/js/views/mail/paths.js';
import { collectParts, imipBody, imipSegments, parseInvitation } from '../../web/js/views/mail/parts.js';
import { ATTACHMENT_FILTER, cleanBody, cleanCutoff, defaultScope, deleteBody, filterRequests, flagBody, rightsBody, searchFilters, sortFromSettings, transferBody, viewBody } from '../../web/js/views/mail/query.js';
import { folderSegments, parseMailRoute } from '../../web/js/views/mail/route.js';
import { blockedSource, classifyUrlValue, cleanCss, frameCsp, frameDocument, heldAttributeTarget, holdUnsafeAttributes, isRemoteUrl, plainTextToHtml, remoteAllowedByPreference } from '../../web/js/views/mail/sanitize.js';
import { suggestionsFrom } from '../../web/js/views/mail/recipients.js';

const PAYLOAD = {
  mailboxes: [
    { path: 'Trash', type: 'trash', name: 'Trash', flags: [], subscribed: true, children: [] },
    { path: 'INBOX', type: 'inbox', name: 'INBOX', flags: [], subscribed: true, children: [] },
    { path: 'Sent', type: 'sent', name: 'Sent', flags: [], subscribed: true, children: [] },
    { path: 'Archive', type: 'folder', name: 'Archive', flags: [], subscribed: true, children: [] },
    { path: 'Drafts', type: 'folder', name: 'Drafts', flags: [], subscribed: true, children: [] },
    {
      path: 'Projects',
      type: 'folder',
      name: 'Projects',
      flags: [],
      subscribed: true,
      children: [{ path: 'Projects/My Team', type: 'folder', name: 'My Team', flags: ['noinferiors'], subscribed: false, children: [] }],
    },
    { path: 'Shared', type: 'additional', name: 'Shared', flags: ['noselect'], subscribed: true, children: [] },
  ],
};

describe('paths', () => {
  it('escapes folder names like SOGo does', () => {
    assert.equal(asCssIdentifier('My Folder'), 'My_SP_Folder');
    assert.equal(asCssIdentifier('a.b_c'), 'a_D_b_U_c');
    assert.equal(asCssIdentifier('R&D+Ops'), 'R_AM_D_P_Ops');
    assert.equal(asCssIdentifier('2026'), '_2026');
    assert.equal(asCssIdentifier('Caf\u00e9'), 'Caf');
  });

  it('builds mailbox and message paths', () => {
    assert.equal(mailboxId('0', 'INBOX/Sub Folder'), '0/folderINBOX/folderSub_SP_Folder');
    assert.deepEqual(mailboxSegments(2, 'INBOX'), ['2', 'folderINBOX']);
    assert.deepEqual(messageSegments('0', 'Projects/My Team', 12), ['0', 'folderProjects', 'folderMy_SP_Team', '12']);
    assert.equal(destinationFolder('0', 'Archive'), '/0/folderArchive');
    assert.deepEqual(mailboxSegments('0', ''), ['0']);
  });

  it('maps SOGo generated URLs to the proxy', () => {
    const own = 'demo@example.test';
    assert.equal(toProxyUrl('https://mail.example/SOGo/so/demo%40example.test/Mail/0/folderINBOX/5/2/a%20b.png?x=1', own), '/api/sogo/me/Mail/0/folderINBOX/5/2/a%20b.png?x=1');
    assert.equal(toProxyUrl('/SOGo/so/other/Mail/0/folderINBOX/5/2/a.png', own), '/api/sogo/other/Mail/0/folderINBOX/5/2/a.png');
    assert.equal(toProxyUrl('https://elsewhere.example/img.png', own), null);
    assert.equal(toProxyUrl('not a url ::', own), null);
  });

  it('only allows message part URLs to be fetched for message content', () => {
    assert.equal(isAttachmentProxyUrl('/api/sogo/me/Mail/0/folderINBOX/5/2/photo.png'), true);
    assert.equal(isAttachmentProxyUrl('/api/sogo/me/Mail/0/folderINBOX/folderSub/5/1.2/photo.png'), true);
    assert.equal(isAttachmentProxyUrl('/api/sogo/me/Mail/0/folderINBOX/5/markMessageRead'), false);
    assert.equal(isAttachmentProxyUrl('/api/sogo/me/Mail/0/folderDrafts/newDraft1/delete'), false);
    assert.equal(isAttachmentProxyUrl('/api/sogo/me/Calendar/personal'), false);
  });
});

describe('folder tree', () => {
  const roots = orderRoots(applySpecialMailboxes(buildFolderTree('0', PAYLOAD), { Drafts: 'Drafts', Sent: 'Sent' }));

  it('builds nodes with ids and parents', () => {
    const all = flattenTree(roots, true);
    const team = all.find((node) => node.path === 'Projects/My Team');
    assert.equal(team?.id, '0/folderProjects/folderMy_SP_Team');
    assert.equal(team?.parent?.path, 'Projects');
    assert.equal(team?.subscribed, false);
  });

  it('orders special folders first and maps configured special names', () => {
    assert.deepEqual(roots.slice(0, 4).map((node) => node.type), ['inbox', 'sent', 'draft', 'trash']);
    assert.equal(findByType(roots, 'draft')?.path, 'Drafts');
  });

  it('only flattens expanded branches unless asked for all', () => {
    assert.equal(flattenTree(roots).some((node) => node.path === 'Projects/My Team'), false);
    const projects = roots.find((node) => node.path === 'Projects');
    projects.expanded = true;
    assert.equal(flattenTree(roots).some((node) => node.path === 'Projects/My Team'), true);
  });

  it('finds the Archive folder only when it exists', () => {
    assert.equal(findArchive(roots)?.path, 'Archive');
    assert.equal(findArchive(roots.filter((node) => node.path !== 'Archive')), undefined);
  });

  it('lists move targets and parent choices', () => {
    const inbox = roots[0];
    const targets = moveTargets(roots, inbox.id).map((node) => node.path);
    assert.equal(targets.includes('INBOX'), false);
    assert.equal(targets.includes('Shared'), false);
    assert.equal(targets.includes('Archive'), true);
    const projects = roots.find((node) => node.path === 'Projects');
    const parents = parentChoices(roots, projects).map((node) => node.path);
    assert.equal(parents.includes('Projects'), false);
    assert.equal(parents.includes('Projects/My Team'), false);
    assert.equal(parents.includes('Archive'), true);
  });

  it('chooses unseen count targets: the inbox first, then the folders on screen, then any that already have a count', () => {
    const inbox = flattenTree(roots, true).find((node) => node.type === 'inbox');
    inbox.unseen = 3;
    const archive = findArchive(roots);
    archive.unseen = 1;
    const projects = roots.find((node) => node.path === 'Projects');
    const team = projects.children[0];
    projects.expanded = false;
    const trees = new Map([['0', roots]]);
    const collapsed = unseenTargets(trees, false);
    assert.equal(collapsed[0], '0/folderINBOX');
    assert.equal(collapsed.includes('0/folderArchive'), true);
    assert.equal(collapsed.includes(team.id), false, 'a folder in a closed branch with no count is not asked about');
    assert.equal(collapsed.includes('0/folderShared'), false);
    projects.expanded = true;
    assert.equal(unseenTargets(trees, false).includes(team.id), true, 'opening the branch brings its folders in');
    projects.expanded = false;
    team.unseen = 2;
    assert.equal(unseenTargets(trees, false).includes(team.id), true, 'a folder that has a count keeps being refreshed');
    assert.equal(unseenTargets(trees, true).includes('0/folderShared'), false);
    assert.equal(unseenTargets(trees, true).includes('0/folderProjects'), true);
  });

  it('converts the refresh preference to milliseconds', () => {
    assert.equal(refreshIntervalMs('manually'), 0);
    assert.equal(refreshIntervalMs(undefined), 0);
    assert.equal(refreshIntervalMs('every_minute'), 60_000);
    assert.equal(refreshIntervalMs('every_5_minutes'), 300_000);
    assert.equal(refreshIntervalMs('once_per_hour'), 3_600_000);
  });

  it('describes quotas', () => {
    assert.deepEqual(describeQuota({ usedSpace: 512, maxQuota: 2048 }), { percent: 25, label: '0.5 MB of 2 MB used' });
    assert.deepEqual(describeQuota({ messagesCount: 50, maxMessages: 200 }), { percent: 25, label: '50 of 200 messages' });
    assert.equal(describeQuota(null), null);
    assert.equal(describeQuota({}), null);
  });
});

describe('route', () => {
  const known = new Set(['0:INBOX', '0:Projects/Astral', '1:INBOX', '0:Archive']);
  const isFolder = (account, path) => known.has(`${account}:${path}`);

  it('resolves folders, nested folders, messages, accounts and the starred view', () => {
    assert.deepEqual(parseMailRoute([], isFolder), { kind: 'folder', accountId: '0', path: 'INBOX' });
    assert.deepEqual(parseMailRoute(['Projects', 'Astral'], isFolder), { kind: 'folder', accountId: '0', path: 'Projects/Astral' });
    assert.deepEqual(parseMailRoute(['INBOX', '42'], isFolder), { kind: 'message', accountId: '0', path: 'INBOX', uid: 42 });
    assert.deepEqual(parseMailRoute(['@1', 'INBOX'], isFolder), { kind: 'folder', accountId: '1', path: 'INBOX' });
    assert.deepEqual(parseMailRoute(['~starred'], isFolder), { kind: 'starred' });
    assert.equal(parseMailRoute(['Nope'], isFolder).kind, 'unknown');
  });

  it('resolves the Scheduled and Reminders screens, with the item open on its own page when there is one', () => {
    assert.deepEqual(parseMailRoute(['~scheduled'], isFolder), { kind: 'scheduled', id: null });
    assert.deepEqual(parseMailRoute(['~scheduled', 'QpQz-HG_yZfL'], isFolder), { kind: 'scheduled', id: 'QpQz-HG_yZfL' });
    assert.deepEqual(parseMailRoute(['~reminders'], isFolder), { kind: 'reminders', id: null });
    assert.deepEqual(parseMailRoute(['~reminders', 'l3f9'], isFolder), { kind: 'reminders', id: 'l3f9' });
  });

  it('prefers a folder over a message when the last segment is also a folder name', () => {
    const odd = new Set(['0:INBOX', '0:INBOX/2026']);
    assert.equal(parseMailRoute(['INBOX', '2026'], (a, p) => odd.has(`${a}:${p}`)).kind, 'folder');
  });

  it('builds folder segments', () => {
    assert.deepEqual(folderSegments('0', 'INBOX/Sub'), ['INBOX', 'Sub']);
    assert.deepEqual(folderSegments('2', 'INBOX'), ['@2', 'INBOX']);
  });
});

describe('message list parsing', () => {
  const rows = [
    ['To', 'hasAttachment', 'isFlagged', 'Subject', 'From', 'isRead', 'Priority', 'RelativeDate', 'Size', 'Flags', 'uid', 'isAnswered', 'isForwarded'],
    ['', 1, 0, 'Hello', [{ name: 'Ann', email: 'ann@example.com' }], 0, { level: 1, name: 'highest' }, '10:42 AM', '3 KB', ['$label1', 'junk'], 7, 1, 0],
    [[{ name: 'Bob', email: 'bob@example.com' }], 0, 1, 'Re: Hi', '', 1, { level: 3, name: 'normal' }, 'Yesterday', '1 KB', [], 8, 0, 1],
  ];

  it('zips header rows into messages', () => {
    const [first, second] = parseHeaderRows(rows);
    assert.equal(first.uid, 7);
    assert.equal(first.read, false);
    assert.equal(first.hasAttachment, true);
    assert.equal(first.answered, true);
    assert.deepEqual(first.from, [{ name: 'Ann', email: 'ann@example.com' }]);
    assert.deepEqual(first.to, []);
    assert.equal(first.priority.level, 1);
    assert.deepEqual(first.labels, ['$label1', 'junk']);
    assert.equal(second.flagged, true);
    assert.equal(second.forwarded, true);
    assert.deepEqual(second.from, []);
  });

  it('tolerates empty or malformed tables', () => {
    assert.deepEqual(parseHeaderRows(undefined), []);
    assert.deepEqual(parseHeaderRows([['uid']]), []);
    assert.deepEqual(parseHeaderRows([['uid'], 'x']), []);
  });

  it('parses plain and threaded uid lists', () => {
    assert.deepEqual(parseUidList([5, 4], false).map((entry) => entry.uid), [5, 4]);
    const threaded = parseUidList([['uid', 'level', 'first'], [10, 0, 1], [11, 1, 0], [12, 2, 0], [20, -1, 0], [30, 0, 1], [31, 1, 0]], true);
    assert.deepEqual(threaded.map((entry) => [entry.uid, entry.first, entry.count]), [[10, true, 3], [11, false, 1], [12, false, 1], [20, false, 1], [30, true, 2], [31, false, 1]]);
  });

  it('narrows a view answer to the messages a second answer has too', () => {
    const search = { uids: [9, 7, 5, 3], threaded: false, unseenCount: 4, syncToken: 't', headers: [['uid']] };
    assert.deepEqual(intersectViews(search, { uids: [3, 4, 9] }), { ...search, uids: [9, 3] });
    assert.deepEqual(intersectViews(search, { uids: [] }).uids, []);
    // A threaded answer keeps its order and comes out flat.
    const threaded = { uids: [['uid', 'level', 'first'], [10, 0, 1], [11, 1, 0], [20, -1, 0]], threaded: 1 };
    assert.deepEqual(intersectViews(threaded, { uids: [['uid', 'level', 'first'], [20, -1, 0], [11, -1, 0]], threaded: 1 }), { uids: [11, 20], threaded: false });
  });

  it('hides replies of collapsed threads', () => {
    const entries = parseUidList([['uid', 'level', 'first'], [10, 0, 1], [11, 1, 0], [20, -1, 0], [30, 0, 1], [31, 1, 0]], true);
    assert.deepEqual(visibleEntries(entries, new Set(['10'])).map((entry) => entry.uid), [10, 20, 30, 31]);
    assert.deepEqual(visibleEntries(entries, new Set()).map((entry) => entry.uid), [10, 11, 20, 30, 31]);
  });

  it('parses label definitions', () => {
    assert.deepEqual(parseLabels({ $label1: ['Important', '#F00'], bad: 'x' }), [{ id: '$label1', name: 'Important', color: '#F00' }]);
    assert.deepEqual(parseLabels(undefined), []);
  });
});

describe('addresses', () => {
  it('splits lists outside quotes and brackets', () => {
    assert.deepEqual(splitAddressList('A <a@x.com>, b@y.com; "C, D" <c@z.com>'), ['A <a@x.com>', 'b@y.com', '"C, D" <c@z.com>']);
    assert.deepEqual(splitAddressList(''), []);
  });

  it('parses and formats single addresses', () => {
    assert.deepEqual(parseAddress('Ann Lee <ann@x.com>'), { name: 'Ann Lee', email: 'ann@x.com' });
    assert.deepEqual(parseAddress('"Lee, Ann" <ann@x.com>'), { name: 'Lee, Ann', email: 'ann@x.com' });
    assert.deepEqual(parseAddress('<ann@x.com>'), { name: '', email: 'ann@x.com' });
    assert.deepEqual(parseAddress('ann@x.com'), { name: '', email: 'ann@x.com' });
    assert.deepEqual(parseAddress('not an address'), { name: 'not an address', email: '' });
    assert.equal(formatAddress({ name: 'Lee, Ann', email: 'ann@x.com' }), '"Lee, Ann" <ann@x.com>');
    assert.equal(formatAddress({ name: '', email: 'ann@x.com' }), 'ann@x.com');
    assert.equal(addressLabel({ name: '', email: 'ann@x.com' }), 'ann@x.com');
  });

  it('validates e-mail addresses', () => {
    assert.equal(isValidEmail('a@b.co'), true);
    assert.equal(isValidEmail('a@b'), false);
    assert.equal(isValidEmail('a b@c.de'), false);
  });
});

describe('search and request bodies', () => {
  it('expands search scopes', () => {
    assert.deepEqual(searchFilters('subject_or_from', ' hi '), { filters: [{ searchBy: 'subject', searchInput: 'hi' }, { searchBy: 'from', searchInput: 'hi' }], match: 'OR' });
    assert.deepEqual(searchFilters('body', 'x'), { filters: [{ searchBy: 'body', searchInput: 'x' }], match: 'AND' });
    assert.deepEqual(searchFilters('subject', '  '), { filters: [], match: 'AND' });
    assert.equal(defaultScope('sent'), 'subject_or_to');
    assert.equal(defaultScope('inbox'), 'subject_or_from');
  });

  it('asks for a filter that must hold beside an "a or b" search on its own, because SOGo joins all filters of a request with one match', () => {
    const either = searchFilters('subject_or_from', 'hi');
    assert.deepEqual(filterRequests(either, []), [either]);
    assert.deepEqual(filterRequests(either, [ATTACHMENT_FILTER]), [either, { filters: [ATTACHMENT_FILTER], match: 'AND' }]);
    // One field, or no search at all: everything fits in one request joined with AND.
    assert.deepEqual(filterRequests(searchFilters('body', 'hi'), [ATTACHMENT_FILTER]), [{ filters: [{ searchBy: 'body', searchInput: 'hi' }, ATTACHMENT_FILTER], match: 'AND' }]);
    assert.deepEqual(filterRequests(searchFilters('subject_or_from', ''), [ATTACHMENT_FILTER]), [{ filters: [ATTACHMENT_FILTER], match: 'AND' }]);
  });

  it('builds the view body', () => {
    assert.deepEqual(viewBody({ sort: 'date', asc: false }), { sortingAttributes: { sort: 'date', asc: 0, match: 'AND' } });
    const full = viewBody({ sort: 'subject', asc: true }, { filters: [ATTACHMENT_FILTER], unseenOnly: true, flaggedOnly: true, labels: ['$label1'], dry: true, match: 'OR' });
    assert.deepEqual(full, { sortingAttributes: { sort: 'subject', asc: 1, match: 'OR', dry: 1 }, filters: [ATTACHMENT_FILTER], unseenOnly: 1, flaggedOnly: 1, labels: ['$label1'] });
  });

  it('reads the saved sort order', () => {
    assert.deepEqual(sortFromSettings({ Mail: { SortingState: ['subject', '1'] } }), { sort: 'subject', asc: true });
    assert.deepEqual(sortFromSettings({ Mail: { SortingState: ['bogus', '1'] } }), { sort: 'arrival', asc: false });
    assert.deepEqual(sortFromSettings({}), { sort: 'arrival', asc: false });
  });

  it('builds flag, move, delete, clean and rights bodies', () => {
    assert.deepEqual(flagBody([1, 2], '\\Flagged', 'add'), { msgUIDs: [1, 2], flags: '\\Flagged', operation: 'add' });
    assert.deepEqual(transferBody([1], '/0/folderArchive'), { uids: [1], folder: '/0/folderArchive' });
    assert.deepEqual(deleteBody([1], false), { uids: [1] });
    assert.deepEqual(deleteBody([1], true), { uids: [1], withoutTrash: 1 });
    assert.equal(cleanCutoff(3, new Date(2026, 10, 13)), '2026-08-13');
    assert.equal(cleanCutoff(12, new Date(2026, 0, 5)), '2025-01-05');
    assert.deepEqual(cleanBody('2026-01-01', 1, 0), { date: '2026-01-01', applyToSubfolders: true, permanentlyDelete: false, folders: [] });
    const rights = rightsBody([{ uid: 'a', rights: { userCanViewFolder: true, userCanReadMails: 0 } }]);
    assert.equal(rights[0].rights.userCanViewFolder, 1);
    assert.equal(rights[0].rights.userCanReadMails, 0);
    assert.equal(rights[0].rights.userIsAdministrator, 0);
  });
});

describe('message parts', () => {
  const tree = {
    type: 'UIxMailPartMixedViewer',
    content: [
      {
        type: 'UIxMailPartAlternativeViewer',
        preferredPart: 'text/html',
        content: [
          { type: 'UIxMailPartTextViewer', contentType: 'text/plain', content: 'plain' },
          { type: 'UIxMailPartHTMLViewer', contentType: 'text/html', content: '<p>html</p>' },
        ],
      },
      { type: 'UIxMailPartImageViewer', filename: 'a.png', size: '1 KB', viewURL: 'v', downloadURL: 'd', shouldDisplayAttachment: 1 },
      { type: 'UIxMailPartImageViewer', filename: 'hidden.png', shouldDisplayAttachment: 0 },
      { type: 'UIxMailPartLinkViewer', filename: 'b.pdf', extension: 'pdf', size: '2 KB', viewURL: 'v2', downloadURL: 'd2', shouldDisplayAttachment: 1 },
    ],
  };

  it('picks the preferred alternative and sorts leaves', () => {
    const result = collectParts(tree);
    assert.deepEqual(result.bodies, [{ kind: 'html', html: '<p>html</p>' }]);
    assert.deepEqual(result.attachments.map((entry) => [entry.kind, entry.filename]), [['image', 'a.png'], ['file', 'b.pdf']]);
  });

  it('can list attachments with images first', () => {
    const swapped = { type: 'UIxMailPartMixedViewer', content: [tree.content[3], tree.content[1]] };
    assert.deepEqual(collectParts(swapped, { attachmentsFirst: true }).attachments.map((entry) => entry.kind), ['image', 'file']);
  });

  it('reads signature and encryption status', () => {
    const signed = { type: 'UIxMailPartSignedViewer', 'supports-smime': 1, valid: 1, message: 'ok', content: [{ type: 'UIxMailPartTextViewer', content: 'x' }] };
    assert.deepEqual(collectParts(signed).signed, { valid: true, message: 'ok' });
    const encrypted = { type: 'UIxMailPartEncryptedViewer', encrypted: 1, decrypted: 0, content: [] };
    assert.deepEqual(collectParts(encrypted).encrypted, { decrypted: false });
  });

  it('reads an invitation from the iCalendar part', () => {
    const content = `<md-card sg-imip="message" sg-imip-path="3/invite.ics"><md-button ng-click="iCalendarAction('accept')">Accept</md-button><md-button ng-click="iCalendarAction('decline')">Decline</md-button><md-button ng-click="iCalendarAction('accept')">Accept</md-button><!-- <md-button ng-click="iCalendarAction('hidden')"> --><p>Organizer <a href="mailto:s@x.com">Sophie</a> has invited you.</p><div class="pseudo-input-container"><label class="pseudo-input-label">Time</label><div>Friday &amp; Saturday<br/>10:00</div></div><div class="pseudo-input-container"><label class="pseudo-input-label">Location</label><div ng-non-bindable="">Room 3</div></div></md-card>`;
    const invitation = parseInvitation({ content, participants: [{ name: 'Ann', email: 'a@x.com', partstat: 'accepted' }] });
    assert.deepEqual(invitation.actions, ['accept', 'decline']);
    assert.equal(invitation.path, '3/invite.ics');
    assert.deepEqual(invitation.fields, [{ label: 'Time', value: 'Friday & Saturday\n10:00' }, { label: 'Location', value: 'Room 3' }]);
    assert.deepEqual(invitation.notes, ['Organizer Sophie has invited you.']);
    assert.deepEqual(invitation.participants, [{ name: 'Ann', email: 'a@x.com', status: 'accepted' }]);
    assert.deepEqual(imipSegments(invitation, 'accept'), ['3', 'invite.ics', 'accept']);
    assert.equal(imipBody('accept'), undefined);
    assert.deepEqual(imipBody('delegate', 'b@x.com'), { receiveUpdates: false, delegatedTo: 'b@x.com' });
    assert.equal(parseInvitation({ content: '<p>nothing</p>' }).parseError, true);
  });
});

describe('body safety rules', () => {
  it('recognises remote URLs', () => {
    assert.equal(isRemoteUrl('https://x.test/a.png'), true);
    assert.equal(isRemoteUrl('//x.test/a.png'), true);
    assert.equal(isRemoteUrl('HTTP://x.test/a.png'), true);
    assert.equal(isRemoteUrl('data:image/png;base64,AAA'), false);
    assert.equal(isRemoteUrl('/api/sogo/me/Mail/0/x'), false);
  });

  it('blocks remote content unless allowed, and never restores plain http', () => {
    assert.equal(classifyUrlValue('src', 'https://x.test/a.png', false), 'block');
    assert.equal(classifyUrlValue('background', 'https://x.test/a.png', false), 'drop');
    assert.equal(classifyUrlValue('src', 'https://x.test/a.png', true), 'keep');
    assert.equal(classifyUrlValue('src', 'http://x.test/a.png', true), 'block');
    assert.equal(classifyUrlValue('src', 'data:image/png;base64,AAA', false), 'keep');
    assert.equal(blockedSource(), 'data:,');
  });

  it('holds SOGo unsafe-* attributes under a name the sanitiser keeps', () => {
    assert.equal(holdUnsafeAttributes('<img unsafe-src="https://x.test/a.png" alt="a"><div unsafe-style="background:url(x)">'), '<img data-held-src="https://x.test/a.png" alt="a"><div data-held-style="background:url(x)">');
    assert.equal(holdUnsafeAttributes('<p unsafe-onclick="x">unsafe-src=</p>'), '<p unsafe-onclick="x">unsafe-src=</p>');
    assert.equal(heldAttributeTarget('data-held-src'), 'src');
    assert.equal(heldAttributeTarget('DATA-HELD-STYLE'), 'style');
    assert.equal(heldAttributeTarget('data-held-onclick'), null);
    assert.equal(heldAttributeTarget('src'), null);
  });

  it('cleans CSS', () => {
    const css = '@import url(https://x.test/a.css); .a{background:url("https://x.test/p.png")} .b{background:url(data:image/png;base64,AA)} .c{background:url(/local.png)}';
    const blocked = cleanCss(css, false);
    assert.equal(blocked.blocked, 3);
    assert.equal(blocked.css.includes('x.test'), false);
    assert.equal(blocked.css.includes('local.png'), false);
    assert.equal(blocked.css.includes('url(data:image/png;base64,AA)'), true);
    const allowed = cleanCss('.a{background:url(https://x.test/p.png)} .b{background:url(http://x.test/p.png)}', true);
    assert.equal(allowed.blocked, 1);
    assert.equal(allowed.css.includes('url(https://x.test/p.png)'), true);
    assert.equal(allowed.css.includes('http://x.test'), false);
    assert.equal(cleanCss('@import "a.css"; p{}', true).css.includes('@import'), false);
  });

  it('builds a locked-down frame document', () => {
    assert.match(frameCsp(false), /img-src data:;/);
    assert.match(frameCsp(true), /img-src data: https:;/);
    assert.match(frameCsp(false), /default-src 'none'/);
    const doc = frameDocument('<p>x</p>', { allowRemote: false, paper: true });
    assert.match(doc, /Content-Security-Policy/);
    assert.match(doc, /<body><p>x<\/p><\/body>/);
    assert.equal(remoteAllowedByPreference({ SOGoMailDisplayRemoteInlineImages: 'always' }), true);
    assert.equal(remoteAllowedByPreference({ SOGoMailDisplayRemoteInlineImages: 'never' }), false);
    assert.equal(remoteAllowedByPreference(undefined), false);
  });

  it('escapes and links plain text', () => {
    assert.equal(plainTextToHtml('a <b> & "c"\nhttps://x.test/p?a=1&b=2.'), 'a &lt;b&gt; &amp; &quot;c&quot;<br><a href="https://x.test/p?a=1&amp;b=2">https://x.test/p?a=1&amp;b=2</a>.');
  });
});

describe('composer model', () => {
  const accounts = [{ id: '0', identities: [{ fullName: 'Demo', email: 'demo@x.com', signature: 'Best,<br>Demo', isDefault: true }, { email: 'sales@x.com' }, { fullName: 'No mail' }] }];
  const identities = collectIdentities(accounts);
  const demo = identities[0];
  const sales = identities[1];

  it('collects identities and picks one from a From value', () => {
    assert.equal(identities.length, 2);
    assert.equal(demo.full, 'Demo <demo@x.com>');
    assert.equal(sales.full, '<sales@x.com>');
    assert.equal(pickIdentity(identities, 'Someone <SALES@x.com>', '0'), sales);
    assert.equal(pickIdentity(identities, '', '0'), demo);
    assert.equal(pickIdentity(identities, 'zzz@q.com'), demo);
  });

  it('applies signature rules per message kind', () => {
    const defaults = { SOGoMailUseSignatureOnNew: 1, SOGoMailUseSignatureOnReply: 0, SOGoMailUseSignatureOnForward: 1 };
    assert.equal(signatureApplies('new', defaults), true);
    assert.equal(signatureApplies('reply', defaults), false);
    assert.equal(signatureApplies('replyall', defaults), false);
    assert.equal(signatureApplies('forward', defaults), true);
    assert.equal(signatureApplies('draft', defaults), false);
  });

  const withSignature = { SOGoMailUseSignatureOnNew: 1, SOGoMailUseSignatureOnReply: 1, SOGoMailUseSignatureOnForward: 1, SOGoMailSignaturePlacement: 'below', SOGoMailReplyPlacement: 'below' };
  const other = { ...sales, signature: 'Sales team' };

  it('replaces the previous signature in HTML', () => {
    const text = 'Hello<br /><br />--&nbsp;<br />Best,<br>Demo';
    assert.equal(swapSignature(text, demo, other, { html: true, kind: 'new', defaults: withSignature }), 'Hello<br /><br />--&nbsp;<br />Sales team');
  });

  it('replaces the previous signature in plain text', () => {
    const plain = { ...demo, signature: 'Best,\nDemo' };
    const next = { ...sales, signature: 'Sales team' };
    assert.equal(swapSignature('Hi\n\n-- \nBest,\nDemo', plain, next, { html: false, kind: 'new', defaults: withSignature }), 'Hi\n\n-- \nSales team');
  });

  it('appends a signature when none is present', () => {
    assert.equal(swapSignature('Hi', undefined, other, { html: false, kind: 'new', defaults: withSignature }), 'Hi\n-- \nSales team');
    assert.equal(swapSignature('Hi', undefined, other, { html: true, kind: 'new', defaults: { ...withSignature, SOGoMailSignaturePlacement: 'above' } }), 'Hi<br /><br />--&nbsp;<br />Sales team');
  });

  it('inserts the signature above the quote when both placements are above', () => {
    const quoted = '<br /><br />On Monday, Ann wrote:<br /><br /><blockquote type="cite">hi</blockquote>';
    const above = { ...withSignature, SOGoMailSignaturePlacement: 'above', SOGoMailReplyPlacement: 'above' };
    const result = swapSignature(quoted, undefined, other, { html: true, kind: 'reply', defaults: above });
    assert.ok(result.indexOf('Sales team') < result.indexOf('blockquote'));
    assert.ok(result.indexOf('Sales team') > 0);
  });

  it('leaves the text alone when signatures are disabled for this kind', () => {
    const off = { ...withSignature, SOGoMailUseSignatureOnReply: 0 };
    assert.equal(swapSignature('Hi', undefined, other, { html: false, kind: 'reply', defaults: off }), 'Hi');
  });

  it('handles regex metacharacters in signatures', () => {
    const odd = { ...demo, signature: 'Cost (approx.) $5+' };
    const text = 'Hi<br /><br />--&nbsp;<br />Cost (approx.) $5+';
    assert.equal(swapSignature(text, odd, { ...other, signature: '' }, { html: true, kind: 'new', defaults: withSignature }), 'Hi<br />');
  });

  it('strips document wrappers from HTML drafts', () => {
    assert.equal(stripHtmlWrappers('<html><head><title>t</title><meta charset="utf-8"></head><body class="x"><p>hi</p></body></html>'), '<head></head><p>hi</p>'.replace('<head></head>', '<head></head>'));
  });

  it('prefills from mailto parameters', () => {
    const params = new URLSearchParams({ to: 'a@x.com, Bob <b@x.com>', cc: 'c@x.com', subject: 'Hi', body: 'one\ntwo' });
    const html = mailtoPrefill(params, true);
    assert.deepEqual(html.to, ['a@x.com', 'Bob <b@x.com>']);
    assert.deepEqual(html.cc, ['c@x.com']);
    assert.equal(html.subject, 'Hi');
    assert.equal(html.text, 'one<br/>two');
    assert.equal(mailtoPrefill(params, false).text, 'one\ntwo');
    assert.deepEqual(mailtoPrefill(new URLSearchParams(), true), { to: [], cc: [], bcc: [], subject: '', text: '' });
    assert.equal(mailtoPrefill(new URLSearchParams({ body: '<div style="position:fixed">x</div>' }), true).text, '&lt;div style=&quot;position:fixed&quot;&gt;x&lt;/div&gt;');
  });

  it('adds recipients without duplicates and reports invalid ones', () => {
    const result = addRecipients(['Ann <ann@x.com>'], 'ANN@x.com, bob@x.com; nonsense, "Lee, C" <c@x.com>');
    assert.deepEqual(result.list, ['Ann <ann@x.com>', 'bob@x.com', '"Lee, C" <c@x.com>']);
    assert.deepEqual(result.invalid, ['nonsense']);
  });

  it('validates before sending', () => {
    const base = { from: 'a@x.com', to: ['b@x.com'], cc: [], bcc: [], subject: 's', text: '', priority: 3, receipt: false, isHTML: true, attachments: [] };
    assert.equal(validateForSend(base), null);
    assert.match(validateForSend({ ...base, to: [] }), /recipient/);
    assert.match(validateForSend({ ...base, to: ['bad'] }), /not a valid/);
    assert.match(validateForSend({ ...base, from: '' }), /from/);
    assert.equal(validateForSend({ ...base, to: [], bcc: ['c@x.com'] }), null);
  });

  it('finds where a reply below the quote starts: above the signature, else at the end', () => {
    const reply = '\n\nOn Monday, Ann wrote:\n> first\n> -- \n> her signature\n\n-- \nBest,\nDemo';
    assert.equal(replyCaretOffset(reply), reply.indexOf('\n-- \nBest'));
    assert.equal(replyCaretOffset('no signature here'), 'no signature here'.length);
    assert.equal(replyCaretOffset(''), 0);
  });

  it('builds the save payload and a change fingerprint', () => {
    const model = { from: 'a@x.com', replyTo: '', to: ['b@x.com'], cc: [], bcc: [], subject: 's', text: '<p>x</p>', priority: 1, receipt: true, isHTML: true, attachments: [{ filename: 'f.txt' }] };
    const payload = savePayload(model);
    assert.equal(payload.replyTo, undefined);
    assert.equal(payload.priority, 1);
    assert.equal(payload.receipt, true);
    assert.equal(payload.sign, false);
    assert.equal(payload.text, '<p>x</p>');
    const before = fingerprint(model);
    assert.equal(fingerprint({ ...model }), before);
    assert.notEqual(fingerprint({ ...model, subject: 'other' }), before);
    assert.notEqual(fingerprint({ ...model, attachments: [] }), before);
  });

  it('turns contact search results into one suggestion per address', () => {
    const response = { contacts: [{ c_cn: 'Noah', emails: [{ value: 'n@x.com' }, { value: 'n2@x.com' }] }, { c_givenname: 'Maya', c_sn: 'Chen', emails: [{ value: 'm@x.com' }] }, { c_cn: 'None', emails: [] }] };
    assert.deepEqual(suggestionsFrom(response).map((item) => item.text), ['Noah <n@x.com>', 'Noah <n2@x.com>', 'Maya Chen <m@x.com>']);
    assert.deepEqual(suggestionsFrom(null), []);
  });
});
