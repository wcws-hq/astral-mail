/**
 * The person's sync choices and the last result of each feature, kept on this phone (private key-value store). Every
 * switch is off until the person turns it on. `reset()` is part of sign-out.
 */
import { create } from 'zustand';
import { kv } from '@/core/kv';
import { FEATURE_IDS, type FeatureId, type FeatureReport } from './feature';

const KEY = 'sync.settings.v1';

export interface SyncSettings {
  calendar: boolean;
  contacts: boolean;
  /** Push-hinted realtime sync. */
  realtime: boolean;
  /** This phone's id in the server's device registry, once registered. */
  deviceId: string | null;
  lastReports: Partial<Record<FeatureId, FeatureReport>>;
}

export const DEFAULT_SYNC_SETTINGS: SyncSettings = {
  calendar: false,
  contacts: false,
  realtime: false,
  deviceId: null,
  lastReports: {},
};

interface SyncSettingsState extends SyncSettings {
  set: (patch: Partial<SyncSettings>) => void;
  reset: () => void;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The fields a saved report must have for the settings screen to read it. */
function isReport(value: unknown, feature: FeatureId): value is FeatureReport {
  return (
    isPlainObject(value) &&
    value.feature === feature &&
    typeof value.ok === 'boolean' &&
    typeof value.finishedAt === 'number' &&
    isPlainObject(value.counts) &&
    Array.isArray(value.errors)
  );
}

/** What was saved on this phone, checked field by field; anything unusable falls back to the default. */
export function readSavedSettings(): SyncSettings {
  const saved = kv.getJson<unknown>(KEY, null);
  if (!isPlainObject(saved)) return DEFAULT_SYNC_SETTINGS;
  const lastReports: SyncSettings['lastReports'] = {};
  if (isPlainObject(saved.lastReports)) {
    for (const id of FEATURE_IDS) {
      const report = saved.lastReports[id];
      if (isReport(report, id)) lastReports[id] = report;
    }
  }
  return {
    calendar: saved.calendar === true,
    contacts: saved.contacts === true,
    realtime: saved.realtime === true,
    deviceId: typeof saved.deviceId === 'string' ? saved.deviceId : null,
    lastReports,
  };
}

function toSaved(state: SyncSettings): SyncSettings {
  const { calendar, contacts, realtime, deviceId, lastReports } = state;
  return { calendar, contacts, realtime, deviceId, lastReports };
}

export const useSyncSettings = create<SyncSettingsState>((set, get) => ({
  ...readSavedSettings(),
  set: (patch) => {
    set(patch);
    kv.setJson(KEY, toSaved(get()));
  },
  reset: () => {
    set(DEFAULT_SYNC_SETTINGS);
    kv.remove(KEY);
  },
}));

export function isFeatureEnabled(id: FeatureId): boolean {
  return useSyncSettings.getState()[id];
}
