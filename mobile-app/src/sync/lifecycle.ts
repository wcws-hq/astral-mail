/**
 * Imported once by the root layout, before any screen. Everything here has to exist when the JavaScript bundle loads,
 * because a silent push or the background task can start the app with no screen at all:
 * - the two sync features register themselves (the runner only runs what is registered),
 * - the notification and background tasks are defined (the OS looks them up by name at launch),
 * - signing out and wiping the phone also clean up what syncing put on it.
 */
import { onBeforeSignOut, onSessionWipe } from '@/auth/session-store';
import './background';
import './calendar/register';
import './contacts/register';
import { unregisterThisDevice } from './devices';
import './notifications';
import { wipeSyncData } from './runner';

onBeforeSignOut(unregisterThisDevice);
onSessionWipe(async () => {
  await wipeSyncData();
});
