/**
 * Notification permission and the NATIVE push token (APNs on iOS, FCM on Android). The server talks to Apple and Google
 * directly, so an Expo push token would be useless here.
 */
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

export type PushPermission = 'granted' | 'denied' | 'undetermined';

/** The channels the server's pushes name. Calendar and contacts are silent updates, so they never make a sound. */
const CHANNELS = [
  { id: 'mail', name: 'Mail' },
  { id: 'calendar', name: 'Calendar updates' },
  { id: 'contacts', name: 'Contacts updates' },
] as const;

function toPermission(status: Notifications.PermissionStatus): PushPermission {
  if (status === Notifications.PermissionStatus.GRANTED) return 'granted';
  if (status === Notifications.PermissionStatus.DENIED) return 'denied';
  return 'undetermined';
}

export async function getPushPermission(): Promise<PushPermission> {
  try {
    return toPermission((await Notifications.getPermissionsAsync()).status);
  } catch {
    return 'denied';
  }
}

/**
 * Asks the person once (the OS shows its own prompt only the first time). A silent update needs no alert, but iOS only
 * hands out a token when notifications are allowed, so the standard prompt is the one to show.
 */
export async function requestPushPermission(): Promise<PushPermission> {
  try {
    return toPermission((await Notifications.requestPermissionsAsync()).status);
  } catch {
    return 'denied';
  }
}

async function ensureChannels(): Promise<void> {
  if (Platform.OS !== 'android') return;
  for (const channel of CHANNELS) {
    await Notifications.setNotificationChannelAsync(channel.id, {
      name: channel.name,
      importance: Notifications.AndroidImportance.LOW,
      showBadge: false,
      enableVibrate: false,
    });
  }
}

/**
 * The native token, or null when notifications are refused or the platform cannot supply one (a simulator, an Android
 * build without google-services.json). Never throws.
 */
export async function getPushToken(): Promise<string | null> {
  try {
    if ((await getPushPermission()) !== 'granted') return null;
    await ensureChannels();
    const token = await Notifications.getDevicePushTokenAsync();
    return typeof token.data === 'string' && token.data !== '' ? token.data : null;
  } catch {
    return null;
  }
}

/** Calls back when the OS issues a new token (the old one then stops working). Returns the unsubscribe function. */
export function watchPushToken(onChange: () => void): () => void {
  const subscription = Notifications.addPushTokenListener(() => {
    onChange();
  });
  return () => {
    subscription.remove();
  };
}
