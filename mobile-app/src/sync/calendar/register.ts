/**
 * Builds the real calendar sync feature (the phone's calendar through expo-calendar, the server through the calendar API)
 * and registers it with the runner. Import this file once at start-up.
 */
import { useSession } from '@/auth/session-store';
import * as calendarApi from '@/calendar/api';
import { kv } from '@/core/kv';
import { loadPreferences } from '@/mail/api';
import { registerFeature } from '../registry';
import { isFeatureEnabled } from '../settings';
import { createExpoStore } from './expo-store';
import { createCalendarFeature } from './feature';
import type { CalendarMapping } from './native';

const MAPPING_KEY = 'sync.calendar.native.v1';

/** The SOGo calendar to phone calendar mapping, in the private key-value store. A damaged value reads as empty. */
const kvMapping: CalendarMapping = {
  read() {
    const saved = kv.getJson<unknown>(MAPPING_KEY, null);
    if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return {};
    return Object.fromEntries(
      Object.entries(saved).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  },
  write(mapping) {
    kv.setJson(MAPPING_KEY, mapping);
  },
  clear() {
    kv.remove(MAPPING_KEY);
  },
};

registerFeature(
  createCalendarFeature({
    store: createExpoStore(),
    api: calendarApi,
    loadPreferences,
    login: () => useSession.getState().session?.username ?? '',
    isEnabled: () => isFeatureEnabled('calendar'),
    mapping: kvMapping,
    now: () => Date.now(),
  }),
);
