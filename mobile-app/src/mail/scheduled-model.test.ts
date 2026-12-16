import {
  MAX_REMEMBERED_FAILURES,
  SCHEDULE_SETTINGS_HASH,
  STATUS_LABELS,
  BACKGROUND_ON_TEXT,
  autoSetupExplanation,
  copyLabel,
  describeAutomatic,
  describeAutoSetup,
  describeCredential,
  describeImap,
  failureToast,
  rememberFailures,
  removalNotice,
  scheduleReadiness,
  sentFolderNote,
  unseenFailures,
} from './scheduled-model';
import type { Automatic, Credential } from './scheduled-model';
import { must } from './test-support';

const ready = {
  configured: true,
  configuredAt: '2030-01-02T10:00:00.000Z',
  state: 'ok',
  imapAvailable: true,
  imap: 'ok',
  copyToSelf: false,
};
const formatDate = () => 'Jan 2, 2030';

describe('scheduleReadiness', () => {
  it('lets a configured, accepted app password schedule', () => {
    expect(scheduleReadiness(ready)).toStrictEqual({ ready: true, reason: '' });
  });

  it('explains in one plain sentence why it cannot, and points to Settings', () => {
    const cases: [Credential | null, RegExp][] = [
      [null, /could not be checked/],
      [{ configured: false, imapAvailable: true, imap: 'not_configured', copyToSelf: false }, /needs an app password/],
      [{ ...ready, state: 'rejected' }, /no longer accepts/],
      [{ ...ready, state: 'unreadable' }, /entered again/],
    ];
    for (const [credential, pattern] of cases) {
      const result = scheduleReadiness(credential);
      expect(result.ready).toBe(false);
      expect(result.reason).toMatch(pattern);
      expect(result.reason.split(/(?<=\.)\s/).length <= 2).toBe(true);
      expect(result.reason).not.toMatch(/[\u2014\u2013]/);
    }
    expect(SCHEDULE_SETTINGS_HASH).toBe('#/settings/scheduled-send');
  });
});

describe('describeCredential and describeImap', () => {
  it('words each state of the app password', () => {
    expect(describeCredential(null, formatDate).tone).toBe('off');
    expect(describeCredential({ configured: false }, formatDate).title).toBe('Not set up');
    const ok = describeCredential(ready, formatDate);
    expect(ok.tone).toBe('ok');
    expect(ok.detail).toMatch(/Added Jan 2, 2030\./);
    expect(describeCredential({ ...ready, state: 'rejected' }, formatDate).tone).toBe('warn');
    expect(describeCredential({ ...ready, state: 'unreadable' }, formatDate).detail).toMatch(/encryption key/);
  });

  it('tells the person plainly what happens to the Sent folder', () => {
    expect(describeImap({ configured: false })).toBe(null);
    expect(describeImap(ready)?.tone).toBe('ok');
    expect(describeImap({ ...ready, imapAvailable: false, imap: 'not_configured' })?.text ?? '').toMatch(
      /will not appear in Sent/,
    );
    expect(describeImap({ ...ready, imap: 'rejected' })?.text ?? '').toMatch(/does not allow IMAP/);
    expect(describeImap({ ...ready, imap: 'unreachable' })?.tone).toBe('warn');
    expect(describeImap({ ...ready, imap: 'not_configured' })?.text ?? '').toMatch(/not been checked/);
  });

  it('adds a sentence to the schedule dialog only when messages will not be filed in Sent', () => {
    expect(sentFolderNote(ready)).toBe('');
    expect(sentFolderNote({ ...ready, imap: 'rejected' })).toBe('It will not appear in your Sent folder.');
    expect(sentFolderNote({ ...ready, imapAvailable: false, copyToSelf: true })).toBe(
      'It will not appear in your Sent folder, but a copy goes to your inbox.',
    );
  });

  it('never uses dashes or emoji in the words people read', () => {
    const texts = [
      describeCredential(null, formatDate).detail,
      describeCredential(ready, formatDate).detail,
      describeCredential({ ...ready, state: 'rejected' }, formatDate).detail,
      must(describeImap({ ...ready, imap: 'rejected' })).text,
      must(describeImap({ ...ready, imapAvailable: false })).text,
      ...Object.values(STATUS_LABELS),
    ];
    for (const text of texts) expect(text).not.toMatch(/[\u2013\u2014\u{1F300}-\u{1FAFF}]/u);
  });
});

describe('the Scheduled list', () => {
  it('has a label for every status the server reports', () => {
    for (const status of ['pending', 'sending', 'sent', 'failed', 'attention'])
      expect(STATUS_LABELS[status]).toBeTruthy();
  });

  it('says what happened to the Sent copy of a sent message', () => {
    expect(copyLabel({ status: 'sent', copy: 'filed' })).toBe('A copy is in Sent.');
    expect(copyLabel({ status: 'sent', copy: 'not_filed' })).toMatch(/could not be filed/);
    expect(copyLabel({ status: 'sent', copy: 'skipped' })).toMatch(/No copy/);
    expect(copyLabel({ status: 'sent' })).toBe('');
    expect(copyLabel({ status: 'failed', copy: 'filed' })).toBe('');
  });
});

describe('failure notices', () => {
  const jobs = [
    { id: 'a', status: 'failed', summary: { subject: 'Budget' } },
    { id: 'b', status: 'attention', summary: { subject: '' } },
    { id: 'c', status: 'sent', summary: { subject: 'Done' } },
    { id: 'd', status: 'pending', summary: { subject: 'Later' } },
  ];

  const job = (index: number) => must(jobs[index]);

  it('picks failed and unreadable jobs that were not announced yet', () => {
    expect(unseenFailures(jobs, new Set()).map((job) => job.id)).toStrictEqual(['a', 'b']);
    expect(unseenFailures(jobs, new Set(['a'])).map((job) => job.id)).toStrictEqual(['b']);
    expect(unseenFailures(jobs, new Set(['a', 'b']))).toStrictEqual([]);
  });

  it('words one failure with its subject and several with a count', () => {
    expect(failureToast([])).toBe(null);
    expect(failureToast([job(0)])).toBe('A scheduled message (Budget) was not sent. Open Scheduled to see why.');
    expect(failureToast([job(1)])).toBe('A scheduled message was not sent. Open Scheduled to see why.');
    expect(failureToast([job(0), job(1)])).toBe('2 scheduled messages were not sent. Open Scheduled to see why.');
  });

  it('remembers announced ids, forgets jobs that are gone and stays bounded', () => {
    expect(rememberFailures(new Set(['x', 'a']), ['b'], ['a', 'b'])).toStrictEqual(['a', 'b']);
    const many = Array.from({ length: MAX_REMEMBERED_FAILURES + 50 }, (_, index) => `id-${index}`);
    const kept = rememberFailures(new Set(), many, many);
    expect(kept.length).toBe(MAX_REMEMBERED_FAILURES);
    expect(kept.at(-1)).toBe(many.at(-1));
  });
});

const auto = {
  state: 'ok',
  retryAfterSeconds: 0,
  appName: 'astral-mail scheduled send',
  imap: true,
  pendingRemovals: 0,
};

describe('describeAutoSetup', () => {
  it('offers nothing when the server has no mailcow API key', () => {
    expect(describeAutoSetup(null)).toStrictEqual({ canStart: false, notice: null, pending: null });
  });

  it('is ready when the key works or has not been tried yet', () => {
    expect(describeAutoSetup(auto)).toStrictEqual({ canStart: true, notice: null, pending: null });
    expect(describeAutoSetup({ ...auto, state: 'unknown' })).toStrictEqual({
      canStart: true,
      notice: null,
      pending: null,
    });
  });

  it('explains a refused key, tells the administrator what to check, and waits while the server is paused', () => {
    const paused = describeAutoSetup({ ...auto, state: 'unauthorized', retryAfterSeconds: 200 });
    expect(paused.canStart).toBe(false);
    expect(must(paused.notice).tone).toBe('warn');
    expect(must(paused.notice).text).toMatch(/allowed addresses include this server/);
    expect(must(paused.notice).text).toMatch(/about 4 minutes/);
    expect(must(paused.notice).text).toMatch(/by hand/);
    expect(describeAutoSetup({ ...auto, state: 'unauthorized', retryAfterSeconds: 0 }).canStart).toBe(true);
  });

  it('says a read-only key cannot create app passwords, and does not offer the button', () => {
    const readOnly = describeAutoSetup({ ...auto, state: 'forbidden' });
    expect(readOnly.canStart).toBe(false);
    expect(must(readOnly.notice).text).toMatch(/read and write/);
  });

  it('lets the person try again when mailcow did not answer', () => {
    const down = describeAutoSetup({ ...auto, state: 'unreachable' });
    expect(down.canStart).toBe(true);
    expect(must(down.notice).text).toMatch(/try again/);
  });

  it('reports app passwords still waiting to be deleted in mailcow', () => {
    expect(describeAutoSetup({ ...auto, pendingRemovals: 1 }).pending).toMatch(
      /^An app password could not be deleted in mailcow yet/,
    );
    expect(describeAutoSetup({ ...auto, pendingRemovals: 3 }).pending).toMatch(/^3 app passwords could not be deleted/);
  });

  it('writes no em-dashes and no emojis', () => {
    const everything = [
      autoSetupExplanation(auto),
      autoSetupExplanation(null),
      ...['unauthorized', 'forbidden', 'unreachable'].map(
        (state) => must(describeAutoSetup({ ...auto, state, pendingRemovals: 2 }).notice).text,
      ),
      describeAutoSetup({ ...auto, pendingRemovals: 2 }).pending,
      removalNotice({ revocation: 'pending' }, true).text,
      describeCredential({ ...ready, source: 'app' }, formatDate).detail,
    ].join(' ');
    expect(everything).not.toMatch(/\u2014|\p{Extended_Pictographic}/u);
  });
});

describe('autoSetupExplanation', () => {
  it('says exactly what is created: the name, what it can do, what it cannot, and that it can be removed', () => {
    const text = autoSetupExplanation(auto);
    expect(text).toMatch(
      /limited password named astral-mail scheduled send followed by a short code in your mailcow account/,
    );
    expect(text).toMatch(/send and read mail over SMTP and IMAP only/);
    expect(text).toMatch(/cannot open the mailcow admin or webmail/);
    expect(text).toMatch(/remove it at any time/);
  });

  it('does not claim IMAP when the server has none', () => {
    const text = autoSetupExplanation({ ...auto, imap: false });
    expect(text).toMatch(/send mail over SMTP only/);
    expect(text).not.toMatch(/IMAP/);
  });
});

describe('removalNotice', () => {
  it('says whether mailcow was told', () => {
    expect(removalNotice({ revocation: 'done' }, true)).toStrictEqual({
      text: 'App password removed and deleted in mailcow.',
      type: 'success',
    });
    expect(removalNotice({ revocation: 'pending' }, true).type).toBe('error');
    expect(removalNotice({ revocation: 'pending' }, true).text).toMatch(/keep trying/);
    expect(removalNotice({ revocation: 'none' }, false)).toStrictEqual({
      text: 'App password removed.',
      type: 'success',
    });
  });
});

describe('describeCredential when the server can set the app password up', () => {
  it('points at Set this up for me only when that is offered', () => {
    expect(describeCredential(null, formatDate, true).detail).toMatch(
      /^Choose Set this up for me below, or add an app password by hand/,
    );
    expect(describeCredential(null, formatDate).detail).toMatch(/^Add an app password below/);
  });
});

describe('describeCredential for an app password this server made', () => {
  it('says so in the ready line', () => {
    expect(describeCredential({ ...ready, source: 'app' }, formatDate).detail).toMatch(/created for you in mailcow/);
    expect(describeCredential({ ...ready, source: 'manual' }, formatDate).detail).not.toMatch(/created for you/);
  });
});

describe('when the server sets background access up at sign-in', () => {
  const none = { configured: false, imapAvailable: true, imap: 'not_configured', copyToSelf: false };
  const automatic = (state: string, extra: Partial<Automatic> = {}) => ({ enabled: state !== 'off', state, ...extra });
  const NO_PASSWORD_ASK = /^(?!.*(enter|paste|add an app password))/i;

  it('tells the person once, in plain words, that background access is on', () => {
    expect(BACKGROUND_ON_TEXT).toBe(
      'Background access is on: scheduled send, snooze and follow-ups now work while you are away. You can turn this off in Settings.',
    );
    expect(BACKGROUND_ON_TEXT).not.toMatch(/[\u2013\u2014]/);
  });

  it('says it is being set up, without asking for a password, while the task runs', () => {
    const result = scheduleReadiness(none, automatic('setting_up'));
    expect(result).toStrictEqual({ ready: false, reason: 'Background access is being set up, try again in a moment.' });
    expect(result.reason).toMatch(NO_PASSWORD_ASK);
    expect(scheduleReadiness({ ...ready, state: 'rejected' }, automatic('setting_up')).reason).toBe(result.reason);
  });

  it('explains each other state in one or two sentences and points to Settings where the person can act', () => {
    const states = {
      waiting: /set up automatically when you sign in/,
      failed: /could not be set up automatically/,
      off: /turned off automatic setup/,
    };
    for (const [state, pattern] of Object.entries(states)) {
      const result = scheduleReadiness(none, automatic(state));
      expect(result.ready).toBe(false);
      expect(result.reason).toMatch(pattern);
      expect(result.reason).toMatch(/Settings/);
      expect(result.reason).not.toMatch(/[\u2013\u2014]/);
    }
    expect(scheduleReadiness({ ...ready, state: 'rejected' }, automatic('needs_attention')).reason).toMatch(
      /replaced automatically/,
    );
  });

  it('changes nothing for a working app password, or for a server that does not set it up', () => {
    expect(scheduleReadiness(ready, automatic('ready'))).toStrictEqual({ ready: true, reason: '' });
    expect(scheduleReadiness(ready, automatic('setting_up'))).toStrictEqual({ ready: true, reason: '' });
    expect(scheduleReadiness(none, null)).toStrictEqual(scheduleReadiness(none));
    expect(scheduleReadiness({ ...ready, state: 'rejected' }, automatic('off')).reason).toMatch(/no longer accepts/);
  });

  it('words the card headline for each state', () => {
    const building = describeCredential(none, formatDate, true, automatic('setting_up'));
    expect(building.title).toBe('Being set up');
    expect(building.detail).toMatch(/updates by itself/);
    expect(describeCredential(none, formatDate, true, automatic('waiting')).detail).toMatch(
      /also set up automatically the next time you sign in/,
    );
    expect(describeCredential({ ...ready, state: 'rejected' }, formatDate, true, automatic('setting_up')).title).toBe(
      'Being replaced',
    );
    expect(
      describeCredential({ ...ready, state: 'rejected' }, formatDate, true, automatic('needs_attention')).detail,
    ).toMatch(/replaced automatically/);
    expect(describeCredential(ready, formatDate, true, automatic('ready')).title).toBe('Ready');
  });

  it('says why a failed attempt failed, when the next one comes, and that the person can still act', () => {
    for (const reason of [
      'key_refused',
      'key_read_only',
      'mailcow_unavailable',
      'mailcow_refused',
      'verification_failed',
      'pending_limit',
      'unexpected',
    ]) {
      const notice = describeAutomatic(automatic('failed', { reason, retryAfterSeconds: 3540 }));
      expect(notice?.tone).toBe('warn');
      expect(notice?.text ?? '').toMatch(
        /could not be set up automatically\. .+ tries again the next time you sign in, but not sooner than in about 59 minutes\. You can also choose Set this up for me below/,
      );
      expect(notice?.text ?? '').not.toMatch(/[\u2013\u2014]/);
    }
    expect(
      describeAutomatic(automatic('failed', { reason: 'unexpected', retryAfterSeconds: 30 }))?.text ?? '',
    ).not.toMatch(/not sooner/);
    expect(describeAutomatic(automatic('needs_attention'))?.text ?? '').toMatch(
      /replaced automatically the next time you sign in/,
    );
    for (const state of ['ready', 'setting_up', 'waiting', 'off'])
      expect(describeAutomatic(automatic(state))).toBe(null);
    expect(describeAutomatic(null)).toBe(null);
  });

  it('says that removing the app password also turned automatic setup off', () => {
    expect(removalNotice({ revocation: 'done' }, true, automatic('ready')).text).toMatch(
      /Automatic setup is now off for your account\.$/,
    );
    expect(removalNotice({ revocation: 'none' }, false, automatic('ready')).text).toMatch(
      /^App password removed\. Automatic setup is now off/,
    );
    expect(removalNotice({ revocation: 'pending' }, true, automatic('ready')).type).toBe('error');
    expect(removalNotice({ revocation: 'done' }, true).text).not.toMatch(/Automatic/);
  });
});
