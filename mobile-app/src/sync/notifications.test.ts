import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { AppState } from 'react-native';
import { queryClient } from '@/core/query';
import {
  NOTIFICATION_TASK,
  configureNotificationHandler,
  handlePushPayload,
  listenForPushes,
  parsePushPayload,
  registerNotificationTask,
  type PushDeps,
} from './notifications';
import { requestSync } from './runner';

jest.mock('expo-notifications', () => ({
  BackgroundNotificationTaskResult: { NewData: 0, NoData: 1, Failed: 2 },
  registerTaskAsync: jest.fn(),
  setNotificationHandler: jest.fn(),
  addNotificationReceivedListener: jest.fn(),
}));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));
jest.mock('./runner', () => ({ requestSync: jest.fn() }), { virtual: true });

interface TaskBody {
  data: unknown;
  error: { code: string; message: string } | null;
}
type TaskExecutor = (body: TaskBody) => Promise<number>;

// captured while the module loads: the tests below reset the mocks
const [definedName, executor] = jest.mocked(TaskManager.defineTask).mock.calls[0] ?? [];
const runTask = executor as TaskExecutor;

function deps(overrides: Partial<PushDeps> = {}): PushDeps {
  return {
    requestSync: jest.fn().mockResolvedValue(undefined),
    invalidateMail: jest.fn(),
    isForeground: () => true,
    ...overrides,
  };
}

describe('parsePushPayload', () => {
  const valid: [string, unknown, { sync: string; count: number | null }][] = [
    ['Android data message (all strings)', { v: '1', sync: 'calendar', count: '2' }, { sync: 'calendar', count: 2 }],
    [
      'iOS custom keys (numbers)',
      { v: 1, sync: 'contacts', count: 3, aps: { 'content-available': 1 } },
      { sync: 'contacts', count: 3 },
    ],
    ['no count', { v: 1, sync: 'mail' }, { sync: 'mail', count: null }],
    ['null count', { v: 1, sync: 'mail', count: null }, { sync: 'mail', count: null }],
    [
      'background task dataString',
      { dataString: '{"v":"1","sync":"calendar","count":"1"}' },
      { sync: 'calendar', count: 1 },
    ],
    [
      'dataString with iOS numbers',
      { dataString: '{"v":1,"sync":"mail","count":5}', other: 1 },
      { sync: 'mail', count: 5 },
    ],
    ['Android notification body', { body: '{"v":"1","sync":"mail","count":"1"}' }, { sync: 'mail', count: 1 }],
    ['body already an object', { body: { v: 1, sync: 'contacts' } }, { sync: 'contacts', count: null }],
    ['zero count', { v: 1, sync: 'calendar', count: 0 }, { sync: 'calendar', count: 0 }],
  ];
  it.each(valid)('accepts %s', (_name, data, expected) => {
    expect(parsePushPayload(data)).toEqual(expected);
  });

  const hostile: [string, unknown][] = [
    ['null', null],
    ['undefined', undefined],
    ['a string', '{"v":1,"sync":"mail"}'],
    ['an array', [{ v: 1, sync: 'mail' }]],
    ['no version', { sync: 'mail' }],
    ['a future version', { v: 2, sync: 'mail' }],
    ['version as text that is not 1', { v: 'one', sync: 'mail' }],
    ['version 1.5', { v: 1.5, sync: 'mail' }],
    ['unknown kind', { v: 1, sync: 'tasks' }],
    ['kind with different case', { v: 1, sync: 'Mail' }],
    ['kind as number', { v: 1, sync: 1 }],
    ['kind as inherited name', { v: 1, sync: 'constructor' }],
    ['negative count', { v: 1, sync: 'mail', count: -1 }],
    ['fractional count', { v: 1, sync: 'mail', count: 1.5 }],
    ['huge count', { v: 1, sync: 'mail', count: 1e12 }],
    ['count as text with letters', { v: 1, sync: 'mail', count: '2abc' }],
    ['count as object', { v: 1, sync: 'mail', count: { n: 1 } }],
    ['count as NaN', { v: 1, sync: 'mail', count: Number.NaN }],
    ['broken JSON in dataString', { dataString: '{"v":1,' }],
    ['oversized dataString', { dataString: `{"v":1,"sync":"mail","pad":"${'x'.repeat(5000)}"}` }],
    ['dataString holding an array', { dataString: '[1]' }],
    ['dataString holding a number', { dataString: '1' }],
    ['dataString nested twice', { dataString: JSON.stringify({ dataString: '{"v":1,"sync":"mail"}' }) }],
    ['a notification with only content', { title: 'New mail', body: 'Hello' }],
  ];
  it.each(hostile)('ignores %s', (_name, data) => {
    expect(parsePushPayload(data)).toBeNull();
  });

  it('ignores the content of a message and unknown keys', () => {
    expect(
      parsePushPayload({ v: 1, sync: 'mail', subject: 'Secret', from: 'a@b.c', __proto__: { sync: 'calendar' } }),
    ).toEqual({ sync: 'mail', count: null });
  });
});

describe('handlePushPayload', () => {
  it.each(['calendar', 'contacts'] as const)('syncs %s with the push reason', async (kind) => {
    const d = deps();
    expect(await handlePushPayload({ v: 1, sync: kind, count: 2 }, d)).toBe(true);
    expect(d.requestSync).toHaveBeenCalledTimes(1);
    expect(d.requestSync).toHaveBeenCalledWith('push', [kind]);
    expect(d.invalidateMail).not.toHaveBeenCalled();
  });

  it('refreshes the mail queries only when the app is in the foreground', async () => {
    const front = deps();
    expect(await handlePushPayload({ v: '1', sync: 'mail' }, front)).toBe(true);
    expect(front.invalidateMail).toHaveBeenCalledTimes(1);
    expect(front.requestSync).not.toHaveBeenCalled();

    const back = deps({ isForeground: () => false });
    expect(await handlePushPayload({ v: '1', sync: 'mail' }, back)).toBe(true);
    expect(back.invalidateMail).not.toHaveBeenCalled();
    expect(back.requestSync).not.toHaveBeenCalled();
  });

  it('does nothing for payloads that are not exactly a hint', async () => {
    const d = deps();
    expect(await handlePushPayload({ v: 1, sync: 'everything' }, d)).toBe(false);
    expect(await handlePushPayload('sync calendar', d)).toBe(false);
    expect(d.requestSync).not.toHaveBeenCalled();
    expect(d.invalidateMail).not.toHaveBeenCalled();
  });
});

describe('the background notification task', () => {
  beforeEach(() => {
    jest.mocked(requestSync).mockReset().mockResolvedValue(undefined);
  });

  it('is defined while the module loads, under the name that is registered', () => {
    expect(definedName).toBe(NOTIFICATION_TASK);
    expect(typeof executor).toBe('function');
  });

  it('syncs the named feature and reports new data', async () => {
    const result = await runTask({
      data: { notification: null, data: { dataString: '{"v":"1","sync":"calendar","count":"1"}' } },
      error: null,
    });
    expect(requestSync).toHaveBeenCalledWith('push', ['calendar']);
    expect(result).toBe(Notifications.BackgroundNotificationTaskResult.NewData);
  });

  it('reads the data of a tapped notification too', async () => {
    const response = {
      actionIdentifier: 'default',
      notification: { request: { content: { data: { v: 1, sync: 'contacts' } } } },
    };
    await runTask({ data: response, error: null });
    expect(requestSync).toHaveBeenCalledWith('push', ['contacts']);
  });

  it('reports no data for a payload that is not a hint, and failure for an error', async () => {
    expect(await runTask({ data: { data: { sync: 'nothing' } }, error: null })).toBe(
      Notifications.BackgroundNotificationTaskResult.NoData,
    );
    expect(await runTask({ data: null, error: null })).toBe(Notifications.BackgroundNotificationTaskResult.NoData);
    expect(await runTask({ data: { data: { v: 1, sync: 'calendar' } }, error: { code: 'x', message: 'y' } })).toBe(
      Notifications.BackgroundNotificationTaskResult.Failed,
    );
    expect(requestSync).not.toHaveBeenCalled();
  });

  it('reports failure when the sync throws', async () => {
    jest.mocked(requestSync).mockRejectedValue(new Error('boom'));
    expect(await runTask({ data: { data: { v: 1, sync: 'calendar' } }, error: null })).toBe(
      Notifications.BackgroundNotificationTaskResult.Failed,
    );
  });
});

describe('registerNotificationTask', () => {
  it('registers the task and reports whether the platform accepted it', async () => {
    jest.mocked(Notifications.registerTaskAsync).mockResolvedValue(null);
    expect(await registerNotificationTask()).toBe(true);
    expect(Notifications.registerTaskAsync).toHaveBeenCalledWith(NOTIFICATION_TASK);
    jest.mocked(Notifications.registerTaskAsync).mockRejectedValue(new Error('unsupported'));
    expect(await registerNotificationTask()).toBe(false);
  });
});

describe('configureNotificationHandler', () => {
  async function behaviourFor(content: { data: unknown; title?: string | null; body?: string | null }) {
    configureNotificationHandler();
    const handler = jest.mocked(Notifications.setNotificationHandler).mock.calls.at(-1)?.[0];
    const notification = {
      date: 0,
      request: { identifier: 'n', content, trigger: null },
    } as unknown as Notifications.Notification;
    return handler?.handleNotification(notification);
  }

  it('shows nothing for a silent update', async () => {
    expect(await behaviourFor({ data: { v: 1, sync: 'calendar' }, title: null, body: null })).toEqual({
      shouldShowBanner: false,
      shouldShowList: false,
      shouldPlaySound: false,
      shouldSetBadge: false,
    });
  });

  it('keeps the banner (without sound) for an alert or an unknown notification', async () => {
    expect(await behaviourFor({ data: { v: 1, sync: 'mail' }, title: 'New mail' })).toMatchObject({
      shouldShowBanner: true,
      shouldPlaySound: false,
    });
    expect(await behaviourFor({ data: {}, title: null, body: null })).toMatchObject({ shouldShowBanner: true });
  });
});

describe('listenForPushes', () => {
  it('routes a received notification like the task and unsubscribes', () => {
    const remove = jest.fn();
    jest.mocked(Notifications.addNotificationReceivedListener).mockReturnValue({ remove });
    jest.mocked(requestSync).mockResolvedValue(undefined);
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries').mockResolvedValue();
    const stop = listenForPushes();
    const listener = jest.mocked(Notifications.addNotificationReceivedListener).mock.calls[0]?.[0];

    listener?.({
      date: 0,
      request: { identifier: 'n', content: { data: { v: '1', sync: 'calendar', count: '1' } }, trigger: null },
    } as unknown as Notifications.Notification);
    expect(requestSync).toHaveBeenCalledWith('push', ['calendar']);

    Object.assign(AppState, { currentState: 'active' });
    listener?.({
      date: 0,
      request: { identifier: 'm', content: { data: { v: '1', sync: 'mail' } }, trigger: null },
    } as unknown as Notifications.Notification);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mail'] });

    stop();
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
