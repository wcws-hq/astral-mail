import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ALERT_DEFAULTS,
  FLOOR_MS,
  GROUP_AFTER,
  MANUAL_FALLBACK_MS,
  buildTitle,
  cleanText,
  createPoller,
  detectNew,
  describeInterval,
  notificationPermission,
  parseAlertOptions,
  planNotifications,
  pollDelay,
  pollInterval,
  requestNotificationPermission,
  shouldAlert,
  SOUNDS,
  stripTitleCount,
  toastText,
} from '../../web/js/core/alerts.js';

const message = (uid, name, subject, email = `${name.toLowerCase()}@example.test`) => ({ uid, subject, from: [{ name, email }], read: false });

test('options default to everything off and survive bad input', () => {
  assert.deepEqual(parseAlertOptions(null), ALERT_DEFAULTS);
  assert.deepEqual(parseAlertOptions('not json'), ALERT_DEFAULTS);
  assert.deepEqual(parseAlertOptions('[1,2]'), ALERT_DEFAULTS);
  assert.equal(ALERT_DEFAULTS.notify, false);
  assert.equal(ALERT_DEFAULTS.sound, false);
  assert.equal(ALERT_DEFAULTS.whileOpen, false);
});

test('options keep valid values and clamp or replace invalid ones', () => {
  const parsed = parseAlertOptions(JSON.stringify({ notify: true, sound: true, soundId: 'tone-2', volume: 0.8, whileOpen: true, titleCount: false }));
  assert.deepEqual(parsed, { notify: true, sound: true, soundId: 'tone-2', volume: 0.8, whileOpen: true, titleCount: false });
  assert.equal(parseAlertOptions({ volume: 7 }).volume, 1);
  assert.equal(parseAlertOptions({ volume: -3 }).volume, 0);
  assert.equal(parseAlertOptions({ volume: 'loud' }).volume, ALERT_DEFAULTS.volume);
  assert.equal(parseAlertOptions({ soundId: 'airhorn' }).soundId, ALERT_DEFAULTS.soundId);
  assert.equal(parseAlertOptions({ notify: 'yes' }).notify, false);
});

test('detectNew sets a silent baseline first, then reports only uids above it', () => {
  assert.deepEqual(detectNew(null, [3, 9, 5]), { maxUid: 9, fresh: [] });
  assert.deepEqual(detectNew(9, [3, 9, 5]), { maxUid: 9, fresh: [] });
  assert.deepEqual(detectNew(9, [12, 3, 10, 9]), { maxUid: 12, fresh: [12, 10] });
  assert.deepEqual(detectNew(0, [4]), { maxUid: 4, fresh: [4] }, 'an empty inbox at load still reports the first arrival');
  assert.deepEqual(detectNew(null, []), { maxUid: 0, fresh: [] });
});

test('detectNew ignores deletions and resets quietly when the mailbox was rebuilt', () => {
  assert.deepEqual(detectNew(20, [1, 2, 3]), { maxUid: 3, fresh: [] });
  assert.deepEqual(detectNew(3, [1, 2, 3, 4]), { maxUid: 4, fresh: [4] });
  assert.deepEqual(detectNew(5, [Number.NaN, -1, 0, 7.5, 6]), { maxUid: 6, fresh: [6] });
});

test('one to three messages get one notification each, with plain text', () => {
  const plans = planNotifications([message(5, 'Ava', 'Hello <b>there</b>'), message(4, 'Ben', '')]);
  assert.equal(plans.length, 2);
  assert.deepEqual(plans[0], { title: 'Ava', body: 'Hello <b>there</b>', uid: 5, tag: 'astral-mail-5' });
  assert.equal(plans[1]?.body, '(no subject)');
  assert.equal(planNotifications([]).length, 0);
});

test('more than three messages become one grouped notification', () => {
  const messages = [1, 2, 3, 4].map((uid) => message(uid, `Sender ${uid}`, `Subject ${uid}`));
  assert.equal(GROUP_AFTER, 3);
  const plans = planNotifications(messages);
  assert.equal(plans.length, 1);
  assert.equal(plans[0]?.title, '4 new messages');
  assert.equal(plans[0]?.uid, null);
  assert.equal(plans[0]?.body, 'From Sender 1, Sender 2, Sender 3 and 1 more');
  const same = planNotifications([1, 2, 3, 4, 5].map((uid) => message(uid, 'Ava', 'x')));
  assert.equal(same[0]?.body, 'From Ava');
});

test('a group also forms when some headers were not loaded', () => {
  const plans = planNotifications([message(30, 'Ava', 'a'), message(29, 'Ben', 'b')], 15);
  assert.equal(plans[0]?.title, '15 new messages');
  assert.equal(plans[0]?.body, 'From Ava and Ben');
});

test('notification text drops control characters and is shortened', () => {
  assert.equal(cleanText('a\u0000b\u202ec\n\td   e'), 'a b c d e');
  assert.equal(cleanText('x'.repeat(300)).length, 120);
  assert.equal(cleanText(undefined), '');
  const [plan] = planNotifications([{ uid: 1, subject: 'hi\u0007\u202e', from: [{ name: '', email: '' }] }]);
  assert.equal(plan?.title, 'Unknown sender');
  assert.equal(plan?.body, 'hi');
});

test('toast text covers one message, a few and a group', () => {
  assert.equal(toastText(planNotifications([message(5, 'Ava', 'Lunch?')])), 'New message from Ava: Lunch?');
  assert.equal(toastText(planNotifications([message(5, 'Ava', 'a'), message(4, 'Ben', 'b')])), '2 new messages');
  assert.equal(toastText(planNotifications([1, 2, 3, 4].map((uid) => message(uid, 'Ava', 'x')))), '4 new messages');
});

test('alerts only fire while the person is away unless they opt in', () => {
  assert.equal(shouldAlert({ hidden: false, focused: true, whileOpen: false }), false);
  assert.equal(shouldAlert({ hidden: true, focused: true, whileOpen: false }), true);
  assert.equal(shouldAlert({ hidden: false, focused: false, whileOpen: false }), true);
  assert.equal(shouldAlert({ hidden: false, focused: true, whileOpen: true }), true);
});

test('title shows the unread count and removes it again', () => {
  assert.equal(buildTitle('Inbox | Astral Mail', 3), '(3) Inbox | Astral Mail');
  assert.equal(buildTitle('(3) Inbox | Astral Mail', 5), '(5) Inbox | Astral Mail');
  assert.equal(buildTitle('(3) Inbox | Astral Mail', 0), 'Inbox | Astral Mail');
  assert.equal(buildTitle('Inbox | Astral Mail', 250), '(99+) Inbox | Astral Mail');
  assert.equal(buildTitle('Inbox | Astral Mail', Number.NaN), 'Inbox | Astral Mail');
  assert.equal(stripTitleCount('(99+) Calendar | Astral Mail'), 'Calendar | Astral Mail');
  assert.equal(stripTitleCount('(Draft) report'), '(Draft) report');
});

test('poll interval follows the setting with a floor and an optional fallback for manual', () => {
  assert.equal(pollInterval(60_000), 60_000);
  assert.equal(pollInterval(10_000), FLOOR_MS);
  assert.equal(pollInterval(0), 0);
  assert.equal(pollInterval(0, MANUAL_FALLBACK_MS), MANUAL_FALLBACK_MS);
  assert.equal(pollInterval(0, 5000), FLOOR_MS);
});

test('poll delay backs off after errors and is capped', () => {
  assert.equal(pollDelay(60_000, 0), 60_000);
  assert.equal(pollDelay(60_000, 1), 120_000);
  assert.equal(pollDelay(60_000, 2), 240_000);
  assert.equal(pollDelay(60_000, 20), 15 * 60_000);
  assert.equal(pollDelay(3_600_000, 3), 3_600_000);
  assert.equal(pollDelay(1000, 0), FLOOR_MS);
});

test('every selectable tone has a file and the default is one of them', async () => {
  const { existsSync } = await import('node:fs');
  for (const { id } of SOUNDS) assert.ok(existsSync(new URL(`../../web/audio/${id}.mp3`, import.meta.url)), id);
  assert.ok(SOUNDS.some(({ id }) => id === ALERT_DEFAULTS.soundId));
  assert.equal(parseAlertOptions({ soundId: 'bell' }).soundId, ALERT_DEFAULTS.soundId, 'a removed synthesized chime falls back');
});

test('notification permission handles missing support, prompts and refusals', async () => {
  assert.equal(notificationPermission({}), 'unsupported');
  assert.equal(notificationPermission({ Notification: { permission: 'denied' } }), 'denied');
  assert.equal(await requestNotificationPermission({}), 'unsupported');
  assert.equal(await requestNotificationPermission({ Notification: { permission: 'default', requestPermission: async () => 'granted' } }), 'granted');
  assert.equal(await requestNotificationPermission({ Notification: { permission: 'default', requestPermission: async () => { throw new Error('blocked'); } } }), 'default');
});

test('intervals are described in plain words', () => {
  assert.equal(describeInterval(0), 'manually');
  assert.equal(describeInterval(30_000), 'every 30 seconds');
  assert.equal(describeInterval(60_000), 'every minute');
  assert.equal(describeInterval(300_000), 'every 5 minutes');
  assert.equal(describeInterval(3_600_000), 'every hour');
  assert.equal(describeInterval(7_200_000), 'every 2 hours');
});

function fakeEnv(startHidden = false) {
  const timers = new Map();
  let id = 0;
  let hidden = startHidden;
  const watchers = new Set();
  return {
    env: {
      setTimer: (fn, ms) => {
        id += 1;
        timers.set(id, { fn, ms });
        return id;
      },
      clearTimer: (timer) => timers.delete(timer),
      hidden: () => hidden,
      onVisible: (callback) => {
        watchers.add(callback);
        return () => watchers.delete(callback);
      },
    },
    timers,
    async fire() {
      const [key, timer] = [...timers][0] ?? [];
      if (key === undefined) return null;
      timers.delete(key);
      timer.fn();
      await new Promise((resolve) => setTimeout(resolve, 0));
      return timer.ms;
    },
    async show() {
      hidden = false;
      for (const watcher of watchers) watcher();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    hide: () => { hidden = true; },
    watchers: () => watchers.size,
  };
}

test('poller runs on the interval and backs off after errors', async () => {
  const fake = fakeEnv();
  let calls = 0;
  let fail = true;
  const poller = createPoller({ task: async () => { calls += 1; if (fail) throw new Error('down'); }, getIntervalMs: () => 60_000, env: fake.env });
  poller.start();
  assert.equal(await fake.fire(), 60_000);
  assert.equal(await fake.fire(), 120_000, 'one failure doubles the wait');
  assert.equal(await fake.fire(), 240_000);
  fail = false;
  await fake.fire();
  assert.equal(calls, 4);
  assert.equal([...fake.timers.values()][0]?.ms, 60_000, 'success returns to the normal interval');
});

test('poller pauses while hidden and checks at once when the tab is visible again', async () => {
  const fake = fakeEnv();
  let calls = 0;
  const poller = createPoller({ task: async () => { calls += 1; }, getIntervalMs: () => 60_000, env: fake.env });
  poller.start();
  fake.hide();
  await fake.fire();
  assert.equal(calls, 0, 'nothing runs while hidden');
  assert.equal(fake.timers.size, 0, 'and no timer is left running');
  await fake.show();
  assert.equal(calls, 1);
  assert.equal(fake.timers.size, 1, 'the schedule resumes');
});

test('poller with runHidden keeps checking in the background', async () => {
  const fake = fakeEnv(true);
  let calls = 0;
  const poller = createPoller({ task: async () => { calls += 1; }, getIntervalMs: () => 60_000, runHidden: true, env: fake.env });
  poller.start();
  await fake.fire();
  assert.equal(calls, 1);
});

test('poller stops cleanly and does not poll when the interval is zero', async () => {
  const fake = fakeEnv();
  let calls = 0;
  let interval = 0;
  const poller = createPoller({ task: async () => { calls += 1; }, getIntervalMs: () => interval, env: fake.env });
  poller.start();
  assert.equal(fake.timers.size, 0, 'manual refresh means no timer');
  interval = 60_000;
  poller.reschedule();
  assert.equal(fake.timers.size, 1);
  poller.stop();
  assert.equal(fake.timers.size, 0);
  assert.equal(fake.watchers(), 0);
  await fake.show();
  assert.equal(calls, 0, 'a stopped poller ignores visibility changes');
});

test('poller runs once at start when asked and never overlaps runs', async () => {
  const fake = fakeEnv();
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const poller = createPoller({ task: async () => { calls += 1; await gate; }, getIntervalMs: () => 60_000, env: fake.env });
  poller.start({ immediate: true });
  void poller.nudge();
  assert.equal(calls, 1);
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fake.timers.size, 1);
});
