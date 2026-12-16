import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_UNDO_SECONDS, UNDO_CHOICES, createUndoController, parseUndoSeconds, readUndoSeconds, undoHint, undoLabel, writeUndoSeconds } from '../../web/js/views/mail/undo-send.js';

/** A clock the test drives by hand. */
function fakeTimers() {
  let now = 0;
  let next = 1;
  const timers = new Map();
  return {
    setTimer: (fn, ms) => {
      const id = next++;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
    tick(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.fn();
        }
      }
    },
    pending: () => timers.size,
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function setup() {
  const clock = fakeTimers();
  const controller = createUndoController({ setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const log = [];
  controller.subscribe((event) => log.push(event.type));
  const calls = { send: 0, sent: 0, failed: 0, undone: 0 };
  const hold = ({ delayMs = 10_000, send } = {}) => controller.begin({
    delayMs,
    send: send ?? (() => {
      calls.send += 1;
      return Promise.resolve('ok');
    }),
    onSent: () => { calls.sent += 1; },
    onFailed: () => { calls.failed += 1; },
    onUndo: () => { calls.undone += 1; },
  });
  return { clock, controller, log, calls, hold };
}

describe('undo send controller', () => {
  it('sends nothing before the delay ends, then sends once', async () => {
    const { clock, calls, hold, controller, log } = setup();
    hold();
    clock.tick(9_999);
    await settle();
    assert.equal(calls.send, 0);
    assert.equal(controller.activeCount(), 1);
    clock.tick(1);
    await settle();
    assert.equal(calls.send, 1);
    assert.equal(calls.sent, 1);
    assert.equal(controller.activeCount(), 0);
    assert.deepEqual(log, ['queued', 'sending', 'sent']);
    clock.tick(60_000);
    await settle();
    assert.equal(calls.send, 1);
  });

  it('undo cancels the send, tells the caller and removes the timer', async () => {
    const { clock, calls, hold, controller, log } = setup();
    const id = hold();
    clock.tick(4_000);
    assert.equal(controller.undo(id), true);
    assert.equal(clock.pending(), 0);
    clock.tick(60_000);
    await settle();
    assert.equal(calls.send, 0);
    assert.equal(calls.undone, 1);
    assert.equal(controller.activeCount(), 0);
    assert.deepEqual(log, ['queued', 'undone']);
  });

  it('cannot be undone after the send has started, or twice', async () => {
    const { clock, calls, hold, controller } = setup();
    let release;
    const id = hold({ send: () => new Promise((resolve) => { release = resolve; }) });
    clock.tick(10_000);
    await settle();
    assert.equal(controller.undo(id), false);
    assert.equal(controller.activeCount(), 1);
    release('done');
    await settle();
    assert.equal(calls.sent, 1);
    assert.equal(calls.undone, 0);
    assert.equal(controller.undo(id), false);
    const other = hold();
    assert.equal(controller.undo(other), true);
    assert.equal(controller.undo(other), false);
  });

  it('reports a failed send and does not retry it', async () => {
    const { clock, calls, hold, controller, log } = setup();
    let attempts = 0;
    hold({ send: () => { attempts += 1; return Promise.reject(new Error('no')); } });
    clock.tick(10_000);
    await settle();
    assert.equal(attempts, 1);
    assert.equal(calls.failed, 1);
    assert.equal(calls.sent, 0);
    assert.equal(controller.activeCount(), 0);
    assert.deepEqual(log, ['queued', 'sending', 'failed']);
    clock.tick(60_000);
    await settle();
    assert.equal(attempts, 1);
  });

  it('flush sends every waiting message at once and only once', async () => {
    const { clock, calls, hold, controller } = setup();
    hold();
    hold({ delayMs: 30_000 });
    await controller.flush();
    assert.equal(calls.send, 2);
    assert.equal(calls.sent, 2);
    assert.equal(clock.pending(), 0);
    clock.tick(60_000);
    await settle();
    assert.equal(calls.send, 2);
    await controller.flush();
    assert.equal(calls.send, 2);
  });

  it('flush leaves a message that is already being sent alone', async () => {
    const { clock, calls, hold, controller } = setup();
    let release;
    hold({ send: () => new Promise((resolve) => { release = resolve; }) });
    clock.tick(10_000);
    await settle();
    await controller.flush();
    assert.equal(calls.sent, 0);
    release();
    await settle();
    assert.equal(calls.sent, 1);
  });

  it('keeps messages apart: undoing one does not touch another', async () => {
    const { clock, calls, hold, controller } = setup();
    const first = hold();
    hold();
    controller.undo(first);
    clock.tick(10_000);
    await settle();
    assert.equal(calls.send, 1);
    assert.equal(calls.undone, 1);
  });

  it('stops telling a listener once it unsubscribes', () => {
    const { controller, hold } = setup();
    const seen = [];
    const off = controller.subscribe((event) => seen.push(event.type));
    hold();
    off();
    hold();
    assert.deepEqual(seen, ['queued']);
  });
});

describe('undo delay setting', () => {
  it('offers off, 5, 10, 20 and 30 seconds with 10 as the default', () => {
    assert.deepEqual(UNDO_CHOICES, [0, 5, 10, 20, 30]);
    assert.equal(DEFAULT_UNDO_SECONDS, 10);
  });

  it('accepts only the offered values', () => {
    assert.equal(parseUndoSeconds('20'), 20);
    assert.equal(parseUndoSeconds(0), 0);
    assert.equal(parseUndoSeconds('0'), 0);
    assert.equal(parseUndoSeconds('7'), 10);
    assert.equal(parseUndoSeconds(''), 10);
    assert.equal(parseUndoSeconds(null), 10);
    assert.equal(parseUndoSeconds('soon'), 10);
  });

  it('is remembered per browser and falls back when storage fails', () => {
    const data = new Map();
    const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
    assert.equal(readUndoSeconds(storage), 10);
    writeUndoSeconds(0, storage);
    assert.equal(readUndoSeconds(storage), 0);
    writeUndoSeconds(30, storage);
    assert.equal(readUndoSeconds(storage), 30);
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    assert.equal(readUndoSeconds(broken), 10);
    assert.doesNotThrow(() => writeUndoSeconds(5, broken));
  });

  it('words the options', () => {
    assert.equal(undoLabel(0), 'Off');
    assert.equal(undoLabel(5), '5 seconds');
    assert.match(undoHint(10), /10 seconds/);
    assert.match(undoHint(0), /right away/);
  });
});
