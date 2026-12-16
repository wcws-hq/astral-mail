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
} from './followup-model';

const T0 = Date.UTC(2030, 0, 1, 12);
const tracked = {
  messageId: '<sent@example.test>',
  recipients: ['bob@example.test', 'carol@example.test'],
  subject: 'Project timeline',
  sentAt: T0,
};
const candidate = (overrides = {}) => ({
  messageId: '<reply@example.test>',
  references: [],
  from: ['stranger@example.test'],
  subject: 'Something else',
  receivedAt: T0 + 3_600_000,
  ...overrides,
});

describe('the choices', () => {
  it('are Off and then 1, 2, 3, 5 and 7 days, with plain labels', () => {
    expect(FOLLOW_UP_CHOICES).toStrictEqual([0, 1, 2, 3, 5, 7]);
    expect(FOLLOW_UP_CHOICES.map(followUpLabel)).toStrictEqual([
      'Off',
      '1 day',
      '2 days',
      '3 days',
      '5 days',
      '7 days',
    ]);
    expect(followUpHint(0)).toMatch(/Nothing is tracked/);
    expect(followUpHint(1)).toMatch(/after a day/);
    expect(followUpHint(3)).toMatch(/after 3 days/);
    expect(followUpHint(3)).toMatch(/not tracked/);
    for (const days of FOLLOW_UP_CHOICES) expect(followUpHint(days)).not.toMatch(/[\u2013\u2014]/);
  });

  it('reads the select value, falling back to Off for anything not offered', () => {
    expect(parseFollowUpDays('3')).toBe(3);
    expect(parseFollowUpDays('0')).toBe(0);
    for (const value of ['4', '30', '-1', 'x', '', undefined]) expect(parseFollowUpDays(value)).toBe(0);
  });

  it('adds whole days to the send time', () => {
    expect(followUpDueAt(T0, 3)).toBe(T0 + 3 * DAY_MS);
  });
});

describe('trackedRecipients', () => {
  it('collects plain, lower-cased, repeat-free addresses from To, Cc and Bcc entries', () => {
    expect(
      trackedRecipients([
        ['Bob <Bob@Example.test>', 'carol@example.test'],
        ['"Doe, Jane" <jane@example.test>'],
        ['bob@example.test', 'not an address'],
      ]),
    ).toStrictEqual(['bob@example.test', 'carol@example.test', 'jane@example.test']);
    expect(trackedRecipients([[], []])).toStrictEqual([]);
  });

  it('keeps at most ten', () => {
    expect(
      trackedRecipients([Array.from({ length: 14 }, (_unused, index) => `user${index}@example.test`)]).length,
    ).toBe(10);
  });
});

describe('matchReply', () => {
  it('matches In-Reply-To and References, whatever the subject or the sender', () => {
    expect(matchReply(candidate({ inReplyTo: '<SENT@example.test>' }), tracked)).toBe('thread');
    expect(matchReply(candidate({ references: ['<root@x>', '<sent@example.test>'] }), tracked)).toBe('thread');
  });

  it('matches a recipient who writes with the same subject', () => {
    expect(matchReply(candidate({ from: ['bob@example.test'], subject: 'RE: Re: project timeline' }), tracked)).toBe(
      'sender',
    );
  });

  it('does not match strangers with the same subject, or a recipient with another subject, or an empty subject', () => {
    expect(matchReply(candidate({ subject: 'Re: Project timeline' }), tracked)).toBe(null);
    expect(matchReply(candidate({ from: ['bob@example.test'], subject: 'Lunch?' }), tracked)).toBe(null);
    expect(matchReply(candidate({ from: ['bob@example.test'], subject: 'Re:' }), { ...tracked, subject: '' })).toBe(
      null,
    );
  });

  it('relies on sender and subject when the Message-ID is unknown', () => {
    const unknown = { ...tracked, messageId: undefined };
    expect(matchReply(candidate({ inReplyTo: '<sent@example.test>' }), unknown)).toBe(null);
    expect(matchReply(candidate({ from: ['carol@example.test'], subject: 'Re: Project timeline' }), unknown)).toBe(
      'sender',
    );
  });

  it('ignores mail from before the message was sent, allowing for clocks, and the message itself', () => {
    expect(matchReply(candidate({ inReplyTo: tracked.messageId, receivedAt: T0 - CLOCK_SKEW_MS - 1 }), tracked)).toBe(
      null,
    );
    expect(matchReply(candidate({ inReplyTo: tracked.messageId, receivedAt: T0 - CLOCK_SKEW_MS }), tracked)).toBe(
      'thread',
    );
    expect(
      matchReply(
        candidate({
          messageId: '<SENT@example.test>',
          references: ['<sent@example.test>'],
          from: ['bob@example.test'],
          subject: tracked.subject,
        }),
        tracked,
      ),
    ).toBe(null);
    expect(matchReply(candidate({ inReplyTo: tracked.messageId, receivedAt: Number.NaN }), tracked)).toBe(null);
  });

  it('cancels only on a thread match: a look-alike is a possible reply with the address that matched', () => {
    const reply = candidate({ inReplyTo: tracked.messageId });
    const lookalike = candidate({ from: ['BOB@example.test'], subject: 'Re: Project timeline' });
    expect(classifyReplies([candidate(), reply], tracked)).toStrictEqual({ kind: 'thread' });
    expect(classifyReplies([lookalike], tracked)).toStrictEqual({ kind: 'possible', from: 'bob@example.test' });
    expect(classifyReplies([lookalike, reply], tracked)).toStrictEqual({ kind: 'thread' });
    expect(classifyReplies([candidate()], tracked)).toStrictEqual({ kind: 'none' });
  });

  it('recognises a reply by thread, by a recipient with the same subject, and never by mail from before the send', () => {
    const withId = tracked;
    const withoutId = { ...tracked, messageId: undefined };
    const cases: [ReturnType<typeof candidate>, 'thread' | 'sender' | null, 'thread' | 'sender' | null][] = [
      [candidate({ inReplyTo: '<sent@example.test>' }), 'thread', null],
      [candidate({ references: ['<sent@example.test>'] }), 'thread', null],
      [candidate({ from: ['bob@example.test'], subject: 'Re: Project timeline' }), 'sender', 'sender'],
      [candidate({ from: ['Bob@Example.Test'], subject: 'RE: RE: PROJECT   TIMELINE' }), 'sender', 'sender'],
      [candidate({ from: ['bob@example.test'], subject: 'Lunch' }), null, null],
      [candidate({ subject: 'Re: Project timeline' }), null, null],
      [candidate({ inReplyTo: '<sent@example.test>', receivedAt: T0 - DAY_MS }), null, null],
      [
        candidate({ messageId: '<sent@example.test>', from: ['bob@example.test'], subject: 'Project timeline' }),
        null,
        'sender',
      ],
      [candidate({ from: ['carol@example.test'], subject: 'Fwd: Project timeline' }), 'sender', 'sender'],
      [candidate({ from: ['bob@example.test'], subject: 'AW: Project timeline' }), 'sender', 'sender'],
    ];
    for (const [entry, expectedWithId, expectedWithoutId] of cases) {
      expect(matchReply(entry, withId)).toBe(expectedWithId);
      expect(matchReply(entry, withoutId)).toBe(expectedWithoutId);
    }
    const finding = [
      candidate({ from: ['bob@example.test'], subject: 'Re: Project timeline' }),
      candidate({ inReplyTo: '<sent@example.test>' }),
      candidate({ from: ['carol@example.test'], subject: 'Re: Project timeline' }),
    ];
    expect(classifyReplies(finding, tracked)).toStrictEqual({ kind: 'thread' });
    expect(classifyReplies(finding.slice(0, 1), tracked)).toStrictEqual({ kind: 'possible', from: 'bob@example.test' });
    expect(classifyReplies(finding.slice(2), tracked)).toStrictEqual({ kind: 'possible', from: 'carol@example.test' });
    expect(classifyReplies([], tracked)).toStrictEqual({ kind: 'none' });
    const subjects: [string, string][] = [
      ['RE: Re: FW: Plan   for   Monday', 'plan for monday'],
      ['AW: Antw: Angebot', 'angebot'],
      ['Re[2]: Budget', 'budget'],
      ['Reply plan', 'reply plan'],
      ['Re:', ''],
      ['', ''],
      ['No prefix', 'no prefix'],
    ];
    for (const [subject, expected] of subjects) expect(normalizeSubject(subject)).toBe(expected);
  });
});

describe('pickSentCopy', () => {
  const copy = (uid: number, overrides: Record<string, unknown> = {}) => ({
    uid,
    subject: 'Project timeline',
    to: ['bob@example.test'],
    cc: [],
    messageId: `<m${uid}@example.test>`,
    ...overrides,
  });
  const wanted = { subject: 'Project timeline', recipients: ['bob@example.test'] };

  it('takes the newest message with the subject that went to a recipient', () => {
    expect(pickSentCopy([copy(4), copy(6), copy(5, { subject: 'Other' })], wanted)?.uid).toBe(6);
    expect(pickSentCopy([copy(4, { to: ['zed@example.test'], cc: ['bob@example.test'] })], wanted)?.uid).toBe(4);
  });

  it('ignores the case and spacing of the subject, and other subjects', () => {
    expect(pickSentCopy([copy(4, { subject: '  project TIMELINE ' })], wanted)?.uid).toBe(4);
    expect(pickSentCopy([copy(4, { subject: 'Re: Project timeline' })], wanted)).toBe(null);
  });

  it('accepts a single same-subject message when the recipients were all Bcc, and no more than one', () => {
    expect(pickSentCopy([copy(4, { to: [] })], wanted)?.uid).toBe(4);
    expect(pickSentCopy([copy(4, { to: [] }), copy(5, { to: [] })], wanted)).toBe(null);
    expect(pickSentCopy([], wanted)).toBe(null);
  });
});

describe('followUpRequest', () => {
  const input = {
    sentAt: T0,
    days: 3,
    subject: 'Contract draft',
    recipients: ['bob@example.test'],
    messageId: '<sent@example.test>',
    sent: { path: 'Sent', uid: 12 },
  };

  it('is what the server accepts, with only the allowed fields', () => {
    const body = followUpRequest(input);
    expect(body).toStrictEqual({
      kind: 'followup',
      sentAt: '2030-01-01T12:00:00.000Z',
      days: 3,
      subject: 'Contract draft',
      to: ['bob@example.test'],
      messageId: '<sent@example.test>',
      sent: { path: 'Sent', uid: 12 },
    });
  });

  it('keeps a follow-up whose sent copy was not found, and cuts the subject', () => {
    const body = followUpRequest({ ...input, messageId: '', sent: undefined, subject: 's'.repeat(400) });
    expect('messageId' in body).toBe(false);
    expect('sent' in body).toBe(false);
    expect(body.subject.length).toBe(200);
  });
});

describe('wording', () => {
  it('names who has not replied', () => {
    expect(recipientsLabel(['a@x.test'])).toBe('a@x.test');
    expect(recipientsLabel(['a@x.test', 'b@x.test'])).toBe('a@x.test and b@x.test');
    expect(recipientsLabel(['a@x.test', 'b@x.test', 'c@x.test'])).toBe('a@x.test, b@x.test and 1 other');
    expect(recipientsLabel(['a@x.test', 'b@x.test', 'c@x.test', 'd@x.test'])).toBe('a@x.test, b@x.test and 2 others');
    expect(noReplyText({ to: ['bob@example.test'], subject: 'Contract draft', days: 3 })).toBe(
      'No reply from bob@example.test to "Contract draft" after 3 days',
    );
    expect(
      noReplyText({
        to: ['bob@example.test'],
        subject: 'Contract draft',
        days: 3,
        possibleReplyFrom: 'bob@example.test',
      }),
    ).toBe('A reply that looks like it came from bob@example.test arrived (to "Contract draft")');
    expect(noReplyText({ to: ['bob@example.test'], subject: '', days: 1 })).toBe(
      'No reply from bob@example.test to your message after 1 day',
    );
  });

  it('puts the nudge before what SOGo wrote, in plain text or HTML, in plain words', () => {
    expect(prependNudge('> quoted', false)).toBe(`${NUDGE_TEXT}\n\n> quoted`);
    expect(prependNudge('<blockquote>quoted</blockquote>', true)).toBe(
      `<p>${NUDGE_TEXT}</p><p><br></p><blockquote>quoted</blockquote>`,
    );
    expect(NUDGE_TEXT).not.toMatch(/[\u2013\u2014]/);
    expect(NUDGE_TEXT.length < 140).toBeTruthy();
  });
});
