import type { MobileStatus } from './devices-api';
import { describeRealtime, type RealtimeLocalState } from './status';

const READY: MobileStatus = {
  registry: true,
  maxDevices: 10,
  devices: 1,
  push: { state: 'ready', ios: 'ready', android: 'ready' },
  watch: {
    backgroundAccess: 'ready',
    mail: { watching: 'idle', state: 'ok', lastCheckedAt: 1, lastChangeAt: null },
    calendar: { watching: true, state: 'ok', lastChangeAt: null },
    contacts: { watching: true, state: 'ok', lastChangeAt: null },
  },
  serverTime: 1,
};

const LOCAL: RealtimeLocalState = {
  realtime: true,
  platform: 'ios',
  calendar: true,
  contacts: true,
  registered: true,
  token: 'ok',
};

function status(patch: Partial<MobileStatus>): MobileStatus {
  return { ...READY, ...patch };
}

function watch(patch: Partial<NonNullable<MobileStatus['watch']>>): MobileStatus {
  return { ...READY, watch: { ...(READY.watch as NonNullable<MobileStatus['watch']>), ...patch } };
}

const CASES: [string, MobileStatus | undefined, Partial<RealtimeLocalState>, string, 'ok' | 'warn' | 'off'][] = [
  ['not loaded yet', undefined, {}, 'Checking the server', 'off'],
  [
    'registry missing',
    status({ registry: false, push: { state: 'off', ios: 'unconfigured', android: 'unconfigured' }, watch: null }),
    {},
    'Not available on this server',
    'off',
  ],
  [
    'push off on the server',
    status({ push: { state: 'off', ios: 'unconfigured', android: 'unconfigured' }, watch: null }),
    {},
    'Push is off on the server',
    'off',
  ],
  [
    'no provider',
    status({ push: { state: 'no_provider', ios: 'unconfigured', android: 'unconfigured' }, watch: null }),
    {},
    'No push service is set up',
    'warn',
  ],
  [
    'ios unconfigured',
    status({ push: { state: 'ready', ios: 'unconfigured', android: 'ready' } }),
    {},
    'Push is not set up for iPhone',
    'warn',
  ],
  [
    'android unconfigured',
    status({ push: { state: 'ready', ios: 'ready', android: 'unconfigured' } }),
    { platform: 'android' },
    'Push is not set up for Android',
    'warn',
  ],
  [
    'ios paused',
    status({ push: { state: 'ready', ios: 'paused', android: 'ready' } }),
    {},
    'Push to iPhone is paused',
    'warn',
  ],
  [
    'android paused',
    status({ push: { state: 'ready', ios: 'ready', android: 'paused' } }),
    { platform: 'android' },
    'Push to Android is paused',
    'warn',
  ],
  [
    'the other platform is not set up',
    status({ push: { state: 'ready', ios: 'ready', android: 'unconfigured' } }),
    {},
    'Instant updates are on',
    'ok',
  ],
  ['switch off in the app', READY, { realtime: false }, 'Instant updates are off', 'off'],
  ['background access missing', watch({ backgroundAccess: 'missing' }), {}, 'Background access is not set up', 'warn'],
  [
    'background access rejected',
    watch({ backgroundAccess: 'rejected' }),
    {},
    'The mail server refused background access',
    'warn',
  ],
  [
    'background access unreadable',
    watch({ backgroundAccess: 'unreadable' }),
    {},
    'Background access cannot be read',
    'warn',
  ],
  [
    'calendar needs access',
    watch({ calendar: { watching: false, state: 'needs_access', lastChangeAt: null } }),
    {},
    'The server cannot watch your calendar',
    'warn',
  ],
  [
    'contacts need access',
    watch({ contacts: { watching: false, state: 'needs_access', lastChangeAt: null } }),
    {},
    'The server cannot watch your contacts',
    'warn',
  ],
  [
    'both need access',
    watch({
      calendar: { watching: false, state: 'needs_access', lastChangeAt: null },
      contacts: { watching: false, state: 'needs_access', lastChangeAt: null },
    }),
    {},
    'The server cannot watch your calendar and contacts',
    'warn',
  ],
  [
    'needs access for a feature that is off',
    watch({ contacts: { watching: false, state: 'needs_access', lastChangeAt: null } }),
    { contacts: false },
    'Instant updates are on',
    'ok',
  ],
  ['registered but not listed', READY, { registered: false }, 'This phone is not registered yet', 'warn'],
  ['notifications refused', READY, { token: 'permission' }, 'Notifications are off for this app', 'warn'],
  ['no token available', READY, { token: 'unavailable' }, 'This phone cannot receive push', 'warn'],
  ['ready on iOS', READY, {}, 'Instant updates are on', 'ok'],
  ['ready on Android', READY, { platform: 'android' }, 'Instant updates are on', 'ok'],
];

describe('describeRealtime', () => {
  it.each(CASES)('%s', (_name, input, local, title, tone) => {
    const result = describeRealtime(input, { ...LOCAL, ...local });
    expect(result.title).toBe(title);
    expect(result.tone).toBe(tone);
    expect(result.detail.length).toBeGreaterThan(0);
  });

  it('says honestly that delivery is best effort', () => {
    expect(describeRealtime(READY, LOCAL).detail).toMatch(/Apple limits/);
    expect(describeRealtime(READY, { ...LOCAL, platform: 'android' }).detail).toMatch(/can delay/);
  });

  it('uses no dashes as punctuation', () => {
    for (const [, input, local] of CASES) {
      const { title, detail } = describeRealtime(input, { ...LOCAL, ...local });
      expect(`${title} ${detail}`).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
