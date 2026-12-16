import assert from 'node:assert/strict';
import { after, afterEach, describe, it } from 'node:test';
import { DavFailure, type DavChanges, type DavCollection, type DavKind, type DavProbe } from '../server/mobile-dav.ts';
import { DEFAULT_NOTIFICATIONS, type DeviceStore, type Notifications } from '../server/mobile-devices.ts';
import type { MailPreview, MailProbe, MailSnapshot, MailWatch, MailWatchEvents } from '../server/mobile-imap.ts';
import type { Change } from '../server/mobile-push.ts';
import { ChangeWorker, DEFAULT_WATCH_TIMING, type ChangeNotifier, type WatchCredentials } from '../server/mobile-watch.ts';
import { ImapFailure } from '../server/schedule-imap.ts';
import type { ImapState } from '../server/schedule-store.ts';
import { LoginThrottle, type Rejection, type Reservation } from '../server/throttle.ts';
import { ManualClock, phone, tempStore, type TempStore } from './mobile-helpers.ts';

const MINUTE = 60_000;
const ALICE = 'alice@example.test';
const BOB = 'bob@example.test';
const START_DELAY = 2_500;

const base: MailSnapshot = { uidValidity: 1, uidNext: 10, messages: 9, unseen: 0, highestModseq: undefined };

interface Opened {
  readonly user: string;
  readonly events: MailWatchEvents;
  closed: boolean;
  previews: number;
}

class FakeMail implements MailProbe {
  public readonly snapshots = new Map<string, MailSnapshot>();
  public readonly statusCalls: { user: string; at: number }[] = [];
  public readonly previewCalls: string[] = [];
  public readonly watches: Opened[] = [];
  public failures: ImapFailure[] = [];
  public previewResult: MailPreview | undefined;
  public inFlight = 0;
  public maxInFlight = 0;
  private gate: Promise<void> | undefined;
  private readonly clock: ManualClock;

  public constructor(clock: ManualClock) {
    this.clock = clock;
  }

  public snapshot(user: string): MailSnapshot {
    return this.snapshots.get(user) ?? base;
  }

  /** Makes status() wait until the returned function is called. */
  public hold(): () => void {
    let release: () => void = () => undefined;
    this.gate = new Promise((resolve) => {
      release = resolve;
    });
    return () => {
      release();
      this.gate = undefined;
    };
  }

  public async status(user: string): Promise<MailSnapshot> {
    this.statusCalls.push({ user, at: this.clock.now() });
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      await this.gate;
      const failure = this.failures.shift();
      if (failure) throw failure;
      return this.snapshot(user);
    } finally {
      this.inFlight -= 1;
    }
  }

  public preview(user: string): Promise<MailPreview | undefined> {
    this.previewCalls.push(user);
    return Promise.resolve(this.previewResult);
  }

  public watch(user: string, _password: string, events: MailWatchEvents): Promise<MailWatch> {
    const failure = this.failures.shift();
    if (failure) return Promise.reject(failure);
    const opened: Opened = { user, events, closed: false, previews: 0 };
    this.watches.push(opened);
    return Promise.resolve({
      snapshot: { ...this.snapshot(user), unseen: undefined },
      preview: () => {
        opened.previews += 1;
        return Promise.resolve(this.previewResult);
      },
      close: () => {
        opened.closed = true;
        return Promise.resolve();
      },
    });
  }

  public get open(): Opened[] {
    return this.watches.filter((entry) => !entry.closed);
  }
}

class FakeDav implements DavProbe {
  public readonly data = new Map<string, DavCollection[]>();
  public readonly collectionsCalls: { user: string; kind: DavKind; at: number }[] = [];
  public readonly changesCalls: { user: string; href: string; since: string }[] = [];
  public readonly answers = new Map<string, DavChanges | DavFailure>();
  public failures: DavFailure[] = [];

  private readonly clock: ManualClock;

  public constructor(clock: ManualClock) {
    this.clock = clock;
  }

  public set(user: string, kind: DavKind, list: DavCollection[]): void {
    this.data.set(`${user}/${kind}`, list);
  }

  public collections(user: string, _password: string, kind: DavKind): Promise<DavCollection[]> {
    this.collectionsCalls.push({ user, kind, at: this.clock.now() });
    const failure = this.failures.shift();
    if (failure) return Promise.reject(failure);
    return Promise.resolve(this.data.get(`${user}/${kind}`) ?? []);
  }

  public changes(user: string, _password: string, collection: string, sinceToken: string): Promise<DavChanges> {
    this.changesCalls.push({ user, href: collection, since: sinceToken });
    const answer = this.answers.get(collection);
    if (answer instanceof DavFailure) return Promise.reject(answer);
    return Promise.resolve(answer ?? { changed: 0, removed: 0, syncToken: sinceToken });
  }
}

class FakeCredentials implements WatchCredentials {
  public readonly users = new Map<string, { createdAt: number; imap: ImapState; rejected: boolean; readable: boolean; password: string }>();
  public readonly marked: string[] = [];

  public give(user: string, createdAt = 1): void {
    this.users.set(user, { createdAt, imap: 'ok', rejected: false, readable: true, password: 'app-password' });
  }

  public info(user: string): { createdAt: number; imap: ImapState; rejected: boolean; readable: boolean } | undefined {
    return this.users.get(user);
  }

  public password(user: string): string | undefined {
    return this.users.get(user)?.password;
  }

  public markImapRejected(user: string): Promise<void> {
    this.marked.push(user);
    const entry = this.users.get(user);
    if (entry) entry.imap = 'rejected';
    return Promise.resolve();
  }
}

class Notifier implements ChangeNotifier {
  public readonly changes: { user: string; change: Change }[] = [];
  public preview = false;

  public notify(user: string, change: Change): void {
    this.changes.push({ user, change });
  }

  public wantsPreview(): boolean {
    return this.preview;
  }

  public covers(): boolean {
    return true;
  }

  public of(user: string, hint: Change['hint']): Change[] {
    return this.changes.filter((entry) => entry.user === user && entry.change.hint === hint).map((entry) => entry.change);
  }
}

class SpyThrottle extends LoginThrottle {
  public readonly calls: { client: string; user: string }[] = [];
  public refuse = false;

  public override reserve(rawIp: string, username: string): Reservation | Rejection {
    this.calls.push({ client: rawIp, user: username });
    if (this.refuse) return { allowed: false, scope: 'global', retryAfterSeconds: 30 };
    return super.reserve(rawIp, username);
  }
}

describe('the change watcher', () => {
  const allFiles: TempStore[] = [];
  let clock: ManualClock;
  let store: DeviceStore;
  let mail: FakeMail;
  let dav: FakeDav;
  let credentials: FakeCredentials;
  let notifier: Notifier;
  let throttle: SpyThrottle;
  let worker: ChangeWorker;
  const workers: ChangeWorker[] = [];

  after(async () => {
    for (const each of allFiles) await each.cleanup();
  });
  afterEach(async () => {
    for (const each of workers.splice(0)) await each.stop();
    await store.close();
  });

  const rig = async (limits = { maxImapConnections: 64, maxConcurrentPolls: 3 }): Promise<void> => {
    clock = new ManualClock();
    const files = await tempStore();
    allFiles.push(files);
    store = await files.open(() => clock.now());
    mail = new FakeMail(clock);
    dav = new FakeDav(clock);
    credentials = new FakeCredentials();
    notifier = new Notifier();
    throttle = new SpyThrottle({ windowMs: 600_000, maxPerIp: 5, maxPerUser: 5, maxGlobal: 6 }, () => clock.now());
    worker = new ChangeWorker({
      store,
      credentials,
      mail,
      dav,
      notifier,
      throttle,
      clock,
      random: () => 0.5,
      limits,
    });
    workers.push(worker);
  };

  const addPhone = async (user: string, settings: Partial<Notifications> = {}, token = user.charAt(0).repeat(64)): Promise<string> => {
    const made = await store.register(user, phone({ pushToken: token, notifications: { ...DEFAULT_NOTIFICATIONS, ...settings } }));
    assert.ok(made.ok);
    return made.device.id;
  };

  /** Moves time past the active window, so the person's phone no longer counts as in use. */
  const goQuiet = (): Promise<void> => clock.advance(DEFAULT_WATCH_TIMING.activeWindowMs + MINUTE);

  it('has no timer and no connection when nobody has a phone, and only the slow look-around while someone does', async () => {
    await rig();
    worker.start();
    assert.equal(clock.pending, 0);
    credentials.give(ALICE);
    const id = await addPhone(ALICE);
    assert.ok(clock.pending > 0);
    await store.remove(ALICE, id);
    await clock.advance(10 * MINUTE);
    assert.equal(clock.pending, 0, 'the phone is gone: so is every timer');
    assert.equal(mail.statusCalls.length + mail.watches.length + dav.collectionsCalls.length, 0);
  });

  it('asks for nothing from a person whose phone has no push token, no background access or no interest', async () => {
    await rig();
    worker.start();
    const made = await store.register(ALICE, phone({ pushToken: null }));
    assert.ok(made.ok);
    credentials.give(ALICE);
    await addPhone(BOB, { mail: 'off', calendar: false, contacts: false });
    credentials.give(BOB);
    await store.register('carol@example.test', phone({ pushToken: 'c'.repeat(64) }));
    await clock.advance(30 * MINUTE);
    assert.equal(mail.statusCalls.length + mail.watches.length + dav.collectionsCalls.length, 0);
    assert.equal(worker.view(ALICE).backgroundAccess, 'ready');
    assert.equal(worker.view('carol@example.test').backgroundAccess, 'missing');
  });

  it('polls the inbox every two minutes while no phone is in use, and announces what arrived', async () => {
    await rig();
    credentials.give(ALICE);
    await addPhone(ALICE);
    await goQuiet();
    worker.start();
    await clock.advance(START_DELAY + 1);
    assert.equal(mail.statusCalls.length, 1);
    assert.equal(mail.watches.length, 0, 'no IDLE while the phone is idle');
    assert.equal(notifier.changes.length, 0, 'the first look only records');
    await clock.advance(2 * MINUTE);
    assert.equal(mail.statusCalls.length, 2);
    assert.equal((mail.statusCalls[1]?.at ?? 0) - (mail.statusCalls[0]?.at ?? 0), 2 * MINUTE);
    mail.snapshots.set(ALICE, { ...base, uidNext: 12, messages: 11, unseen: 2 });
    await clock.advance(2 * MINUTE);
    assert.deepEqual(notifier.of(ALICE, 'mail').map((change) => [change.kind, change.count]), [['new', 2]]);
    await clock.advance(2 * MINUTE);
    assert.equal(notifier.changes.length, 1, 'nothing more while nothing changes');
    mail.snapshots.set(ALICE, { ...base, uidNext: 12, messages: 11, unseen: 1 });
    await clock.advance(2 * MINUTE);
    assert.deepEqual(notifier.of(ALICE, 'mail').map((change) => change.kind), ['new', 'update']);
    mail.snapshots.set(ALICE, { ...base, uidNext: 12, messages: 10, unseen: 1 });
    await clock.advance(2 * MINUTE);
    assert.equal(notifier.of(ALICE, 'mail').length, 3, 'a removal is an update');
    mail.snapshots.set(ALICE, { ...base, uidValidity: 2, uidNext: 3, messages: 2, unseen: 1 });
    await clock.advance(2 * MINUTE);
    assert.equal(notifier.of(ALICE, 'mail').at(-1)?.kind, 'update', 'a new mailbox is told as an update, not as new mail');
  });

  it('uses HIGHESTMODSEQ when the server has it', async () => {
    await rig();
    credentials.give(ALICE);
    await addPhone(ALICE);
    await goQuiet();
    mail.snapshots.set(ALICE, { ...base, highestModseq: '100' });
    worker.start();
    await clock.advance(START_DELAY + 1);
    mail.snapshots.set(ALICE, { ...base, highestModseq: '105' });
    await clock.advance(2 * MINUTE);
    assert.deepEqual(notifier.of(ALICE, 'mail').map((change) => change.kind), ['update']);
  });

  it('holds one IDLE connection per person while a phone is in use, however many phones they have', async () => {
    await rig();
    credentials.give(ALICE);
    await addPhone(ALICE);
    await addPhone(ALICE, {}, 'f'.repeat(64));
    worker.start();
    await clock.advance(1_000);
    assert.equal(mail.watches.length, 1);
    assert.equal(mail.statusCalls.length, 0);
    assert.equal(worker.view(ALICE).mail.watching, 'idle');
    assert.equal(worker.connections, 1);
    await clock.advance(10 * MINUTE);
    assert.equal(mail.watches.length, 1, 'it stays open');
  });

  it('turns what IDLE reports into one change, with the counts added up', async () => {
    await rig();
    credentials.give(ALICE);
    await addPhone(ALICE);
    worker.start();
    await clock.advance(1_000);
    const [opened] = mail.watches;
    assert.ok(opened);
    opened.events.onNew(1);
    opened.events.onNew(2);
    opened.events.onOther();
    await clock.advance(1_000);
    assert.equal(notifier.changes.length, 0, 'events that come together wait for each other');
    await clock.advance(1_000);
    assert.deepEqual(notifier.of(ALICE, 'mail').map((change) => [change.kind, change.count]), [['new', 3]]);
    opened.events.onOther();
    opened.events.onOther();
    await clock.advance(2_000);
    assert.deepEqual(notifier.of(ALICE, 'mail').map((change) => change.kind), ['new', 'update']);
  });

  it('lets go of IDLE when no phone has been in use for fifteen minutes, polls, and comes back when one speaks up', async () => {
    await rig();
    credentials.give(ALICE);
    const id = await addPhone(ALICE);
    worker.start();
    await clock.advance(1_000);
    assert.equal(mail.open.length, 1);
    await clock.advance(DEFAULT_WATCH_TIMING.activeWindowMs + 5_000);
    assert.equal(mail.open.length, 0);
    assert.equal(mail.watches[0]?.closed, true);
    assert.equal(worker.connections, 0);
    assert.ok(mail.statusCalls.length >= 1, 'it polls instead');
    assert.equal(worker.view(ALICE).mail.watching, 'poll');
    store.touch(ALICE, id);
    await clock.advance(1_000);
    assert.equal(mail.open.length, 1);
    assert.equal(worker.view(ALICE).mail.watching, 'idle');
  });

  it('catches up on mail that came while it was not listening', async () => {
    await rig();
    credentials.give(ALICE);
    const id = await addPhone(ALICE);
    worker.start();
    await clock.advance(1_000);
    await clock.advance(DEFAULT_WATCH_TIMING.activeWindowMs + 5_000);
    mail.snapshots.set(ALICE, { ...base, uidNext: 13, messages: 12 });
    store.touch(ALICE, id);
    await clock.advance(3 * MINUTE);
    assert.ok(notifier.of(ALICE, 'mail').some((change) => change.kind === 'new' && change.count === 3));
  });

  it('opens the inbox again with a delay after an unexpected close, and reports what arrived meanwhile', async () => {
    await rig();
    credentials.give(ALICE);
    await addPhone(ALICE);
    worker.start();
    await clock.advance(1_000);
    mail.watches[0]?.events.onClosed(new ImapFailure('failed', 'gone'));
    mail.snapshots.set(ALICE, { ...base, uidNext: 11, messages: 10 });
    await clock.advance(30_000);
    assert.equal(mail.watches.length, 1, 'it waits before trying again');
    await clock.advance(31_000);
    assert.equal(mail.watches.length, 2);
    assert.deepEqual(notifier.of(ALICE, 'mail').map((change) => [change.kind, change.count]), [['new', 1]]);
  });

  it('keeps within the connection budget: the rest of the people are polled instead of held open', async () => {
    await rig({ maxImapConnections: 2, maxConcurrentPolls: 3 });
    for (const user of [ALICE, BOB]) {
      credentials.give(user);
      await addPhone(user);
    }
    worker.start();
    await clock.advance(10_000);
    assert.equal(mail.open.length, 1, 'one IDLE connection fits, the other slot is kept for short checks');
    assert.equal(mail.statusCalls.filter((call) => call.user === (mail.open[0]?.user ?? '')).length, 0);
    assert.equal(mail.statusCalls.length >= 1, true, 'the other person is polled');
    assert.ok(worker.connections <= 2);
  });

  it('never runs more checks at once than the budget allows', async () => {
    await rig({ maxImapConnections: 64, maxConcurrentPolls: 1 });
    for (const user of [ALICE, BOB, 'carol@example.test']) {
      credentials.give(user);
      await addPhone(user, {}, user.charAt(0).repeat(64));
    }
    await goQuiet();
    const release = mail.hold();
    worker.start();
    await clock.advance(30_000);
    assert.equal(mail.maxInFlight, 1);
    assert.equal(mail.statusCalls.length, 1);
    release();
    await clock.advance(30_000);
    assert.equal(mail.maxInFlight, 1);
    assert.equal(new Set(mail.statusCalls.map((call) => call.user)).size, 3, 'everyone gets their turn');
  });

  it('counts every mail server login in the shared sign-in throttle, and does nothing while it refuses', async () => {
    await rig();
    credentials.give(ALICE);
    await addPhone(ALICE);
    await goQuiet();
    throttle.refuse = true;
    worker.start();
    await clock.advance(5 * MINUTE);
    assert.ok(throttle.calls.length >= 1);
    assert.equal(mail.statusCalls.length, 0, 'no login without a slot');
    throttle.refuse = false;
    await clock.advance(MINUTE);
    assert.equal(mail.statusCalls.length >= 1, true);
    assert.ok(throttle.calls.every((call) => call.client === 'mobile-watch' && call.user === ALICE));
    assert.equal(throttle.calls.length >= mail.statusCalls.length + 1, true);
  });

  it('waits longer after every failure, and starts again from the short wait after a success', async () => {
    await rig();
    credentials.give(ALICE);
    await addPhone(ALICE);
    await goQuiet();
    mail.failures = [new ImapFailure('failed', 'x'), new ImapFailure('failed', 'x'), new ImapFailure('failed', 'x')];
    const started = clock.now();
    worker.start();
    await clock.advance(10 * MINUTE);
    const at = mail.statusCalls.slice(0, 5).map((call) => call.at - started);
    assert.deepEqual(at.slice(0, 4), [START_DELAY, START_DELAY + MINUTE, START_DELAY + 3 * MINUTE, START_DELAY + 7 * MINUTE]);
    assert.equal(at[4], START_DELAY + 9 * MINUTE, 'after the success it is two minutes again');
    assert.equal(worker.view(ALICE).mail.state, 'ok');
  });

  it('caps the wait after repeated failures', async () => {
    await rig();
    credentials.give(ALICE);
    await addPhone(ALICE);
    await goQuiet();
    mail.failures = Array.from({ length: 12 }, () => new ImapFailure('failed', 'x'));
    worker.start();
    await clock.advance(6 * 60 * MINUTE);
    const gaps = mail.statusCalls.slice(1, 12).map((call, index) => call.at - (mail.statusCalls[index]?.at ?? 0));
    assert.ok(Math.max(...gaps) <= DEFAULT_WATCH_TIMING.backoffMaxMs);
    assert.equal(Math.max(...gaps), DEFAULT_WATCH_TIMING.backoffMaxMs);
  });

  it('stops after the server refuses the app password twice, remembers it, and starts again with a new password', async () => {
    await rig();
    credentials.give(ALICE);
    await addPhone(ALICE, { calendar: false, contacts: false });
    await goQuiet();
    mail.failures = [new ImapFailure('auth', 'no'), new ImapFailure('auth', 'no')];
    worker.start();
    await clock.advance(START_DELAY + 1);
    assert.equal(mail.statusCalls.length, 1);
    assert.deepEqual(credentials.marked, []);
    await clock.advance(5 * MINUTE);
    assert.equal(mail.statusCalls.length, 2);
    assert.deepEqual(credentials.marked, [ALICE]);
    assert.equal(worker.view(ALICE).mail.state, 'needs_attention');
    await clock.advance(120 * MINUTE);
    assert.equal(mail.statusCalls.length, 2, 'nothing asks again');
    const refused = throttle.calls.length;
    await clock.advance(60 * MINUTE);
    assert.equal(throttle.calls.length, refused);

    const entry = credentials.users.get(ALICE);
    assert.ok(entry);
    entry.createdAt += 1;
    entry.imap = 'ok';
    worker.nudge(ALICE);
    await clock.advance(10_000);
    assert.equal(mail.statusCalls.length, 3);
    assert.equal(worker.view(ALICE).mail.state, 'ok');
  });

  it('does not try at all when the stored password was already refused for IMAP or for everything', async () => {
    await rig();
    credentials.give(ALICE);
    const entry = credentials.users.get(ALICE);
    assert.ok(entry);
    entry.imap = 'rejected';
    await addPhone(ALICE);
    await goQuiet();
    worker.start();
    await clock.advance(20 * MINUTE);
    assert.equal(mail.statusCalls.length + mail.watches.length, 0);
    assert.equal(worker.view(ALICE).mail.state, 'needs_attention');
    entry.imap = 'ok';
    entry.rejected = true;
    worker.nudge(ALICE);
    await clock.advance(20 * MINUTE);
    assert.equal(mail.statusCalls.length, 0);
    assert.equal(worker.view(ALICE).backgroundAccess, 'rejected');
    entry.rejected = false;
    entry.readable = false;
    worker.nudge(ALICE);
    assert.equal(worker.view(ALICE).backgroundAccess, 'unreadable');
  });

  it('does not let one person\'s mail reach another person\'s phones', async () => {
    await rig();
    for (const user of [ALICE, BOB]) {
      credentials.give(user);
      await addPhone(user);
    }
    worker.start();
    await clock.advance(1_000);
    mail.watches.find((entry) => entry.user === BOB)?.events.onNew(2);
    await clock.advance(2_000);
    assert.deepEqual(notifier.changes.map((entry) => entry.user), [BOB]);
  });

  it('reads the sender and subject only when a phone would show them', async () => {
    await rig();
    credentials.give(ALICE);
    await addPhone(ALICE);
    worker.start();
    await clock.advance(1_000);
    mail.previewResult = { uid: 11, from: 'Dana', subject: 'Hello' };
    mail.watches[0]?.events.onNew(1);
    await clock.advance(2_000);
    assert.equal(mail.watches[0]?.previews, 0);
    assert.equal(notifier.changes.at(-1)?.change.preview, undefined);
    notifier.preview = true;
    mail.watches[0]?.events.onNew(1);
    await clock.advance(2_000);
    assert.equal(mail.watches[0]?.previews, 1);
    assert.deepEqual(notifier.changes.at(-1)?.change.preview, { uid: 11, from: 'Dana', subject: 'Hello' });
  });

  it('reads the preview over a short connection when it is polling', async () => {
    await rig();
    credentials.give(ALICE);
    await addPhone(ALICE);
    await goQuiet();
    notifier.preview = true;
    mail.previewResult = { uid: 10, from: 'Dana', subject: 'Hello' };
    worker.start();
    await clock.advance(START_DELAY + 1);
    mail.snapshots.set(ALICE, { ...base, uidNext: 11, messages: 10 });
    await clock.advance(2 * MINUTE);
    assert.deepEqual(mail.previewCalls, [ALICE]);
    assert.equal(notifier.of(ALICE, 'mail')[0]?.preview?.subject, 'Hello');
    assert.ok(throttle.calls.length >= 3, 'the extra login is counted too');
  });

  it('looks at a phone that speaks up at once, but not more often than every half minute', async () => {
    await rig({ maxImapConnections: 1, maxConcurrentPolls: 3 });
    credentials.give(ALICE);
    const id = await addPhone(ALICE);
    worker.start();
    for (let second = 0; second < 60; second += 5) {
      store.touch(ALICE, id);
      await clock.advance(5_000);
    }
    assert.equal(mail.watches.length, 0, 'there is no room for IDLE');
    assert.ok(mail.statusCalls.length >= 2 && mail.statusCalls.length <= 5, `${mail.statusCalls.length} checks in a minute of constant activity`);
  });

  describe('calendars and address books', () => {
    const calendar = (ctag: string, token: string, name = 'personal'): DavCollection => ({ href: `/SOGo/dav/${ALICE}/Calendar/${name}/`, ctag, syncToken: token });
    const book = (ctag: string, token: string): DavCollection => ({ href: `/SOGo/dav/${ALICE}/Contacts/personal/`, ctag, syncToken: token });

    const davOnly = async (): Promise<void> => {
      await rig();
      credentials.give(ALICE);
      await addPhone(ALICE, { mail: 'off' });
      dav.set(ALICE, 'Calendar', [calendar('1', '100')]);
      dav.set(ALICE, 'Contacts', [book('1', '100')]);
      worker.start();
      await clock.advance(10_000);
    };

    it('records the first look, asks every minute while a phone is in use, and every five minutes otherwise', async () => {
      await davOnly();
      assert.equal(dav.collectionsCalls.length, 2);
      assert.equal(notifier.changes.length, 0);
      assert.equal(mail.statusCalls.length + mail.watches.length, 0, 'mail is not watched for a phone that does not want it');
      await clock.advance(MINUTE);
      assert.equal(dav.collectionsCalls.length, 4);
      await goQuiet();
      const before = dav.collectionsCalls.length;
      await clock.advance(10 * MINUTE);
      assert.equal(dav.collectionsCalls.length - before, 4, 'two rounds in ten minutes');
    });

    it('counts what changed with the sync token and announces each kind on its own', async () => {
      await davOnly();
      dav.set(ALICE, 'Calendar', [calendar('2', '101')]);
      dav.answers.set(`/SOGo/dav/${ALICE}/Calendar/personal/`, { changed: 2, removed: 1, syncToken: '101' });
      await clock.advance(MINUTE);
      assert.deepEqual(dav.changesCalls, [{ user: ALICE, href: `/SOGo/dav/${ALICE}/Calendar/personal/`, since: '100' }]);
      assert.deepEqual(notifier.of(ALICE, 'calendar').map((change) => [change.kind, change.count]), [['update', 3]]);
      assert.equal(notifier.of(ALICE, 'contacts').length, 0);
      await clock.advance(MINUTE);
      assert.equal(notifier.changes.length, 1, 'the new token is the baseline now');
      dav.set(ALICE, 'Contacts', [book('2', '105')]);
      dav.answers.set(`/SOGo/dav/${ALICE}/Contacts/personal/`, { changed: 1, removed: 0, syncToken: '105' });
      await clock.advance(MINUTE);
      assert.deepEqual(notifier.of(ALICE, 'contacts').map((change) => change.count), [1]);
    });

    it('does not announce a moved ctag that had no change behind it', async () => {
      await davOnly();
      dav.set(ALICE, 'Calendar', [calendar('2', '100')]);
      await clock.advance(MINUTE);
      assert.equal(notifier.changes.length, 0);
      dav.set(ALICE, 'Calendar', [calendar('3', '103')]);
      dav.answers.set(`/SOGo/dav/${ALICE}/Calendar/personal/`, { changed: 0, removed: 0, syncToken: '103' });
      await clock.advance(MINUTE);
      assert.equal(notifier.changes.length, 0);
    });

    it('counts a calendar that appeared or went away, and a sync token the server forgot, as one change each', async () => {
      await davOnly();
      dav.set(ALICE, 'Calendar', [calendar('1', '100'), calendar('1', '50', 'work')]);
      await clock.advance(MINUTE);
      assert.deepEqual(notifier.of(ALICE, 'calendar').map((change) => change.count), [1]);
      dav.set(ALICE, 'Calendar', [calendar('1', '100')]);
      await clock.advance(MINUTE);
      assert.deepEqual(notifier.of(ALICE, 'calendar').map((change) => change.count), [1, 1]);
      dav.set(ALICE, 'Calendar', [calendar('2', '101')]);
      dav.answers.set(`/SOGo/dav/${ALICE}/Calendar/personal/`, new DavFailure('token'));
      await clock.advance(MINUTE);
      assert.deepEqual(notifier.of(ALICE, 'calendar').map((change) => change.count), [1, 1, 1]);
    });

    it('asks for no report when the server has no sync token, and counts the move as one change', async () => {
      await davOnly();
      dav.set(ALICE, 'Calendar', [{ href: `/SOGo/dav/${ALICE}/Calendar/personal/`, ctag: '2', syncToken: undefined }]);
      await clock.advance(MINUTE);
      dav.set(ALICE, 'Calendar', [{ href: `/SOGo/dav/${ALICE}/Calendar/personal/`, ctag: '3', syncToken: undefined }]);
      await clock.advance(MINUTE);
      assert.equal(dav.changesCalls.length, 0);
      assert.ok(notifier.of(ALICE, 'calendar').length >= 1);
    });

    it('asks only for what a phone wants', async () => {
      await rig();
      credentials.give(ALICE);
      await addPhone(ALICE, { mail: 'off', contacts: false });
      worker.start();
      await clock.advance(10_000);
      assert.deepEqual([...new Set(dav.collectionsCalls.map((call) => call.kind))], ['Calendar']);
    });

    it('stops after the server refuses twice, remembers that this password has no calendar access, and tries again with a new one', async () => {
      await davOnly();
      dav.failures = [new DavFailure('auth'), new DavFailure('auth')];
      await clock.advance(MINUTE);
      const calls = dav.collectionsCalls.length;
      await clock.advance(5 * MINUTE);
      assert.ok(dav.collectionsCalls.length > calls);
      assert.equal(store.davDeniedFor(ALICE), 1);
      assert.equal(worker.view(ALICE).calendar.state, 'needs_access');
      const stopped = dav.collectionsCalls.length;
      await clock.advance(60 * MINUTE);
      assert.equal(dav.collectionsCalls.length, stopped);

      // After a restart the note is still there, so nothing asks again.
      await worker.stop();
      const restarted = new ChangeWorker({ store, credentials, mail, dav, notifier, throttle, clock, random: () => 0.5, limits: { maxImapConnections: 64, maxConcurrentPolls: 3 } });
      workers.push(restarted);
      restarted.start();
      await clock.advance(10 * MINUTE);
      assert.equal(dav.collectionsCalls.length, stopped);
      assert.equal(restarted.view(ALICE).calendar.state, 'needs_access');

      const entry = credentials.users.get(ALICE);
      assert.ok(entry);
      entry.createdAt = 2;
      restarted.nudge(ALICE);
      await clock.advance(30_000);
      assert.ok(dav.collectionsCalls.length > stopped);
      assert.equal(restarted.view(ALICE).calendar.state, 'ok');
    });

    it('goes on with mail when calendars and contacts are refused', async () => {
      await rig();
      credentials.give(ALICE);
      await addPhone(ALICE);
      dav.failures = [new DavFailure('auth'), new DavFailure('auth')];
      worker.start();
      await clock.advance(10 * MINUTE);
      assert.equal(mail.open.length, 1);
      assert.equal(worker.view(ALICE).mail.state, 'ok');
    });

    it('backs off when the server cannot be reached, without giving up', async () => {
      await davOnly();
      dav.failures = [new DavFailure('failed'), new DavFailure('failed')];
      const calls = dav.collectionsCalls.length;
      await clock.advance(MINUTE);
      assert.equal(dav.collectionsCalls.length, calls + 1, 'the first failure');
      assert.equal(worker.view(ALICE).calendar.state, 'unreachable');
      await clock.advance(MINUTE);
      assert.equal(dav.collectionsCalls.length, calls + 2, 'tried again after a minute, and failed again');
      await clock.advance(110_000);
      assert.equal(dav.collectionsCalls.length, calls + 2, 'the second wait is two minutes');
      await clock.advance(20_000);
      assert.ok(dav.collectionsCalls.length > calls + 2);
      assert.equal(worker.view(ALICE).calendar.state, 'ok');
    });
  });

  it('keeps to the timings the documentation promises', () => {
    assert.equal(DEFAULT_WATCH_TIMING.activeWindowMs, 15 * MINUTE, 'IDLE while a phone spoke in the last 15 minutes');
    assert.equal(DEFAULT_WATCH_TIMING.mailPollMs, 2 * MINUTE, 'STATUS every 2 minutes otherwise');
    assert.equal(DEFAULT_WATCH_TIMING.davActiveMs, MINUTE, 'DAV every minute while a phone is in use');
    assert.equal(DEFAULT_WATCH_TIMING.davIdleMs, 5 * MINUTE, 'and every 5 minutes otherwise');
  });

  it('stops every timer and closes every connection when it is stopped', async () => {
    await rig();
    credentials.give(ALICE);
    await addPhone(ALICE);
    await addPhone(BOB);
    credentials.give(BOB);
    worker.start();
    await clock.advance(5_000);
    assert.ok(mail.open.length >= 1);
    await worker.stop();
    assert.equal(mail.open.length, 0);
    assert.equal(worker.connections, 0);
    assert.equal(clock.pending, 0);
    await clock.advance(30 * MINUTE);
    assert.equal(mail.statusCalls.length, 0);
  });

  it('describes what it watches for one person, with the last change times', async () => {
    await rig();
    credentials.give(ALICE);
    await addPhone(ALICE);
    assert.deepEqual(worker.view(ALICE).mail, { watching: 'off', state: 'starting', lastCheckedAt: null, lastChangeAt: null });
    worker.start();
    await clock.advance(1_000);
    mail.watches[0]?.events.onNew(1);
    await clock.advance(2_000);
    const view = worker.view(ALICE);
    assert.equal(view.backgroundAccess, 'ready');
    assert.equal(view.mail.watching, 'idle');
    assert.equal(view.mail.state, 'ok');
    assert.equal(typeof view.mail.lastChangeAt, 'number');
    assert.equal(typeof view.mail.lastCheckedAt, 'number');
    assert.equal(view.contacts.lastChangeAt, null);
    assert.equal(worker.view(BOB).backgroundAccess, 'missing');
    assert.equal(worker.view(BOB).mail.lastChangeAt, null, 'nothing of another person');
  });
});
