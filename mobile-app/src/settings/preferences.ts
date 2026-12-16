/** Choices that live on this device only (the SOGo preferences that follow the mailbox are read through the server). */
import { create } from 'zustand';
import { KV_KEYS, kv } from '@/core/kv';

export type Appearance = 'system' | 'dark' | 'light';
export type SwipeAction = 'archive' | 'trash' | 'read' | 'snooze' | 'none';

export interface Preferences {
  appearance: Appearance;
  swipeLeft: SwipeAction;
  swipeRight: SwipeAction;
  /** Seconds the Undo send toast waits before the message goes out. 0 sends at once. */
  undoSendSeconds: 0 | 5 | 10 | 20 | 30;
  /** Group messages of a thread when the server reports threads. */
  threads: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = {
  appearance: 'system',
  swipeLeft: 'trash',
  swipeRight: 'archive',
  undoSendSeconds: 10,
  threads: true,
};

interface PreferencesState extends Preferences {
  set: (patch: Partial<Preferences>) => void;
}

function toSaved(state: Preferences): Preferences {
  const { appearance, swipeLeft, swipeRight, undoSendSeconds, threads } = state;
  return { appearance, swipeLeft, swipeRight, undoSendSeconds, threads };
}

function load(): Preferences {
  const saved = kv.getJson<Partial<Preferences>>(KV_KEYS.preferences, {});
  return { ...DEFAULT_PREFERENCES, ...saved };
}

export const usePreferences = create<PreferencesState>((set, get) => ({
  ...load(),
  set: (patch) => {
    set(patch);
    kv.setJson(KV_KEYS.preferences, toSaved(get()));
  },
}));
