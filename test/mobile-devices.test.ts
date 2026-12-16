import assert from 'node:assert/strict';
import { chmod, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import {
  DEFAULT_NOTIFICATIONS,
  DeviceStoreError,
  inQuietHours,
  MAX_DEVICES_PER_USER,
  mergeNotifications,
  pushTokenSchema,
  timeZone,
  wantsHint,
  type DeviceStore,
} from '../server/mobile-devices.ts';
import { ANDROID_TOKEN, IOS_TOKEN, phone, tempStore, type TempStore } from './mobile-helpers.ts';

const ALICE = 'alice@example.test';
const BOB = 'bob@example.test';

describe('the phone registry', () => {
  let files: TempStore;
  let store: DeviceStore;
  const opened: DeviceStore[] = [];

  before(async () => {
    files = await tempStore();
  });
  afterEach(async () => {
    for (const each of opened.splice(0)) await each.close();
  });
  after(async () => {
    await files.cleanup();
  });
  const open = async (now?: () => number): Promise<DeviceStore> => {
    const next = await files.open(now);
    opened.push(next);
    return next;
  };

  it('registers a phone and never shows its push token', async () => {
    store = await open();
    const result = await store.register(ALICE, phone());
    assert.equal(result.ok, true);
    assert.ok(result.ok);
    assert.equal(result.created, true);
    assert.match(result.device.id, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(result.device.push, 'registered');
    assert.equal(JSON.stringify(store.list(ALICE)).includes(IOS_TOKEN), false);
    assert.deepEqual(store.pushTargets(ALICE).map((target) => target.token), [IOS_TOKEN]);
    assert.deepEqual(store.owners(), [ALICE]);
  });

  it('keeps the file private, with the token sealed and the owner and name readable', async () => {
    const mode = (await stat(files.path)).mode & 0o777;
    assert.equal(mode, 0o600);
    const text = await readFile(files.path, 'utf8');
    assert.equal(text.includes(IOS_TOKEN), false);
    assert.match(text, /alice@example\.test/);
    assert.deepEqual((await readdir(path.dirname(files.path))).filter((name) => name.endsWith('.tmp')), []);
  });

  it('refreshes a phone that registers the same token again instead of adding another', async () => {
    store = await open();
    const again = await store.register(ALICE, phone({ name: 'Renamed', appVersion: '1.1.0' }));
    assert.ok(again.ok);
    assert.equal(again.created, false);
    assert.equal(store.list(ALICE).length, 1);
    assert.equal(store.list(ALICE)[0]?.name, 'Renamed');
  });

  it('moves a token to the account that registers it now, so one phone never pushes for two people', async () => {
    store = await open();
    const bobs = await store.register(BOB, phone({ name: 'Shared phone' }));
    assert.ok(bobs.ok);
    assert.equal(store.pushTargets(ALICE).length, 0, 'alice no longer holds it');
    assert.equal(store.list(ALICE)[0]?.push, 'none');
    assert.deepEqual(store.pushTargets(BOB).map((target) => target.token), [IOS_TOKEN]);
  });

  it('caps the phones of one person and counts every person on their own', async () => {
    store = await open();
    for (let index = 0; index < MAX_DEVICES_PER_USER - 1; index += 1) {
      const result = await store.register(BOB, phone({ pushToken: `${index.toString(16).padStart(2, '0')}${'b'.repeat(62)}`, name: `Phone ${index}` }));
      assert.ok(result.ok);
    }
    assert.equal(store.list(BOB).length, MAX_DEVICES_PER_USER);
    const over = await store.register(BOB, phone({ pushToken: 'c'.repeat(64) }));
    assert.deepEqual(over, { ok: false, reason: 'user_limit' });
    assert.ok((await store.register('carol@example.test', phone({ pushToken: 'd'.repeat(64) }))).ok);
  });

  it('answers only for the owner: another account cannot read, change or remove a phone', async () => {
    store = await open();
    const id = store.list(ALICE)[0]?.id ?? '';
    assert.equal(store.get(BOB, id), undefined);
    assert.equal(await store.update(BOB, id, { name: 'Mine now' }), undefined);
    assert.equal(await store.remove(BOB, id), false);
    assert.equal(store.touch(BOB, id), false);
    assert.equal(await store.dropToken(BOB, id), false);
    assert.equal(store.get(ALICE, id)?.name, 'Renamed');
  });

  it('changes name, token and notification settings and rejects settings that cannot be right', async () => {
    store = await open();
    const id = store.list(ALICE)[0]?.id ?? '';
    const changed = await store.update(ALICE, id, {
      name: 'Work phone',
      pushToken: 'e'.repeat(64),
      notifications: { mail: 'silent', calendar: false, quietHours: { enabled: true, start: '23:00', end: '06:30' } },
    });
    assert.equal(changed?.name, 'Work phone');
    assert.equal(changed?.notifications.mail, 'silent');
    assert.equal(changed?.notifications.contacts, true, 'what was not named is kept');
    assert.deepEqual(changed?.notifications.quietHours, { enabled: true, start: '23:00', end: '06:30' });
    assert.deepEqual(store.pushTargets(ALICE).map((target) => target.token), ['e'.repeat(64)]);
    assert.equal(await store.update(ALICE, id, { notifications: { quietHours: { start: '06:30' } } }), undefined, 'start and end may not be equal');
    assert.equal(store.get(ALICE, id)?.notifications.quietHours.start, '23:00');
    const cleared = await store.update(ALICE, id, { pushToken: null });
    assert.equal(cleared?.push, 'none');
  });

  it('forgets a push token on request and removes phones by sign-in session', async () => {
    store = await open();
    const label = 'S'.repeat(22);
    const first = await store.register(ALICE, phone({ pushToken: ANDROID_TOKEN, platform: 'android', session: label }));
    assert.ok(first.ok);
    assert.equal(await store.dropToken(ALICE, first.device.id), true);
    assert.equal(store.get(ALICE, first.device.id)?.push, 'none');
    assert.equal(await store.removeForSession(ALICE, 'T'.repeat(22)), 0);
    assert.equal(await store.removeForSession(ALICE, label), 1);
    assert.equal(store.get(ALICE, first.device.id), undefined);
  });

  it('survives a restart with tokens, settings and the calendar access note', async () => {
    store = await open();
    const made = await store.register(ALICE, phone({ pushToken: 'f'.repeat(64), name: 'Kept', notifications: { ...DEFAULT_NOTIFICATIONS, showSenderAndSubject: true } }));
    assert.ok(made.ok);
    await store.markDavDenied(ALICE, 1234);
    await store.close();
    const reopened = await open();
    assert.equal(reopened.get(ALICE, made.device.id)?.name, 'Kept');
    assert.equal(reopened.get(ALICE, made.device.id)?.notifications.showSenderAndSubject, true);
    assert.ok(reopened.pushTargets(ALICE).some((target) => target.token === 'f'.repeat(64)));
    assert.equal(reopened.davDeniedFor(ALICE), 1234);
    assert.equal(reopened.davDeniedFor(BOB), undefined);
  });

  it('writes activity lazily: a touch is on disk after close, and tells listeners at once', async () => {
    let clock = 1_000_000;
    const timed = await open(() => clock);
    const owner = 'timed@example.test';
    const made = await timed.register(owner, phone({ pushToken: '1'.repeat(64) }));
    assert.ok(made.ok);
    const heard: string[] = [];
    timed.onChange((who) => heard.push(who));
    clock += 60_000;
    assert.equal(timed.touch(owner, made.device.id), true);
    assert.deepEqual(heard, [owner]);
    assert.equal(timed.get(owner, made.device.id)?.lastSeenAt, clock);
    await timed.close();
    const reopened = await open();
    assert.equal(reopened.get(owner, made.device.id)?.lastSeenAt, clock);
  });

  it('tells listeners only about changes that were written', async () => {
    store = await open();
    const heard: string[] = [];
    const stop = store.onChange((who) => heard.push(who));
    await store.register('listen@example.test', phone({ pushToken: '2'.repeat(64) }));
    assert.deepEqual(heard, ['listen@example.test']);
    stop();
    await store.register('listen@example.test', phone({ pushToken: '3'.repeat(64) }));
    assert.equal(heard.length, 1);
  });

  it('seals a token for its owner and phone: a record moved to another account cannot be opened', async () => {
    store = await open();
    const made = await store.register('mover@example.test', phone({ pushToken: '4'.repeat(64) }));
    assert.ok(made.ok);
    await store.close();
    const text = (await readFile(files.path, 'utf8')).replace('"mover@example.test":', '"thief@example.test":');
    await writeFile(files.path, text);
    const reopened = await open();
    assert.equal(reopened.list('thief@example.test').length, 1);
    assert.equal(reopened.list('thief@example.test')[0]?.push, 'none');
    assert.equal(reopened.pushTargets('thief@example.test').length, 0);
  });

  it('refuses a damaged, newer or inconsistent file without changing it', async () => {
    const good = await readFile(files.path, 'utf8');
    const parsed = JSON.parse(good) as { users: Record<string, { devices: Record<string, unknown>[] }> };
    const first = Object.values(parsed.users)[0]?.devices[0];
    assert.ok(first);
    const broken: Record<string, string> = {
      'not json': '{',
      'a newer version': JSON.stringify({ version: 2, users: {} }),
      'an owner that is not normalised': JSON.stringify({ version: 1, users: { 'Alice@Example.test': { devices: [first] } } }),
      'the same phone twice': JSON.stringify({ version: 1, users: { 'a@example.test': { devices: [first] }, 'b@example.test': { devices: [first] } } }),
      'an unknown field': JSON.stringify({ version: 1, users: { 'a@example.test': { devices: [{ ...first, token: 'plain' }] } } }),
    };
    for (const [label, text] of Object.entries(broken)) {
      await writeFile(files.path, text);
      await assert.rejects(files.open(), (error: unknown) => error instanceof DeviceStoreError && /MOBILE_DEVICE_STORE_PATH/.test(error.message), label);
      assert.equal(await readFile(files.path, 'utf8'), text, `${label}: the file was not changed`);
    }
    await writeFile(files.path, good);
  });

  it('removes temp files a crash left behind', async () => {
    const leftover = `${files.path}.abcdef.tmp`;
    await writeFile(leftover, 'half');
    store = await open();
    assert.deepEqual((await readdir(path.dirname(files.path))).filter((name) => name.endsWith('.tmp')), []);
  });

  it('undoes a change that could not be written', { skip: process.getuid?.() === 0 }, async () => {
    store = await open();
    const before = store.list(ALICE).length;
    const directory = path.dirname(files.path);
    await chmod(directory, 0o500);
    try {
      await assert.rejects(store.register(ALICE, phone({ pushToken: '5'.repeat(64), name: 'Unwritable' })));
    } finally {
      await chmod(directory, 0o700);
    }
    assert.equal(store.list(ALICE).length, before);
    assert.equal(store.pushTargets(ALICE).some((target) => target.token === '5'.repeat(64)), false);
    assert.ok((await store.register(ALICE, phone({ pushToken: '5'.repeat(64), name: 'Writable' }))).ok, 'the store still works afterwards');
  });
});

describe('validation helpers', () => {
  it('checks push tokens per platform and normalises Apple tokens to lower case', () => {
    assert.equal(pushTokenSchema('ios').parse('AB'.repeat(32)), 'ab'.repeat(32));
    for (const bad of ['', 'zz'.repeat(32), 'ab'.repeat(8), 'ab'.repeat(101), `${'ab'.repeat(31)} `]) assert.equal(pushTokenSchema('ios').safeParse(bad).success, false, bad);
    assert.equal(pushTokenSchema('android').safeParse(ANDROID_TOKEN).success, true);
    for (const bad of ['short', 'has space in it 0123456789', 'x'.repeat(4097), 'bad/char/0123456789012345']) assert.equal(pushTokenSchema('android').safeParse(bad).success, false, bad);
  });

  it('accepts real IANA zones only', () => {
    assert.equal(timeZone.safeParse('Europe/London').success, true);
    assert.equal(timeZone.safeParse('UTC').success, true);
    assert.equal(timeZone.safeParse('Not/AZone').success, false);
    assert.equal(timeZone.safeParse('Europe/London; drop').success, false);
  });

  it('merges notification settings and rejects an empty quiet window', () => {
    const merged = mergeNotifications(DEFAULT_NOTIFICATIONS, { mail: 'off', quietHours: { enabled: true } });
    assert.equal(merged?.mail, 'off');
    assert.deepEqual(merged?.quietHours, { enabled: true, start: '22:00', end: '07:00' });
    assert.equal(mergeNotifications(DEFAULT_NOTIFICATIONS, { quietHours: { start: '07:00' } }), undefined);
    assert.equal(mergeNotifications(DEFAULT_NOTIFICATIONS, undefined), DEFAULT_NOTIFICATIONS);
  });

  it('knows what a phone wants to hear about', () => {
    assert.equal(wantsHint(DEFAULT_NOTIFICATIONS, 'mail'), true);
    assert.equal(wantsHint({ ...DEFAULT_NOTIFICATIONS, mail: 'off' }, 'mail'), false);
    assert.equal(wantsHint({ ...DEFAULT_NOTIFICATIONS, mail: 'silent' }, 'mail'), true);
    assert.equal(wantsHint({ ...DEFAULT_NOTIFICATIONS, calendar: false }, 'calendar'), false);
    assert.equal(wantsHint({ ...DEFAULT_NOTIFICATIONS, contacts: false }, 'contacts'), false);
  });
});

describe('quiet hours', () => {
  const at = (iso: string): number => Date.parse(iso);
  const overnight = { enabled: true, start: '22:00', end: '07:00' };

  it('runs past midnight and uses the phone\'s own clock', () => {
    assert.equal(inQuietHours(overnight, 'UTC', at('2030-01-15T23:30:00Z')), true);
    assert.equal(inQuietHours(overnight, 'UTC', at('2030-01-15T03:00:00Z')), true);
    assert.equal(inQuietHours(overnight, 'UTC', at('2030-01-15T12:00:00Z')), false);
    assert.equal(inQuietHours(overnight, 'UTC', at('2030-01-15T07:00:00Z')), false, 'the end is not part of it');
    assert.equal(inQuietHours(overnight, 'UTC', at('2030-01-15T22:00:00Z')), true, 'the start is');
    // 23:30 UTC is 08:30 the next morning in Tokyo, and 18:30 in New York (January).
    assert.equal(inQuietHours(overnight, 'Asia/Tokyo', at('2030-01-15T23:30:00Z')), false);
    assert.equal(inQuietHours(overnight, 'America/New_York', at('2030-01-15T23:30:00Z')), false);
    assert.equal(inQuietHours(overnight, 'America/New_York', at('2030-01-16T04:00:00Z')), true);
  });

  it('handles a window inside one day, and a switch that is off', () => {
    const lunch = { enabled: true, start: '12:00', end: '13:00' };
    assert.equal(inQuietHours(lunch, 'UTC', at('2030-01-15T12:30:00Z')), true);
    assert.equal(inQuietHours(lunch, 'UTC', at('2030-01-15T13:00:00Z')), false);
    assert.equal(inQuietHours({ ...overnight, enabled: false }, 'UTC', at('2030-01-15T23:30:00Z')), false);
  });
});
