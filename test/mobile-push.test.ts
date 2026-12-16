import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { SignInLog } from '../server/audit.ts';
import { DEFAULT_NOTIFICATIONS, type DeviceStore, type Notifications } from '../server/mobile-devices.ts';
import { DEFAULT_DISPATCH_LIMITS, GENERIC_ALERT_TITLE, PushDispatcher, type DispatcherLimits, type PushMessage, type PushOutcome, type PushProvider } from '../server/mobile-push.ts';
import { SECRET } from './helpers.ts';
import { ANDROID_TOKEN, IOS_TOKEN, ManualClock, phone, settle, tempStore, type TempStore } from './mobile-helpers.ts';

const ALICE = 'alice@example.test';
const BOB = 'bob@example.test';
const SECRET_SUBJECT = 'Salary review, strictly confidential';
const SECRET_SENDER = 'Dana Boss';

class Recorder implements PushProvider {
  public readonly sent: { token: string; message: PushMessage }[] = [];
  public readonly outcomes: (PushOutcome | Error)[] = [];
  public closed = false;

  public send(token: string, message: PushMessage): Promise<PushOutcome> {
    this.sent.push({ token, message });
    const next = this.outcomes.shift();
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(next ?? { kind: 'delivered' });
  }

  public close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
}

describe('the push dispatcher', () => {
  let files: TempStore;
  let store: DeviceStore;
  let clock: ManualClock;
  let ios: Recorder;
  let android: Recorder;
  let audit: SignInLog;
  let dispatcher: PushDispatcher;
  let deviceId: string;
  const warnings: Record<string, unknown>[] = [];

  before(async () => {
    files = await tempStore();
  });
  after(async () => {
    await store.close();
    await files.cleanup();
  });

  const build = async (limits: Partial<DispatcherLimits> = {}, settings: Partial<Notifications> = {}): Promise<void> => {
    clock = new ManualClock();
    ios = new Recorder();
    android = new Recorder();
    warnings.length = 0;
    audit = await SignInLog.open({ secret: SECRET });
    store = await files.open(() => clock.now());
    for (const owner of store.owners()) for (const device of store.list(owner)) await store.remove(owner, device.id);
    const made = await store.register(ALICE, phone({ notifications: { ...DEFAULT_NOTIFICATIONS, ...settings } }));
    assert.ok(made.ok);
    deviceId = made.device.id;
    dispatcher = new PushDispatcher({
      store,
      providers: { ios, android },
      audit,
      clock,
      random: () => 0.5,
      limits: { ...DEFAULT_DISPATCH_LIMITS, ...limits },
      log: { info: () => undefined, warn: (fields) => void warnings.push(fields) },
    });
  };
  beforeEach(async () => {
    if (store) await store.close();
    await build();
  });

  const newMail = { hint: 'mail', kind: 'new', count: 1, preview: { from: SECRET_SENDER, subject: SECRET_SUBJECT } } as const;

  it('sends a generic alert by default and never puts a sender or subject in the push', async () => {
    dispatcher.notify(ALICE, newMail);
    await dispatcher.idle();
    assert.equal(ios.sent.length, 1);
    const message = ios.sent[0]?.message;
    assert.equal(message?.mode, 'alert');
    assert.deepEqual(message?.alert, { title: GENERIC_ALERT_TITLE, body: undefined });
    assert.equal(message?.hint, 'mail');
    assert.equal(JSON.stringify(ios.sent).includes(SECRET_SUBJECT) || JSON.stringify(ios.sent).includes(SECRET_SENDER), false);
    assert.equal(ios.sent[0]?.token, IOS_TOKEN);
    assert.equal(android.sent.length, 0, 'only the phone that is registered is pushed to');
  });

  it('shows the sender and subject only for a phone that opted in, and only the newest message', async () => {
    await build({}, { showSenderAndSubject: true });
    assert.equal(dispatcher.wantsPreview(ALICE), true);
    dispatcher.notify(ALICE, newMail);
    await dispatcher.idle();
    assert.deepEqual(ios.sent[0]?.message.alert, { title: SECRET_SENDER, body: SECRET_SUBJECT });
    await clock.advance(31_000);
    dispatcher.notify(ALICE, { ...newMail, count: 3 });
    await dispatcher.idle();
    assert.deepEqual(ios.sent[1]?.message.alert, { title: '3 new messages', body: `${SECRET_SENDER}: ${SECRET_SUBJECT}` });
  });

  it('cuts and cleans what it shows: control characters, direction overrides and length', async () => {
    await build({}, { showSenderAndSubject: true });
    dispatcher.notify(ALICE, { hint: 'mail', kind: 'new', count: 1, preview: { from: 'Eve\u202e\u0000 Evil', subject: `${'long '.repeat(80)}\u200bend` } });
    await dispatcher.idle();
    const alert = ios.sent[0]?.message.alert;
    assert.equal(alert?.title, 'Eve Evil');
    assert.ok((alert?.body ?? '').length <= 120);
    assert.match(alert?.body ?? '', /…$/);
    assert.doesNotMatch(JSON.stringify(alert), /\\u202e|\\u200b|\\u0000/);
  });

  it('does not show the preview of a phone that is in its quiet hours, and downgrades the alert to a silent update', async () => {
    await build({}, { showSenderAndSubject: true, quietHours: { enabled: true, start: '00:00', end: '23:59' } });
    assert.equal(dispatcher.wantsPreview(ALICE), false);
    dispatcher.notify(ALICE, newMail);
    await dispatcher.idle();
    assert.equal(ios.sent[0]?.message.mode, 'silent');
    assert.equal(ios.sent[0]?.message.alert, undefined);
    assert.equal(JSON.stringify(ios.sent).includes(SECRET_SUBJECT), false);
  });

  it('follows the phone\'s settings per kind of change', async () => {
    await build({}, { mail: 'silent', calendar: false });
    dispatcher.notify(ALICE, newMail);
    dispatcher.notify(ALICE, { hint: 'calendar', kind: 'update', count: 2, preview: undefined });
    dispatcher.notify(ALICE, { hint: 'contacts', kind: 'update', count: 1, preview: undefined });
    await dispatcher.idle();
    assert.deepEqual(
      ios.sent.map(({ message }) => [message.hint, message.mode, message.count]).sort(),
      [
        ['contacts', 'silent', 1],
        ['mail', 'silent', 1],
      ],
    );
    await build({}, { mail: 'off' });
    dispatcher.notify(ALICE, newMail);
    await dispatcher.idle();
    assert.equal(ios.sent.length, 0);
  });

  it('sends a read-elsewhere or edited item as a silent update, never as an alert', async () => {
    dispatcher.notify(ALICE, { hint: 'mail', kind: 'update', count: undefined, preview: undefined });
    await dispatcher.idle();
    assert.equal(ios.sent[0]?.message.mode, 'silent');
    assert.equal(ios.sent[0]?.message.count, undefined);
  });

  it('merges changes that come close together into one push when the gap is over, and adds the counts', async () => {
    dispatcher.notify(ALICE, { ...newMail, count: 2 });
    await dispatcher.idle();
    assert.equal(ios.sent.length, 1);
    await clock.advance(5_000);
    dispatcher.notify(ALICE, { ...newMail, count: 3 });
    await clock.advance(5_000);
    dispatcher.notify(ALICE, { ...newMail, count: 4 });
    await dispatcher.idle();
    assert.equal(ios.sent.length, 1, 'still inside the 30 second gap');
    await clock.advance(21_000);
    assert.equal(ios.sent.length, 2);
    assert.equal(ios.sent[1]?.message.count, 7);
    assert.equal(clock.pending, 0, 'nothing is left waiting');
  });

  it('spaces silent updates further apart than alerts, and keeps the kinds of change apart', async () => {
    await build({}, { mail: 'silent' });
    dispatcher.notify(ALICE, { hint: 'calendar', kind: 'update', count: 1, preview: undefined });
    dispatcher.notify(ALICE, { hint: 'contacts', kind: 'update', count: 1, preview: undefined });
    await dispatcher.idle();
    assert.equal(ios.sent.length, 2, 'two kinds do not wait for each other');
    await clock.advance(10_000);
    dispatcher.notify(ALICE, { hint: 'calendar', kind: 'update', count: 1, preview: undefined });
    await clock.advance(40_000);
    assert.equal(ios.sent.length, 2, 'a silent update waits a minute');
    await clock.advance(11_000);
    assert.equal(ios.sent.length, 3);
  });

  it('keeps a limit per phone and hour', async () => {
    await build({ alertGapMs: 0, silentGapMs: 0, hourlyCap: 3 });
    for (let count = 0; count < 5; count += 1) {
      dispatcher.notify(ALICE, newMail);
      await dispatcher.idle();
    }
    assert.equal(ios.sent.length, 3);
    assert.equal(dispatcher.stats.rateLimited, 2);
    await clock.advance(3_600_001);
    dispatcher.notify(ALICE, newMail);
    await dispatcher.idle();
    assert.equal(ios.sent.length, 4);
  });

  it('retries with exponential backoff, and keeps the delay the service asked for', async () => {
    ios.outcomes.push({ kind: 'retry', afterMs: undefined, reason: 'http_503' }, { kind: 'retry', afterMs: undefined, reason: 'http_503' }, { kind: 'delivered' });
    dispatcher.notify(ALICE, newMail);
    await settle();
    assert.equal(ios.sent.length, 1);
    await clock.advance(999);
    assert.equal(ios.sent.length, 1, 'the first wait is one second');
    await clock.advance(2);
    assert.equal(ios.sent.length, 2);
    await clock.advance(1_998);
    assert.equal(ios.sent.length, 2, 'the second wait is two seconds');
    await clock.advance(2);
    assert.equal(ios.sent.length, 3);
    assert.equal(dispatcher.stats.delivered, 1);
    assert.equal(dispatcher.stats.retried, 2);

    await build();
    ios.outcomes.push({ kind: 'retry', afterMs: 45_000, reason: 'too_many_requests' });
    dispatcher.notify(ALICE, newMail);
    await settle();
    await clock.advance(44_000);
    assert.equal(ios.sent.length, 1);
    await clock.advance(1_100);
    assert.equal(ios.sent.length, 2);
  });

  it('gives up after the allowed number of tries, treats a throw like an unreachable service and logs no token', async () => {
    ios.outcomes.push(new Error('socket hang up'), { kind: 'retry', afterMs: 0, reason: 'x' }, { kind: 'retry', afterMs: 0, reason: 'x' }, { kind: 'retry', afterMs: 0, reason: 'last' });
    dispatcher.notify(ALICE, newMail);
    await clock.advance(10_000);
    await dispatcher.idle();
    assert.equal(ios.sent.length, 4);
    assert.equal(dispatcher.stats.failed, 1);
    assert.equal(dispatcher.stats.delivered, 0);
    assert.equal(JSON.stringify(warnings).includes(IOS_TOKEN), false);
  });

  it('removes a token the push service says is not valid, and records it for the person', async () => {
    ios.outcomes.push({ kind: 'invalid_token' });
    dispatcher.notify(ALICE, newMail);
    await dispatcher.idle();
    assert.equal(store.get(ALICE, deviceId)?.push, 'none');
    assert.equal(store.pushTargets(ALICE).length, 0);
    assert.equal(dispatcher.stats.tokensDropped, 1);
    assert.deepEqual(audit.actions(ALICE).map((action) => action.kind), ['device_token_dropped']);
    await clock.advance(120_000);
    dispatcher.notify(ALICE, newMail);
    await dispatcher.idle();
    assert.equal(ios.sent.length, 1, 'nothing is sent to a phone without a token');
  });

  it('pauses a service that refuses our credentials, and takes it up again later', async () => {
    ios.outcomes.push({ kind: 'misconfigured', reason: 'InvalidProviderToken' });
    dispatcher.notify(ALICE, newMail);
    await dispatcher.idle();
    assert.equal(dispatcher.platformState('ios'), 'paused');
    assert.equal(dispatcher.platformState('android'), 'ready');
    await clock.advance(31_000);
    dispatcher.notify(ALICE, newMail);
    await dispatcher.idle();
    assert.equal(ios.sent.length, 1, 'skipped while paused');
    assert.equal(dispatcher.stats.skippedProviderPaused, 1);
    assert.match(JSON.stringify(warnings), /InvalidProviderToken/);
    await clock.advance(10 * 60_000);
    assert.equal(dispatcher.platformState('ios'), 'ready');
    dispatcher.notify(ALICE, newMail);
    await dispatcher.idle();
    assert.equal(ios.sent.length, 2);
  });

  it('counts a refusal of one push as failed without touching the token', async () => {
    ios.outcomes.push({ kind: 'rejected', reason: 'PayloadTooLarge' });
    dispatcher.notify(ALICE, newMail);
    await dispatcher.idle();
    assert.equal(dispatcher.stats.failed, 1);
    assert.equal(store.get(ALICE, deviceId)?.push, 'registered');
  });

  it('pushes only to the account the change belongs to, and by the right provider for each phone', async () => {
    const bobs = await store.register(BOB, phone({ platform: 'android', pushToken: ANDROID_TOKEN, name: 'Bob phone' }));
    assert.ok(bobs.ok);
    dispatcher.notify(BOB, newMail);
    await dispatcher.idle();
    assert.equal(ios.sent.length, 0, 'alice is not told about bob');
    assert.deepEqual(android.sent.map((entry) => entry.token), [ANDROID_TOKEN]);
    dispatcher.notify(ALICE, newMail);
    await dispatcher.idle();
    assert.deepEqual(ios.sent.map((entry) => entry.token), [IOS_TOKEN]);
    assert.equal(android.sent.length, 1);
  });

  it('sends nothing for a platform without a provider, and says so', async () => {
    const onlyAndroid = new PushDispatcher({ store, providers: { android }, audit, clock });
    assert.equal(onlyAndroid.enabled, true);
    assert.equal(onlyAndroid.covers('ios'), false);
    assert.equal(onlyAndroid.platformState('ios'), 'unconfigured');
    onlyAndroid.notify(ALICE, newMail);
    await onlyAndroid.idle();
    assert.equal(ios.sent.length, 0);
    assert.equal(new PushDispatcher({ store, providers: {}, audit, clock }).enabled, false);
  });

  it('drops a push for a phone that was removed while it waited, and stops cleanly', async () => {
    dispatcher.notify(ALICE, newMail);
    await dispatcher.idle();
    await clock.advance(1_000);
    dispatcher.notify(ALICE, newMail);
    await store.remove(ALICE, deviceId);
    await clock.advance(60_000);
    assert.equal(ios.sent.length, 1);

    const made = await store.register(ALICE, phone({ pushToken: '9'.repeat(64) }));
    assert.ok(made.ok);
    dispatcher.notify(ALICE, newMail);
    dispatcher.notify(ALICE, newMail);
    await dispatcher.stop();
    assert.equal(ios.closed, true);
    assert.equal(android.closed, true);
    assert.equal(clock.pending, 0);
    dispatcher.notify(ALICE, newMail);
    assert.equal(ios.sent.length, 2, 'nothing is sent after stop');
  });
});
