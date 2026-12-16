/** Time and timers as a dependency, so the watcher and the push dispatcher can be tested with a clock that only moves when told to. */
export interface Clock {
  now(): number;
  /** Runs `run` once after `ms`. Returns a function that cancels it. A timer never keeps the process alive. */
  setTimer(run: () => void, ms: number): () => void;
  /** Resolves after `ms`. */
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimer: (run, ms) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return () => {
      clearTimeout(timer);
    };
  },
  sleep: (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms).unref();
    }),
};

/** A bounded number of slots. Taking a slot never waits: it answers undefined when none is free. */
export class Gate {
  private readonly capacity: number;
  private taken = 0;

  public constructor(capacity: number) {
    this.capacity = capacity;
  }

  public get inUse(): number {
    return this.taken;
  }

  /** A slot, or undefined when `limit` (default: all of them) are in use. Call the returned function once to give it back. */
  public tryTake(limit: number = this.capacity): (() => void) | undefined {
    if (this.taken >= Math.min(limit, this.capacity)) return undefined;
    this.taken += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.taken -= 1;
    };
  }
}

/** `base` spread by plus or minus `fraction`, using `random` (0 up to 1), so timers that were set together do not fire together. */
export function jittered(base: number, fraction: number, random: () => number): number {
  return Math.max(0, Math.round(base * (1 + fraction * (2 * random() - 1))));
}
