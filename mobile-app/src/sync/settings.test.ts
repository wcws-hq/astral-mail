import { kv } from '@/core/kv';
import { blankReport } from './feature';
import { DEFAULT_SYNC_SETTINGS, isFeatureEnabled, readSavedSettings, useSyncSettings } from './settings';

const KEY = 'sync.settings.v1';

beforeEach(() => {
  kv.clearAll();
  useSyncSettings.getState().reset();
});

describe('sync settings', () => {
  it('starts with everything off', () => {
    expect(useSyncSettings.getState()).toMatchObject({
      calendar: false,
      contacts: false,
      realtime: false,
      deviceId: null,
      lastReports: {},
    });
    expect(DEFAULT_SYNC_SETTINGS).toEqual({
      calendar: false,
      contacts: false,
      realtime: false,
      deviceId: null,
      lastReports: {},
    });
  });

  it('changes and saves what it is given', () => {
    useSyncSettings.getState().set({ calendar: true, deviceId: 'dev-1' });
    expect(useSyncSettings.getState()).toMatchObject({ calendar: true, contacts: false, deviceId: 'dev-1' });
    expect(JSON.parse(kv.get(KEY) ?? 'null')).toEqual({
      calendar: true,
      contacts: false,
      realtime: false,
      deviceId: 'dev-1',
      lastReports: {},
    });
  });

  it('does not save its own functions', () => {
    useSyncSettings.getState().set({ realtime: true });
    expect(Object.keys(JSON.parse(kv.get(KEY) ?? '{}')).sort()).toEqual([
      'calendar',
      'contacts',
      'deviceId',
      'lastReports',
      'realtime',
    ]);
  });

  it('answers whether a feature is enabled', () => {
    expect(isFeatureEnabled('calendar')).toBe(false);
    useSyncSettings.getState().set({ calendar: true });
    expect(isFeatureEnabled('calendar')).toBe(true);
    expect(isFeatureEnabled('contacts')).toBe(false);
  });

  it('resets to the defaults and forgets what was saved', () => {
    useSyncSettings.getState().set({ calendar: true, contacts: true, realtime: true, deviceId: 'dev-1' });
    useSyncSettings.getState().reset();
    expect(useSyncSettings.getState()).toMatchObject(DEFAULT_SYNC_SETTINGS);
    expect(kv.get(KEY)).toBeNull();
  });
});

describe('reading what was saved', () => {
  const report = { ...blankReport('contacts', 'manual', 5), finishedAt: 9 };

  it('restores what the store saved itself', () => {
    useSyncSettings.getState().set({ contacts: true, deviceId: 'dev-2', lastReports: { contacts: report } });
    expect(readSavedSettings()).toEqual({
      calendar: false,
      contacts: true,
      realtime: false,
      deviceId: 'dev-2',
      lastReports: { contacts: report },
    });
  });

  it('starts from the defaults when nothing is saved or the saved text is not JSON', () => {
    expect(readSavedSettings()).toEqual(DEFAULT_SYNC_SETTINGS);
    kv.set(KEY, '{"calendar":tru');
    expect(readSavedSettings()).toEqual(DEFAULT_SYNC_SETTINGS);
  });

  it('starts from the defaults when what was saved is not an object', () => {
    for (const saved of [null, 5, 'text', []]) {
      kv.setJson(KEY, saved);
      expect(readSavedSettings()).toEqual(DEFAULT_SYNC_SETTINGS);
    }
  });

  it('keeps only values of the right type', () => {
    kv.setJson(KEY, {
      calendar: 'yes',
      contacts: 1,
      realtime: true,
      deviceId: 5,
      lastReports: { calendar: report, contacts: { ...report, ok: 'yes' }, other: report },
    });
    expect(readSavedSettings()).toEqual({
      calendar: false,
      contacts: false,
      realtime: true,
      deviceId: null,
      lastReports: {},
    });
  });

  it('ignores a malformed list of reports', () => {
    kv.setJson(KEY, { calendar: true, lastReports: [report] });
    expect(readSavedSettings()).toEqual({ ...DEFAULT_SYNC_SETTINGS, calendar: true });
  });
});
