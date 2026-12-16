import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { loadPreferences } from '../../web/js/core/prefs.js';
import { loadSession } from '../../web/js/core/session.js';
import { followUpRequest } from '../../web/js/views/mail/followup-model.js';
import { checkForReply, ensureSnoozedFolder, findSentCopy, highestUid, locateInSnoozed, readMessageHeaders, returnSnoozedMessage, sentFolder } from '../../web/js/views/mail/reminders-sogo.js';
import { snoozeMessages } from '../../web/js/views/mail/snooze.js';
import { ensureLoaded, folderNode } from '../../web/js/views/mail/store.js';

const T0 = Date.UTC(2030, 0, 1, 12);
const DAY = 86_400_000;

const message = (options) =>
  [
    `From: ${options.from ?? 'bob@example.test'}`,
    'To: alice@example.test',
    `Subject: ${options.subject}`,
    ...(options.messageId ? [`Message-ID: ${options.messageId}`] : []),
    ...(options.inReplyTo ? [`In-Reply-To: ${options.inReplyTo}`] : []),
    `Date: ${new Date(options.date ?? T0).toUTCString()}`,
    '',
    `The body is never read by reminders. ${'Padding to make the message long. '.repeat(200)}`,
    '',
  ].join('\r\n');

/** SOGo behind fetch: the endpoints reminders use, over folders of messages. Every call is recorded. */
class FakeSogo {
  constructor(folders = ['INBOX', 'Sent', 'Drafts', 'Trash']) {
    this.folders = new Map(folders.map((name) => [name, { next: 1, messages: [] }]));
    this.calls = [];
    this.reminders = [];
    this.cancelled = 0;
    this.failMove = false;
    this.failRegister = false;
    this.session = { username: 'alice@example.test', csrfToken: 'token', scheduledSend: true };
  }

  add(folder, source, flags = []) {
    if (!this.folders.has(folder)) this.folders.set(folder, { next: 1, messages: [] });
    const entry = this.folders.get(folder);
    const uid = entry.next;
    entry.next += 1;
    entry.messages.push({ uid, source, flags: new Set(flags) });
    return uid;
  }

  list(folder) {
    return this.folders.get(folder).messages;
  }

  folderName(segment) {
    return [...this.folders.keys()].find((name) => `folder${name}` === segment);
  }

  json(body, status = 200) {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }

  view(folder, body) {
    const filters = body.filters ?? [];
    const matches = (entry) => {
      const header = (name) => (/^[ \t]*$/.test(name) ? '' : (new RegExp(`^${name}: (.*)$`, 'im').exec(entry.source)?.[1] ?? ''));
      const tests = filters.map((filter) => {
        if (filter.searchBy === 'date') return Date.parse(header('Date')) >= Date.parse(`${filter.searchInput}T00:00:00Z`);
        return header(filter.searchBy).toLowerCase().includes(String(filter.searchInput).toLowerCase());
      });
      if (tests.length === 0) return true;
      return body.sortingAttributes?.match === 'OR' ? tests.some(Boolean) : tests.every(Boolean);
    };
    const uids = this.list(folder).filter(matches).map((entry) => entry.uid).sort((a, b) => b - a);
    return this.json({ uids, headers: [], unseenCount: this.list(folder).filter((entry) => !entry.flags.has('seen')).length, syncToken: 'x' });
  }

  tree() {
    const type = { INBOX: 'inbox', Sent: 'sent', Drafts: 'draft', Trash: 'trash' };
    return { mailboxes: [...this.folders.keys()].map((name) => ({ path: name, name, type: type[name] ?? 'folder', children: [], flags: [], subscribed: true })) };
  }

  async handle(url, init = {}) {
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    this.calls.push({ method, url, body });
    const path = url.split('?')[0];
    if (path === '/api/auth/session') return this.json(this.session);
    if (path.endsWith('/jsonDefaults') || path.endsWith('/jsonSettings')) return this.json({});
    if (path.startsWith('/api/reminders')) return this.reminderApi(method, path, body);
    const mail = /^\/api\/sogo\/me\/Mail\/(.*)$/.exec(path)?.[1];
    if (mail === undefined) return this.json({ message: `unexpected ${url}` }, 404);
    if (mail === 'mailAccounts') return this.json([{ name: 'Primary', identities: [], specialMailboxes: { Sent: 'Sent', Drafts: 'Drafts', Trash: 'Trash' } }]);
    if (mail === 'unseenCount') return this.json({});
    if (mail === '0/view') return this.json(this.tree());
    if (mail === '0/createFolder') {
      this.folders.set(body.name, { next: 1, messages: [] });
      return this.json({});
    }
    const parts = mail.split('/');
    const folder = this.folderName(parts[1]);
    if (!folder) return this.json({ message: 'no such folder' }, 404);
    const action = parts.at(-1);
    if (parts.length === 3 && action === 'view') return this.view(folder, body);
    if (parts.length === 3 && action === 'headers') return this.json([['uid'], ...body.uids.filter((uid) => this.list(folder).some((entry) => entry.uid === uid)).map((uid) => [uid])]);
    if (parts.length === 3 && action === 'addOrRemoveLabel') {
      for (const entry of this.list(folder).filter((candidate) => body.msgUIDs.includes(candidate.uid))) {
        const flag = body.flags.replace('\\', '').toLowerCase();
        if (body.operation === 'add') entry.flags.add(flag);
        else entry.flags.delete(flag);
      }
      return this.json({});
    }
    if (parts.length === 3 && action === 'moveMessages') {
      if (this.failMove) return this.json({ message: 'Cannot move' }, 500);
      const target = this.folderName(body.folder.split('/')[2]);
      for (const entry of this.list(folder).filter((candidate) => body.uids.includes(candidate.uid))) this.add(target, entry.source, entry.flags);
      this.folders.get(folder).messages = this.list(folder).filter((candidate) => !body.uids.includes(candidate.uid));
      return this.json({ unseenCount: 0 });
    }
    if (parts.length === 4 && action === 'viewsource') {
      const entry = this.list(folder).find((candidate) => candidate.uid === Number(parts[2]));
      if (!entry) return this.json({ message: 'gone' }, 404);
      const text = entry.source.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const chunks = text.match(/[\s\S]{1,300}/g) ?? [];
      const stream = new ReadableStream({
        pull: (controller) => {
          const next = chunks.shift();
          if (next === undefined) controller.close();
          else controller.enqueue(new TextEncoder().encode(next));
        },
        cancel: () => {
          this.cancelled += 1;
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    return this.json({ message: `unexpected ${url}` }, 404);
  }

  reminderApi(method, path, body) {
    if (method === 'POST') {
      if (this.failRegister) return this.json({ error: 'reminder_limit', message: 'You have too many reminders. Remove some first.' }, 429);
      const job = { ...body, id: `srv${this.reminders.length + 1}`, status: 'waiting', createdAt: new Date(T0).toISOString() };
      this.reminders.push(job);
      return this.json(job, 201);
    }
    const id = path.split('/').at(-1);
    if (method === 'DELETE') {
      this.reminders = this.reminders.filter((job) => job.id !== id);
      return new Response(null, { status: 204 });
    }
    if (method === 'PATCH') {
      const job = this.reminders.find((entry) => entry.id === id);
      if (body.action === 'locate') job.snoozed = { ...job.snoozed, uid: body.uid };
      return this.json(job);
    }
    return this.json({ jobs: this.reminders, background: { ready: false, reason: 'no_credential' } });
  }
}

let sogo;
let events;
const realFetch = globalThis.fetch;
const realWindow = globalThis.window;

beforeEach(async () => {
  sogo = new FakeSogo();
  events = [];
  globalThis.fetch = (url, init) => sogo.handle(String(url), init);
  globalThis.window = { dispatchEvent: (event) => events.push(event.type), location: { replace: () => undefined } };
  globalThis.CustomEvent = class {
    constructor(type) {
      this.type = type;
    }
  };
  await loadSession();
  await loadPreferences(true);
});

afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.window = realWindow;
});

async function load() {
  await ensureLoaded(true);
}

const inbox = () => folderNode('0', 'INBOX');
const callsTo = (pattern) => sogo.calls.filter((call) => pattern.test(call.url));

describe('reading headers', () => {
  it('reads the Message-ID and the rest from the source and stops downloading once the header block is in', async () => {
    const uid = sogo.add('INBOX', message({ subject: 'Quarterly numbers', messageId: '<q3@example.test>', inReplyTo: '<a@example.test>' }));
    await load();
    const headers = await readMessageHeaders(inbox(), uid);
    assert.equal(headers.messageId, '<q3@example.test>');
    assert.equal(headers.inReplyTo, '<a@example.test>');
    assert.equal(headers.subject, 'Quarterly numbers');
    assert.deepEqual(headers.from, ['bob@example.test']);
    assert.equal(sogo.cancelled, 1, 'the rest of the message was not downloaded');
    assert.equal(callsTo(/viewsource/)[0].url, `/api/sogo/me/Mail/0/folderINBOX/${uid}/viewsource`);
  });
});

describe('the Snoozed folder', () => {
  it('is created through SOGo once, then reused', async () => {
    await load();
    const created = await ensureSnoozedFolder();
    assert.equal(created.path, 'Snoozed');
    assert.deepEqual(callsTo(/createFolder/).map((call) => [call.method, call.url, call.body]), [['POST', '/api/sogo/me/Mail/0/createFolder', { name: 'Snoozed' }]]);
    assert.equal((await ensureSnoozedFolder()).path, 'Snoozed');
    assert.equal(callsTo(/createFolder/).length, 1);
  });

  it('is found whatever the case of its name', async () => {
    sogo.folders.set('snoozed', { next: 1, messages: [] });
    await load();
    assert.equal((await ensureSnoozedFolder()).path, 'snoozed');
    assert.equal(callsTo(/createFolder/).length, 0);
  });
});

describe('snoozing messages', () => {
  const setup = async () => {
    const uid = sogo.add('INBOX', message({ subject: 'Quarterly numbers', messageId: '<q3@example.test>', from: 'Dana <dana@example.test>' }), ['seen']);
    sogo.add('INBOX', message({ subject: 'Other', messageId: '<other@example.test>' }));
    await load();
    return uid;
  };

  it('registers the reminder first, then moves the message with SOGo\'s move, then records where it landed', async () => {
    const uid = await setup();
    const moved = await snoozeMessages([{ folder: inbox(), uid, subject: 'Quarterly numbers', from: 'Dana' }], T0 + DAY);

    assert.equal(moved.length, 1);
    assert.deepEqual(sogo.list('INBOX').map((entry) => entry.uid), [2]);
    assert.equal(sogo.list('Snoozed').length, 1);
    assert.match(sogo.list('Snoozed')[0].source, /Message-ID: <q3@example.test>/);

    const order = sogo.calls.filter((call) => /createFolder|moveMessages|\/api\/reminders/.test(call.url)).map((call) => `${call.method} ${call.url.replace('/api/sogo/me/Mail/0/', '')}`);
    assert.deepEqual(order, ['POST createFolder', 'POST /api/reminders', 'POST folderINBOX/moveMessages', 'PATCH /api/reminders/srv1']);
    assert.deepEqual(callsTo(/moveMessages/)[0].body, { uids: [uid], folder: '/0/folderSnoozed' });

    const [job] = sogo.reminders;
    assert.equal(job.kind, 'snooze');
    assert.equal(job.dueAt, new Date(T0 + DAY).toISOString());
    assert.equal(job.messageId, '<q3@example.test>');
    assert.equal(job.subject, 'Quarterly numbers');
    assert.equal(job.folder, 'INBOX');
    assert.deepEqual(job.snoozed, { path: 'Snoozed', uid: 1 });
    assert.equal(JSON.stringify(sogo.calls.filter((call) => /reminders/.test(call.url))).includes('never read'), false, 'no body text is sent');
  });

  it('snoozes several messages and finds each one\'s uid by its Message-ID', async () => {
    const first = sogo.add('INBOX', message({ subject: 'First', messageId: '<1@example.test>' }));
    const second = sogo.add('INBOX', message({ subject: 'Second', messageId: '<2@example.test>' }));
    sogo.add('Snoozed', message({ subject: 'Older', messageId: '<old@example.test>' }));
    await load();
    await snoozeMessages([{ folder: inbox(), uid: first, subject: 'First' }, { folder: inbox(), uid: second, subject: 'Second' }], T0 + DAY);
    const snoozed = sogo.list('Snoozed');
    assert.equal(snoozed.length, 3);
    const uidOf = (id) => snoozed.find((entry) => entry.source.includes(id)).uid;
    assert.deepEqual(sogo.reminders.map((job) => [job.messageId, job.snoozed.uid]), [['<1@example.test>', uidOf('<1@')], ['<2@example.test>', uidOf('<2@')]]);
  });

  it('does not move anything when the reminder cannot be registered', async () => {
    const uid = await setup();
    sogo.failRegister = true;
    await assert.rejects(snoozeMessages([{ folder: inbox(), uid, subject: 'Quarterly numbers' }], T0 + DAY), /too many reminders/);
    assert.equal(callsTo(/moveMessages/).length, 0);
    assert.equal(sogo.list('INBOX').length, 2);
  });

  it('withdraws the reminder when the move fails, so nothing is left to bring back', async () => {
    const uid = await setup();
    sogo.failMove = true;
    await assert.rejects(snoozeMessages([{ folder: inbox(), uid, subject: 'Quarterly numbers' }], T0 + DAY), /Cannot move/);
    assert.deepEqual(sogo.reminders, []);
    assert.equal(sogo.list('INBOX').length, 2);
  });

  it('still registers a message that has no Message-ID, and locates it as the only newcomer', async () => {
    const uid = sogo.add('INBOX', message({ subject: 'No id here' }));
    await load();
    await snoozeMessages([{ folder: inbox(), uid, subject: 'No id here' }], T0 + DAY);
    assert.equal('messageId' in sogo.reminders[0], false);
    assert.equal(sogo.reminders[0].snoozed.uid, 1);
  });
});

describe('locating', () => {
  it('uses the highest uid before the move as the baseline', async () => {
    sogo.add('Sent', message({ subject: 'a', messageId: '<a@x>' }));
    sogo.add('Sent', message({ subject: 'b', messageId: '<b@x>' }));
    await load();
    assert.equal(await highestUid(sentFolder()), 2);
    assert.equal(await highestUid(folderNode('0', 'Drafts')), 0);
    assert.deepEqual(await locateInSnoozed(sentFolder(), [{ messageId: '<c@x>', subject: 'c' }], 2), [undefined]);
    sogo.add('Sent', message({ subject: 'c', messageId: '<c@x>' }));
    assert.deepEqual(await locateInSnoozed(sentFolder(), [{ messageId: '<c@x>', subject: 'c' }], 2), [3]);
  });
});

describe('bringing a message back', () => {
  const snoozed = (overrides = {}) => ({ id: 'j1', origin: 'local', kind: 'snooze', status: 'waiting', dueAt: new Date(T0).toISOString(), subject: 'Quarterly numbers', from: 'Dana', folder: 'INBOX', snoozed: { path: 'Snoozed', uid: 1 }, flag: false, messageId: '<q3@example.test>', ...overrides });

  it('moves it back unread, tells the lists, and leaves nothing in the Snoozed folder', async () => {
    sogo.add('Snoozed', message({ subject: 'Quarterly numbers', messageId: '<q3@example.test>' }), ['seen']);
    await load();
    assert.equal(await returnSnoozedMessage(snoozed()), 'moved');
    assert.equal(sogo.list('Snoozed').length, 0);
    assert.equal(sogo.list('INBOX').length, 1);
    assert.equal(sogo.list('INBOX')[0].flags.has('seen'), false);
    assert.deepEqual(events, ['mail:changed']);
    const order = sogo.calls.filter((call) => /addOrRemoveLabel|moveMessages/.test(call.url)).map((call) => call.url.split('/').at(-1));
    assert.deepEqual(order, ['addOrRemoveLabel', 'moveMessages'], 'unread first, then the move');
    assert.deepEqual(callsTo(/addOrRemoveLabel/)[0].body, { msgUIDs: [1], flags: 'seen', operation: 'remove' });
    assert.deepEqual(callsTo(/moveMessages/)[0].body, { uids: [1], folder: '/0/folderINBOX' });
  });

  it('stars it when asked and returns it to the folder it came from', async () => {
    sogo.folders.set('Projects', { next: 1, messages: [] });
    sogo.add('Snoozed', message({ subject: 'Quarterly numbers', messageId: '<q3@example.test>' }));
    await load();
    assert.equal(await returnSnoozedMessage(snoozed({ flag: true, folder: 'Projects' })), 'moved');
    assert.equal(sogo.list('Projects').length, 1);
    assert.ok(sogo.list('Projects')[0].flags.has('\\flagged'.replace('\\', '')) || sogo.list('Projects')[0].flags.has('flagged'));
  });

  it('goes to the inbox when the original folder is gone', async () => {
    sogo.add('Snoozed', message({ subject: 'Quarterly numbers', messageId: '<q3@example.test>' }));
    await load();
    assert.equal(await returnSnoozedMessage(snoozed({ folder: 'Deleted/Folder' })), 'moved');
    assert.equal(sogo.list('INBOX').length, 1);
  });

  it('finds the message by subject and Message-ID when its remembered uid is stale or unknown', async () => {
    sogo.add('Snoozed', message({ subject: 'Quarterly numbers', messageId: '<other@example.test>' }));
    sogo.add('Snoozed', message({ subject: 'Quarterly numbers', messageId: '<q3@example.test>' }));
    await load();
    assert.equal(await returnSnoozedMessage(snoozed({ snoozed: { path: 'Snoozed', uid: 99 } })), 'moved');
    assert.match(sogo.list('INBOX')[0].source, /<q3@example.test>/);
    assert.equal(sogo.list('Snoozed').length, 1);
    assert.equal(await returnSnoozedMessage(snoozed({ snoozed: { path: 'Snoozed' }, messageId: '<other@example.test>' })), 'moved');
    assert.equal(sogo.list('Snoozed').length, 0);
  });

  it('says so when the message is gone, and when the Snoozed folder is', async () => {
    sogo.folders.set('Snoozed', { next: 1, messages: [] });
    await load();
    assert.equal(await returnSnoozedMessage(snoozed({ snoozed: { path: 'Snoozed', uid: 4 } })), 'missing');
    assert.equal(await returnSnoozedMessage(snoozed({ snoozed: { path: 'Elsewhere' } })), 'no_folder');
    assert.equal(callsTo(/moveMessages/).length, 0);
  });
});

describe('looking for a reply with SOGo', () => {
  const job = (overrides = {}) => ({ id: 'f1', kind: 'followup', to: ['bob@example.test'], subject: 'Project timeline', sentAt: new Date(T0).toISOString(), days: 2, messageId: '<sent@example.test>', ...overrides });

  it('finds a reply from a recipient through In-Reply-To or the subject, with the search filters of the advanced search', async () => {
    sogo.add('INBOX', message({ subject: 'Unrelated', messageId: '<n@x>', date: T0 + 3_600_000 }));
    sogo.add('INBOX', message({ subject: 'Totally different', messageId: '<r@x>', inReplyTo: '<sent@example.test>', date: T0 + 3_600_000 }));
    await load();
    assert.deepEqual(await checkForReply(job()), { kind: 'thread' });
    const search = callsTo(/folderINBOX\/view/)[0].body;
    assert.deepEqual(search.filters, [{ searchBy: 'from', searchInput: 'bob@example.test', negative: 0 }, { searchBy: 'date', searchInput: '2029-12-31', negative: 0, operator: '>=' }]);
    assert.equal(search.sortingAttributes.match, 'AND');
    assert.equal(search.sortingAttributes.dry, 1);
    assert.equal(search.sortingAttributes.noHeaders, 1);

    sogo.add('INBOX', message({ subject: 'Re: Project timeline', messageId: '<s@x>', date: T0 + 7_200_000 }));
    assert.deepEqual(await checkForReply(job({ messageId: undefined })), { kind: 'possible', from: 'bob@example.test' }, 'sender and subject alone never count as a reply');
  });

  it('finds nothing when the only mail is unrelated, older than the message, or from somebody else', async () => {
    sogo.add('INBOX', message({ subject: 'Lunch', messageId: '<n@x>', date: T0 + 3_600_000 }));
    sogo.add('INBOX', message({ subject: 'Re: Project timeline', messageId: '<old@x>', date: T0 - 3 * DAY }));
    sogo.add('INBOX', message({ from: 'carol@example.test', subject: 'Re: Project timeline', messageId: '<c@x>', inReplyTo: '<sent@example.test>', date: T0 + 3_600_000 }));
    await load();
    assert.deepEqual(await checkForReply(job()), { kind: 'none' });
  });

  it('asks about every recipient, up to five, and fails when the inbox cannot be read', async () => {
    await load();
    const many = Array.from({ length: 8 }, (_unused, index) => `user${index}@example.test`);
    assert.deepEqual(await checkForReply(job({ to: many })), { kind: 'none' });
    assert.equal(callsTo(/folderINBOX\/view/).length, 5);
    sogo.folders.delete('INBOX');
    await load();
    await assert.rejects(checkForReply(job()));
  });
});

describe('finding the sent copy', () => {
  it('finds the new message above the baseline and reads its Message-ID', async () => {
    sogo.add('Sent', message({ subject: 'Contract draft', messageId: '<old@x>' }));
    await load();
    const baseline = await highestUid(sentFolder());
    const uid = sogo.add('Sent', message({ from: 'alice@example.test', subject: 'Contract draft', messageId: '<sent-copy@x>' }).replace('To: alice@example.test', 'To: bob@example.test'));
    const copy = await findSentCopy(sentFolder(), { subject: 'Contract draft', recipients: ['bob@example.test'], baseline });
    assert.deepEqual(copy, { uid, messageId: '<sent-copy@x>' });
  });

  it('finds nothing when no new message has the subject, and never takes an older one', async () => {
    sogo.add('Sent', message({ subject: 'Contract draft', messageId: '<old@x>' }).replace('To: alice@example.test', 'To: bob@example.test'));
    await load();
    const baseline = await highestUid(sentFolder());
    assert.equal(await findSentCopy(sentFolder(), { subject: 'Contract draft', recipients: ['bob@example.test'], baseline }), null);
    sogo.add('Sent', message({ subject: 'Something else', messageId: '<else@x>' }));
    assert.equal(await findSentCopy(sentFolder(), { subject: 'Contract draft', recipients: ['bob@example.test'], baseline }), null);
  });

  it('is what a follow-up needs: the request carries the Message-ID and where the copy is', async () => {
    const body = followUpRequest({ sentAt: T0, days: 3, subject: 'Contract draft', recipients: ['bob@example.test'], messageId: '<sent-copy@x>', sent: { path: 'Sent', uid: 9 } });
    assert.equal(body.messageId, '<sent-copy@x>');
    assert.deepEqual(body.sent, { path: 'Sent', uid: 9 });
  });
});
