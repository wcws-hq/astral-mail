import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { startFakeImap, type FakeImap, type FakeImapOptions } from '../dev/fake-mail.ts';
import { classifyReplies } from '../server/mailbox-jobs-model.ts';
import { ImapFailure, ImapFlowFiler } from '../server/schedule-imap.ts';
import { raw } from './mail-fixtures.ts';

const USER = 'alice@example.test';
const PASSWORD = 'app-password-1';
const SENT_AT = Date.UTC(2030, 0, 1, 12, 0, 0);

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

async function start(extra: Partial<FakeImapOptions> = {}): Promise<{ imap: FakeImap; access: ImapFlowFiler }> {
  const imap = await startFakeImap({ users: { [USER]: PASSWORD }, folders: ['INBOX', 'Sent', 'Drafts', 'Trash', 'Junk', 'Snoozed', 'Lists'], ...extra });
  stops.push(() => imap.close());
  const access = new ImapFlowFiler({ host: '127.0.0.1', port: imap.port, security: 'none', rejectUnauthorized: false, connectTimeoutMs: 3_000, idleTimeoutMs: 5_000 });
  return { imap, access };
}

const request = (overrides: Record<string, unknown> = {}) => ({ user: USER, password: PASSWORD, folder: 'Snoozed', destination: 'INBOX', flag: false, ...overrides });

describe('returnSnoozed over IMAP', () => {
  it('moves the message to the destination, unread, and leaves nothing behind', async () => {
    const { imap, access } = await start();
    imap.mailboxes.add('Snoozed', raw({ subject: 'Quarterly plan', messageId: '<plan@example.test>' }), { flags: ['\\Seen'] });
    imap.mailboxes.add('Snoozed', raw({ subject: 'Other', messageId: '<other@example.test>' }), { flags: ['\\Seen'] });

    assert.equal(await access.returnSnoozed(request({ messageId: '<plan@example.test>' })), 'moved');

    const inbox = imap.mailboxes.messages('INBOX');
    assert.equal(inbox.length, 1);
    assert.match(inbox[0]?.raw ?? '', /Subject: Quarterly plan/);
    assert.equal(inbox[0]?.flags.has('\\Seen'), false);
    assert.deepEqual(imap.mailboxes.messages('Snoozed').map((message) => message.uid), [2]);
  });

  it('stars the message when asked and finds it again by its Message-ID if the uid changed', async () => {
    const { imap, access } = await start();
    imap.mailboxes.add('Snoozed', raw({ subject: 'Filler', messageId: '<filler@example.test>' }));
    imap.mailboxes.add('Snoozed', raw({ subject: 'Invoice', messageId: '<invoice@example.test>' }), { flags: ['\\Seen'] });

    // The remembered uid (1) is a different message: the Message-ID decides.
    assert.equal(await access.returnSnoozed(request({ messageId: '<invoice@example.test>', uid: 1, flag: true })), 'moved');

    const [moved] = imap.mailboxes.messages('INBOX');
    assert.match(moved?.raw ?? '', /Subject: Invoice/);
    assert.deepEqual([...(moved?.flags ?? [])], ['\\Flagged']);
    assert.equal(imap.mailboxes.messages('Snoozed').length, 1);
  });

  it('uses the uid when the message has no Message-ID', async () => {
    const { imap, access } = await start();
    imap.mailboxes.add('Snoozed', raw({ subject: 'One', messageId: '<one@example.test>' }));
    imap.mailboxes.add('Snoozed', raw({ subject: 'Two', messageId: '<two@example.test>' }));

    assert.equal(await access.returnSnoozed(request({ uid: 2 })), 'moved');
    assert.match(imap.mailboxes.messages('INBOX')[0]?.raw ?? '', /Subject: Two/);
    assert.equal(await access.returnSnoozed(request({ uid: 99 })), 'missing');
  });

  it('reports a message that is no longer in the Snoozed folder as missing, and a repeat moves nothing twice', async () => {
    const { imap, access } = await start();
    imap.mailboxes.add('Snoozed', raw({ subject: 'Once', messageId: '<once@example.test>' }));
    assert.equal(await access.returnSnoozed(request({ messageId: '<once@example.test>' })), 'moved');
    assert.equal(await access.returnSnoozed(request({ messageId: '<once@example.test>' })), 'missing');
    assert.equal(imap.mailboxes.messages('INBOX').length, 1);
    assert.equal(await access.returnSnoozed(request()), 'missing');
  });

  it('returns to the inbox when the original folder is gone', async () => {
    const { imap, access } = await start();
    imap.mailboxes.add('Snoozed', raw({ subject: 'Lost folder', messageId: '<lost@example.test>' }));
    assert.equal(await access.returnSnoozed(request({ messageId: '<lost@example.test>', destination: 'Projects/Deleted' })), 'moved');
    assert.equal(imap.mailboxes.messages('INBOX').length, 1);
  });

  it('puts the message in the folder it came from', async () => {
    const { imap, access } = await start();
    imap.mailboxes.add('Snoozed', raw({ subject: 'List mail', messageId: '<list@example.test>' }));
    assert.equal(await access.returnSnoozed(request({ messageId: '<list@example.test>', destination: 'Lists' })), 'moved');
    assert.equal(imap.mailboxes.messages('Lists').length, 1);
    assert.equal(imap.mailboxes.messages('INBOX').length, 0);
  });

  it('fails with no_folder when the Snoozed folder does not exist', async () => {
    const { access } = await start({ folders: ['INBOX'] });
    await assert.rejects(access.returnSnoozed(request({ messageId: '<x@example.test>' })), (error: unknown) => error instanceof ImapFailure && error.kind === 'no_folder');
  });

  it('fails with auth when the mail server refuses the app password', async () => {
    const { access } = await start();
    await assert.rejects(access.returnSnoozed(request({ password: 'wrong', messageId: '<x@example.test>' })), (error: unknown) => error instanceof ImapFailure && error.kind === 'auth');
  });

  it('fails without losing the message when the connection drops during the move, and succeeds on the next try', async () => {
    let drop = true;
    const { imap, access } = await start({ dropAtCommand: (line) => drop && /UID (MOVE|COPY)/i.test(line) });
    imap.mailboxes.add('Snoozed', raw({ subject: 'Flaky', messageId: '<flaky@example.test>' }));

    await assert.rejects(access.returnSnoozed(request({ messageId: '<flaky@example.test>' })), (error: unknown) => error instanceof ImapFailure && error.kind === 'failed');
    assert.equal(imap.mailboxes.messages('Snoozed').length, 1);
    assert.equal(imap.mailboxes.messages('INBOX').length, 0);

    drop = false;
    assert.equal(await access.returnSnoozed(request({ messageId: '<flaky@example.test>' })), 'moved');
    assert.equal(imap.mailboxes.messages('INBOX').length, 1);
  });
});

describe('findReplies over IMAP', () => {
  const sent = { messageId: '<sent-1@example.test>', recipients: ['bob@example.test'], subject: 'Project timeline', sentAt: SENT_AT };
  const search = (overrides: Record<string, unknown> = {}) => ({
    user: USER,
    password: PASSWORD,
    since: SENT_AT,
    messageId: sent.messageId,
    recipients: sent.recipients,
    subject: sent.subject,
    skipFolders: ['Snoozed'],
    ...overrides,
  });
  const inbox = { internalDate: new Date(SENT_AT + 3_600_000) };

  it('finds a reply through In-Reply-To', async () => {
    const { imap, access } = await start();
    imap.mailboxes.add('INBOX', raw({ from: 'carol@example.test', subject: 'Unrelated', messageId: '<noise@example.test>' }), inbox);
    imap.mailboxes.add('INBOX', raw({ from: 'carol@example.test', subject: 'Totally different words', messageId: '<reply@example.test>', inReplyTo: sent.messageId }), inbox);

    const candidates = await access.findReplies(search());
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0]?.messageId, '<reply@example.test>');
    assert.equal(candidates[0]?.inReplyTo, sent.messageId);
    assert.deepEqual(classifyReplies(candidates, sent), { kind: 'thread' });
  });

  it('finds a reply through References, and reads the whole chain', async () => {
    const { imap, access } = await start();
    imap.mailboxes.add('INBOX', raw({ from: 'dave@example.test', subject: 'Re: Re: other thread', messageId: '<late@example.test>', inReplyTo: '<mid@example.test>', references: `<root@example.test> <mid@example.test> ${sent.messageId}` }), inbox);

    const candidates = await access.findReplies(search());
    assert.deepEqual(candidates[0]?.references, ['<root@example.test>', '<mid@example.test>', sent.messageId]);
    assert.deepEqual(classifyReplies(candidates, sent), { kind: 'thread' });
  });

  it('finds a message from a recipient with the same subject and no threading headers, but only as a possible reply', async () => {
    const { imap, access } = await start();
    imap.mailboxes.add('INBOX', raw({ subject: 'RE: Project timeline', messageId: '<manual@example.test>' }), inbox);

    const candidates = await access.findReplies(search({ messageId: undefined }));
    assert.equal(candidates.length, 1);
    assert.deepEqual(classifyReplies(candidates, { ...sent, messageId: undefined }), { kind: 'possible', from: 'bob@example.test' });
  });

  it('reads only the first 64 KiB of a message\'s headers, so an oversized header block cannot fill memory', async () => {
    const { imap, access } = await start();
    // The threading header sits after 300 KB of padding: beyond what is read. The message itself is still found by the server's search.
    imap.mailboxes.add('INBOX', raw({ from: 'carol@example.test', subject: 'Re: Project timeline', messageId: '<big@example.test>', padding: 300_000, references: sent.messageId }), inbox);
    imap.mailboxes.add('INBOX', raw({ from: 'carol@example.test', subject: 'Re: Project timeline', messageId: '<small@example.test>', references: sent.messageId }), inbox);

    const candidates = await access.findReplies(search());
    assert.equal(candidates.length, 2);
    assert.deepEqual(candidates.find((candidate) => candidate.messageId === '<big@example.test>')?.references, [], 'the cut-off header was not read');
    assert.deepEqual(candidates.find((candidate) => candidate.messageId === '<small@example.test>')?.references, [sent.messageId]);
  });

  it('looks beyond the inbox, but not into Sent, Drafts, Trash, Junk or the Snoozed folder', async () => {
    const { imap, access } = await start();
    const reply = (id: string) => raw({ subject: 'Re: Project timeline', messageId: id, inReplyTo: sent.messageId });
    imap.mailboxes.add('Lists', reply('<in-lists@example.test>'), inbox);
    for (const folder of ['Sent', 'Drafts', 'Trash', 'Junk', 'Snoozed']) imap.mailboxes.add(folder, reply(`<in-${folder.toLowerCase()}@example.test>`), inbox);

    const candidates = await access.findReplies(search());
    assert.deepEqual(candidates.map((candidate) => candidate.messageId), ['<in-lists@example.test>']);
  });

  it('ignores messages that arrived before the day the message was sent', async () => {
    const { imap, access } = await start();
    imap.mailboxes.add('INBOX', raw({ subject: 'Re: Project timeline', messageId: '<old@example.test>', inReplyTo: sent.messageId }), { internalDate: new Date(SENT_AT - 5 * 86_400_000) });
    assert.deepEqual(await access.findReplies(search()), []);
  });

  it('returns nothing to match on when there is neither a Message-ID nor a subject', async () => {
    const { access } = await start();
    assert.deepEqual(await access.findReplies(search({ messageId: undefined, subject: 'Re:' })), []);
  });

  it('fails when a folder cannot be searched, never reporting "no reply" from a partial look', async () => {
    const { imap, access } = await start({ dropAtCommand: (line) => /UID SEARCH/i.test(line) });
    imap.mailboxes.add('INBOX', raw({ subject: 'x', messageId: '<x@example.test>' }), inbox);
    await assert.rejects(access.findReplies(search()), (error: unknown) => error instanceof ImapFailure && error.kind === 'failed');
  });
});
