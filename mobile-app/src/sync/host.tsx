/**
 * Mounted once inside the signed-in area. It keeps the OS side of syncing alive: the foreground schedule, this phone's
 * registration, the push listeners and the periodic background task. It never unregisters the phone by itself: sign-out
 * and the settings switch call unregisterThisDevice() on purpose.
 */
import { useEffect } from 'react';
import { ensureBackgroundTask } from './background';
import { watchNativeContacts } from './contacts/register';
import { registerThisDevice, unregisterThisDevice, updateThisDevice, type DeviceResult } from './devices';
import { useForegroundTriggers } from './foreground';
import { configureNotificationHandler, listenForPushes, registerNotificationTask } from './notifications';
import { watchPushToken } from './push-token';
import { useSyncSettings } from './settings';

/**
 * Settings screen: turns instant updates on. Asks for notification permission, registers this phone and keeps the
 * switch on only when a push can reach it. The result is for the screen to word.
 */
export async function enableRealtime(): Promise<DeviceResult> {
  const result = await registerThisDevice({ askPermission: true });
  if (result.state === 'registered') {
    useSyncSettings.getState().set({ realtime: true });
  } else if (result.state === 'no-token') {
    // listed but unreachable: leave nothing behind on the server
    await unregisterThisDevice();
  }
  return result;
}

/** Settings screen: turns instant updates off and removes this phone from the server's list. */
export async function disableRealtime(): Promise<void> {
  await unregisterThisDevice();
  useSyncSettings.getState().set({ realtime: false });
}

export function SyncHost(): null {
  const realtime = useSyncSettings((state) => state.realtime);
  const calendar = useSyncSettings((state) => state.calendar);
  const contacts = useSyncSettings((state) => state.contacts);

  useForegroundTriggers();

  useEffect(() => {
    configureNotificationHandler();
    void registerNotificationTask();
    return listenForPushes();
  }, []);

  useEffect(() => {
    void ensureBackgroundTask(calendar || contacts);
  }, [calendar, contacts]);

  // the phone's Contacts app has a change notification, so edits there are sent while the app is running
  useEffect(() => {
    if (!contacts) return undefined;
    return watchNativeContacts();
  }, [contacts]);

  // registers when the switch is on and this phone is not listed yet, and sends the new switches to the server
  useEffect(() => {
    if (!realtime) return undefined;
    void updateThisDevice();
    return watchPushToken(() => {
      void updateThisDevice();
    });
  }, [realtime, calendar, contacts]);

  return null;
}
