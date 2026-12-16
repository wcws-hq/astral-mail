import { followUpRequest } from './followup-model';
import { must } from './test-support';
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
  REMINDERS_SETTINGS_PATH,
} from './reminders-model';
import type { ReminderJob } from './reminders-model';
import { snoozeRequest } from './snooze-model';

const T0 = Date.UTC(2030, 0, 1, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (offset: number) => new Date(T0 + offset).toISOString();

const snooze = (overrides: Partial<ReminderJob> = {}): ReminderJob => ({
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
const followUp = (overrides: Partial<ReminderJob> = {}): ReminderJob => ({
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
    expect(jobs.map((job) => job.id)).toStrictEqual(['a', 'b']);
    expect(jobs.every((job) => job.origin === 'local')).toBeTruthy();
    expect(jobs[0]?.snoozed?.uid).toBe(7);
    expect(jobs[1]?.sent).toStrictEqual({ path: 'Sent', uid: 12 });
  });

  it('copes with anything that is not a list, fixes a bad status and drops unknown fields', () => {
    expect(normalizeLocalJobs(undefined)).toStrictEqual([]);
    expect(normalizeLocalJobs({})).toStrictEqual([]);
    const job = must(
      normalizeLocalJobs([{ ...toStoredJob(snooze()), status: 'weird', body: 'secret text', uid: 3 }])[0],
    );
    expect(job.status).toBe('waiting');
    expect('body' in job).toBe(false);
    expect('uid' in job).toBe(false);
  });

  it('keeps at most MAX_LOCAL_JOBS', () => {
    const many = Array.from({ length: MAX_LOCAL_JOBS + 10 }, (_unused, index) =>
      toStoredJob(snooze({ id: `s${index}` })),
    );
    expect(normalizeLocalJobs(many).length).toBe(MAX_LOCAL_JOBS);
  });

  it('stores a job without its origin', () => {
    expect('origin' in toStoredJob(snooze())).toBe(false);
  });
});

describe('local jobs from a registration', () => {
  it('turns a snooze into a waiting job', () => {
    const body = snoozeRequest({ subject: 'Hi', from: 'Dana', folder: 'INBOX', snoozedPath: 'Snoozed', at: T0 + HOUR });
    const job = localJobFrom(body, 'l1', T0);
    expect(job.status).toBe('waiting');
    expect(job.origin).toBe('local');
    expect(job.dueAt).toBe(iso(HOUR));
    expect(job.createdAt).toBe(iso(0));
    expect(normalizeLocalJobs([toStoredJob(job)]).length).toBe(1);
  });

  it('works out the due time of a follow-up like the server does', () => {
    const body = followUpRequest({ sentAt: T0, days: 3, subject: 'Hi', recipients: ['bob@example.test'] });
    const job = localJobFrom(body, 'l2', T0);
    expect(job.dueAt).toBe(iso(3 * DAY));
    expect(normalizeLocalJobs([toStoredJob(job)]).length).toBe(1);
  });
});

describe('who does the work', () => {
  const ready = { ready: true, reason: 'ready' };
  const notReady = { ready: false, reason: 'no_credential' };

  it('leaves server jobs to the server when its background access is ready', () => {
    expect(handledByServer(snooze(), ready)).toBe(true);
    expect(handledByServer(snooze(), notReady)).toBe(false);
    expect(handledByServer(snooze(), null)).toBe(false);
    expect(handledByServer(snooze({ origin: 'local' }), ready)).toBe(false);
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
    expect(noBackground.returns.map((job) => job.id)).toStrictEqual(['due-server', 'due-local']);
    expect(noBackground.replyChecksDue.map((job) => job.id)).toStrictEqual(['fu-due']);
    expect(noBackground.replyChecksEarly.map((job) => job.id)).toStrictEqual(['fu-later']);

    const withBackground = clientWork(jobs, ready, now);
    expect(withBackground.returns.map((job) => job.id)).toStrictEqual(['due-local']);
    expect(withBackground.replyChecksDue.map((job) => job.id)).toStrictEqual([]);
    expect(withBackground.replyChecksEarly.map((job) => job.id)).toStrictEqual(['fu-later']);
  });

  it('does not repeat a reply check within ten minutes', () => {
    const jobs = [followUp({ id: 'a' }), followUp({ id: 'b' })];
    const checked = new Map([['a', T0]]);
    expect(dueForCheck(jobs, checked, T0 + REPLY_CHECK_MS - 1).map((job) => job.id)).toStrictEqual(['b']);
    expect(dueForCheck(jobs, checked, T0 + REPLY_CHECK_MS).map((job) => job.id)).toStrictEqual(['a', 'b']);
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
    expect(groups.attention.map((job) => job.id)).toStrictEqual(['s-bad', 'f-bad', 'f-due']);
    expect(groups.snoozed.map((job) => job.id)).toStrictEqual(['s-soon', 's-late']);
    expect(groups.waiting.map((job) => job.id)).toStrictEqual(['f-wait']);
  });

  it('counts failed snoozes and unanswered follow-ups for the sidebar', () => {
    const jobs = [
      snooze(),
      snooze({ status: 'attention' }),
      followUp(),
      followUp({ status: 'due' }),
      followUp({ status: 'attention' }),
      snooze({ status: 'returned' }),
    ];
    expect(needsActionCount(jobs)).toBe(3);
    expect(needsAction(snooze({ status: 'due' }))).toBe(false);
  });

  it('labels each state in plain words', () => {
    expect(statusLabel(snooze())).toBe('Snoozed');
    expect(statusLabel(snooze({ status: 'attention' }))).toBe('Needs attention');
    expect(statusLabel(followUp())).toBe('Waiting for a reply');
    expect(statusLabel(followUp({ status: 'due' }))).toBe('No reply');
    expect(statusLabel(followUp({ status: 'attention' }))).toBe('Needs attention');
  });

  it('marks every job from the server as such', () => {
    expect(serverJobs([{ id: 'x' }])).toStrictEqual([{ id: 'x', origin: 'server' }]);
    expect(serverJobs(undefined)).toStrictEqual([]);
  });
});

describe('announcements', () => {
  it('picks snoozes that returned and follow-ups that became due, once', () => {
    const jobs = [
      snooze({ id: 'a', status: 'returned' }),
      snooze({ id: 'b' }),
      followUp({ id: 'c', status: 'due' }),
      followUp({ id: 'd' }),
    ];
    expect(unannounced(jobs, new Set()).map((job) => job.id)).toStrictEqual(['a', 'c']);
    expect(unannounced(jobs, new Set(['a'])).map((job) => job.id)).toStrictEqual(['c']);
  });

  it('says what happened in plain words', () => {
    expect(announcementText([])).toBe(null);
    expect(announcementText([snooze({ status: 'returned' })])).toBe('Back in your inbox: Quarterly numbers');
    expect(announcementText([followUp({ status: 'due' })])).toBe(
      'No reply from bob@example.test yet to "Contract draft". Open Reminders to follow up.',
    );
    expect(announcementText([snooze(), followUp()])).toBe('2 reminders are ready. Open Reminders to see them.');
    for (const text of [announcementText([snooze()]), announcementText([followUp()])])
      expect(text).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('what the person is told about background access', () => {
  it('says nothing when the server does everything', () => {
    expect(backgroundNotice({ ready: true, reason: 'ready' }, true)).toBe(null);
    expect(backgroundNotice(null, true)).toBe(null);
  });

  it('says plainly that messages come back when the app is open, without a link when nobody can fix it', () => {
    expect(backgroundNotice(null, false)).toStrictEqual({ text: FALLBACK_TEXT, link: false });
    expect(FALLBACK_TEXT).toBe(
      'Snoozed messages come back when you open Astral Mail, because background access is not set up.',
    );
    expect(must(backgroundNotice({ ready: false, reason: 'no_imap' }, true)).link).toBe(false);
    expect(must(backgroundNotice({ ready: false, reason: 'no_imap' }, true)).text).toMatch(
      /^Snoozed messages come back when you open Astral Mail/,
    );
  });

  it('links to Settings when the person can fix it, and explains what is wrong', () => {
    const expected = {
      no_credential: null,
      rejected: /no longer accepts/,
      imap_rejected: /does not allow IMAP/,
      unreadable: /entered again/,
      imap_unchecked: /could not be reached/,
    };
    for (const [reason, pattern] of Object.entries(expected)) {
      const notice = must(backgroundNotice({ ready: false, reason }, true));
      expect(notice.link).toBe(true);
      expect(notice.text.endsWith(FALLBACK_TEXT)).toBeTruthy();
      if (pattern) expect(notice.text).toMatch(pattern);
      expect(notice.text).not.toMatch(/[\u2013\u2014]/);
    }
    expect(REMINDERS_SETTINGS_LINK).toBe('#/settings/scheduled-send');
  });
});

describe('what the person is told while the server sets background access up at sign-in', () => {
  const missing = { ready: false, reason: 'no_credential' };

  it('says it is being set up, without a link, and what happens until then', () => {
    const notice = must(backgroundNotice(missing, true, { enabled: true, state: 'setting_up' }));
    expect(notice).toStrictEqual({
      text: 'Background access is being set up. Until then, snoozed messages come back when you open Astral Mail.',
      link: false,
    });
  });

  it('says what will happen and links to Settings when it waits, failed or needs attention', () => {
    for (const state of ['waiting', 'failed', 'needs_attention']) {
      const notice = must(backgroundNotice(missing, true, { enabled: true, state }));
      expect(notice.link).toBe(true);
      expect(notice.text.endsWith('Until then, snoozed messages come back when you open Astral Mail.')).toBeTruthy();
      expect(notice.text).not.toMatch(/app password in Settings|enter/i);
      expect(notice.text).not.toMatch(/[\u2013\u2014]/);
    }
  });

  it("keeps today's wording when the person turned it off, when the server does not do it, or when the problem is IMAP", () => {
    expect(backgroundNotice(missing, true, { enabled: false, state: 'off' })).toStrictEqual({
      text: FALLBACK_TEXT,
      link: true,
    });
    expect(backgroundNotice(missing, true, null)).toStrictEqual({ text: FALLBACK_TEXT, link: true });
    expect(
      must(backgroundNotice({ ready: false, reason: 'imap_rejected' }, true, { enabled: true, state: 'waiting' })).text,
    ).toMatch(/does not allow IMAP/);
    expect(backgroundNotice({ ready: true, reason: 'ready' }, true, { enabled: true, state: 'setting_up' })).toBe(null);
    expect(
      must(backgroundNotice({ ready: false, reason: 'no_imap' }, true, { enabled: true, state: 'setting_up' })).link,
    ).toBe(false);
  });
});

describe('settings location', () => {
  it('keeps local reminders under settings.AstralMail.reminders', () => {
    expect(REMINDERS_SETTINGS_PATH).toBe('reminders');
  });
});
