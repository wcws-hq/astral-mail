/**
 * Undo send, as in web/js/views/mail/undo-send.js. After Send the message is held on the device for a few seconds and
 * nothing is posted to SOGo's send action until the delay ends. The controller is module-level, so a held message survives
 * the composer closing and any screen change. When the app goes to the background the held messages go out at once, because
 * the OS may stop the app before the timer fires.
 *
 * Scheduled sends never come through here: they are handed to the server and have their own cancel.
 */
import { AppState } from 'react-native';
import { toast } from '@/ui';

const MS = 1000;

export type UndoEvent =
  | { type: 'queued'; id: number; delayMs: number }
  | { type: 'undone'; id: number }
  | { type: 'sending'; id: number }
  | { type: 'sent'; id: number }
  | { type: 'failed'; id: number; error: unknown };

export interface HeldSend {
  delayMs: number;
  /** The real SOGo call. */
  send: () => Promise<unknown>;
  onUndo?: () => void;
  onSent?: (result: unknown) => void;
  onFailed?: (error: unknown) => void;
}

interface Entry extends Omit<HeldSend, 'delayMs'> {
  state: 'pending' | 'sending';
  timer: ReturnType<typeof setTimeout>;
}

interface Timers {
  setTimer: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
}

export function createUndoController(
  timers: Timers = {
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (timer) => {
      clearTimeout(timer);
    },
  },
) {
  const held = new Map<number, Entry>();
  const listeners = new Set<(event: UndoEvent) => void>();
  let counter = 0;

  const emit = (event: UndoEvent): void => {
    for (const listener of listeners) listener(event);
  };

  async function run(id: number): Promise<void> {
    const entry = held.get(id);
    if (entry?.state !== 'pending') return;
    timers.clearTimer(entry.timer);
    entry.state = 'sending';
    emit({ type: 'sending', id });
    let result: unknown;
    try {
      result = await entry.send();
    } catch (error) {
      held.delete(id);
      emit({ type: 'failed', id, error });
      entry.onFailed?.(error);
      return;
    }
    held.delete(id);
    emit({ type: 'sent', id });
    entry.onSent?.(result);
  }

  return {
    begin({ delayMs, ...entry }: HeldSend): number {
      counter += 1;
      const id = counter;
      const timer = timers.setTimer(() => {
        void run(id);
      }, delayMs);
      held.set(id, { ...entry, state: 'pending', timer });
      emit({ type: 'queued', id, delayMs });
      return id;
    },
    /** Cancels a held send. False when it is no longer waiting (already on its way or finished). */
    undo(id: number): boolean {
      const entry = held.get(id);
      if (entry?.state !== 'pending') return false;
      timers.clearTimer(entry.timer);
      held.delete(id);
      emit({ type: 'undone', id });
      entry.onUndo?.();
      return true;
    },
    /** Sends every message that is still waiting, now. Resolves when they have all been answered. */
    async flush(): Promise<void> {
      const waiting = [...held].filter(([, entry]) => entry.state === 'pending');
      await Promise.all(waiting.map(([id]) => run(id)));
    },
    subscribe(listener: (event: UndoEvent) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const undoSend = createUndoController();

let runtimeStarted = false;

/** One toast per held message with an Undo button, and the flush when the app leaves the foreground. */
function startRuntime(): void {
  if (runtimeStarted) return;
  runtimeStarted = true;
  undoSend.subscribe((event) => {
    if (event.type === 'queued') {
      toast('Message will be sent', {
        actionLabel: 'Undo',
        durationMs: event.delayMs,
        onAction: () => {
          undoSend.undo(event.id);
        },
      });
    } else if (event.type === 'sent') {
      toast('Message sent');
    }
  });
  AppState.addEventListener('change', (state) => {
    if (state === 'background') void undoSend.flush();
  });
}

/** Holds a send for `seconds`, with the toast and the background flush. Returns the id the Undo button uses. */
export function holdSend(seconds: number, held: Omit<HeldSend, 'delayMs'>): number {
  startRuntime();
  return undoSend.begin({ ...held, delayMs: seconds * MS });
}
