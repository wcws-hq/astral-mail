/** What the server says about push and change watching, worded for the settings screen. */
import { useQuery } from '@tanstack/react-query';
import { getMobileStatus, type DevicePlatform, type MobileStatus } from './devices-api';

export const mobileStatusKey = ['sync', 'mobile-status'] as const;

/** Not persisted: it is only meaningful live. */
export function useMobileStatus() {
  return useQuery({ queryKey: mobileStatusKey, queryFn: getMobileStatus, staleTime: 15_000 });
}

export interface RealtimeLocalState {
  /** The switch in the app's own settings. */
  realtime: boolean;
  platform: DevicePlatform;
  calendar: boolean;
  contacts: boolean;
  /** This phone has a registration on the server. */
  registered: boolean;
  /** `ok`: a token went to the server. `permission`: notifications are refused. `unavailable`: no token could be issued. */
  token: 'ok' | 'permission' | 'unavailable';
}

export interface RealtimeDescription {
  title: string;
  detail: string;
  tone: 'ok' | 'warn' | 'off';
}

const PLATFORM_NAME: Record<DevicePlatform, string> = { ios: 'iPhone', android: 'Android' };

const BEST_EFFORT: Record<DevicePlatform, string> = {
  ios: 'On iPhone the system decides when the app is woken, and Apple limits how many silent pushes arrive, so a change can take a while to show. Opening the app always syncs.',
  android:
    'On Android the system can delay pushes while the phone is idle or in battery saver, so a change can take a while to show. Opening the app always syncs.',
};

export function describeRealtime(
  status: MobileStatus | null | undefined,
  local: RealtimeLocalState,
): RealtimeDescription {
  if (!status)
    return { title: 'Checking the server', detail: 'The state of instant updates will show here.', tone: 'off' };
  const name = PLATFORM_NAME[local.platform];
  if (!status.registry) {
    return {
      title: 'Not available on this server',
      detail:
        'This server does not keep a list of phones, so it cannot send push updates. The app still syncs when you open it and from time to time in the background.',
      tone: 'off',
    };
  }
  if (status.push.state === 'off') {
    return {
      title: 'Push is off on the server',
      detail:
        'The server administrator has not turned push on. The app still syncs when you open it and from time to time in the background.',
      tone: 'off',
    };
  }
  if (status.push.state === 'no_provider') {
    return {
      title: 'No push service is set up',
      detail: 'The server can list phones but has no Apple or Google push credentials, so nothing is sent yet.',
      tone: 'warn',
    };
  }
  const provider = status.push[local.platform];
  if (provider === 'unconfigured') {
    return {
      title: `Push is not set up for ${name}`,
      detail: `The server has no push credentials for ${name} phones.`,
      tone: 'warn',
    };
  }
  if (provider === 'paused') {
    return {
      title: `Push to ${name} is paused`,
      detail: `${local.platform === 'ios' ? 'Apple' : 'Google'} refused the server's credentials. The server tries again in about ten minutes.`,
      tone: 'warn',
    };
  }
  if (!local.realtime) {
    return {
      title: 'Instant updates are off',
      detail:
        'Turn this on and the server tells this phone when your calendar or contacts change. Until then the app syncs when you open it and from time to time in the background.',
      tone: 'off',
    };
  }
  const watch = status.watch;
  if (watch) {
    if (watch.backgroundAccess === 'missing') {
      return {
        title: 'Background access is not set up',
        detail: 'The server needs background access to watch for changes. Set it up in Settings in the web app.',
        tone: 'warn',
      };
    }
    if (watch.backgroundAccess === 'rejected') {
      return {
        title: 'The mail server refused background access',
        detail: 'The saved background access password no longer works. Set it up again in Settings in the web app.',
        tone: 'warn',
      };
    }
    if (watch.backgroundAccess === 'unreadable') {
      return {
        title: 'Background access cannot be read',
        detail:
          'The server could not read the saved background access password. Set it up again in Settings in the web app.',
        tone: 'warn',
      };
    }
    const calendar = local.calendar && watch.calendar.state === 'needs_access';
    const contacts = local.contacts && watch.contacts.state === 'needs_access';
    if (calendar || contacts) {
      const what = calendar && contacts ? 'calendar and contacts' : calendar ? 'calendar' : 'contacts';
      return {
        title: `The server cannot watch your ${what}`,
        detail:
          'The background access password has no calendar and contacts access. Set it up again in Settings in the web app.',
        tone: 'warn',
      };
    }
  }
  if (!local.registered) {
    return {
      title: 'This phone is not registered yet',
      detail: 'It registers with the server the next time the app can reach it.',
      tone: 'warn',
    };
  }
  if (local.token === 'permission') {
    return {
      title: 'Notifications are off for this app',
      detail:
        'Allow notifications for Astral Mail in the system settings so updates can reach this phone. Calendar and contacts updates never show a banner.',
      tone: 'warn',
    };
  }
  if (local.token === 'unavailable') {
    return {
      title: 'This phone cannot receive push',
      detail: 'No push token was issued. Simulators and builds without push set up cannot receive it.',
      tone: 'warn',
    };
  }
  return { title: 'Instant updates are on', detail: BEST_EFFORT[local.platform], tone: 'ok' };
}
