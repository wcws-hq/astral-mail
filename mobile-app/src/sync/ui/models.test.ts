import type { DeviceResult } from '../devices';
import { EXPECTATIONS, FEATURE_COPY, NATIVE_COPY } from './copy';
import { describeDeviceResult, instantUpdatesNote, realtimeSwitchState } from './realtime-model';
import { syncSummary } from './sync-summary';

describe('syncSummary', () => {
  it.each([
    [{ calendar: false, contacts: false }, 'Off'],
    [{ calendar: true, contacts: false }, 'Calendar synced'],
    [{ calendar: false, contacts: true }, 'Contacts synced'],
    [{ calendar: true, contacts: true }, 'Calendar and contacts synced'],
  ])('%j is %s', (settings, words) => {
    expect(syncSummary({ ...settings, exchange: 'none' })).toBe(words);
  });

  it('puts the Exchange account first, whatever the copy switches say', () => {
    expect(syncSummary({ calendar: false, contacts: false, exchange: 'waiting' })).toBe(
      'Sync with the Calendar and Contacts apps: finish in Settings',
    );
    expect(syncSummary({ calendar: false, contacts: false, exchange: 'done' })).toBe(
      'Sync with the Calendar and Contacts apps: set up',
    );
    expect(syncSummary({ calendar: true, contacts: true, exchange: 'done' })).toBe(
      'Sync with the Calendar and Contacts apps: set up',
    );
  });
});

describe('realtimeSwitchState', () => {
  const base = { realtime: false, calendar: false, contacts: false, busy: false };

  it('is disabled, with the reason, while no feature is on', () => {
    expect(realtimeSwitchState(base)).toEqual({
      value: false,
      disabled: true,
      hint: 'Turn on calendar or contacts above to use instant updates.',
    });
  });

  it.each([{ calendar: true }, { contacts: true }, { calendar: true, contacts: true }])(
    'is usable with %j',
    (patch) => {
      expect(realtimeSwitchState({ ...base, ...patch })).toEqual({ value: false, disabled: false, hint: null });
    },
  );

  it('can always be turned off once it is on', () => {
    expect(realtimeSwitchState({ ...base, realtime: true })).toEqual({ value: true, disabled: false, hint: null });
  });

  it('is disabled while a request is running', () => {
    expect(realtimeSwitchState({ ...base, calendar: true, busy: true }).disabled).toBe(true);
    expect(realtimeSwitchState({ ...base, realtime: true, busy: true }).disabled).toBe(true);
  });
});

describe('describeDeviceResult', () => {
  const results: [DeviceResult, RegExp, boolean][] = [
    [{ state: 'no-token', deviceId: 'd', reason: 'permission' }, /Notifications are turned off for Astral Mail/, true],
    [
      { state: 'no-token', deviceId: 'd', reason: 'unavailable' },
      /Simulators and builds without push credentials/,
      false,
    ],
    [{ state: 'no-registry' }, /does not keep a list of phones/, false],
    [{ state: 'limit' }, /most phones the server allows/, false],
    [{ state: 'offline' }, /You are offline/, false],
    [{ state: 'error', message: 'The server said no' }, /could not be turned on\. The server said no\./, false],
    [{ state: 'error', message: '  ' }, /Try again in a moment\./, false],
  ];

  it.each(results)('words %j', (result, text, openSettings) => {
    const notice = describeDeviceResult(result);
    expect(notice?.text).toMatch(text);
    expect(notice?.openSettings).toBe(openSettings);
  });

  it('has nothing to say when it worked', () => {
    expect(describeDeviceResult({ state: 'registered', deviceId: 'd' })).toBeNull();
  });
});

describe('instantUpdatesNote', () => {
  it('says what is and is not real time', () => {
    const idle = instantUpdatesNote('ios', false);
    expect(idle).toContain('only sends a hint');
    expect(idle).toContain('iOS decides when a hint wakes the app and may delay or drop it');
    expect(idle).toContain('No message, event or contact text passes through Apple or Google');
    expect(instantUpdatesNote('android', false)).toContain('Android decides');
  });

  it('does not say the same thing twice while it works', () => {
    expect(instantUpdatesNote('ios', true)).not.toContain('decides');
    expect(instantUpdatesNote('ios', true)).toContain('best effort while it is closed');
  });
});

describe('copy', () => {
  it('names the permission and the Android limit of contacts', () => {
    expect(FEATURE_COPY.calendar.explanation('ios')).toContain('Needs permission to read and change your calendars.');
    expect(FEATURE_COPY.contacts.explanation('ios')).toContain('a contact you add to one of those groups is uploaded');
    expect(FEATURE_COPY.contacts.explanation('android')).toContain(
      'new contacts made in the Contacts app are not picked up',
    );
    expect(FEATURE_COPY.contacts.explanation('android')).not.toContain('uploaded');
  });

  it('tells the person what stays and what is not copied before they agree', () => {
    for (const copy of Object.values(FEATURE_COPY)) {
      const consent = copy.consent.join(' ');
      expect(consent).toContain('not copied to the server');
      expect(consent).toContain('turn this off at any time');
      expect(copy.disable.join(' ')).toContain('The mailbox is not changed');
    }
    expect(FEATURE_COPY.calendar.disableTitle).toBe('Remove Astral Mail calendars from this phone?');
  });

  it('only points to the Exchange account on iOS', () => {
    expect(NATIVE_COPY.intro('ios')).toContain('installs an Exchange account for you, with push');
    expect(NATIVE_COPY.intro('android')).not.toContain('Exchange');
    expect(NATIVE_COPY.steps('ios').join(' ')).toContain(
      'Settings, Calendar, Accounts, Add Account, Other, Add CalDAV Account',
    );
    expect(NATIVE_COPY.steps('ios').join(' ')).toContain(
      'Settings, Contacts, Accounts, Add Account, Other, Add CardDAV Account',
    );
    expect(NATIVE_COPY.steps('android').join(' ')).toContain('DAVx5');
  });

  it('uses no dashes and no emojis in any string', () => {
    const strings: string[] = [
      ...EXPECTATIONS,
      NATIVE_COPY.intro('ios'),
      NATIVE_COPY.intro('android'),
      NATIVE_COPY.warning,
      NATIVE_COPY.password,
      NATIVE_COPY.openSettings,
      NATIVE_COPY.missing,
      NATIVE_COPY.failed,
      ...NATIVE_COPY.steps('ios'),
      ...NATIVE_COPY.steps('android'),
      instantUpdatesNote('ios', true),
      instantUpdatesNote('ios', false),
      instantUpdatesNote('android', true),
      instantUpdatesNote('android', false),
      realtimeSwitchState({ realtime: false, calendar: false, contacts: false, busy: false }).hint ?? '',
    ];
    for (const copy of Object.values(FEATURE_COPY)) {
      strings.push(
        copy.title,
        copy.explanation('ios'),
        copy.explanation('android'),
        copy.consentTitle,
        ...copy.consent,
        copy.disableTitle,
        ...copy.disable,
        copy.denied,
      );
    }
    const states: DeviceResult[] = [
      { state: 'no-token', deviceId: 'd', reason: 'permission' },
      { state: 'no-token', deviceId: 'd', reason: 'unavailable' },
      { state: 'no-registry' },
      { state: 'limit' },
      { state: 'offline' },
      { state: 'error', message: '' },
    ];
    for (const state of states) strings.push(describeDeviceResult(state)?.text ?? '');
    expect(strings.length).toBeGreaterThan(30);
    for (const text of strings) {
      expect(text).not.toMatch(/[\u2012-\u2015\u2212]/);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
