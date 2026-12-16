/**
 * What this phone remembers about syncing through an Exchange account for the Calendar and Contacts apps, kept in the
 * private key-value store. The password of that account is never here: it lives only inside the profile that iOS
 * installs. `reset()` is part of sign-out and a server change.
 */
import { create } from 'zustand';
import { kv } from '@/core/kv';

const KEY = 'sync.exchange.v1';

/** The profile was handed to iOS. Astral Mail cannot see whether the person installed it. */
export interface ExchangeStart {
  /** The id of the app password in mailcow, to revoke it. */
  passwordId: number;
  name: string;
  startedAt: number;
  /** The person said they finished the steps in Settings. */
  done: boolean;
}

export interface ExchangeSaved {
  started: ExchangeStart | null;
  /** Copying into the phone failed because it has no On My iPhone account. Shown as a calm note, never as an error. */
  noLocalSource: boolean;
  /** The note about events appearing twice (profile started and a copy switch on) was dismissed. */
  duplicateNoticeSeen: boolean;
}

export const DEFAULT_EXCHANGE_STATE: ExchangeSaved = {
  started: null,
  noLocalSource: false,
  duplicateNoticeSeen: false,
};

interface ExchangeStateStore extends ExchangeSaved {
  set: (patch: Partial<ExchangeSaved>) => void;
  reset: () => void;
}

/** The three states the rest of the app tells apart. */
export type ExchangeStage = 'none' | 'waiting' | 'done';

export function exchangeStage(started: ExchangeStart | null): ExchangeStage {
  if (started === null) return 'none';
  return started.done ? 'done' : 'waiting';
}

type Loose = Partial<Record<keyof ExchangeSaved, unknown>> & {
  started?: Partial<Record<keyof ExchangeStart, unknown>> | null;
};

/** What was saved, checked field by field; anything unusable falls back to the default. */
export function readSavedExchange(): ExchangeSaved {
  const saved = kv.getJson<Loose | null>(KEY, null);
  if (typeof saved !== 'object' || saved === null) return DEFAULT_EXCHANGE_STATE;
  const raw = saved.started;
  const started =
    typeof raw === 'object' &&
    raw !== null &&
    typeof raw.passwordId === 'number' &&
    Number.isInteger(raw.passwordId) &&
    typeof raw.name === 'string' &&
    typeof raw.startedAt === 'number'
      ? { passwordId: raw.passwordId, name: raw.name, startedAt: raw.startedAt, done: raw.done === true }
      : null;
  return {
    started,
    noLocalSource: saved.noLocalSource === true,
    duplicateNoticeSeen: saved.duplicateNoticeSeen === true,
  };
}

export const useExchangeState = create<ExchangeStateStore>((set, get) => ({
  ...readSavedExchange(),
  set: (patch) => {
    set(patch);
    const { started, noLocalSource, duplicateNoticeSeen } = get();
    kv.setJson(KEY, { started, noLocalSource, duplicateNoticeSeen });
  },
  reset: () => {
    set(DEFAULT_EXCHANGE_STATE);
    kv.remove(KEY);
  },
}));
