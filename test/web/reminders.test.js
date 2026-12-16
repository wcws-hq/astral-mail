import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { registerBody } from '../../server/mailbox-jobs.ts';
import { followUpRequest } from '../../web/js/views/mail/followup-model.js';
import {
  FALLBACK_TEXT,
  MAX_LOCAL_JOBS,
  REMINDERS_SETTINGS_LINK,
  REPLY_CHECK_MS,
  announcementText,
  backgroundNotice,
  clientWork,
  dueForCheck,
  groupJobs,
  handledByServer,
  localJobFrom,
  needsAction,
  needsActionCount,
  normalizeLocalJobs,
  serverJobs,
  statusLabel,
  toStoredJob,
  unannounced,
} from '../../web/js/views/mail/reminders-model.js';
import { NO_FOLDER_TEXT, TRIED_TEXT, createReminderStore } from '../../web/js/views/mail/reminders-store.js';
import { snoozeRequest } from '../../web/js/views/mail/snooze-model.js';

const T0 = Date.UTC(2030, 0, 1, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (offset) => new Date(T0 + offset).toISOString();

const snooze = (overrides = {}) => ({
  id: 's1',
  origin: 'server',
  kind: 'snooze',
  status: 'waiting',
  dueAt: iso(HOUR),
  createdAt: iso(0),
  subject: 'Quarterly numbers',
  from: 'Dana',
  folder: 'INBOX',
  snoozed: { path: 'Snoozed', uid: 7 },
  flag: false,
  messageId: '<q3@example.test>',
  ...overrides,
});
const followUp = (overrides = {}) => ({
  id: 'f1',
  origin: 'server',
  kind: 'followup',
  status: 'waiting',
  dueAt: iso(2 * DAY),
  createdAt: iso(0),
  subject: 'Contract draft',
  to: ['bob@example.test'],
  sentAt: iso(0),
  days: 2,
  messageId: '<sent@example.test>',
  sent: { path: 'Sent', uid: 12 },
  ...overrides,
});

describe('normalizeLocalJobs', () => {
  it('keeps clean jobs, marks them local and drops what is not valid', () => {
    const jobs = normalizeLocalJobs([
      toStoredJob(snooze({ id: 'a' })),
      toStoredJob(followUp({ id: 'b' })),
      { id: 'c', kind: 'other', dueAt: iso(0) },
      { ...toStoredJob(snooze({ id: 'd' })), dueAt: 'not a date' },
      { ...toStoredJob(snooze({ id: 'e' })), snoozed: 'nope' },
      { ...toStoredJob(followUp({ id: 'f' })), to: [] },
      { ...toStoredJob(followUp({ id: 'g' })), days: 'three' },
      { ...toStoredJob(snooze({ id: 'a' })), subject: 'same id again' },
      null,
      'text',
    ]);
    assert.deepEqual(jobs.map((job) => job.id), ['a', 'b']);
    assert.ok(jobs.every((job) => job.origin === 'local'));
    assert.equal(jobs[0].snoozed.uid, 7);
    assert.deepEqual(jobs[1].sent, { path: 'Sent', uid: 12 });
  });

  it('copes with anything that is not a list, fixes a bad status and drops unknown fields', () => {
    assert.deepEqual(normalizeLocalJobs(undefined), []);
    assert.deepEqual(normalizeLocalJobs({}), []);
    const [job] = normalizeLocalJobs([{ ...toStoredJob(snooze()), status: 'weird', body: 'secret text', uid: 3 }]);
    assert.equal(job.status, 'waiting');
    assert.equal('body' in job, false);
    assert.equal('uid' in job, false);
  });

  it('keeps at most MAX_LOCAL_JOBS', () => {
    const many = Array.from({ length: MAX_LOCAL_JOBS + 10 }, (_unused, index) => toStoredJob(snooze({ id: `s${index}` })));
    assert.equal(normalizeLocalJobs(many).length, MAX_LOCAL_JOBS);
  });

  it('stores a job without its origin', () => {
    assert.equal('origin' in toStoredJob(snooze()), false);
  });
});

describe('local jobs from a registration', () => {
  it('turns a snooze into a waiting job', () => {
    const body = snoozeRequest({ subject: 'Hi', from: 'Dana', folder: 'INBOX', snoozedPath: 'Snoozed', at: T0 + HOUR });
    const job = localJobFrom(body, 'l1', T0);
    assert.equal(job.status, 'waiting');
    assert.equal(job.origin, 'local');
    assert.equal(job.dueAt, iso(HOUR));
    assert.equal(job.createdAt, iso(0));
    assert.equal(normalizeLocalJobs([toStoredJob(job)]).length, 1);
  });

  it('works out the due time of a follow-up like the server does', () => {
    const body = followUpRequest({ sentAt: T0, days: 3, subject: 'Hi', recipients: ['bob@example.test'] });
    const job = localJobFrom(body, 'l2', T0);
    assert.equal(job.dueAt, iso(3 * DAY));
    assert.ok(registerBody.safeParse(body).success);
    assert.equal(normalizeLocalJobs([toStoredJob(job)]).length, 1);
  });
});

describe('who does the work', () => {
  const ready = { ready: true, reason: 'ready' };
  const notReady = { ready: false, reason: 'no_credential' };

  it('leaves server jobs to the server when its background access is ready', () => {
    assert.equal(handledByServer(snooze(), ready), true);
    assert.equal(handledByServer(snooze(), notReady), false);
    assert.equal(handledByServer(snooze(), null), false);
    assert.equal(handledByServer(snooze({ origin: 'local' }), ready), false);
  });

  it('asks the browser for due snoozes and follow-ups that nobody else handles, and for early reply checks always', () => {
    const jobs = [
      snooze({ id: 'due-server' }),
      snooze({ id: 'due-local', origin: 'local' }),
      snooze({ id: 'later', dueAt: iso(5 * HOUR) }),
      snooze({ id: 'working', status: 'working' }),
      followUp({ id: 'fu-due', dueAt: iso(HOUR) }),
      followUp({ id: 'fu-later' }),
      followUp({ id: 'fu-done', status: 'due', dueAt: iso(0) }),
    ];
    const now = T0 + 2 * HOUR;
    const noBackground = clientWork(jobs, notReady, now);
    assert.deepEqual(noBackground.returns.map((job) => job.id), ['due-server', 'due-local']);
    assert.deepEqual(noBackground.replyChecksDue.map((job) => job.id), ['fu-due']);
    assert.deepEqual(noBackground.replyChecksEarly.map((job) => job.id), ['fu-later']);

    const withBackground = clientWork(jobs, ready, now);
    assert.deepEqual(withBackground.returns.map((job) => job.id), ['due-local']);
    assert.deepEqual(withBackground.replyChecksDue.map((job) => job.id), []);
    assert.deepEqual(withBackground.replyChecksEarly.map((job) => job.id), ['fu-later']);
  });

  it('does not repeat a reply check within ten minutes', () => {
    const jobs = [followUp({ id: 'a' }), followUp({ id: 'b' })];
    const checked = new Map([['a', T0]]);
    assert.deepEqual(dueForCheck(jobs, checked, T0 + REPLY_CHECK_MS - 1).map((job) => job.id), ['b']);
    assert.deepEqual(dueForCheck(jobs, checked, T0 + REPLY_CHECK_MS).map((job) => job.id), ['a', 'b']);
  });
});

describe('the list', () => {
  it('groups what needs action, snoozed messages and waiting follow-ups, soonest first, without finished snoozes', () => {
    const groups = groupJobs([
      snooze({ id: 's-late', dueAt: iso(9 * HOUR) }),
      snooze({ id: 's-soon', dueAt: iso(HOUR) }),
      snooze({ id: 's-bad', status: 'attention', error: 'x' }),
      snooze({ id: 's-back', status: 'returned' }),
      followUp({ id: 'f-wait', dueAt: iso(3 * DAY) }),
      followUp({ id: 'f-due', status: 'due', dueAt: iso(DAY) }),
      followUp({ id: 'f-bad', status: 'attention', dueAt: iso(2 * HOUR) }),
    ]);
    assert.deepEqual(groups.attention.map((job) => job.id), ['s-bad', 'f-bad', 'f-due']);
    assert.deepEqual(groups.snoozed.map((job) => job.id), ['s-soon', 's-late']);
    assert.deepEqual(groups.waiting.map((job) => job.id), ['f-wait']);
  });

  it('counts failed snoozes and unanswered follow-ups for the sidebar', () => {
    const jobs = [snooze(), snooze({ status: 'attention' }), followUp(), followUp({ status: 'due' }), followUp({ status: 'attention' }), snooze({ status: 'returned' })];
    assert.equal(needsActionCount(jobs), 3);
    assert.equal(needsAction(snooze({ status: 'due' })), false);
  });

  it('labels each state in plain words', () => {
    assert.equal(statusLabel(snooze()), 'Snoozed');
    assert.equal(statusLabel(snooze({ status: 'attention' })), 'Needs attention');
    assert.equal(statusLabel(followUp()), 'Waiting for a reply');
    assert.equal(statusLabel(followUp({ status: 'due' })), 'No reply');
    assert.equal(statusLabel(followUp({ status: 'attention' })), 'Needs attention');
  });

  it('marks every job from the server as such', () => {
    assert.deepEqual(serverJobs([{ id: 'x' }]), [{ id: 'x', origin: 'server' }]);
    assert.deepEqual(serverJobs(undefined), []);
  });
});

describe('announcements', () => {
  it('picks snoozes that returned and follow-ups that became due, once', () => {
    const jobs = [snooze({ id: 'a', status: 'returned' }), snooze({ id: 'b' }), followUp({ id: 'c', status: 'due' }), followUp({ id: 'd' })];
    assert.deepEqual(unannounced(jobs, new Set()).map((job) => job.id), ['a', 'c']);
    assert.deepEqual(unannounced(jobs, new Set(['a'])).map((job) => job.id), ['c']);
  });

  it('says what happened in plain words', () => {
    assert.equal(announcementText([]), null);
    assert.equal(announcementText([snooze({ status: 'returned' })]), 'Back in your inbox: Quarterly numbers');
    assert.equal(announcementText([followUp({ status: 'due' })]), 'No reply from bob@example.test yet to "Contract draft". Open Reminders to follow up.');
    assert.equal(announcementText([snooze(), followUp()]), '2 reminders are ready. Open Reminders to see them.');
    for (const text of [announcementText([snooze()]), announcementText([followUp()])]) assert.doesNotMatch(text, /[\u2013\u2014]/);
  });
});

describe('what the person is told about background access', () => {
  it('says nothing when the server does everything', () => {
    assert.equal(backgroundNotice({ ready: true, reason: 'ready' }, true), null);
    assert.equal(backgroundNotice(null, true), null);
  });

  it('says plainly that messages come back when the app is open, without a link when nobody can fix it', () => {
    assert.deepEqual(backgroundNotice(null, false), { text: FALLBACK_TEXT, link: false });
    assert.equal(FALLBACK_TEXT, 'Snoozed messages come back when you open Astral Mail, because background access is not set up.');
    assert.equal(backgroundNotice({ ready: false, reason: 'no_imap' }, true).link, false);
    assert.match(backgroundNotice({ ready: false, reason: 'no_imap' }, true).text, /^Snoozed messages come back when you open Astral Mail/);
  });

  it('links to Settings when the person can fix it, and explains what is wrong', () => {
    const expected = { no_credential: null, rejected: /no longer accepts/, imap_rejected: /does not allow IMAP/, unreadable: /entered again/, imap_unchecked: /could not be reached/ };
    for (const [reason, pattern] of Object.entries(expected)) {
      const notice = backgroundNotice({ ready: false, reason }, true);
      assert.equal(notice.link, true, reason);
      assert.ok(notice.text.endsWith(FALLBACK_TEXT), reason);
      if (pattern) assert.match(notice.text, pattern);
      assert.doesNotMatch(notice.text, /[\u2013\u2014]/);
    }
    assert.equal(REMINDERS_SETTINGS_LINK, '#/settings/scheduled-send');
  });
});

describe('what the person is told while the server sets background access up at sign-in', () => {
  const missing = { ready: false, reason: 'no_credential' };

  it('says it is being set up, without a link, and what happens until then', () => {
    const notice = backgroundNotice(missing, true, { enabled: true, state: 'setting_up' });
    assert.deepEqual(notice, { text: 'Background access is being set up. Until then, snoozed messages come back when you open Astral Mail.', link: false });
  });

  it('says what will happen and links to Settings when it waits, failed or needs attention', () => {
    for (const state of ['waiting', 'failed', 'needs_attention']) {
      const notice = backgroundNotice(missing, true, { enabled: true, state });
      assert.equal(notice.link, true, state);
      assert.ok(notice.text.endsWith('Until then, snoozed messages come back when you open Astral Mail.'), state);
      assert.doesNotMatch(notice.text, /app password in Settings|enter/i, state);
      assert.doesNotMatch(notice.text, /[\u2013\u2014]/);
    }
  });

  it('keeps today\'s wording when the person turned it off, when the server does not do it, or when the problem is IMAP', () => {
    assert.deepEqual(backgroundNotice(missing, true, { enabled: false, state: 'off' }), { text: FALLBACK_TEXT, link: true });
    assert.deepEqual(backgroundNotice(missing, true, null), { text: FALLBACK_TEXT, link: true });
    assert.match(backgroundNotice({ ready: false, reason: 'imap_rejected' }, true, { enabled: true, state: 'waiting' }).text, /does not allow IMAP/);
    assert.equal(backgroundNotice({ ready: true, reason: 'ready' }, true, { enabled: true, state: 'setting_up' }), null);
    assert.equal(backgroundNotice({ ready: false, reason: 'no_imap' }, true, { enabled: true, state: 'setting_up' }).link, false);
  });
});

// ---- the store ---------------------------------------------------------------------------------------------------

function makeStore({ onServer = false, background = { ready: false, reason: 'no_credential' }, settings = [], serverJobsList = [], user = 'alice@example.test' } = {}) {
  const requests = [];
  const toasts = [];
  const log = { sounds: 0, mailChanged: 0 };
  const clock = { now: T0 };
  const memory = new Map();
  const saved = { value: settings };
  const sogo = {
    returns: [],
    checks: [],
    onReturn: () => Promise.resolve('moved'),
    onCheck: () => Promise.resolve({ kind: 'none' }),
    returnSnoozedMessage(job) {
      sogo.returns.push(job.id);
      return sogo.onReturn(job);
    },
    checkForReply(job) {
      sogo.checks.push(job.id);
      return sogo.onCheck(job);
    },
  };
  const server = { jobs: serverJobsList, background };
  const fakeRequest = (url, options = {}) => {
    requests.push({ url, method: options.method ?? 'GET', json: options.json });
    const id = decodeURIComponent(url.split('/')[3] ?? '');
    if (url === '/api/reminders' && !options.method) return Promise.resolve({ jobs: server.jobs, background: server.background });
    if (url === '/api/reminders' && options.method === 'POST') {
      const created = { ...options.json, id: `srv${server.jobs.length + 1}`, status: 'waiting', createdAt: iso(0), dueAt: options.json.dueAt ?? iso(options.json.days * DAY) };
      server.jobs = [...server.jobs, created];
      return Promise.resolve(created);
    }
    if (options.method === 'DELETE') {
      server.jobs = server.jobs.filter((job) => job.id !== id);
      return Promise.resolve(null);
    }
    if (options.method === 'PATCH') {
      const job = server.jobs.find((entry) => entry.id === id);
      const next = options.json.action === 'mark_due' ? { ...job, status: 'due' } : options.json.action === 'reschedule' ? { ...job, status: 'waiting', dueAt: options.json.dueAt } : { ...job, snoozed: { ...job.snoozed, uid: options.json.uid } };
      server.jobs = server.jobs.map((entry) => (entry.id === id ? next : entry));
      return Promise.resolve(next);
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  };
  const store = createReminderStore({
    request: fakeRequest,
    onServer: () => onServer,
    getSetting: (_path, fallback) => saved.value ?? fallback,
    setSetting: (_path, value) => {
      saved.value = JSON.parse(JSON.stringify(value));
    },
    sogo,
    ensureLoaded: () => Promise.resolve(),
    toast: (message) => toasts.push(message),
    playSound: () => {
      log.sounds += 1;
    },
    mailChanged: () => {
      log.mailChanged += 1;
    },
    storage: { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) },
    user: () => user,
    now: () => clock.now,
  });
  return { store, requests, toasts, log, clock, sogo, saved, server, memory, fakeRequest };
}

const storedSnooze = (overrides = {}) => toStoredJob(snooze({ origin: 'local', ...overrides }));
const storedFollowUp = (overrides = {}) => toStoredJob(followUp({ origin: 'local', ...overrides }));

describe('the store keeping reminders in the settings', () => {
  it('adds, lists, reschedules, locates and removes, and a new store sees the same jobs', async () => {
    const h = makeStore();
    await h.store.refresh();
    assert.deepEqual(h.store.jobs(), []);
    assert.equal(h.store.loaded(), true);
    assert.equal(h.store.background(), null);

    const body = snoozeRequest({ subject: 'Hi', from: 'Dana', folder: 'INBOX', snoozedPath: 'Snoozed', at: T0 + HOUR });
    const job = await h.store.add(body);
    assert.equal(job.origin, 'local');
    assert.equal(h.store.jobs().length, 1);
    assert.equal(h.requests.length, 0, 'nothing goes to the server');

    await h.store.locate(job, 31);
    assert.equal(h.store.jobs()[0].snoozed.uid, 31);
    await h.store.reschedule(h.store.jobs()[0], T0 + 2 * HOUR);
    assert.equal(h.store.jobs()[0].dueAt, iso(2 * HOUR));

    const again = makeStore({ settings: h.saved.value });
    await again.store.refresh();
    assert.deepEqual(again.store.jobs().map((entry) => entry.id), [job.id]);

    await h.store.remove(h.store.jobs()[0]);
    assert.deepEqual(h.store.jobs(), []);
    assert.deepEqual(h.saved.value, []);
  });

  it('refuses to keep more than the settings can hold', async () => {
    const h = makeStore({ settings: Array.from({ length: MAX_LOCAL_JOBS }, (_unused, index) => storedSnooze({ id: `s${index}` })) });
    await h.store.refresh();
    await assert.rejects(h.store.add(snoozeRequest({ subject: 'x', from: '', folder: 'INBOX', snoozedPath: 'Snoozed', at: T0 + HOUR })), /too many reminders/);
    assert.equal(h.saved.value.length, MAX_LOCAL_JOBS);
  });

  it('tells subscribers about every change', async () => {
    const h = makeStore();
    let changes = 0;
    const off = h.store.subscribe(() => {
      changes += 1;
    });
    await h.store.add(snoozeRequest({ subject: 'x', from: '', folder: 'INBOX', snoozedPath: 'Snoozed', at: T0 + HOUR }));
    assert.ok(changes > 0);
    const before = changes;
    off();
    await h.store.refresh();
    assert.equal(changes, before);
  });
});

describe('the store keeping reminders on the server', () => {
  it('lists the server\'s jobs and its background status, and adds, changes and removes through the API', async () => {
    const h = makeStore({ onServer: true, serverJobsList: [{ ...toStoredJob(snooze({ id: 'srv0' })) }], background: { ready: true, reason: 'ready' } });
    await h.store.refresh();
    assert.deepEqual(h.store.jobs().map((job) => [job.id, job.origin]), [['srv0', 'server']]);
    assert.deepEqual(h.store.background(), { ready: true, reason: 'ready' });

    const body = followUpRequest({ sentAt: T0, days: 3, subject: 'Hi', recipients: ['bob@example.test'] });
    const created = await h.store.add(body);
    assert.equal(created.origin, 'server');
    assert.deepEqual(h.requests.at(-1), { url: '/api/reminders', method: 'POST', json: body });
    assert.equal(h.store.jobs().length, 2);

    await h.store.locate(h.store.jobs()[0], 44);
    assert.deepEqual(h.requests.at(-1), { url: '/api/reminders/srv0', method: 'PATCH', json: { action: 'locate', uid: 44 } });
    await h.store.reschedule(h.store.jobs()[0], T0 + 3 * HOUR);
    assert.deepEqual(h.requests.at(-1), { url: '/api/reminders/srv0', method: 'PATCH', json: { action: 'reschedule', dueAt: iso(3 * HOUR) } });
    await h.store.remove(h.store.jobs()[0]);
    assert.deepEqual(h.requests.at(-1), { url: '/api/reminders/srv0', method: 'DELETE', json: undefined });
    assert.deepEqual(h.store.jobs().map((job) => job.id), [created.id]);
  });

  it('keeps the error when the server refuses a registration, and adds nothing', async () => {
    const h = makeStore({ onServer: true });
    const refusing = createReminderStore({
      request: () => Promise.reject(new Error('You have too many reminders. Remove some first.')),
      onServer: () => true,
      getSetting: () => [],
      setSetting: () => undefined,
      sogo: h.sogo,
      ensureLoaded: () => Promise.resolve(),
      toast: () => undefined,
      playSound: () => undefined,
      mailChanged: () => undefined,
      storage: undefined,
      user: () => 'a@b.test',
    });
    await assert.rejects(refusing.add(snoozeRequest({ subject: 'x', from: '', folder: 'INBOX', snoozedPath: 'Snoozed', at: T0 + HOUR })), /too many reminders/);
    assert.deepEqual(refusing.jobs(), []);
  });
});

describe('the work the browser does', () => {
  it('brings a due snooze back with the live session when the server has no background access, and says so', async () => {
    const h = makeStore({ settings: [storedSnooze({ id: 'due' }), storedSnooze({ id: 'later', dueAt: iso(9 * HOUR) })] });
    h.clock.now = T0 + HOUR;
    await h.store.runWork();
    assert.deepEqual(h.sogo.returns, ['due']);
    assert.deepEqual(h.store.jobs().map((job) => job.id), ['later']);
    assert.deepEqual(h.toasts, ['Back in your inbox: Quarterly numbers']);
    assert.equal(h.log.sounds, 0, 'no sound for what was waiting when the app opened');

    h.saved.value = [...h.saved.value, storedSnooze({ id: 'second', subject: 'Second' })];
    await h.store.runWork();
    assert.deepEqual(h.sogo.returns, ['due', 'second']);
    assert.equal(h.toasts.at(-1), 'Back in your inbox: Second');
    assert.equal(h.log.sounds, 1, 'a sound for what returns while the app is open');
  });

  it('does a server\'s due snooze only when the server cannot, and removes the job on the server', async () => {
    const ready = makeStore({ onServer: true, serverJobsList: [toStoredJob(snooze({ id: 'srv' }))], background: { ready: true, reason: 'ready' } });
    ready.clock.now = T0 + 2 * HOUR;
    await ready.store.runWork();
    assert.deepEqual(ready.sogo.returns, []);

    const notReady = makeStore({ onServer: true, serverJobsList: [toStoredJob(snooze({ id: 'srv' }))], background: { ready: false, reason: 'imap_rejected' } });
    notReady.clock.now = T0 + 2 * HOUR;
    await notReady.store.runWork();
    assert.deepEqual(notReady.sogo.returns, ['srv']);
    assert.ok(notReady.requests.some((request) => request.method === 'DELETE' && request.url === '/api/reminders/srv'));
    assert.deepEqual(notReady.store.jobs(), []);
  });

  it('forgets a snooze whose message was moved by hand, quietly', async () => {
    const h = makeStore({ settings: [storedSnooze()] });
    h.sogo.onReturn = () => Promise.resolve('missing');
    h.clock.now = T0 + HOUR;
    await h.store.runWork();
    assert.deepEqual(h.store.jobs(), []);
    assert.deepEqual(h.toasts, []);
  });

  it('shows a missing Snoozed folder as needing attention, does not hammer it, and tries again when asked', async () => {
    const h = makeStore({ settings: [storedSnooze()] });
    h.sogo.onReturn = () => Promise.resolve('no_folder');
    h.clock.now = T0 + HOUR;
    await h.store.runWork();
    assert.equal(h.store.jobs()[0].status, 'attention');
    assert.equal(h.store.jobs()[0].error, NO_FOLDER_TEXT);
    await h.store.runWork();
    assert.equal(h.sogo.returns.length, 1);

    h.sogo.onReturn = () => Promise.resolve('moved');
    await h.store.reschedule(h.store.jobs()[0], h.clock.now);
    assert.equal(h.store.jobs()[0].status, 'waiting');
    await h.store.runWork();
    assert.deepEqual(h.store.jobs(), []);
  });

  it('keeps the job and says it could not be brought back when SOGo fails', async () => {
    const h = makeStore({ settings: [storedSnooze()] });
    h.sogo.onReturn = () => Promise.reject(new Error('SOGo is down'));
    h.clock.now = T0 + HOUR;
    await h.store.runWork();
    assert.equal(h.store.jobs()[0].status, 'attention');
    assert.equal(h.store.jobs()[0].error, TRIED_TEXT);
    assert.equal(h.saved.value.length, 1);
  });

  it('never runs two passes at once', async () => {
    const h = makeStore({ settings: [storedSnooze()] });
    let release = () => undefined;
    let entered = () => undefined;
    const inside = new Promise((resolve) => {
      entered = resolve;
    });
    h.sogo.onReturn = () => {
      entered();
      return new Promise((resolve) => {
        release = () => resolve('moved');
      });
    };
    h.clock.now = T0 + HOUR;
    const first = h.store.runWork();
    const second = h.store.runWork();
    await inside;
    release();
    await Promise.all([first, second]);
    assert.equal(h.sogo.returns.length, 1);
  });

  it('brings a snoozed message back at once on request, and keeps the job when the folder is gone', async () => {
    const h = makeStore({ settings: [storedSnooze({ id: 'a' }), storedSnooze({ id: 'b' }), storedSnooze({ id: 'c' })] });
    await h.store.refresh();
    const [a, b, c] = h.store.jobs();
    assert.equal(await h.store.unsnoozeNow(a), 'moved');
    h.sogo.onReturn = () => Promise.resolve('missing');
    assert.equal(await h.store.unsnoozeNow(b), 'missing');
    h.sogo.onReturn = () => Promise.resolve('no_folder');
    await assert.rejects(h.store.unsnoozeNow(c), /Snoozed folder no longer exists/);
    assert.deepEqual(h.store.jobs().map((job) => job.id), ['c']);
  });
});

describe('the work the browser does for follow-ups', () => {
  it('makes a follow-up due when nobody replied, tells the person once, and keeps it until dismissed', async () => {
    const h = makeStore({ settings: [storedFollowUp()] });
    h.clock.now = T0 + 2 * DAY;
    await h.store.runWork();
    assert.deepEqual(h.sogo.checks, ['f1']);
    assert.equal(h.store.jobs()[0].status, 'due');
    assert.deepEqual(h.toasts, ['No reply from bob@example.test yet to "Contract draft". Open Reminders to follow up.']);

    h.clock.now += 3 * DAY;
    await h.store.runWork();
    assert.equal(h.sogo.checks.length, 1, 'a due follow-up is not checked again');
    assert.equal(h.toasts.length, 1, 'and not announced again');
    assert.equal(h.log.sounds, 0);
  });

  it('removes it without a word when a reply arrived', async () => {
    const h = makeStore({ settings: [storedFollowUp()] });
    h.sogo.onCheck = () => Promise.resolve({ kind: 'thread' });
    h.clock.now = T0 + 2 * DAY;
    await h.store.runWork();
    assert.deepEqual(h.store.jobs(), []);
    assert.deepEqual(h.toasts, []);
  });

  it('marks a server follow-up due through the API when the server cannot look for replies', async () => {
    const h = makeStore({ onServer: true, serverJobsList: [toStoredJob(followUp())], background: { ready: false, reason: 'no_credential' } });
    h.clock.now = T0 + 2 * DAY;
    await h.store.runWork();
    assert.deepEqual(h.requests.filter((request) => request.method === 'PATCH'), [{ url: '/api/reminders/f1', method: 'PATCH', json: { action: 'mark_due' } }]);
    assert.equal(h.store.jobs()[0].status, 'due');
  });

  it('leaves the due check to the server when it can, but still cancels on an early reply', async () => {
    const jobs = [toStoredJob(followUp({ id: 'due', dueAt: iso(HOUR) })), toStoredJob(followUp({ id: 'early' }))];
    const h = makeStore({ onServer: true, serverJobsList: jobs, background: { ready: true, reason: 'ready' } });
    h.sogo.onCheck = () => Promise.resolve({ kind: 'thread' });
    h.clock.now = T0 + 2 * HOUR;
    await h.store.runWork();
    assert.deepEqual(h.sogo.checks, ['early']);
    assert.deepEqual(h.store.jobs().map((job) => job.id), ['due']);
  });

  it('checks a waiting follow-up for an early reply no more than every ten minutes, and at most three per pass', async () => {
    const jobs = Array.from({ length: 5 }, (_unused, index) => storedFollowUp({ id: `f${index}`, dueAt: iso(5 * DAY) }));
    const h = makeStore({ settings: jobs });
    await h.store.runWork();
    assert.equal(h.sogo.checks.length, 3);
    h.clock.now += REPLY_CHECK_MS - 1;
    await h.store.runWork();
    assert.equal(h.sogo.checks.length, 5, 'only the two never checked');
    h.clock.now += 2;
    await h.store.runWork();
    assert.equal(h.sogo.checks.length, 8, 'the first three are due again');
  });

  it('leaves a follow-up alone when the look could not be made, and looks again later', async () => {
    const h = makeStore({ settings: [storedFollowUp()] });
    h.sogo.onCheck = () => Promise.reject(new Error('SOGo is down'));
    h.clock.now = T0 + 2 * DAY;
    await h.store.runWork();
    assert.equal(h.store.jobs()[0].status, 'waiting');
    assert.deepEqual(h.toasts, []);
    h.clock.now += REPLY_CHECK_MS;
    h.sogo.onCheck = () => Promise.resolve({ kind: 'none' });
    await h.store.runWork();
    assert.equal(h.store.jobs()[0].status, 'due');
  });

  it('never cancels on a message that only looks like a reply: it is listed as a possible reply with the address, and a toast says so', async () => {
    const h = makeStore({ settings: [storedFollowUp()] });
    h.sogo.onCheck = () => Promise.resolve({ kind: 'possible', from: 'bob@example.test' });
    h.clock.now = T0 + 2 * DAY;
    await h.store.runWork();
    const [job] = h.store.jobs();
    assert.equal(job.status, 'due');
    assert.equal(job.possibleReplyFrom, 'bob@example.test');
    assert.equal(statusLabel(job), 'Possible reply');
    assert.deepEqual(h.toasts, ['A reply that looks like it came from bob@example.test arrived to "Contract draft". Open Reminders to check it.']);
  });

  it('does not act on a look-alike before the follow-up is due', async () => {
    const h = makeStore({ settings: [storedFollowUp({ dueAt: iso(5 * DAY) })] });
    h.sogo.onCheck = () => Promise.resolve({ kind: 'possible', from: 'bob@example.test' });
    await h.store.runWork();
    assert.equal(h.store.jobs()[0].status, 'waiting');
    assert.equal(h.store.jobs()[0].possibleReplyFrom, undefined);
  });

  it('passes the address to the server when it keeps the follow-up', async () => {
    const h = makeStore({ onServer: true, serverJobsList: [toStoredJob(followUp())], background: { ready: false, reason: 'no_credential' } });
    h.sogo.onCheck = () => Promise.resolve({ kind: 'possible', from: 'bob@example.test' });
    h.clock.now = T0 + 2 * DAY;
    await h.store.runWork();
    assert.deepEqual(h.requests.filter((request) => request.method === 'PATCH').map((request) => request.json), [{ action: 'mark_due', possibleReplyFrom: 'bob@example.test' }]);
  });
});

describe('announcing what the server did while the app was closed', () => {
  it('tells the person about a snooze that came back, once, and dismisses it', async () => {
    const h = makeStore({ onServer: true, serverJobsList: [toStoredJob(snooze({ id: 'back', status: 'returned' }))], background: { ready: true, reason: 'ready' } });
    await h.store.runWork();
    assert.deepEqual(h.toasts, ['Back in your inbox: Quarterly numbers']);
    assert.equal(h.log.sounds, 0, 'no sound for what happened while the app was closed');
    assert.equal(h.log.mailChanged, 1, 'the lists are refreshed');
    assert.ok(h.requests.some((request) => request.method === 'DELETE' && request.url === '/api/reminders/back'));
    await h.store.runWork();
    assert.equal(h.toasts.length, 1);
  });

  it('plays the sound for a follow-up that becomes due while the app is open, and not again after a reload', async () => {
    const h = makeStore({ onServer: true, serverJobsList: [], background: { ready: true, reason: 'ready' } });
    await h.store.runWork();
    h.server.jobs = [toStoredJob(followUp({ id: 'due', status: 'due', dueAt: iso(0) }))];
    await h.store.runWork();
    assert.equal(h.toasts.length, 1);
    assert.equal(h.log.sounds, 1);
    assert.equal(h.log.mailChanged, 0, 'a follow-up changes nothing in the folders');

    const reloaded = makeStore({ onServer: true, serverJobsList: h.server.jobs, background: { ready: true, reason: 'ready' } });
    for (const [key, value] of h.memory) reloaded.memory.set(key, value);
    await reloaded.store.runWork();
    assert.deepEqual(reloaded.toasts, [], 'already announced in this browser');
  });

  it('remembers what was announced per person', async () => {
    const h = makeStore({ onServer: true, serverJobsList: [toStoredJob(followUp({ id: 'due', status: 'due' }))], background: { ready: true, reason: 'ready' } });
    await h.store.runWork();
    assert.ok([...h.memory.keys()].every((key) => key.endsWith('.alice@example.test')));
    assert.deepEqual(JSON.parse(h.memory.get('astral-mail.reminders-announced.alice@example.test')), ['due']);
  });
});
