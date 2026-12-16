/**
 * Periodic background sync: iOS BGTaskScheduler and Android WorkManager through expo-background-task. The OS decides
 * when it runs (never more often than every 15 minutes, and iOS often waits for charging and the night), so this is a
 * safety net next to push, not a schedule.
 */
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { requestSync } from './runner';

export const BACKGROUND_TASK = 'astral-background-sync';
export const BACKGROUND_INTERVAL_MINUTES = 15;

/** Defined at module level so the OS can find it when it wakes the app without a screen. */
TaskManager.defineTask(BACKGROUND_TASK, async () => {
  try {
    await requestSync('background');
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/**
 * Registers the periodic task, or removes it. Background refresh switched off or Low Power mode make the status
 * restricted: nothing is registered then and nothing throws; the next call after the person changes it tries again.
 */
export async function ensureBackgroundTask(enabled: boolean): Promise<void> {
  try {
    const registered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_TASK);
    if (!enabled) {
      if (registered) await BackgroundTask.unregisterTaskAsync(BACKGROUND_TASK);
      return;
    }
    if (registered) return;
    if ((await BackgroundTask.getStatusAsync()) === BackgroundTask.BackgroundTaskStatus.Restricted) return;
    await BackgroundTask.registerTaskAsync(BACKGROUND_TASK, { minimumInterval: BACKGROUND_INTERVAL_MINUTES });
  } catch {
    // the platform refused (restricted, or no native support in this build): syncing still happens in the foreground and on push
  }
}
