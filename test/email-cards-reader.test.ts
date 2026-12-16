/**
 * A message is read for cards on a thread of its own (server/email-cards/reader.ts), because a small crafted message can
 * keep the parsers busy for a very long time. These tests hold the two things that matters for: the server keeps answering
 * while such a message is read, and the read is given up after its deadline or its memory.
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import Fastify, { type FastifyInstance } from 'fastify';
import { extractCalendars } from '../server/email-cards/extractors/ical.ts';
import { imageProxyPath } from '../server/email-cards/image-sign.ts';
import type { Card } from '../server/email-cards/model.ts';
import { buildCards } from '../server/email-cards/pipeline.ts';
import { CardReader } from '../server/email-cards/reader.ts';
import { registerCardRoutes } from '../server/email-cards/routes.ts';
import type { Session } from '../server/sessions.ts';
import { GOOD_USER, SECRET } from './helpers.ts';
import { loadFixture } from './fixtures/email-cards/load.ts';

const NOW = Date.parse('2026-11-14T12:00:00Z');
const ORDER = Buffer.from(loadFixture('order-jsonld.eml', NOW));
const job = (source: Uint8Array) => ({ source, selfEmail: GOOD_USER, secret: SECRET, now: NOW });
const htmlMail = (html: string): Buffer => Buffer.from(`From: a@shop.example\r\nSubject: t\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}`);
/** Two megabytes of formatting tags that are never closed: the HTML tree builder needs many seconds for it. */
const MISNESTED = htmlMail('<b><i>'.repeat(330_000));

/**
 * The longest time the main thread went without running a timer while `work` was awaited. This needs the real clock: the
 * point is whether real work on another thread leaves this one free, which a fake timer cannot show.
 */
async function longestStall<T>(work: () => Promise<T>): Promise<{ result: T; stall: number }> {
  let last = performance.now();
  let stall = 0;
  const beat = setInterval(() => {
    const now = performance.now();
    stall = Math.max(stall, now - last);
    last = now;
  }, 10);
  try {
    return { result: await work(), stall };
  } finally {
    clearInterval(beat);
  }
}

describe('reading cards on a thread of its own', () => {
  const readers: CardReader[] = [];
  const reader = (options: { deadlineMs?: number; maxHeapMb?: number } = {}): CardReader => {
    const created = new CardReader(options);
    readers.push(created);
    return created;
  };
  after(async () => {
    for (const created of readers) await created.close();
  });

  it('answers the same cards the pipeline builds, with image addresses signed for that user', async () => {
    const expected = await buildCards(ORDER, { selfEmail: GOOD_USER, proxyImage: (url) => imageProxyPath(SECRET, GOOD_USER, url), now: NOW });
    assert.equal(expected.length, 1);
    const own = reader();
    assert.deepEqual(await own.read(job(ORDER)), expected);
    assert.deepEqual(await own.read(job(ORDER)), expected, 'the same thread reads the next message');
    assert.deepEqual(await own.read(job(Buffer.from('not mail at all'))), []);
  });

  it('gives up on a message that takes too long, without the main thread ever waiting for it', async () => {
    const own = reader({ deadlineMs: 1_500 });
    assert.equal((await own.read(job(ORDER)))?.length, 1, 'the thread is up');
    const started = performance.now();
    const { result, stall } = await longestStall(() => own.read(job(MISNESTED)));
    const took = performance.now() - started;
    assert.equal(result, undefined, 'no cards for a message that passed the deadline');
    assert.ok(took < 5_000, `gave up after ${took.toFixed(0)} ms`);
    assert.ok(stall < 1_000, `the main thread kept running (longest gap ${stall.toFixed(0)} ms)`);
    assert.equal((await own.read(job(ORDER)))?.length, 1, 'a fresh thread reads the next message');
  });

  it('reads messages one after another, so a slow one in front does not lose the one behind it', async () => {
    const own = reader({ deadlineMs: 1_500 });
    const [slow, fine] = await Promise.all([own.read(job(MISNESTED)), own.read(job(ORDER))]);
    assert.equal(slow, undefined);
    assert.equal(fine?.length, 1);
  });

  it('gives up on a message that needs more memory than the thread may use, and the process lives on', async () => {
    const own = reader({ deadlineMs: 20_000, maxHeapMb: 24 });
    const result = await own.read(job(htmlMail('<div>'.repeat(400_000))));
    assert.equal(result, undefined);
    assert.equal((await own.read(job(ORDER)))?.length, 1);
  });
});

describe('card requests for messages that cannot be read', () => {
  const apps: FastifyInstance[] = [];
  after(async () => {
    for (const app of apps) await app.close();
  });

  it('answers no cards, remembers that, and pauses a person after five such messages without touching anyone else', async () => {
    let clock = 1_000_000;
    let reads = 0;
    const app = Fastify();
    registerCardRoutes({
      app,
      sogo: { request: () => Promise.resolve(new Response(ORDER, { status: 200 })) },
      authorize: (req) => ({ username: String(req.headers['x-user']), displayName: 'a', cookies: new Map() }) as unknown as Session,
      apiError: (error, message, requestId) => ({ error, message, requestId }),
      endSession: (_req, reply) => reply.code(401).send({ error: 'session_expired' }),
      secret: SECRET,
      now: () => clock,
      reader: {
        read: (asked) => {
          reads += 1;
          return Promise.resolve(asked.selfEmail === GOOD_USER ? undefined : ([] as Card[]));
        },
      },
    });
    await app.ready();
    apps.push(app);
    const ask = (user: string, uid: number) => app.inject({ method: 'POST', url: '/api/cards', headers: { 'x-user': user }, payload: { segments: ['0', 'folderINBOX', String(uid)] } });

    const first = await ask(GOOD_USER, 1);
    assert.deepEqual([first.statusCode, first.json()], [200, { cards: [] }]);
    assert.equal((await ask(GOOD_USER, 1)).statusCode, 200);
    assert.equal(reads, 1, 'the message that could not be read is not tried again');
    for (let uid = 2; uid <= 5; uid += 1) assert.equal((await ask(GOOD_USER, uid)).statusCode, 200, String(uid));
    assert.equal((await ask(GOOD_USER, 6)).statusCode, 429, 'the sixth message waits');
    assert.equal(reads, 5);
    assert.equal((await ask(GOOD_USER, 1)).statusCode, 200, 'what is remembered is still answered');
    assert.equal((await ask('bob@example.test', 6)).statusCode, 200, 'another person is not held up');
    clock += 10 * 60_000 + 1;
    assert.equal((await ask(GOOD_USER, 6)).statusCode, 200, 'and the pause ends with the window');
  });
});

describe('a time zone that an invitation brings along', () => {
  const invitation = (zone: string, start = '20261201T100000'): string =>
    `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\n${zone}BEGIN:VEVENT\r\nUID:zone@example.test\r\nDTSTAMP:20261101T100000Z\r\nDTSTART;TZID=Custom:${start}\r\nDTEND;TZID=Custom:20261201T110000\r\nSUMMARY:Lunch\r\nORGANIZER:mailto:bob@example.test\r\nATTENDEE:mailto:alice@example.test\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  const zone = (parts: string): string => `BEGIN:VTIMEZONE\r\nTZID:Custom\r\n${parts}END:VTIMEZONE\r\n`;
  const part = (kind: string, rule: string, from: string, to: string, start = '16010101T020000'): string =>
    `BEGIN:${kind}\r\nDTSTART:${start}\r\n${rule}TZOFFSETFROM:${from}\r\nTZOFFSETTO:${to}\r\nEND:${kind}\r\n`;
  const startOf = (text: string): string | undefined => extractCalendars([{ text, method: null }])[0]?.start?.iso;

  it('is used when it reads like a real zone: one changeover a year on a named day', () => {
    const outlook = zone(part('STANDARD', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\n', '+0200', '+0100') + part('DAYLIGHT', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\r\n', '+0100', '+0200'));
    assert.equal(startOf(invitation(outlook)), '2026-12-01T10:00:00+01:00');
    const fixed = zone(part('STANDARD', '', '+0530', '+0530', '19700101T000000'));
    assert.equal(startOf(invitation(fixed)), '2026-12-01T10:00:00+05:30');
  });

  it('is ignored, at once, when its rule repeats more often than a real zone does', () => {
    const rules = ['FREQ=SECONDLY', 'FREQ=MINUTELY', 'FREQ=HOURLY', 'FREQ=DAILY', 'FREQ=WEEKLY', 'FREQ=MONTHLY', 'FREQ=YEARLY;BYSECOND=0,1,2,3,4,5,6,7,8,9', 'FREQ=YEARLY;BYHOUR=0,1,2,3;BYMINUTE=0,1,2,3', 'FREQ=YEARLY;BYYEARDAY=1,2,3,4,5,6,7,8,9', 'FREQ=YEARLY;BYMONTH=1,2,3,4,5,6,7,8,9,10,11,12', 'FREQ=YEARLY;BYDAY=MO,TU,WE,TH,FR,SA,SU'];
    for (const rule of rules) {
      const started = performance.now();
      const start = startOf(invitation(zone(part('STANDARD', `RRULE:${rule}\r\n`, '+0000', '+0100')), '20991201T100000'));
      assert.equal(start, '2099-12-01T10:00:00', `${rule}: the time is kept as written, without the zone`);
      assert.ok(performance.now() - started < 1_000, `${rule} took ${(performance.now() - started).toFixed(0)} ms`);
    }
    const twoRules = zone(part('STANDARD', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\nRRULE:FREQ=SECONDLY\r\n', '+0000', '+0100'));
    assert.equal(startOf(invitation(twoRules)), '2026-12-01T10:00:00');
    const manyDates = zone(part('STANDARD', `RDATE:${Array.from({ length: 41 }, (_unused, index) => `${1970 + index}0101T000000`).join(',')}\r\n`, '+0000', '+0100'));
    assert.equal(startOf(invitation(manyDates)), '2026-12-01T10:00:00');
    const manyParts = zone(part('STANDARD', '', '+0000', '+0100').repeat(17));
    assert.equal(startOf(invitation(manyParts)), '2026-12-01T10:00:00');
  });
});
