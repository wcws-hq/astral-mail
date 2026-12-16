/**
 * Archive, delete, move and spam take messages out of a list. The rows leave the screen at once (animated), a toast offers
 * Undo, and only when the toast runs out is SOGo asked. SOGo does not tell us the new UID of a moved message, so a done
 * move cannot be reversed; waiting is what makes Undo real. A second removal, and leaving the app, send what is waiting
 * straight away. When SOGo refuses, the rows come back.
 */
import { AppState } from 'react-native';
import { create } from 'zustand';
import { toast } from '@/ui';

/** How long Undo is offered, in milliseconds. */
export const UNDO_MS = 5000;
/** Rows of a bulk removal that leave one after the other; the rest leave with the last of these. */
const STAGGER_ROWS = 8;
const STAGGER_MS = 45;
/** How long a row takes to slide and fade away before the rows below close the gap. */
export const ROW_EXIT_MS = 160;

interface HiddenState {
  /** Row keys that are gone from view: lists do not draw them. */
  hidden: ReadonlySet<string>;
  /** Rows that are sliding out, with the delay before each starts (a bulk removal leaves in turn). */
  leaving: ReadonlyMap<string, number>;
}

export const useHiddenRows = create<HiddenState>(() => ({ hidden: new Set(), leaving: new Map() }));

type Prepare = () => void;
const animators = new Set<Prepare>();

/** A list registers how to make its next change animate (it runs just before rows leave or come back). */
export function registerRowAnimator(prepare: Prepare): () => void {
  animators.add(prepare);
  return () => {
    animators.delete(prepare);
  };
}

function change(update: (hidden: Set<string>) => void, animate = true): void {
  if (animate) for (const prepare of animators) prepare();
  const next = new Set(useHiddenRows.getState().hidden);
  update(next);
  useHiddenRows.setState({ hidden: next });
}

function setLeaving(keys: readonly string[], delays: readonly number[] | null): void {
  const next = new Map(useHiddenRows.getState().leaving);
  keys.forEach((key, index) => {
    const delay = delays?.[index];
    if (delay === undefined) next.delete(key);
    else next.set(key, delay);
  });
  useHiddenRows.setState({ leaving: next });
}

interface Pending {
  keys: readonly string[];
  commit: () => Promise<boolean>;
  timer: ReturnType<typeof setTimeout> | null;
  /** Fires when the rows of a bulk removal have slid out and the gap may close. */
  exit: ReturnType<typeof setTimeout> | null;
}

const waiting = new Set<Pending>();
let watching = false;

/** Asks SOGo now. The rows stay hidden until it answers; a refusal brings them back. */
async function settle(pending: Pending): Promise<void> {
  if (!waiting.delete(pending)) return;
  if (pending.timer) clearTimeout(pending.timer);
  if (pending.exit) clearTimeout(pending.exit);
  setLeaving(pending.keys, null);
  const done = await pending.commit().catch(() => false);
  // Done: the rows are gone from the lists, so showing them again changes nothing. Refused: they come back, animated.
  change((hidden) => {
    for (const key of pending.keys) hidden.delete(key);
  }, !done);
}

/** Sends every removal that is waiting for its Undo to run out. */
export function flushRemovals(): Promise<void> {
  return Promise.all([...waiting].map(settle)).then(() => undefined);
}

function watchApp(): void {
  if (watching) return;
  watching = true;
  AppState.addEventListener('change', (state) => {
    if (state !== 'active') void flushRemovals();
  });
}

export interface RemovalPlan {
  /** Row keys of the messages that leave. */
  keys: readonly string[];
  /** What the toast says. */
  message: string;
  /** Does it for real. Resolves false when it did not work (the caller has shown why). */
  commit: () => Promise<boolean>;
  /** Several rows leave one after the other instead of all at once. */
  stagger?: boolean;
  /** Skips the animated exit (the OS asks for less motion): rows just disappear. */
  still?: boolean;
}

/** Takes the rows out of view and offers Undo. The change is sent when the offer runs out. */
export function beginRemoval(plan: RemovalPlan): void {
  watchApp();
  // Only one Undo is shown at a time: what was waiting is sent now.
  void flushRemovals();
  const pending: Pending = { keys: plan.keys, commit: plan.commit, timer: null, exit: null };
  waiting.add(pending);

  const hide = (): void => {
    change((hidden) => {
      for (const key of plan.keys) hidden.add(key);
    });
  };
  if (plan.stagger && !plan.still && plan.keys.length > 1) {
    // Each row slides out in turn, then they all go and the rows below close the gap in one motion.
    const shown = plan.keys.slice(0, STAGGER_ROWS);
    setLeaving(
      shown,
      shown.map((_key, index) => index * STAGGER_MS),
    );
    pending.exit = setTimeout(
      () => {
        pending.exit = null;
        setLeaving(shown, null);
        hide();
      },
      (shown.length - 1) * STAGGER_MS + ROW_EXIT_MS,
    );
  } else {
    hide();
  }

  pending.timer = setTimeout(() => {
    void settle(pending);
  }, UNDO_MS);
  toast(plan.message, {
    actionLabel: 'Undo',
    durationMs: UNDO_MS,
    onAction: () => {
      if (!waiting.delete(pending)) return;
      if (pending.timer) clearTimeout(pending.timer);
      if (pending.exit) clearTimeout(pending.exit);
      setLeaving(pending.keys, null);
      change((hidden) => {
        for (const key of pending.keys) hidden.delete(key);
      });
    },
  });
}
