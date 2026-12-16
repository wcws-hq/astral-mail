import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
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
} from '../../web/js/views/mail/scheduled-model.js';

const ready = { configured: true, configuredAt: '2030-01-02T10:00:00.000Z', state: 'ok', imapAvailable: true, imap: 'ok', copyToSelf: false };
const formatDate = () => 'Jan 2, 2030';

describe('scheduleReadiness', () => {
  it('lets a configured, accepted app password schedule', () => {
    assert.deepEqual(scheduleReadiness(ready), { ready: true, reason: '' });
  });

  it('explains in one plain sentence why it cannot, and points to Settings', () => {
    const cases = [
      [null, /could not be checked/],
      [{ configured: false, imapAvailable: true, imap: 'not_configured', copyToSelf: false }, /needs an app password/],
      [{ ...ready, state: 'rejected' }, /no longer accepts/],
      [{ ...ready, state: 'unreadable' }, /entered again/],
    ];
    for (const [credential, pattern] of cases) {
      const result = scheduleReadiness(credential);
      assert.equal(result.ready, false);
      assert.match(result.reason, pattern);
      assert.equal(result.reason.split(/(?<=\.)\s/).length <= 2, true, 'short');
      assert.doesNotMatch(result.reason, /[\u2014\u2013]/, 'no dashes');
    }
    assert.equal(SCHEDULE_SETTINGS_HASH, '#/settings/scheduled-send');
  });
});

describe('describeCredential and describeImap', () => {
  it('words each state of the app password', () => {
    assert.equal(describeCredential(null, formatDate).tone, 'off');
    assert.equal(describeCredential({ configured: false }, formatDate).title, 'Not set up');
    const ok = describeCredential(ready, formatDate);
    assert.equal(ok.tone, 'ok');
    assert.match(ok.detail, /Added Jan 2, 2030\./);
    assert.equal(describeCredential({ ...ready, state: 'rejected' }, formatDate).tone, 'warn');
    assert.match(describeCredential({ ...ready, state: 'unreadable' }, formatDate).detail, /encryption key/);
  });

  it('tells the person plainly what happens to the Sent folder', () => {
    assert.equal(describeImap({ configured: false }), null);
    assert.equal(describeImap(ready)?.tone, 'ok');
    assert.match(describeImap({ ...ready, imapAvailable: false, imap: 'not_configured' })?.text ?? '', /will not appear in Sent/);
    assert.match(describeImap({ ...ready, imap: 'rejected' })?.text ?? '', /does not allow IMAP/);
    assert.equal(describeImap({ ...ready, imap: 'unreachable' })?.tone, 'warn');
    assert.match(describeImap({ ...ready, imap: 'not_configured' })?.text ?? '', /not been checked/);
  });

  it('adds a sentence to the schedule dialog only when messages will not be filed in Sent', () => {
    assert.equal(sentFolderNote(ready), '');
    assert.equal(sentFolderNote({ ...ready, imap: 'rejected' }), 'It will not appear in your Sent folder.');
    assert.equal(sentFolderNote({ ...ready, imapAvailable: false, copyToSelf: true }), 'It will not appear in your Sent folder, but a copy goes to your inbox.');
  });

  it('never uses dashes or emoji in the words people read', () => {
    const texts = [
      describeCredential(null, formatDate).detail,
      describeCredential(ready, formatDate).detail,
      describeCredential({ ...ready, state: 'rejected' }, formatDate).detail,
      describeImap({ ...ready, imap: 'rejected' }).text,
      describeImap({ ...ready, imapAvailable: false }).text,
      ...Object.values(STATUS_LABELS),
    ];
    for (const text of texts) assert.doesNotMatch(text, /[\u2013\u2014\u{1F300}-\u{1FAFF}]/u, text);
  });
});

describe('the Scheduled list', () => {
  it('has a label for every status the server reports', () => {
    for (const status of ['pending', 'sending', 'sent', 'failed', 'attention']) assert.ok(STATUS_LABELS[status], status);
  });

  it('says what happened to the Sent copy of a sent message', () => {
    assert.equal(copyLabel({ status: 'sent', copy: 'filed' }), 'A copy is in Sent.');
    assert.match(copyLabel({ status: 'sent', copy: 'not_filed' }), /could not be filed/);
    assert.match(copyLabel({ status: 'sent', copy: 'skipped' }), /No copy/);
    assert.equal(copyLabel({ status: 'sent' }), '');
    assert.equal(copyLabel({ status: 'failed', copy: 'filed' }), '');
  });
});

describe('failure notices', () => {
  const jobs = [
    { id: 'a', status: 'failed', summary: { subject: 'Budget' } },
    { id: 'b', status: 'attention', summary: { subject: '' } },
    { id: 'c', status: 'sent', summary: { subject: 'Done' } },
    { id: 'd', status: 'pending', summary: { subject: 'Later' } },
  ];

  it('picks failed and unreadable jobs that were not announced yet', () => {
    assert.deepEqual(unseenFailures(jobs, new Set()).map((job) => job.id), ['a', 'b']);
    assert.deepEqual(unseenFailures(jobs, new Set(['a'])).map((job) => job.id), ['b']);
    assert.deepEqual(unseenFailures(jobs, new Set(['a', 'b'])), []);
  });

  it('words one failure with its subject and several with a count', () => {
    assert.equal(failureToast([]), null);
    assert.equal(failureToast([jobs[0]]), 'A scheduled message (Budget) was not sent. Open Scheduled to see why.');
    assert.equal(failureToast([jobs[1]]), 'A scheduled message was not sent. Open Scheduled to see why.');
    assert.equal(failureToast([jobs[0], jobs[1]]), '2 scheduled messages were not sent. Open Scheduled to see why.');
  });

  it('remembers announced ids, forgets jobs that are gone and stays bounded', () => {
    assert.deepEqual(rememberFailures(new Set(['x', 'a']), ['b'], ['a', 'b']), ['a', 'b']);
    const many = Array.from({ length: MAX_REMEMBERED_FAILURES + 50 }, (_, index) => `id-${index}`);
    const kept = rememberFailures(new Set(), many, many);
    assert.equal(kept.length, MAX_REMEMBERED_FAILURES);
    assert.equal(kept.at(-1), many.at(-1));
  });
});

const auto = { state: 'ok', retryAfterSeconds: 0, appName: 'astral-mail scheduled send', imap: true, pendingRemovals: 0 };

describe('describeAutoSetup', () => {
  it('offers nothing when the server has no mailcow API key', () => {
    assert.deepEqual(describeAutoSetup(null), { canStart: false, notice: null, pending: null });
  });

  it('is ready when the key works or has not been tried yet', () => {
    assert.deepEqual(describeAutoSetup(auto), { canStart: true, notice: null, pending: null });
    assert.deepEqual(describeAutoSetup({ ...auto, state: 'unknown' }), { canStart: true, notice: null, pending: null });
  });

  it('explains a refused key, tells the administrator what to check, and waits while the server is paused', () => {
    const paused = describeAutoSetup({ ...auto, state: 'unauthorized', retryAfterSeconds: 200 });
    assert.equal(paused.canStart, false);
    assert.equal(paused.notice.tone, 'warn');
    assert.match(paused.notice.text, /allowed addresses include this server/);
    assert.match(paused.notice.text, /about 4 minutes/);
    assert.match(paused.notice.text, /by hand/);
    assert.equal(describeAutoSetup({ ...auto, state: 'unauthorized', retryAfterSeconds: 0 }).canStart, true);
  });

  it('says a read-only key cannot create app passwords, and does not offer the button', () => {
    const readOnly = describeAutoSetup({ ...auto, state: 'forbidden' });
    assert.equal(readOnly.canStart, false);
    assert.match(readOnly.notice.text, /read and write/);
  });

  it('lets the person try again when mailcow did not answer', () => {
    const down = describeAutoSetup({ ...auto, state: 'unreachable' });
    assert.equal(down.canStart, true);
    assert.match(down.notice.text, /try again/);
  });

  it('reports app passwords still waiting to be deleted in mailcow', () => {
    assert.match(describeAutoSetup({ ...auto, pendingRemovals: 1 }).pending, /^An app password could not be deleted in mailcow yet/);
    assert.match(describeAutoSetup({ ...auto, pendingRemovals: 3 }).pending, /^3 app passwords could not be deleted/);
  });

  it('writes no em-dashes and no emojis', () => {
    const everything = [
      autoSetupExplanation(auto),
      autoSetupExplanation(null),
      ...['unauthorized', 'forbidden', 'unreachable'].map((state) => describeAutoSetup({ ...auto, state, pendingRemovals: 2 }).notice.text),
      describeAutoSetup({ ...auto, pendingRemovals: 2 }).pending,
      removalNotice({ revocation: 'pending' }, true).text,
      describeCredential({ ...ready, source: 'app' }, formatDate).detail,
    ].join(' ');
    assert.doesNotMatch(everything, /\u2014|\p{Extended_Pictographic}/u);
  });
});

describe('autoSetupExplanation', () => {
  it('says exactly what is created: the name, what it can do, what it cannot, and that it can be removed', () => {
    const text = autoSetupExplanation(auto);
    assert.match(text, /limited password named astral-mail scheduled send followed by a short code in your mailcow account/);
    assert.match(text, /send and read mail over SMTP and IMAP only/);
    assert.match(text, /cannot open the mailcow admin or webmail/);
    assert.match(text, /remove it at any time/);
  });

  it('does not claim IMAP when the server has none', () => {
    const text = autoSetupExplanation({ ...auto, imap: false });
    assert.match(text, /send mail over SMTP only/);
    assert.doesNotMatch(text, /IMAP/);
  });
});

describe('removalNotice', () => {
  it('says whether mailcow was told', () => {
    assert.deepEqual(removalNotice({ revocation: 'done' }, true), { text: 'App password removed and deleted in mailcow.', type: 'success' });
    assert.equal(removalNotice({ revocation: 'pending' }, true).type, 'error');
    assert.match(removalNotice({ revocation: 'pending' }, true).text, /keep trying/);
    assert.deepEqual(removalNotice({ revocation: 'none' }, false), { text: 'App password removed.', type: 'success' });
  });
});

describe('describeCredential when the server can set the app password up', () => {
  it('points at Set this up for me only when that is offered', () => {
    assert.match(describeCredential(null, formatDate, true).detail, /^Choose Set this up for me below, or add an app password by hand/);
    assert.match(describeCredential(null, formatDate).detail, /^Add an app password below/);
  });
});

describe('describeCredential for an app password this server made', () => {
  it('says so in the ready line', () => {
    assert.match(describeCredential({ ...ready, source: 'app' }, formatDate).detail, /created for you in mailcow/);
    assert.doesNotMatch(describeCredential({ ...ready, source: 'manual' }, formatDate).detail, /created for you/);
  });
});

describe('when the server sets background access up at sign-in', () => {
  const none = { configured: false, imapAvailable: true, imap: 'not_configured', copyToSelf: false };
  const automatic = (state, extra = {}) => ({ enabled: state !== 'off', state, ...extra });
  const NO_PASSWORD_ASK = /^(?!.*(enter|paste|add an app password))/i;

  it('tells the person once, in plain words, that background access is on', () => {
    assert.equal(BACKGROUND_ON_TEXT, 'Background access is on: scheduled send, snooze and follow-ups now work while you are away. You can turn this off in Settings.');
    assert.doesNotMatch(BACKGROUND_ON_TEXT, /[\u2013\u2014]/);
  });

  it('says it is being set up, without asking for a password, while the task runs', () => {
    const result = scheduleReadiness(none, automatic('setting_up'));
    assert.deepEqual(result, { ready: false, reason: 'Background access is being set up, try again in a moment.' });
    assert.match(result.reason, NO_PASSWORD_ASK);
    assert.equal(scheduleReadiness({ ...ready, state: 'rejected' }, automatic('setting_up')).reason, result.reason);
  });

  it('explains each other state in one or two sentences and points to Settings where the person can act', () => {
    const states = {
      waiting: /set up automatically when you sign in/,
      failed: /could not be set up automatically/,
      off: /turned off automatic setup/,
    };
    for (const [state, pattern] of Object.entries(states)) {
      const result = scheduleReadiness(none, automatic(state));
      assert.equal(result.ready, false, state);
      assert.match(result.reason, pattern);
      assert.match(result.reason, /Settings/);
      assert.doesNotMatch(result.reason, /[\u2013\u2014]/);
    }
    assert.match(scheduleReadiness({ ...ready, state: 'rejected' }, automatic('needs_attention')).reason, /replaced automatically/);
  });

  it('changes nothing for a working app password, or for a server that does not set it up', () => {
    assert.deepEqual(scheduleReadiness(ready, automatic('ready')), { ready: true, reason: '' });
    assert.deepEqual(scheduleReadiness(ready, automatic('setting_up')), { ready: true, reason: '' });
    assert.deepEqual(scheduleReadiness(none, null), scheduleReadiness(none));
    assert.match(scheduleReadiness({ ...ready, state: 'rejected' }, automatic('off')).reason, /no longer accepts/);
  });

  it('words the card headline for each state', () => {
    const building = describeCredential(none, formatDate, true, automatic('setting_up'));
    assert.equal(building.title, 'Being set up');
    assert.match(building.detail, /updates by itself/);
    assert.match(describeCredential(none, formatDate, true, automatic('waiting')).detail, /also set up automatically the next time you sign in/);
    assert.equal(describeCredential({ ...ready, state: 'rejected' }, formatDate, true, automatic('setting_up')).title, 'Being replaced');
    assert.match(describeCredential({ ...ready, state: 'rejected' }, formatDate, true, automatic('needs_attention')).detail, /replaced automatically/);
    assert.equal(describeCredential(ready, formatDate, true, automatic('ready')).title, 'Ready');
  });

  it('says why a failed attempt failed, when the next one comes, and that the person can still act', () => {
    for (const reason of ['key_refused', 'key_read_only', 'mailcow_unavailable', 'mailcow_refused', 'verification_failed', 'pending_limit', 'unexpected']) {
      const notice = describeAutomatic(automatic('failed', { reason, retryAfterSeconds: 3540 }));
      assert.equal(notice?.tone, 'warn', reason);
      assert.match(notice?.text ?? '', /could not be set up automatically\. .+ tries again the next time you sign in, but not sooner than in about 59 minutes\. You can also choose Set this up for me below/, reason);
      assert.doesNotMatch(notice?.text ?? '', /[\u2013\u2014]/);
    }
    assert.doesNotMatch(describeAutomatic(automatic('failed', { reason: 'unexpected', retryAfterSeconds: 30 }))?.text ?? '', /not sooner/);
    assert.match(describeAutomatic(automatic('needs_attention'))?.text ?? '', /replaced automatically the next time you sign in/);
    for (const state of ['ready', 'setting_up', 'waiting', 'off']) assert.equal(describeAutomatic(automatic(state)), null, state);
    assert.equal(describeAutomatic(null), null);
  });

  it('says that removing the app password also turned automatic setup off', () => {
    assert.match(removalNotice({ revocation: 'done' }, true, automatic('ready')).text, /Automatic setup is now off for your account\.$/);
    assert.match(removalNotice({ revocation: 'none' }, false, automatic('ready')).text, /^App password removed\. Automatic setup is now off/);
    assert.equal(removalNotice({ revocation: 'pending' }, true, automatic('ready')).type, 'error');
    assert.doesNotMatch(removalNotice({ revocation: 'done' }, true).text, /Automatic/);
  });
});
