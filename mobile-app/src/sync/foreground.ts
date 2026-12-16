/**
 * What runs while the app is open: a sync and the "in use" heartbeat the moment it comes to the front, then again every
 * five minutes until it is left. The controller is plain code with injected timers; the hook wires it to AppState.
 */
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { sendHeartbeat } from './devices';
import { requestSync } from './runner';
import type { SyncReason } from './feature';

export const FOREGROUND_INTERVAL_MS = 5 * 60_000;

export interface ForegroundDeps {
  requestSync: (reason: SyncReason) => Promise<void>;
  sendHeartbeat: () => Promise<void>;
  /** Starts a repeating timer and returns the function that cancels it. */
  every: (tick: () => void, ms: number) => () => void;
}

export interface ForegroundController {
  /** Feed every AppState change (and the state at start) in here. */
  handleState: (state: string) => void;
  stop: () => void;
}

export function createForegroundController(deps: ForegroundDeps): ForegroundController {
  let cancel: (() => void) | null = null;
  let running = false;

  const tick = (): void => {
    void deps.requestSync('foreground');
    void deps.sendHeartbeat();
  };

  const stop = (): void => {
    if (!running) return;
    running = false;
    cancel?.();
    cancel = null;
  };

  return {
    handleState: (state) => {
      if (state !== 'active') {
        stop();
        return;
      }
      if (running) return;
      running = true;
      tick();
      cancel = deps.every(tick, FOREGROUND_INTERVAL_MS);
    },
    stop,
  };
}

/** Runs while the signed-in area is mounted. */
export function useForegroundTriggers(): void {
  useEffect(() => {
    const controller = createForegroundController({
      requestSync,
      sendHeartbeat,
      every: (tick, ms) => {
        const timer = setInterval(tick, ms);
        return () => {
          clearInterval(timer);
        };
      },
    });
    controller.handleState(AppState.currentState ?? 'unknown');
    const subscription = AppState.addEventListener('change', controller.handleState);
    return () => {
      subscription.remove();
      controller.stop();
    };
  }, []);
}
