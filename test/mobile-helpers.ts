import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Clock } from '../server/mobile-clock.ts';
import { DeviceStore, DEFAULT_NOTIFICATIONS, type RegisterInput } from '../server/mobile-devices.ts';
import { ScheduleCrypto } from '../server/schedule-crypto.ts';
import { SECRET } from './helpers.ts';

/** A clock that moves only when told to, and runs timers (and the promises they start) in order. */
export class ManualClock implements Clock {
  private time: number;
  private nextId = 0;
  private readonly timers = new Map<number, { at: number; run: () => void }>();
  private readonly sleepers: { at: number; resolve: () => void }[] = [];

  public constructor(start = 1_700_000_000_000) {
    this.time = start;
  }

  public now(): number {
    return this.time;
  }

  public setTimer(run: () => void, ms: number): () => void {
    const id = this.nextId;
    this.nextId += 1;
    this.timers.set(id, { at: this.time + ms, run });
    return () => {
      this.timers.delete(id);
    };
  }

  public sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.sleepers.push({ at: this.time + ms, resolve });
    });
  }

  /** Timers and sleepers that have not fired yet. A watcher with nothing to watch has none. */
  public get pending(): number {
    return this.timers.size + this.sleepers.length;
  }

  /** Moves time forward by `ms`, firing everything that comes due in order and letting the work it starts finish. */
  public async advance(ms: number): Promise<void> {
    const target = this.time + ms;
    for (;;) {
      await settle();
      const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      const sleeper = this.sleepers.filter((entry) => entry.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!due && !sleeper) break;
      if (due && (!sleeper || due[1].at <= sleeper.at)) {
        this.timers.delete(due[0]);
        this.time = Math.max(this.time, due[1].at);
        due[1].run();
      } else if (sleeper) {
        this.sleepers.splice(this.sleepers.indexOf(sleeper), 1);
        this.time = Math.max(this.time, sleeper.at);
        sleeper.resolve();
      }
    }
    this.time = target;
    await settle();
  }
}

/** Lets promise chains that are already runnable finish. */
export async function settle(): Promise<void> {
  for (let round = 0; round < 8; round += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

export interface TempStore {
  readonly path: string;
  readonly crypto: ScheduleCrypto;
  open(now?: () => number): Promise<DeviceStore>;
  cleanup(): Promise<void>;
}

/** A device file in a temporary directory. */
export async function tempStore(): Promise<TempStore> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mobile-devices-'));
  const file = path.join(directory, 'devices.json');
  const crypto = ScheduleCrypto.fromEnvironment({ encryptionKey: undefined, sessionSecret: SECRET });
  return {
    path: file,
    crypto,
    open: (now) => DeviceStore.open({ path: file, crypto, ...(now ? { now } : {}) }),
    cleanup: () => rm(directory, { recursive: true, force: true }),
  };
}

export const IOS_TOKEN = 'a'.repeat(64);
export const ANDROID_TOKEN = 'fcm-token-0123456789abcdef:APA91b_example';

export function phone(overrides: Partial<RegisterInput> = {}): RegisterInput {
  return {
    platform: 'ios',
    pushToken: IOS_TOKEN,
    name: 'Test phone',
    appVersion: '1.0.0',
    locale: 'en-GB',
    timeZone: 'Europe/London',
    capabilities: ['silent-push'],
    notifications: DEFAULT_NOTIFICATIONS,
    session: undefined,
    ...overrides,
  };
}
