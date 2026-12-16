import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { registerBody } from '../../server/mailbox-jobs.ts';
import { classifyReplies as serverClassifyReplies, matchReply as serverMatchReply, normalizeSubject as serverNormalizeSubject } from '../../server/mailbox-jobs-model.ts';
import {
  CLOCK_SKEW_MS,
  DAY_MS,
  FOLLOW_UP_CHOICES,
  NUDGE_TEXT,
  classifyReplies,
  followUpDueAt,
  followUpHint,
  followUpLabel,
  followUpRequest,
  matchReply,
  noReplyText,
  normalizeSubject,
  parseFollowUpDays,
  pickSentCopy,
  prependNudge,
  recipientsLabel,
  trackedRecipients,
} from '../../web/js/views/mail/followup-model.js';
import { decodeWords, normalizeMessageId, readSourceHeaders, unescapeSource } from '../../web/js/views/mail/source-headers.js';

const T0 = Date.UTC(2030, 0, 1, 12);
const tracked = { messageId: '<sent@example.test>', recipients: ['bob@example.test', 'carol@example.test'], subject: 'Project timeline', sentAt: T0 };
const candidate = (overrides = {}) => ({ messageId: '<reply@example.test>', references: [], from: ['stranger@example.test'], subject: 'Something else', receivedAt: T0 + 3_600_000, ...overrides });

describe('the choices', () => {
  it('are Off and then 1, 2, 3, 5 and 7 days, with plain labels', () => {
    assert.deepEqual(FOLLOW_UP_CHOICES, [0, 1, 2, 3, 5, 7]);
    assert.deepEqual(FOLLOW_UP_CHOICES.map(followUpLabel), ['Off', '1 day', '2 days', '3 days', '5 days', '7 days']);
    assert.match(followUpHint(0), /Nothing is tracked/);
    assert.match(followUpHint(1), /after a day/);
    assert.match(followUpHint(3), /after 3 days/);
    assert.match(followUpHint(3), /not tracked/);
    for (const days of FOLLOW_UP_CHOICES) assert.doesNotMatch(followUpHint(days), /[\u2013\u2014]/);
  });

  it('reads the select value, falling back to Off for anything not offered', () => {
    assert.equal(parseFollowUpDays('3'), 3);
    assert.equal(parseFollowUpDays('0'), 0);
    for (const value of ['4', '30', '-1', 'x', '', undefined]) assert.equal(parseFollowUpDays(value), 0);
  });

  it('adds whole days to the send time', () => {
    assert.equal(followUpDueAt(T0, 3), T0 + 3 * DAY_MS);
  });
});

describe('trackedRecipients', () => {
  it('collects plain, lower-cased, repeat-free addresses from To, Cc and Bcc entries', () => {
    assert.deepEqual(trackedRecipients([['Bob <Bob@Example.test>', 'carol@example.test'], ['"Doe, Jane" <jane@example.test>'], ['bob@example.test', 'not an address']]), ['bob@example.test', 'carol@example.test', 'jane@example.test']);
    assert.deepEqual(trackedRecipients([[], []]), []);
  });

  it('keeps at most ten', () => {
    assert.equal(trackedRecipients([Array.from({ length: 14 }, (_unused, index) => `user${index}@example.test`)]).length, 10);
  });
});

describe('matchReply', () => {
  it('matches In-Reply-To and References, whatever the subject or the sender', () => {
    assert.equal(matchReply(candidate({ inReplyTo: '<SENT@example.test>' }), tracked), 'thread');
    assert.equal(matchReply(candidate({ references: ['<root@x>', '<sent@example.test>'] }), tracked), 'thread');
  });

  it('matches a recipient who writes with the same subject', () => {
    assert.equal(matchReply(candidate({ from: ['bob@example.test'], subject: 'RE: Re: project timeline' }), tracked), 'sender');
  });

  it('does not match strangers with the same subject, or a recipient with another subject, or an empty subject', () => {
    assert.equal(matchReply(candidate({ subject: 'Re: Project timeline' }), tracked), null);
    assert.equal(matchReply(candidate({ from: ['bob@example.test'], subject: 'Lunch?' }), tracked), null);
    assert.equal(matchReply(candidate({ from: ['bob@example.test'], subject: 'Re:' }), { ...tracked, subject: '' }), null);
  });

  it('relies on sender and subject when the Message-ID is unknown', () => {
    const unknown = { ...tracked, messageId: undefined };
    assert.equal(matchReply(candidate({ inReplyTo: '<sent@example.test>' }), unknown), null);
    assert.equal(matchReply(candidate({ from: ['carol@example.test'], subject: 'Re: Project timeline' }), unknown), 'sender');
  });

  it('ignores mail from before the message was sent, allowing for clocks, and the message itself', () => {
    assert.equal(matchReply(candidate({ inReplyTo: tracked.messageId, receivedAt: T0 - CLOCK_SKEW_MS - 1 }), tracked), null);
    assert.equal(matchReply(candidate({ inReplyTo: tracked.messageId, receivedAt: T0 - CLOCK_SKEW_MS }), tracked), 'thread');
    assert.equal(matchReply(candidate({ messageId: '<SENT@example.test>', references: ['<sent@example.test>'], from: ['bob@example.test'], subject: tracked.subject }), tracked), null);
    assert.equal(matchReply(candidate({ inReplyTo: tracked.messageId, receivedAt: Number.NaN }), tracked), null);
  });

  it('cancels only on a thread match: a look-alike is a possible reply with the address that matched', () => {
    const reply = candidate({ inReplyTo: tracked.messageId });
    const lookalike = candidate({ from: ['BOB@example.test'], subject: 'Re: Project timeline' });
    assert.deepEqual(classifyReplies([candidate(), reply], tracked), { kind: 'thread' });
    assert.deepEqual(classifyReplies([lookalike], tracked), { kind: 'possible', from: 'bob@example.test' });
    assert.deepEqual(classifyReplies([lookalike, reply], tracked), { kind: 'thread' });
    assert.deepEqual(classifyReplies([candidate()], tracked), { kind: 'none' });
  });

  it('agrees with the server on every case, so a reply is recognised the same way in both places', () => {
    const cases = [
      candidate({ inReplyTo: '<sent@example.test>' }),
      candidate({ references: ['<sent@example.test>'] }),
      candidate({ from: ['bob@example.test'], subject: 'Re: Project timeline' }),
      candidate({ from: ['Bob@Example.Test'], subject: 'RE: RE: PROJECT   TIMELINE' }),
      candidate({ from: ['bob@example.test'], subject: 'Lunch' }),
      candidate({ subject: 'Re: Project timeline' }),
      candidate({ inReplyTo: '<sent@example.test>', receivedAt: T0 - DAY_MS }),
      candidate({ messageId: '<sent@example.test>', from: ['bob@example.test'], subject: 'Project timeline' }),
      candidate({ from: ['carol@example.test'], subject: 'Fwd: Project timeline' }),
      candidate({ from: ['bob@example.test'], subject: 'AW: Project timeline' }),
    ];
    for (const entry of cases) {
      for (const messageId of ['<sent@example.test>', undefined]) {
        const subject = { ...tracked, messageId };
        assert.equal(matchReply(entry, subject), serverMatchReply(entry, subject) ?? null, JSON.stringify([entry, messageId]));
      }
    }
    const finding = [candidate({ from: ['bob@example.test'], subject: 'Re: Project timeline' }), candidate({ inReplyTo: '<sent@example.test>' }), candidate({ from: ['carol@example.test'], subject: 'Re: Project timeline' })];
    for (const list of [finding, finding.slice(0, 1), finding.slice(2), []]) assert.deepEqual(classifyReplies(list, tracked), serverClassifyReplies(list, tracked), 'the same finding in both places');
    for (const subject of ['RE: Re: FW: Plan   for   Monday', 'AW: Antw: Angebot', 'Re[2]: Budget', 'Reply plan', 'Re:', '', 'No prefix']) {
      assert.equal(normalizeSubject(subject), serverNormalizeSubject(subject), subject);
    }
  });
});

describe('pickSentCopy', () => {
  const copy = (uid, overrides = {}) => ({ uid, subject: 'Project timeline', to: ['bob@example.test'], cc: [], messageId: `<m${uid}@example.test>`, ...overrides });
  const wanted = { subject: 'Project timeline', recipients: ['bob@example.test'] };

  it('takes the newest message with the subject that went to a recipient', () => {
    assert.equal(pickSentCopy([copy(4), copy(6), copy(5, { subject: 'Other' })], wanted)?.uid, 6);
    assert.equal(pickSentCopy([copy(4, { to: ['zed@example.test'], cc: ['bob@example.test'] })], wanted)?.uid, 4);
  });

  it('ignores the case and spacing of the subject, and other subjects', () => {
    assert.equal(pickSentCopy([copy(4, { subject: '  project TIMELINE ' })], wanted)?.uid, 4);
    assert.equal(pickSentCopy([copy(4, { subject: 'Re: Project timeline' })], wanted), null);
  });

  it('accepts a single same-subject message when the recipients were all Bcc, and no more than one', () => {
    assert.equal(pickSentCopy([copy(4, { to: [] })], wanted)?.uid, 4);
    assert.equal(pickSentCopy([copy(4, { to: [] }), copy(5, { to: [] })], wanted), null);
    assert.equal(pickSentCopy([], wanted), null);
  });
});

describe('followUpRequest', () => {
  const input = { sentAt: T0, days: 3, subject: 'Contract draft', recipients: ['bob@example.test'], messageId: '<sent@example.test>', sent: { path: 'Sent', uid: 12 } };

  it('is what the server accepts, with only the allowed fields', () => {
    const body = followUpRequest(input);
    assert.deepEqual(body, { kind: 'followup', sentAt: '2030-01-01T12:00:00.000Z', days: 3, subject: 'Contract draft', to: ['bob@example.test'], messageId: '<sent@example.test>', sent: { path: 'Sent', uid: 12 } });
    assert.deepEqual(registerBody.parse(body), body);
  });

  it('keeps a follow-up whose sent copy was not found, and cuts the subject', () => {
    const body = followUpRequest({ ...input, messageId: '', sent: undefined, subject: 's'.repeat(400) });
    assert.equal('messageId' in body, false);
    assert.equal('sent' in body, false);
    assert.equal(body.subject.length, 200);
    assert.ok(registerBody.safeParse(body).success);
  });
});

describe('wording', () => {
  it('names who has not replied', () => {
    assert.equal(recipientsLabel(['a@x.test']), 'a@x.test');
    assert.equal(recipientsLabel(['a@x.test', 'b@x.test']), 'a@x.test and b@x.test');
    assert.equal(recipientsLabel(['a@x.test', 'b@x.test', 'c@x.test']), 'a@x.test, b@x.test and 1 other');
    assert.equal(recipientsLabel(['a@x.test', 'b@x.test', 'c@x.test', 'd@x.test']), 'a@x.test, b@x.test and 2 others');
    assert.equal(noReplyText({ to: ['bob@example.test'], subject: 'Contract draft', days: 3 }), 'No reply from bob@example.test to "Contract draft" after 3 days');
    assert.equal(noReplyText({ to: ['bob@example.test'], subject: 'Contract draft', days: 3, possibleReplyFrom: 'bob@example.test' }), 'A reply that looks like it came from bob@example.test arrived (to "Contract draft")');
    assert.equal(noReplyText({ to: ['bob@example.test'], subject: '', days: 1 }), 'No reply from bob@example.test to your message after 1 day');
  });

  it('puts the nudge before what SOGo wrote, in plain text or HTML, in plain words', () => {
    assert.equal(prependNudge('> quoted', false), `${NUDGE_TEXT}\n\n> quoted`);
    assert.equal(prependNudge('<blockquote>quoted</blockquote>', true), `<p>${NUDGE_TEXT}</p><p><br></p><blockquote>quoted</blockquote>`);
    assert.doesNotMatch(NUDGE_TEXT, /[\u2013\u2014]/);
    assert.ok(NUDGE_TEXT.length < 140);
  });
});

describe('reading message headers from the source', () => {
  const escaped = [
    'Return-Path: &lt;bob@example.test&gt;',
    'From: =?utf-8?B?Sm9zw6k=?= &lt;Jose@Example.test&gt;',
    'To: Alice &lt;alice@example.test&gt;,',
    '  "Doe, Jane" &lt;jane@example.test&gt;',
    'Cc: carol@example.test',
    'Subject: =?utf-8?Q?Re:_Caf=C3=A9?= =?utf-8?Q?_menu?=',
    'Message-ID: &lt;Abc.123@Mail.Example.Test&gt;',
    'In-Reply-To: &lt;sent@example.test&gt;',
    'References: &lt;root@example.test&gt;',
    ' &lt;sent@example.test&gt;',
    'Date: Tue, 01 Jan 2030 12:00:00 +0000',
    '',
    'Body &lt;b&gt;never read&lt;/b&gt; Message-ID: &lt;not-a-header@x&gt;',
  ].join('\r\n');

  it('undoes the HTML escaping SOGo applies', () => {
    assert.equal(unescapeSource('a &lt;b&gt; &amp; &quot;c&quot; &#39;d&#39;'), 'a <b> & "c" \'d\'');
  });

  it('reads the ids, addresses, subject and date, and nothing from the body', () => {
    const headers = readSourceHeaders(escaped);
    assert.equal(headers.messageId, '<Abc.123@Mail.Example.Test>');
    assert.equal(headers.inReplyTo, '<sent@example.test>');
    assert.deepEqual(headers.references, ['<root@example.test>', '<sent@example.test>']);
    assert.deepEqual(headers.from, ['jose@example.test']);
    assert.deepEqual(headers.to, ['alice@example.test', 'jane@example.test']);
    assert.deepEqual(headers.cc, ['carol@example.test']);
    assert.equal(headers.subject, 'Re: Café menu');
    assert.equal(headers.date, T0);
  });

  it('copes with a source that is missing fields, or has nothing but a header block', () => {
    const headers = readSourceHeaders('Subject: Hi\n');
    assert.equal(headers.messageId, '');
    assert.deepEqual(headers.references, []);
    assert.deepEqual(headers.from, []);
    assert.equal(headers.date, null);
    assert.equal(readSourceHeaders('').subject, '');
  });

  it('decodes encoded words and leaves what it cannot decode', () => {
    assert.equal(decodeWords('=?utf-8?B?SGVsbG8=?= world'), 'Hello world');
    assert.equal(decodeWords('=?x-unknown-charset?Q?abc?='), '=?x-unknown-charset?Q?abc?=');
    assert.equal(decodeWords('plain'), 'plain');
  });

  it('normalises Message-IDs', () => {
    assert.equal(normalizeMessageId(' <a@b> '), '<a@b>');
    assert.equal(normalizeMessageId('a@b'), '<a@b>');
    assert.equal(normalizeMessageId(''), '');
    assert.equal(normalizeMessageId('a b'), '');
  });
});
