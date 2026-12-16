/**
 * The push entry points. A push is only a hint that something changed: it carries `{ v, sync, count }` and never content
 * (docs/mobile-server.md, "What a push contains"). Whatever arrives is validated strictly, turned into "sync this
 * feature" and nothing else is read from it.
 */
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { AppState } from 'react-native';
import { queryClient } from '@/core/query';
import type { FeatureId, SyncReason } from './feature';
import { requestSync } from './runner';

export const NOTIFICATION_TASK = 'astral-push-hint';

export type PushKind = 'mail' | 'calendar' | 'contacts';

export interface PushHint {
  sync: PushKind;
  count: number | null;
}

export interface PushDeps {
  requestSync: (reason: SyncReason, features: FeatureId[]) => Promise<void>;
  invalidateMail: () => void;
  isForeground: () => boolean;
}

const KINDS: readonly string[] = ['mail', 'calendar', 'contacts'];
const MAX_COUNT = 1_000_000;
const MAX_TEXT = 2048;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  if (text.length > MAX_TEXT) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** FCM sends every value as a string, APNs keeps numbers. */
function readNumber(value: unknown): number | null {
  const number = typeof value === 'string' && /^\d{1,7}$/.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isInteger(number) && number >= 0 && number <= MAX_COUNT ? number : null;
}

function readHint(source: Record<string, unknown>): PushHint | null {
  if (readNumber(source.v) !== 1 || typeof source.sync !== 'string' || !KINDS.includes(source.sync)) return null;
  if (source.count === undefined || source.count === null) return { sync: source.sync as PushKind, count: null };
  const count = readNumber(source.count);
  return count === null ? null : { sync: source.sync as PushKind, count };
}

/**
 * The hint in a push, or null for anything that is not exactly one. The keys sit directly in the data (Android, and iOS
 * custom keys), in a JSON string under `dataString` (the background task on both) or under `body` (a notification
 * message on Android).
 */
export function parsePushPayload(data: unknown): PushHint | null {
  if (!isRecord(data)) return null;
  const direct = readHint(data);
  if (direct) return direct;
  for (const key of ['dataString', 'body']) {
    const nested = data[key];
    const parsed = typeof nested === 'string' ? parseJson(nested) : nested;
    if (isRecord(parsed)) {
      const hint = readHint(parsed);
      if (hint) return hint;
    }
  }
  return null;
}

/** The data of what the task was given: a received notification (`data`) or a tapped one (a response). */
function taskData(payload: unknown): unknown {
  if (!isRecord(payload)) return null;
  if ('actionIdentifier' in payload) {
    const notification = payload.notification;
    const request = isRecord(notification) ? notification.request : null;
    const content = isRecord(request) ? request.content : null;
    return isRecord(content) ? content.data : null;
  }
  return payload.data;
}

/** Acts on one push. Returns whether it was a valid hint. */
export async function handlePushPayload(data: unknown, deps: PushDeps): Promise<boolean> {
  const hint = parsePushPayload(data);
  if (!hint) return false;
  if (hint.sync === 'mail') {
    if (deps.isForeground()) deps.invalidateMail();
  } else {
    await deps.requestSync('push', [hint.sync]);
  }
  return true;
}

const liveDeps: PushDeps = {
  requestSync,
  invalidateMail: () => {
    void queryClient.invalidateQueries({ queryKey: ['mail'] });
  },
  isForeground: () => AppState.currentState === 'active',
};

/** Defined at module level, so a headless launch for a silent push finds it before any component renders. */
TaskManager.defineTask(NOTIFICATION_TASK, async (body: TaskManager.TaskManagerTaskBody) => {
  if (body.error) return Notifications.BackgroundNotificationTaskResult.Failed;
  try {
    const handled = await handlePushPayload(taskData(body.data), liveDeps);
    return handled
      ? Notifications.BackgroundNotificationTaskResult.NewData
      : Notifications.BackgroundNotificationTaskResult.NoData;
  } catch {
    return Notifications.BackgroundNotificationTaskResult.Failed;
  }
});

/** Tells the OS to run the task for incoming pushes. False when this platform cannot (web, an unsupported build). */
export async function registerNotificationTask(): Promise<boolean> {
  try {
    await Notifications.registerTaskAsync(NOTIFICATION_TASK);
    return true;
  } catch {
    return false;
  }
}

/** Foreground: a silent update shows nothing at all. Anything else keeps the normal banner, without a sound. */
export function configureNotificationHandler(): void {
  Notifications.setNotificationHandler({
    handleNotification: (notification) => {
      const content = notification.request.content;
      const silent = parsePushPayload(content.data) !== null && !content.title && !content.body;
      return Promise.resolve({
        shouldShowBanner: !silent,
        shouldShowList: !silent,
        shouldPlaySound: false,
        shouldSetBadge: false,
      });
    },
  });
}

/** Routes pushes that arrive while the app is open the same way the task does. Returns the unsubscribe function. */
export function listenForPushes(): () => void {
  const subscription = Notifications.addNotificationReceivedListener((notification) => {
    void handlePushPayload(notification.request.content.data, liveDeps);
  });
  return () => {
    subscription.remove();
  };
}
