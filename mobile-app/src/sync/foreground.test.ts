import { FOREGROUND_INTERVAL_MS, createForegroundController } from './foreground';

jest.mock('./devices', () => ({ sendHeartbeat: jest.fn() }));
jest.mock('./runner', () => ({ requestSync: jest.fn() }), { virtual: true });

/** A manual clock: `tick(ms)` runs the timers that fall due, like fake timers but with the cancel visible to the test. */
function setup() {
  const sync = jest.fn().mockResolvedValue(undefined);
  const heartbeat = jest.fn().mockResolvedValue(undefined);
  const cancelled = jest.fn();
  const timers: { tick: () => void; ms: number; elapsed: number; live: boolean }[] = [];
  const controller = createForegroundController({
    requestSync: sync,
    sendHeartbeat: heartbeat,
    every: (tick, ms) => {
      const timer = { tick, ms, elapsed: 0, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
        cancelled();
      };
    },
  });
  const advance = (ms: number): void => {
    for (const timer of timers) {
      if (!timer.live) continue;
      timer.elapsed += ms;
      while (timer.elapsed >= timer.ms) {
        timer.elapsed -= timer.ms;
        timer.tick();
      }
    }
  };
  return { controller, sync, heartbeat, cancelled, timers, advance };
}

describe('the foreground controller', () => {
  it('syncs and sends the heartbeat the moment the app is active', () => {
    const { controller, sync, heartbeat } = setup();
    controller.handleState('active');
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith('foreground');
    expect(heartbeat).toHaveBeenCalledTimes(1);
  });

  it('repeats every five minutes while active', () => {
    const { controller, sync, heartbeat, timers, advance } = setup();
    controller.handleState('active');
    expect(timers[0]?.ms).toBe(FOREGROUND_INTERVAL_MS);
    expect(FOREGROUND_INTERVAL_MS).toBe(300_000);
    advance(FOREGROUND_INTERVAL_MS - 1);
    expect(sync).toHaveBeenCalledTimes(1);
    advance(1);
    expect(sync).toHaveBeenCalledTimes(2);
    expect(heartbeat).toHaveBeenCalledTimes(2);
    advance(FOREGROUND_INTERVAL_MS);
    expect(sync).toHaveBeenCalledTimes(3);
  });

  it.each(['inactive', 'background'] as const)('stops when the app becomes %s', (state) => {
    const { controller, sync, cancelled, advance } = setup();
    controller.handleState('active');
    controller.handleState(state);
    expect(cancelled).toHaveBeenCalledTimes(1);
    advance(FOREGROUND_INTERVAL_MS * 3);
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('does nothing while the app is not active', () => {
    const { controller, sync, heartbeat, timers } = setup();
    controller.handleState('background');
    controller.handleState('inactive');
    expect(sync).not.toHaveBeenCalled();
    expect(heartbeat).not.toHaveBeenCalled();
    expect(timers).toHaveLength(0);
  });

  it('starts again, with an immediate sync, when the app returns', () => {
    const { controller, sync, timers } = setup();
    controller.handleState('active');
    controller.handleState('background');
    controller.handleState('active');
    expect(sync).toHaveBeenCalledTimes(2);
    expect(timers).toHaveLength(2);
  });

  it('ignores a repeated active event, so there is one timer', () => {
    const { controller, sync, timers } = setup();
    controller.handleState('active');
    controller.handleState('active');
    expect(sync).toHaveBeenCalledTimes(1);
    expect(timers).toHaveLength(1);
  });

  it('stop cancels the timer once and is safe to repeat', () => {
    const { controller, cancelled } = setup();
    controller.handleState('active');
    controller.stop();
    controller.stop();
    expect(cancelled).toHaveBeenCalledTimes(1);
  });
});
