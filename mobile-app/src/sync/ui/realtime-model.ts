/** The instant updates switch: when it can be used, what the row says, and what to say when turning it on did not work. */
import type { DeviceResult } from '../devices';
import type { DevicePlatform, MobileStatus } from '../devices-api';
import { describeRealtime, type RealtimeDescription, type RealtimeLocalState } from '../status';

export interface RealtimeSwitchState {
  value: boolean;
  disabled: boolean;
  /** Why the switch cannot be used, when that is the reason. */
  hint: string | null;
}

/**
 * Instant updates only mean something while a feature is on. A switch that is already on can always be turned off, even
 * when the last feature has gone, so nobody is left with a phone registered and no way to remove it.
 */
export function realtimeSwitchState(input: {
  realtime: boolean;
  calendar: boolean;
  contacts: boolean;
  busy: boolean;
}): RealtimeSwitchState {
  const useful = input.calendar || input.contacts;
  return {
    value: input.realtime,
    disabled: input.busy || (!useful && !input.realtime),
    hint: useful || input.realtime ? null : 'Turn on calendar or contacts above to use instant updates.',
  };
}

/** The status line of the row. A server that cannot be asked is not the same as one that is still being asked. */
export function describeInstantUpdates(
  query: { data: MobileStatus | undefined; isError: boolean },
  local: RealtimeLocalState,
): RealtimeDescription {
  if (query.data === undefined && query.isError) {
    return {
      title: 'The server could not be reached',
      detail: 'The state of instant updates could not be loaded. Check your connection.',
      tone: 'warn',
    };
  }
  return describeRealtime(query.data, local);
}

export interface RealtimeNotice {
  text: string;
  /** Offer the button that opens this app's page in the system settings. */
  openSettings: boolean;
}

const STILL_SYNCS = 'The app still syncs when you open it and from time to time in the background.';

function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** What went wrong when turning instant updates on, or null when it worked. */
export function describeDeviceResult(result: DeviceResult): RealtimeNotice | null {
  switch (result.state) {
    case 'registered':
      return null;
    case 'no-token':
      return result.reason === 'permission'
        ? {
            text: 'Notifications are turned off for Astral Mail, and instant updates need them to reach this phone. Calendar and contacts updates never show a banner. Allow notifications in Settings, then try again.',
            openSettings: true,
          }
        : {
            text: `This phone cannot receive push messages. Simulators and builds without push credentials cannot. ${STILL_SYNCS}`,
            openSettings: false,
          };
    case 'no-registry':
      return {
        text: `This server does not keep a list of phones, so it cannot send updates. ${STILL_SYNCS}`,
        openSettings: false,
      };
    case 'limit':
      return {
        text: 'This account already has the most phones the server allows. Remove one you no longer use in Settings, Security centre, in the web app, then try again.',
        openSettings: false,
      };
    case 'offline':
      return {
        text: 'You are offline, so instant updates were not turned on. Try again when you are connected.',
        openSettings: false,
      };
    case 'error':
      return {
        text: `Instant updates could not be turned on. ${result.message.trim() === '' ? 'Try again in a moment.' : sentence(result.message.trim())}`,
        openSettings: false,
      };
  }
}

/**
 * The paragraph under the switch. While instant updates work, the status above it already says that the system decides
 * when the app is woken, so the paragraph leaves that out then.
 */
export function instantUpdatesNote(platform: DevicePlatform, working: boolean): string {
  const system = platform === 'ios' ? 'iOS' : 'Android';
  const timing = working
    ? 'Updates are usually quick while the app is open and best effort while it is closed.'
    : `${system} decides when a hint wakes the app and may delay or drop it, so updates are usually quick while the app is open and best effort while it is closed.`;
  return `The server only sends a hint that something changed, and the app then syncs. No message, event or contact text passes through Apple or Google. ${timing}`;
}
