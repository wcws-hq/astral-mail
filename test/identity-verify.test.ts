import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { UNKNOWN_CLIENT } from '../server/audit.ts';
import { csrfToken } from '../server/csrf.ts';
import {
  CODE_LIFETIME_MS,
  HOURLY_LIMITS,
  IdentityVerifier,
  MAX_CODE_ATTEMPTS,
  PROOF_LIFETIME_MS,
  RESEND_AFTER_MS,
} from '../server/identity-verify.ts';
import { SmtpFailure, type OutgoingMessage } from '../server/schedule-smtp.ts';
import type { Session } from '../server/sessions.ts';
import { LoginThrottle } from '../server/throttle.ts';
import { GOOD_USER, SECRET, startApp } from './helpers.ts';

const T0 = Date.UTC(2030, 0, 1, 12, 0, 0);
const HOUR = 3_600_000;
const ALICE = 'alice@example.test';
const BOB = 'bob@example.test';
const MALLORY = 'mallory@example.test';
const NEW_ADDRESS = 'sales@example.test';
const APP_PASSWORD = 'app-password-for-alice';
const CODE = '482910';
const OTHER_SECRET = 'another-secret-another-secret-another-1';

const sessionOf = (username: string): Session => ({
  id: `session-${username}`,
  username,
  displayName: 'Someone',
  cookies: new Map(),
  createdAt: T0,
  lastSeenAt: T0,
  client: UNKNOWN_CLIENT,
  signInEventId: undefined,
  alertSeenId: undefined,
});

/** The Preferences page as SOGo writes it: the addresses of the mailbox and its aliases are one inline script line. */
const preferencesPage = (addresses: readonly string[]): string => `<html><script>\n    var mailCustomFromEnabled = true;\n    var defaultEmailAddresses = ${JSON.stringify(addresses)};\n    var other = 1;\n</script></html>`;

/** What the verifier is told about the stored app password. */
interface CredentialState {
  readable: boolean;
  rejected: boolean;
}

interface SetupOptions {
  /** The addresses SOGo lists for the mailbox. */
  addresses?: readonly string[];
  /** What the Preferences page answers with. */
  sogoStatus?: number;
  /** A body to answer with instead of the list. */
  page?: string;
  /** The stored credential; `null` means there is none. */
  credential?: CredentialState | null;
  /** The app password; `null` means it cannot be opened. */
  password?: string | null;
  secret?: string;
  throttle?: LoginThrottle;
  newCode?: () => string;
}

interface Setup {
  verifier: IdentityVerifier;
  clock: { now: number };
  sent: OutgoingMessage[];
  /** Makes the sends fail with this while it is set. */
  failWith: { current: SmtpFailure | undefined };
  sogoCalls: string[];
}

const wideThrottle = (clock?: { now: number }): LoginThrottle => new LoginThrottle({ windowMs: HOUR, maxPerIp: 10_000, maxPerUser: 10_000, maxGlobal: 10_000 }, clock ? () => clock.now : Date.now);

function setup(options: SetupOptions = {}): Setup {
  const clock = { now: T0 };
  const sent: OutgoingMessage[] = [];
  const failWith: Setup['failWith'] = { current: undefined };
  const sogoCalls: string[] = [];
  const credential = options.credential === undefined ? { readable: true, rejected: false } : (options.credential ?? undefined);
  const password = options.password === undefined ? APP_PASSWORD : (options.password ?? undefined);
  const verifier = new IdentityVerifier({
    secret: options.secret ?? SECRET,
    access: { credential: () => credential, readPassword: () => password },
    mail: {
      send: (message) => {
        if (failWith.current) return Promise.reject(failWith.current);
        sent.push(message);
        return Promise.resolve({ refused: [] });
      },
    },
    sogo: {
      request: (_session, request) => {
        sogoCalls.push(request.path);
        return Promise.resolve(new Response(options.page ?? preferencesPage(options.addresses ?? [ALICE]), { status: options.sogoStatus ?? 200 }));
      },
    },
    throttle: options.throttle ?? wideThrottle(clock),
    now: () => clock.now,
    newCode: options.newCode ?? (() => CODE),
  });
  return { verifier, clock, sent, failWith, sogoCalls };
}

/** One entry of what a verifier keeps, read by reflection: these tests check what is held, not how. */
interface HeldCode {
  hash: Buffer;
  expiresAt: number;
  attemptsLeft: number;
}

function heldCodes(verifier: IdentityVerifier): Map<string, HeldCode> {
  const value: unknown = Reflect.get(verifier, 'pending');
  // A private field of the class under test, whose shape the assertions that use it check.
  return value as Map<string, HeldCode>;
}

function heldWindow(verifier: IdentityVerifier, name: string): Map<string, number[]> {
  const window: unknown = Reflect.get(verifier, name);
  const hits: unknown = Reflect.get(window as object, 'hits');
  // Same as above: a private sliding window of the class under test.
  return hits as Map<string, number[]>;
}

function hashOf(verifier: IdentityVerifier, user: string, address: string, code: string): Buffer {
  const method: unknown = Reflect.get(verifier, 'hashCode');
  // The private method that makes the stored hash, called with the same inputs the verifier uses.
  return Reflect.apply(method as (user: string, address: string, code: string) => Buffer, verifier, [user, address, code]);
}

describe('identity verification: the code', () => {
  it('emails a six-digit code from the person\'s own mailbox, with their own app password', async () => {
    const { verifier, sent } = setup();
    const result = await verifier.start(sessionOf(ALICE), NEW_ADDRESS);
    assert.deepEqual(result, { ok: true, status: 'sent', expiresAt: T0 + CODE_LIFETIME_MS, resendAfterMs: RESEND_AFTER_MS });
    assert.equal(sent.length, 1);
    const [message] = sent;
    assert.equal(message?.user, ALICE);
    assert.equal(message?.password, APP_PASSWORD);
    assert.equal(message?.from, ALICE);
    assert.deepEqual(message?.recipients, [NEW_ADDRESS]);
    const text = message?.raw.toString('utf8') ?? '';
    assert.match(text, /^From: alice@example\.test/m);
    assert.match(text, /^To: sales@example\.test/m);
    assert.match(text, /Auto-Submitted: auto-generated/);
    assert.ok(text.includes(`verification code is ${CODE}`));
    assert.match(text, /within 15 minutes/);
  });

  it('makes a different six-digit code every time when it is left to choose', async () => {
    const seen = new Set<string>();
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const sent: OutgoingMessage[] = [];
      const verifier = new IdentityVerifier({
        secret: SECRET,
        access: { credential: () => ({ readable: true, rejected: false }), readPassword: () => APP_PASSWORD },
        mail: {
          send: (message) => {
            sent.push(message);
            return Promise.resolve({ refused: [] });
          },
        },
        sogo: { request: () => Promise.resolve(new Response(preferencesPage([ALICE]))) },
        throttle: wideThrottle(),
      });
      await verifier.start(sessionOf(ALICE), NEW_ADDRESS);
      const match = /verification code is (\d{6})\b/.exec(sent[0]?.raw.toString('utf8') ?? '');
      assert.ok(match, 'six digits');
      seen.add(match[1] ?? '');
    }
    assert.ok(seen.size > 20, `codes vary (${seen.size} different in 30)`);
  });

  it('keeps only a keyed hash of the code, bound to the person and the address', async () => {
    const { verifier } = setup();
    await verifier.start(sessionOf(ALICE), NEW_ADDRESS);
    const pending = heldCodes(verifier);
    assert.equal(pending.size, 1);
    const entry = pending.get(`${ALICE}\0${NEW_ADDRESS}`);
    assert.ok(entry, 'one entry, named by the person and the address');
    assert.ok(!JSON.stringify([...pending]).includes(CODE), 'the code is nowhere in what is kept');
    assert.ok(!entry.hash.toString('latin1').includes(CODE));
    assert.ok(!entry.hash.equals(createHash('sha256').update(CODE).digest()), 'not a plain hash of the code');
    assert.ok(hashOf(verifier, ALICE, NEW_ADDRESS, CODE).equals(entry.hash));
    assert.ok(!hashOf(verifier, BOB, NEW_ADDRESS, CODE).equals(entry.hash), 'another person');
    assert.ok(!hashOf(verifier, ALICE, 'other@example.test', CODE).equals(entry.hash), 'another address');
    assert.ok(!hashOf(setup({ secret: OTHER_SECRET }).verifier, ALICE, NEW_ADDRESS, CODE).equals(entry.hash), 'another server secret');
  });

  it('turns the right code into a proof and uses the code up', async () => {
    const { verifier } = setup();
    const alice = sessionOf(ALICE);
    await verifier.start(alice, NEW_ADDRESS);
    const confirmed = verifier.confirm(alice, NEW_ADDRESS, CODE);
    assert.ok(confirmed.ok);
    assert.equal(confirmed.proof.expiresAt, T0 + PROOF_LIFETIME_MS);
    assert.equal(verifier.checkProof(alice, NEW_ADDRESS, confirmed.proof.token), true);
    assert.deepEqual(verifier.confirm(alice, NEW_ADDRESS, CODE), { ok: false, reason: 'no_code' }, 'a code works once');
  });

  it('accepts the address in any letter case and refuses anything that is not one plain address', async () => {
    const { verifier, sent } = setup();
    const alice = sessionOf(ALICE);
    assert.equal((await verifier.start(alice, ' Sales@Example.TEST ')).ok, true);
    assert.ok(verifier.confirm(alice, 'SALES@example.test', CODE).ok);
    assert.equal(sent[0]?.recipients[0], 'sales@example.test');
    for (const bad of ['', 'sales', 'sales@', '@example.test', 'Sales <sales@example.test>', 'a@example.test, b@example.test', 'sales@example.test\r\nBcc: x@y.test', 'sales@localhost']) {
      assert.deepEqual(await verifier.start(alice, bad), { ok: false, reason: 'invalid_address' }, JSON.stringify(bad));
      assert.deepEqual(verifier.confirm(alice, bad, CODE), { ok: false, reason: 'invalid_address' }, JSON.stringify(bad));
    }
    assert.equal(sent.length, 1, 'nothing was sent for an address that is not valid');
  });
});

describe('identity verification: expiry and attempts', () => {
  it('works for 15 minutes and not a moment longer', async () => {
    const { verifier, clock } = setup();
    const alice = sessionOf(ALICE);
    await verifier.start(alice, NEW_ADDRESS);
    clock.now = T0 + CODE_LIFETIME_MS - 1;
    assert.ok(verifier.confirm(alice, NEW_ADDRESS, CODE).ok, 'the last millisecond still counts');

    await verifier.start(alice, 'later@example.test');
    clock.now += CODE_LIFETIME_MS;
    assert.deepEqual(verifier.confirm(alice, 'later@example.test', CODE), { ok: false, reason: 'expired' });
    assert.deepEqual(verifier.confirm(alice, 'later@example.test', CODE), { ok: false, reason: 'no_code' }, 'and it is gone');
  });

  it('allows five wrong codes, counts them down, and then throws the code away, even for the right digits', async () => {
    const { verifier } = setup();
    const alice = sessionOf(ALICE);
    await verifier.start(alice, NEW_ADDRESS);
    for (let wrong = 1; wrong < MAX_CODE_ATTEMPTS; wrong += 1) {
      assert.deepEqual(verifier.confirm(alice, NEW_ADDRESS, '000000'), { ok: false, reason: 'wrong_code', attemptsLeft: MAX_CODE_ATTEMPTS - wrong });
    }
    assert.deepEqual(verifier.confirm(alice, NEW_ADDRESS, '000000'), { ok: false, reason: 'too_many_attempts' });
    assert.deepEqual(verifier.confirm(alice, NEW_ADDRESS, CODE), { ok: false, reason: 'no_code' }, 'the right code no longer works');
  });

  it('keeps a right code working after fewer than five wrong ones', async () => {
    const { verifier } = setup();
    const alice = sessionOf(ALICE);
    await verifier.start(alice, NEW_ADDRESS);
    for (let wrong = 0; wrong < MAX_CODE_ATTEMPTS - 1; wrong += 1) verifier.confirm(alice, NEW_ADDRESS, '111111');
    assert.ok(verifier.confirm(alice, NEW_ADDRESS, CODE).ok);
  });

  it('does not count a code that is not six digits as a try', async () => {
    const { verifier } = setup();
    const alice = sessionOf(ALICE);
    await verifier.start(alice, NEW_ADDRESS);
    for (const bad of ['', '12345', '1234567', 'abcdef', '12 456', '１２３４５６']) {
      assert.deepEqual(verifier.confirm(alice, NEW_ADDRESS, bad), { ok: false, reason: 'invalid_code' }, JSON.stringify(bad));
    }
    assert.deepEqual(verifier.confirm(alice, NEW_ADDRESS, '000000'), { ok: false, reason: 'wrong_code', attemptsLeft: MAX_CODE_ATTEMPTS - 1 });
  });

  it('replaces the old code when a new one is sent, with a fresh set of tries', async () => {
    let next = '111111';
    const { verifier, clock } = setup({ newCode: () => next });
    const alice = sessionOf(ALICE);
    await verifier.start(alice, NEW_ADDRESS);
    verifier.confirm(alice, NEW_ADDRESS, '000000');
    clock.now += RESEND_AFTER_MS;
    next = '222222';
    await verifier.start(alice, NEW_ADDRESS);
    assert.deepEqual(verifier.confirm(alice, NEW_ADDRESS, '111111'), { ok: false, reason: 'wrong_code', attemptsLeft: MAX_CODE_ATTEMPTS - 1 }, 'the old code is dead and this is the first try of the new one');
    assert.ok(verifier.confirm(alice, NEW_ADDRESS, '222222').ok);
  });
});

describe('identity verification: bound to the person and the address', () => {
  it('does not let anyone else use a code, and does not let the code verify another address', async () => {
    const { verifier } = setup();
    await verifier.start(sessionOf(ALICE), NEW_ADDRESS);
    assert.deepEqual(verifier.confirm(sessionOf(BOB), NEW_ADDRESS, CODE), { ok: false, reason: 'no_code' }, 'another person');
    assert.deepEqual(verifier.confirm(sessionOf(ALICE), 'other@example.test', CODE), { ok: false, reason: 'no_code' }, 'another address');
    assert.ok(verifier.confirm(sessionOf(ALICE), NEW_ADDRESS, CODE).ok, 'and it is still there for the right pair');
  });

  it('gives a proof that names the person and the address, so nobody else\'s will do', async () => {
    const { verifier } = setup();
    const alice = sessionOf(ALICE);
    await verifier.start(alice, NEW_ADDRESS);
    const confirmed = verifier.confirm(alice, NEW_ADDRESS, CODE);
    assert.ok(confirmed.ok);
    const { token } = confirmed.proof;
    assert.equal(verifier.checkProof(alice, NEW_ADDRESS, token), true);
    assert.equal(verifier.checkProof(sessionOf(BOB), NEW_ADDRESS, token), false, 'another person');
    assert.equal(verifier.checkProof(alice, 'other@example.test', token), false, 'another address');
    assert.equal(verifier.checkProof(alice, 'Sales@Example.test', token), true, 'letter case does not matter');
  });

  it('rejects a proof that was changed, cut short, signed by another server, or made up', async () => {
    const { verifier } = setup();
    const alice = sessionOf(ALICE);
    await verifier.start(alice, NEW_ADDRESS);
    const confirmed = verifier.confirm(alice, NEW_ADDRESS, CODE);
    assert.ok(confirmed.ok);
    const [body = '', signature = ''] = confirmed.proof.token.split('.');
    const parsed: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    // The claims of a proof this verifier just made: an object, as the assertions below rely on.
    const claims = parsed as Record<string, unknown>;
    const longer = Buffer.from(JSON.stringify({ ...claims, e: Number(claims['e']) + HOUR })).toString('base64url');
    const asBob = Buffer.from(JSON.stringify({ ...claims, u: BOB })).toString('base64url');
    for (const forged of [`${longer}.${signature}`, `${asBob}.${signature}`, `${body}.${signature.slice(1)}A`, body, `${body}.`, `.${signature}`, '', `${body}.${signature}.extra`]) {
      assert.equal(verifier.checkProof(alice, NEW_ADDRESS, forged), false, forged.slice(0, 30));
    }
    assert.equal(setup({ secret: OTHER_SECRET }).verifier.checkProof(alice, NEW_ADDRESS, confirmed.proof.token), false, 'signed with the server secret');
  });

  it('stops honouring a proof after half an hour, and keeps honouring it across a restart until then', async () => {
    const first = setup();
    const alice = sessionOf(ALICE);
    await first.verifier.start(alice, NEW_ADDRESS);
    const confirmed = first.verifier.confirm(alice, NEW_ADDRESS, CODE);
    assert.ok(confirmed.ok);
    assert.equal(setup().verifier.checkProof(alice, NEW_ADDRESS, confirmed.proof.token), true, 'it is signed, not stored');
    first.clock.now = T0 + PROOF_LIFETIME_MS - 1;
    assert.equal(first.verifier.checkProof(alice, NEW_ADDRESS, confirmed.proof.token), true);
    first.clock.now = T0 + PROOF_LIFETIME_MS;
    assert.equal(first.verifier.checkProof(alice, NEW_ADDRESS, confirmed.proof.token), false);
  });
});

describe('identity verification: addresses the mailbox already owns', () => {
  it('needs no code for the login or for an address SOGo lists, and sends no mail', async () => {
    const { verifier, sent, sogoCalls } = setup({ addresses: [ALICE, 'Alias@Example.test'] });
    const alice = sessionOf(ALICE);
    for (const own of [ALICE, 'alias@example.test', 'ALIAS@example.test']) {
      const result = await verifier.start(alice, own);
      assert.ok(result.ok && result.status === 'not_required', own);
      assert.equal(verifier.checkProof(alice, own, result.proof.token), true, own);
    }
    assert.equal(sent.length, 0);
    assert.ok(sogoCalls.every((path) => path === '/SOGo/so/alice%40example.test/Preferences'), 'it reads the person\'s own Preferences page');
  });

  it('treats the login as owned even when SOGo cannot be read, and verifies everything else by code', async () => {
    for (const sogoStatus of [500, 302, 401]) {
      const { verifier, sent } = setup({ sogoStatus, addresses: [NEW_ADDRESS] });
      const alice = sessionOf(ALICE);
      const own = await verifier.start(alice, ALICE);
      assert.ok(own.ok && own.status === 'not_required', `${sogoStatus}: the login itself`);
      const result = await verifier.start(alice, NEW_ADDRESS);
      assert.ok(result.ok && result.status === 'sent', `${sogoStatus}: an address SOGo could not confirm is sent a code`);
      assert.equal(sent.length, 1);
    }
  });

  it('asks SOGo about the signed-in person only', async () => {
    const { verifier, sogoCalls } = setup({ addresses: [ALICE] });
    await verifier.start(sessionOf(BOB), NEW_ADDRESS);
    assert.deepEqual(sogoCalls, ['/SOGo/so/bob%40example.test/Preferences']);
  });

  it('survives a Preferences page without the list or with a list that is not one', async () => {
    const pages = ['<html>nothing here</html>', '<script>\n var defaultEmailAddresses = not json;\n</script>', '<script>\n var defaultEmailAddresses = {"a":1};\n</script>'];
    for (const page of pages) {
      const { verifier, sent } = setup({ page });
      const result = await verifier.start(sessionOf(ALICE), NEW_ADDRESS);
      assert.ok(result.ok && result.status === 'sent', page.slice(0, 40));
      assert.equal(sent.length, 1);
    }
    const mixed = setup({ page: '<script>\n var defaultEmailAddresses = [1, null, "ok@example.test"];\n</script>' });
    const known = await mixed.verifier.start(sessionOf(ALICE), 'ok@example.test');
    assert.ok(known.ok && known.status === 'not_required', 'the strings of a mixed list still count');
  });
});

describe('identity verification: what it needs to send', () => {
  it('says plainly when there is no app password, it cannot be read, or the mail server refused it, and sends nothing', async () => {
    const cases: [string, SetupOptions, string][] = [
      ['no app password stored', { credential: null }, 'no_background_access'],
      ['stored but unreadable', { credential: { readable: false, rejected: false } }, 'no_background_access'],
      ['password cannot be opened', { password: null }, 'no_background_access'],
      ['refused by the mail server before', { credential: { readable: true, rejected: true } }, 'background_access_rejected'],
    ];
    for (const [label, options, reason] of cases) {
      const { verifier, sent } = setup(options);
      assert.deepEqual(await verifier.start(sessionOf(ALICE), NEW_ADDRESS), { ok: false, reason }, label);
      assert.equal(sent.length, 0, label);
    }
  });

  it('reports what went wrong when sending fails, forgets the code, and still counts the try', async () => {
    const failures: [SmtpFailure, string][] = [
      [new SmtpFailure('auth', 'refused'), 'background_access_rejected'],
      [new SmtpFailure('unreachable', 'down'), 'mail_unreachable'],
      [new SmtpFailure('rejected', 'no'), 'send_refused'],
      [new SmtpFailure('unsure', 'dropped'), 'send_refused'],
    ];
    for (const [failure, reason] of failures) {
      const { verifier, failWith, clock } = setup();
      const alice = sessionOf(ALICE);
      failWith.current = failure;
      assert.deepEqual(await verifier.start(alice, NEW_ADDRESS), { ok: false, reason }, failure.kind);
      assert.deepEqual(verifier.confirm(alice, NEW_ADDRESS, CODE), { ok: false, reason: 'no_code' }, 'no code is left behind');
      const again = await verifier.start(alice, NEW_ADDRESS);
      assert.equal(!again.ok && again.reason, 'rate_limited', 'a failed send still used the minute');
      clock.now += RESEND_AFTER_MS;
      failWith.current = undefined;
      assert.ok((await verifier.start(alice, NEW_ADDRESS)).ok);
    }
  });

  it('shares the login limits with every other use of an app password', async () => {
    const throttle = new LoginThrottle({ windowMs: HOUR, maxPerIp: 10_000, maxPerUser: 0, maxGlobal: 10_000 });
    const { verifier, sent } = setup({ throttle });
    const result = await verifier.start(sessionOf(ALICE), NEW_ADDRESS);
    assert.equal(!result.ok && result.reason, 'rate_limited');
    assert.equal(sent.length, 0);
  });
});

describe('identity verification: rate limits', () => {
  it('lets one person ask for a code once a minute', async () => {
    const { verifier, clock, sent } = setup();
    const alice = sessionOf(ALICE);
    assert.ok((await verifier.start(alice, NEW_ADDRESS)).ok);
    clock.now += 20_000;
    assert.deepEqual(await verifier.start(alice, 'other@example.test'), { ok: false, reason: 'rate_limited', retryAfterSeconds: 40 }, 'not even for another address');
    assert.deepEqual(await verifier.start(alice, NEW_ADDRESS), { ok: false, reason: 'rate_limited', retryAfterSeconds: 40 });
    assert.equal(sent.length, 1);
    clock.now += 40_000;
    assert.ok((await verifier.start(alice, NEW_ADDRESS)).ok, 'a minute after the first');
  });

  it(`stops one person at ${HOURLY_LIMITS.perUser} codes an hour, and says when to come back`, async () => {
    const { verifier, clock, sent } = setup();
    const alice = sessionOf(ALICE);
    for (let index = 0; index < HOURLY_LIMITS.perUser; index += 1) {
      assert.ok((await verifier.start(alice, `address${index}@example.test`)).ok, `code ${index + 1}`);
      clock.now += RESEND_AFTER_MS;
    }
    const refused = await verifier.start(alice, 'one-more@example.test');
    assert.ok(!refused.ok && refused.reason === 'rate_limited');
    assert.equal(refused.retryAfterSeconds, (HOUR - HOURLY_LIMITS.perUser * RESEND_AFTER_MS) / 1000);
    assert.equal(sent.length, HOURLY_LIMITS.perUser);
    clock.now = T0 + HOUR;
    assert.ok((await verifier.start(alice, 'one-more@example.test')).ok, 'an hour after the first');
  });

  it(`stops ${HOURLY_LIMITS.perAddress} codes an hour to one address, whoever asks`, async () => {
    const { verifier, clock, sent } = setup();
    const people = ['p1@example.test', 'p2@example.test', 'p3@example.test', 'p4@example.test'];
    for (const [index, person] of people.entries()) {
      assert.equal((await verifier.start(sessionOf(person), NEW_ADDRESS)).ok, index < HOURLY_LIMITS.perAddress, person);
      clock.now += RESEND_AFTER_MS;
    }
    assert.equal(sent.length, HOURLY_LIMITS.perAddress);
    clock.now = T0 + HOUR;
    assert.ok((await verifier.start(sessionOf('p4@example.test'), NEW_ADDRESS)).ok, 'an hour after the first');
  });

  it(`stops the whole server at ${HOURLY_LIMITS.global} codes an hour`, async () => {
    const { verifier, sent } = setup();
    for (let index = 0; index < HOURLY_LIMITS.global; index += 1) {
      assert.ok((await verifier.start(sessionOf(`person${index}@example.test`), `address${index}@example.test`)).ok, `code ${index + 1}`);
    }
    const refused = await verifier.start(sessionOf('late@example.test'), 'late-address@example.test');
    assert.equal(!refused.ok && refused.reason, 'rate_limited');
    assert.equal(sent.length, HOURLY_LIMITS.global);
  });

  it('does not let an address that needs no code use up the limits', async () => {
    const { verifier } = setup({ addresses: [ALICE, 'alias@example.test'] });
    const alice = sessionOf(ALICE);
    for (let index = 0; index < 10; index += 1) assert.ok((await verifier.start(alice, 'alias@example.test')).ok);
    assert.ok((await verifier.start(alice, NEW_ADDRESS)).ok);
  });

  it('forgets what it counted, so the memory it uses stays small', async () => {
    const { verifier, clock } = setup();
    for (let index = 0; index < 5; index += 1) {
      await verifier.start(sessionOf(`person${index}@example.test`), `address${index}@example.test`);
      clock.now += RESEND_AFTER_MS;
    }
    assert.equal(heldCodes(verifier).size, 5);
    clock.now += 2 * HOUR;
    await verifier.start(sessionOf(ALICE), NEW_ADDRESS);
    assert.equal(heldCodes(verifier).size, 1, 'only the new code is left');
    for (const name of ['cooldown', 'perUser', 'perAddress', 'everyone']) assert.equal(heldWindow(verifier, name).size, 1, `${name}: only the new request is counted`);
  });
});

/** An app whose verifier sends nothing real: what it would send is collected in `sent`. */
async function startRoutes(options: SetupOptions = {}) {
  const sent: OutgoingMessage[] = [];
  const credential = options.credential === undefined ? { readable: true, rejected: false } : (options.credential ?? undefined);
  const test = await startApp(
    {},
    {
      hook: ({ path }) => (path.endsWith('/Preferences') ? { status: 200, type: 'text/html', body: preferencesPage(options.addresses ?? [GOOD_USER]) } : undefined),
      identityVerifier: (sogo, throttle) =>
        new IdentityVerifier({
          secret: SECRET,
          access: { credential: () => credential, readPassword: () => APP_PASSWORD },
          mail: {
            send: (message: OutgoingMessage) => {
              sent.push(message);
              return Promise.resolve({ refused: [] });
            },
          },
          sogo,
          throttle,
          newCode: () => CODE,
        }),
    },
  );
  let client = 0;
  const as = (username: string): { cookie: string; csrf: string } => {
    const created = test.sessions.create({ username, displayName: 'Probe', cookies: new Map() });
    return { cookie: `wm_sid=${created.id}`, csrf: csrfToken(SECRET, created.id) };
  };
  /** Each call comes from an address of its own, so the per-client rate limit never answers instead of the route. */
  const call = (who: { cookie: string; csrf: string } | undefined, route: string, payload: object) => {
    client += 1;
    return test.app.inject({
      method: 'POST',
      url: `/api/identity-verification/${route}`,
      remoteAddress: `198.51.${100 + (client >> 8)}.${client & 255}`,
      headers: who ? { cookie: who.cookie, 'x-csrf-token': who.csrf } : {},
      payload,
    });
  };
  return { test, sent, as, call };
}

describe('identity verification: the routes', () => {
  it('is announced in the session, with the address pictures are fetched from', async () => {
    const { test, as } = await startRoutes();
    try {
      const response = await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: as(GOOD_USER).cookie } });
      const body = response.json<{ identityVerification: boolean; publicOrigin: string | null }>();
      assert.equal(body.identityVerification, true);
      assert.equal(body.publicOrigin, null);
    } finally {
      await test.close();
    }
  });

  it('sends a code, takes it back, and gives a proof that /check accepts for that person and address only', async () => {
    const { test, sent, as, call } = await startRoutes();
    try {
      const alice = as(GOOD_USER);
      const started = await call(alice, 'start', { email: NEW_ADDRESS });
      assert.equal(started.statusCode, 200, started.body);
      const body = started.json<{ status: string; expiresAt: string; resendAfterSeconds: number; codeMinutes: number }>();
      assert.deepEqual({ ...body, expiresAt: typeof body.expiresAt }, { status: 'sent', expiresAt: 'string', resendAfterSeconds: 60, codeMinutes: 15 });
      assert.equal(sent.length, 1);
      assert.equal(started.headers['cache-control'], 'no-store');

      const wrong = await call(alice, 'confirm', { email: NEW_ADDRESS, code: '000000' });
      assert.equal(wrong.statusCode, 400);
      assert.equal(wrong.json<{ error: string }>().error, 'wrong_code');
      assert.equal(wrong.json<{ attemptsLeft: number }>().attemptsLeft, 4);

      const confirmed = await call(alice, 'confirm', { email: NEW_ADDRESS, code: CODE });
      assert.equal(confirmed.statusCode, 200, confirmed.body);
      const { proof } = confirmed.json<{ proof: string }>();
      assert.equal((await call(alice, 'check', { email: NEW_ADDRESS, proof })).json<{ valid: boolean }>().valid, true);
      assert.equal((await call(alice, 'check', { email: 'other@example.test', proof })).json<{ valid: boolean }>().valid, false);
      assert.equal((await call(as(MALLORY), 'check', { email: NEW_ADDRESS, proof })).json<{ valid: boolean }>().valid, false, 'a proof is of no use to anyone else');
    } finally {
      await test.close();
    }
  });

  it('gives an address the mailbox owns its proof at once, with no mail', async () => {
    const { test, sent, as, call } = await startRoutes({ addresses: [GOOD_USER, 'alias@example.test'] });
    try {
      const alice = as(GOOD_USER);
      const response = await call(alice, 'start', { email: 'alias@example.test' });
      assert.equal(response.statusCode, 200);
      const body = response.json<{ status: string; proof: string }>();
      assert.equal(body.status, 'not_required');
      assert.equal((await call(alice, 'check', { email: 'alias@example.test', proof: body.proof })).json<{ valid: boolean }>().valid, true);
      assert.equal(sent.length, 0);
    } finally {
      await test.close();
    }
  });

  it('needs a session and the CSRF token on every route, and a well formed body', async () => {
    const { test, sent, as, call } = await startRoutes();
    try {
      const alice = as(GOOD_USER);
      const bodies: [string, object][] = [['start', { email: NEW_ADDRESS }], ['confirm', { email: NEW_ADDRESS, code: CODE }], ['check', { email: NEW_ADDRESS, proof: 'x' }]];
      for (const [route, body] of bodies) {
        assert.equal((await call(undefined, route, body)).statusCode, 401, route);
        assert.equal((await call({ cookie: alice.cookie, csrf: 'A'.repeat(alice.csrf.length) }, route, body)).statusCode, 403, route);
      }
      const malformed: [string, object][] = [['start', {}], ['start', { email: NEW_ADDRESS, extra: 1 }], ['start', { email: 5 }], ['confirm', { email: NEW_ADDRESS }], ['check', { email: NEW_ADDRESS }], ['check', { proof: 'x' }]];
      for (const [route, body] of malformed) {
        assert.equal((await call(alice, route, body)).statusCode, 400, `${route} ${JSON.stringify(body)}`);
      }
      assert.equal(sent.length, 0);
    } finally {
      await test.close();
    }
  });

  it('answers with plain words for each way a code can fail', async () => {
    const { test, as, call } = await startRoutes();
    try {
      const alice = as(GOOD_USER);
      const invalid = await call(alice, 'start', { email: 'not an address' });
      assert.equal(invalid.statusCode, 400);
      assert.equal(invalid.json<{ message: string }>().message, 'Enter a valid email address.');
      const none = await call(alice, 'confirm', { email: NEW_ADDRESS, code: CODE });
      assert.equal(none.statusCode, 404);
      assert.equal(none.json<{ error: string }>().error, 'no_code');
      assert.equal((await call(alice, 'confirm', { email: NEW_ADDRESS, code: '12' })).json<{ error: string }>().error, 'invalid_code');

      await call(alice, 'start', { email: NEW_ADDRESS });
      for (let wrong = 1; wrong < MAX_CODE_ATTEMPTS; wrong += 1) await call(alice, 'confirm', { email: NEW_ADDRESS, code: '000000' });
      const last = await call(alice, 'confirm', { email: NEW_ADDRESS, code: '000000' });
      assert.equal(last.statusCode, 429);
      assert.equal(last.json<{ error: string }>().error, 'too_many_attempts');
      assert.match(last.json<{ message: string }>().message, /Send a new code/);

      const slow = await call(alice, 'start', { email: NEW_ADDRESS });
      assert.equal(slow.statusCode, 429);
      assert.equal(slow.json<{ error: string }>().error, 'rate_limited');
      assert.match(slow.json<{ message: string }>().message, /^Too many codes have been requested\. Try again in 1 minute\.$/);
      assert.ok(Number(slow.headers['retry-after']) > 0 && Number(slow.headers['retry-after']) <= 60);
    } finally {
      await test.close();
    }
  });

  it('tells a person without background access what to set up, instead of failing', async () => {
    const { test, sent, as, call } = await startRoutes({ credential: null });
    try {
      const response = await call(as(GOOD_USER), 'start', { email: NEW_ADDRESS });
      assert.equal(response.statusCode, 409);
      assert.equal(response.json<{ error: string }>().error, 'no_background_access');
      assert.match(response.json<{ message: string }>().message, /background access/);
      assert.match(response.json<{ message: string }>().message, /Settings, Scheduled send/);
      assert.equal(sent.length, 0);
    } finally {
      await test.close();
    }
  });

  it('is not there at all when the server cannot send mail, and the session says so', async () => {
    const test = await startApp();
    try {
      const created = test.sessions.create({ username: GOOD_USER, displayName: 'Probe', cookies: new Map() });
      const headers = { cookie: `wm_sid=${created.id}`, 'x-csrf-token': csrfToken(SECRET, created.id) };
      const session = await test.app.inject({ method: 'GET', url: '/api/auth/session', headers });
      assert.equal(session.json<{ identityVerification: boolean }>().identityVerification, false);
      for (const route of ['start', 'confirm', 'check']) {
        assert.equal((await test.app.inject({ method: 'POST', url: `/api/identity-verification/${route}`, headers, payload: { email: NEW_ADDRESS } })).statusCode, 404, route);
      }
    } finally {
      await test.close();
    }
  });
});
