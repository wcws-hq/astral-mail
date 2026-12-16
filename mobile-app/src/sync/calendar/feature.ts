/**
 * The calendar as a SyncFeature: the server adapter and the phone adapter wired to the generic engine. All real
 * dependencies (the phone store, the server calls, the settings) come in as `deps`; register.ts builds the real ones.
 */
import type * as calendarApi from '@/calendar/api';
import { allCalendars, groupCalendars } from '@/calendar/calendars';
import { calendarSettingsFrom } from '@/calendar/settings';
import { clearMap, loadMap } from '../core/id-map';
import { DEFAULT_PLAN_OPTIONS } from '../core/plan';
import { mergeFields } from '../core/merge';
import { failureCode, failureMessage, isSessionFailure } from '../core/failure';
import { runSync } from '../core/engine';
import {
  FATAL_SESSION,
  blankReport,
  type FeatureReport,
  type PermissionState,
  type SyncFeature,
  type SyncReason,
} from '../feature';
import { fingerprint } from '../core/canon';
import { pruneCanon, type CanonEvent } from './canon';
import { createNativeAdapter, removeManagedCalendars, requireAccess, type CalendarMapping } from './native';
import { createRemoteAdapter, type RemoteApi } from './remote';
import type { CalendarStore } from './store';
import { syncWindow } from './time';

const CONCURRENCY = 4;

export interface CalendarFeatureDeps {
  store: CalendarStore;
  api: RemoteApi & Pick<typeof calendarApi, 'fetchCalendars'>;
  loadPreferences: () => Promise<Parameters<typeof calendarSettingsFrom>[0]>;
  /** The signed-in user id, which tells the person's own calendars from the shared ones. */
  login: () => string;
  isEnabled: () => boolean;
  mapping: CalendarMapping;
  now: () => number;
}

export function createCalendarFeature(deps: CalendarFeatureDeps): SyncFeature {
  const { store } = deps;

  /** A run that could not start: nothing was read or changed. */
  function stopped(reason: SyncReason, startedAt: number, error: unknown): FeatureReport {
    const report = blankReport('calendar', reason, startedAt);
    report.fatal = isSessionFailure(error) ? FATAL_SESSION : failureMessage(error);
    const code = failureCode(error);
    if (code !== undefined) report.fatalCode = code;
    report.ok = false;
    report.finishedAt = deps.now();
    return report;
  }

  return {
    id: 'calendar',
    label: 'Calendar',
    isEnabled: deps.isEnabled,
    permission: (): Promise<PermissionState> => store.permission(),
    requestPermission: () => store.requestPermission(),

    async run({ reason, signal }): Promise<FeatureReport> {
      const startedAt = deps.now();
      try {
        await requireAccess(store);
        const settings = calendarSettingsFrom(await deps.loadPreferences());
        const calendars = allCalendars(groupCalendars(await deps.api.fetchCalendars(), deps.login()));
        const window = syncWindow(new Date(deps.now()), settings.timeZone);
        const idMap = loadMap<CanonEvent>('calendar');
        for (const record of idMap.records()) {
          const base = pruneCanon(record.base);
          const baseHash = fingerprint(base);
          if (baseHash !== record.baseHash) idMap.upsert({ ...record, base, baseHash });
        }
        return await runSync<CanonEvent>({
          feature: 'calendar',
          reason,
          idMap,
          remote: createRemoteAdapter({
            api: deps.api,
            calendars,
            timeZone: settings.timeZone,
            defaults: settings.defaults,
            window,
          }),
          native: createNativeAdapter({
            store,
            zone: settings.timeZone,
            window,
            mapping: deps.mapping,
            known: () => new Set(idMap.records().map((record) => record.nativeId)),
          }),
          merge: mergeFields,
          mapOptions: DEFAULT_PLAN_OPTIONS,
          now: deps.now,
          concurrency: CONCURRENCY,
          signal,
        });
      } catch (error) {
        return stopped(reason, startedAt, error);
      }
    },

    async clear(): Promise<void> {
      try {
        // Without access the phone's calendars cannot be removed; they are found and adopted again if sync is turned on later.
        if ((await store.permission()) === 'granted') await removeManagedCalendars(store, deps.mapping);
      } finally {
        deps.mapping.clear();
        clearMap('calendar');
      }
    },
  };
}
