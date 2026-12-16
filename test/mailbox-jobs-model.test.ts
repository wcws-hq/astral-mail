import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CLOCK_SKEW_MS,
  GAVE_UP_TEXT,
  NO_FOLDER_TEXT,
  RETENTION_MS,
  RETRY_DELAYS_MS,
  classifyReplies,
  fairShare,
  followUpDueAt,
  isDue,
  isExpired,
  isFollowUpDays,
  matchReply,
  normalizeMessageId,
  normalizeSubject,
  parseHeaderBlock,
  parseMessageIds,
  planAfter,
  retryDelay,
  type ReplyCandidate,
  type TrackedMessage,
} from '../server/mailbox-jobs-model.ts';

const DAY = 86_400_000;
const T0 = Date.UTC(2030, 0, 1, 12, 0, 0);

describe('message ids and headers', () => {
  it('normalises every spelling of a Message-ID, and rejects what is not one', () => {
    assert.equal(normalizeMessageId('<Abc@Example.Test>'), '<abc@example.test>');
    assert.equal(normalizeMessageId('  abc@example.test '), '<abc@example.test>');
    assert.equal(normalizeMessageId('<<abc@example.test>>'), '<abc@example.test>');
    assert.equal(normalizeMessageId(''), undefined);
    assert.equal(normalizeMessageId(undefined), undefined);
    assert.equal(normalizeMessageId('two words@x'), undefined);
  });

  it('reads all ids of a References header', () => {
    assert.deepEqual(parseMessageIds('<a@x> <B@y>\r\n <c@z>'), ['<a@x>', '<b@y>', '<c@z>']);
    assert.deepEqual(parseMessageIds('nothing here'), []);
    assert.deepEqual(parseMessageIds(undefined), []);
  });

  it('parses a header block, unfolding lines and keeping the first of a repeated field', () => {
    const headers = parseHeaderBlock('Subject: a long\r\n subject here\r\nReferences: <a@x>\r\n\t<b@x>\r\nsubject: second\r\nnot a header line\r\n');
    assert.equal(headers.get('subject'), 'a long subject here');
    assert.equal(headers.get('references'), '<a@x> <b@x>');
    assert.equal(headers.size, 2);
  });

  it('strips reply and forward prefixes in several languages', () => {
    assert.equal(normalizeSubject('RE: Re: FW: Plan   for   Monday'), 'plan for monday');
    assert.equal(normalizeSubject('AW: Antw: Angebot'), 'angebot');
    assert.equal(normalizeSubject('Re[2]: Budget'), 'budget');
    assert.equal(normalizeSubject('Reply plan'), 'reply plan');
    assert.equal(normalizeSubject('Re:'), '');
  });
});

describe('due times', () => {
  it('adds whole days to the send time', () => {
    assert.equal(followUpDueAt(T0, 3), T0 + 3 * DAY);
  });

  it('accepts one to thirty days only', () => {
    for (const days of [1, 2, 3, 5, 7, 30]) assert.equal(isFollowUpDays(days), true);
    for (const days of [0, -1, 31, 1.5, Number.NaN]) assert.equal(isFollowUpDays(days), false);
  });
});

const tracked: TrackedMessage = { messageId: '<sent@example.test>', recipients: ['Bob@Example.test', 'carol@example.test'], subject: 'Project timeline', sentAt: T0 };
const candidate = (overrides: Partial<ReplyCandidate> = {}): ReplyCandidate => ({
  messageId: '<reply@example.test>',
  references: [],
  from: ['stranger@example.test'],
  subject: 'Something else',
  receivedAt: T0 + 3_600_000,
  ...overrides,
});

describe('matchReply', () => {
  it('matches In-Reply-To and References, whatever the subject or sender', () => {
    assert.equal(matchReply(candidate({ inReplyTo: '<SENT@example.test>' }), tracked), 'thread');
    assert.equal(matchReply(candidate({ references: ['<root@x>', '<sent@example.test>'] }), tracked), 'thread');
  });

  it('matches a recipient who answers with the same subject but no threading headers', () => {
    assert.equal(matchReply(candidate({ from: ['bob@example.test'], subject: 'RE: Re: project timeline' }), tracked), 'sender');
  });

  it('does not match the same subject from somebody else, or a recipient writing about something else', () => {
    assert.equal(matchReply(candidate({ from: ['stranger@example.test'], subject: 'Re: Project timeline' }), tracked), undefined);
    assert.equal(matchReply(candidate({ from: ['bob@example.test'], subject: 'Lunch?' }), tracked), undefined);
  });

  it('never matches on the subject alone when the subject is empty', () => {
    assert.equal(matchReply(candidate({ from: ['bob@example.test'], subject: 'Re:' }), { ...tracked, subject: '' }), undefined);
  });

  it('relies on sender and subject when the Message-ID is unknown', () => {
    const unknown = { ...tracked, messageId: undefined };
    assert.equal(matchReply(candidate({ inReplyTo: '<sent@example.test>' }), unknown), undefined);
    assert.equal(matchReply(candidate({ from: ['carol@example.test'], subject: 'Re: Project timeline' }), unknown), 'sender');
  });

  it('ignores mail that arrived before the message was sent, allowing for clock differences', () => {
    assert.equal(matchReply(candidate({ inReplyTo: tracked.messageId, receivedAt: T0 - CLOCK_SKEW_MS - 1 }), tracked), undefined);
    assert.equal(matchReply(candidate({ inReplyTo: tracked.messageId, receivedAt: T0 - CLOCK_SKEW_MS }), tracked), 'thread');
  });

  it('never counts the sent message itself, for example the copy a Bcc keeps', () => {
    assert.equal(matchReply(candidate({ messageId: '<SENT@example.test>', references: ['<sent@example.test>'], from: ['bob@example.test'], subject: tracked.subject }), tracked), undefined);
  });

  it('finds the first reply in a list, and nothing in a list without one', () => {
    const reply = candidate({ messageId: '<r2@example.test>', inReplyTo: tracked.messageId });
    assert.deepEqual(classifyReplies([candidate(), reply, candidate({ inReplyTo: tracked.messageId })], tracked), { kind: 'thread' });
    assert.deepEqual(classifyReplies([candidate(), candidate({ subject: 'Hi' })], tracked), { kind: 'none' });
    assert.deepEqual(classifyReplies([], tracked), { kind: 'none' });
  });
});

describe('classifyReplies', () => {
  const lookalike = candidate({ from: ['BOB@example.test'], subject: 'Re: Project timeline' });

  it('cancels only on a thread match: a message that merely looks like a reply is a possible one, with the matching address', () => {
    assert.deepEqual(classifyReplies([lookalike], tracked), { kind: 'possible', from: 'bob@example.test' });
    assert.deepEqual(classifyReplies([lookalike, candidate({ inReplyTo: tracked.messageId })], tracked), { kind: 'thread' }, 'a thread match later in the list still wins');
  });

  it('reports the first look-alike, and nothing for mail from somebody else', () => {
    const second = candidate({ from: ['carol@example.test'], subject: 'Re: Project timeline' });
    assert.deepEqual(classifyReplies([lookalike, second], tracked), { kind: 'possible', from: 'bob@example.test' });
    assert.deepEqual(classifyReplies([candidate({ from: ['stranger@example.test'], subject: 'Re: Project timeline' })], tracked), { kind: 'none' });
  });

  it('has only possible replies to offer when the Message-ID is unknown', () => {
    assert.deepEqual(classifyReplies([lookalike], { ...tracked, messageId: undefined }), { kind: 'possible', from: 'bob@example.test' });
  });
});

describe('fairShare', () => {
  const job = (owner: string, n: number) => ({ owner, n });

  it('takes one person at a time in turn, keeping each person\'s order', () => {
    const jobs = [job('a', 1), job('a', 2), job('a', 3), job('a', 4), job('b', 1), job('c', 1), job('b', 2)];
    assert.deepEqual(fairShare(jobs, 5).map((entry) => `${entry.owner}${entry.n}`), ['a1', 'b1', 'c1', 'a2', 'b2']);
    assert.deepEqual(fairShare(jobs, 100).map((entry) => `${entry.owner}${entry.n}`), ['a1', 'b1', 'c1', 'a2', 'b2', 'a3', 'a4']);
  });

  it('copes with an empty list and a limit of nothing', () => {
    assert.deepEqual(fairShare([], 5), []);
    assert.deepEqual(fairShare([job('a', 1)], 0), []);
  });
});

describe('planAfter', () => {
  const now = T0;

  it('finishes a snooze that moved, and drops one that is gone or a follow-up that was answered', () => {
    assert.deepEqual(planAfter('snooze', { kind: 'moved' }, 0, now), { do: 'returned' });
    assert.deepEqual(planAfter('snooze', { kind: 'missing' }, 0, now), { do: 'remove' });
    assert.deepEqual(planAfter('followup', { kind: 'replied' }, 0, now), { do: 'remove' });
    assert.deepEqual(planAfter('snooze', { kind: 'possible_reply', from: 'bob@example.test' }, 0, now), { do: 'remove' });
  });

  it('makes a follow-up without a reply due', () => {
    assert.deepEqual(planAfter('followup', { kind: 'no_reply' }, 0, now), { do: 'due' });
  });

  it('never cancels a follow-up for a message that only looks like a reply: it becomes due and says who it looked like it came from', () => {
    assert.deepEqual(planAfter('followup', { kind: 'possible_reply', from: 'bob@example.test' }, 0, now), { do: 'due', possibleReplyFrom: 'bob@example.test' });
  });

  it('retries failures with growing waits and then needs attention', () => {
    RETRY_DELAYS_MS.forEach((delay, attempts) => {
      assert.deepEqual(planAfter('snooze', { kind: 'failed' }, attempts, now), { do: 'retry', notBefore: now + delay });
    });
    assert.deepEqual(planAfter('snooze', { kind: 'failed' }, RETRY_DELAYS_MS.length, now), { do: 'attention', error: GAVE_UP_TEXT });
    for (let index = 1; index < RETRY_DELAYS_MS.length; index += 1) assert.ok((RETRY_DELAYS_MS[index] ?? 0) > (RETRY_DELAYS_MS[index - 1] ?? 0));
    assert.equal(retryDelay(0), RETRY_DELAYS_MS[0]);
    assert.equal(retryDelay(RETRY_DELAYS_MS.length), undefined);
  });

  it('needs attention at once when the Snoozed folder is gone', () => {
    assert.deepEqual(planAfter('snooze', { kind: 'no_folder' }, 0, now), { do: 'attention', error: NO_FOLDER_TEXT });
  });

  it('holds the job, without counting a failed try, when the app password is refused or the login limits are spent', () => {
    assert.deepEqual(planAfter('snooze', { kind: 'auth' }, 3, now), { do: 'hold' });
    assert.deepEqual(planAfter('followup', { kind: 'throttled', retryAfterMs: 120_000 }, 0, now), { do: 'hold', notBefore: now + 120_000 });
    assert.deepEqual(planAfter('followup', { kind: 'throttled', retryAfterMs: 1 }, 0, now), { do: 'hold', notBefore: now + (RETRY_DELAYS_MS[0] ?? 0) });
  });
});

describe('isDue and isExpired', () => {
  it('is due when waiting, past its time and past its retry wait', () => {
    assert.equal(isDue({ status: 'waiting', dueAt: T0 }, T0), true);
    assert.equal(isDue({ status: 'waiting', dueAt: T0 + 1 }, T0), false);
    assert.equal(isDue({ status: 'waiting', dueAt: T0, notBefore: T0 + 1 }, T0), false);
    for (const status of ['working', 'returned', 'due', 'attention'] as const) assert.equal(isDue({ status, dueAt: T0 }, T0 + DAY), false);
  });

  it('forgets finished jobs after their retention, and nothing else', () => {
    assert.equal(isExpired({ status: 'returned', dueAt: T0, finishedAt: T0 }, T0 + RETENTION_MS.returned), false);
    assert.equal(isExpired({ status: 'returned', dueAt: T0, finishedAt: T0 }, T0 + RETENTION_MS.returned + 1), true);
    assert.equal(isExpired({ status: 'due', dueAt: T0 }, T0 + RETENTION_MS.due + 1), true);
    assert.equal(isExpired({ status: 'attention', dueAt: T0, finishedAt: T0 + DAY }, T0 + DAY + RETENTION_MS.attention), false);
    assert.equal(isExpired({ status: 'waiting', dueAt: T0 }, T0 + 1000 * DAY), false);
    assert.equal(isExpired({ status: 'working', dueAt: T0 }, T0 + 1000 * DAY), false);
  });
});
