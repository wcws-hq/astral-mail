import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { BACKGROUND_INTERVAL_MINUTES, BACKGROUND_TASK, ensureBackgroundTask } from './background';
import { requestSync } from './runner';

jest.mock('expo-background-task', () => ({
  BackgroundTaskStatus: { Restricted: 1, Available: 2 },
  BackgroundTaskResult: { Success: 1, Failed: 2 },
  getStatusAsync: jest.fn(),
  registerTaskAsync: jest.fn(),
  unregisterTaskAsync: jest.fn(),
}));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn(), isTaskRegisteredAsync: jest.fn() }));
jest.mock('./runner', () => ({ requestSync: jest.fn() }), { virtual: true });

// captured while the module loads: the tests below reset the mocks
const [definedName, executor] = jest.mocked(TaskManager.defineTask).mock.calls[0] ?? [];
const runTask = executor as () => Promise<number>;

const isRegistered = jest.mocked(TaskManager.isTaskRegisteredAsync);
const status = jest.mocked(BackgroundTask.getStatusAsync);
const register = jest.mocked(BackgroundTask.registerTaskAsync);
const unregister = jest.mocked(BackgroundTask.unregisterTaskAsync);

beforeEach(() => {
  isRegistered.mockReset().mockResolvedValue(false);
  status.mockReset().mockResolvedValue(BackgroundTask.BackgroundTaskStatus.Available);
  register.mockReset().mockResolvedValue();
  unregister.mockReset().mockResolvedValue();
  jest.mocked(requestSync).mockReset().mockResolvedValue(undefined);
});

describe('the periodic task', () => {
  it('is defined at module level and syncs in the background', async () => {
    expect(definedName).toBe(BACKGROUND_TASK);
    expect(await runTask()).toBe(BackgroundTask.BackgroundTaskResult.Success);
    expect(requestSync).toHaveBeenCalledWith('background');
  });

  it('reports failure when the sync throws', async () => {
    jest.mocked(requestSync).mockRejectedValue(new Error('boom'));
    expect(await runTask()).toBe(BackgroundTask.BackgroundTaskResult.Failed);
  });
});

describe('ensureBackgroundTask', () => {
  it('registers with the 15 minute minimum', async () => {
    await ensureBackgroundTask(true);
    expect(BACKGROUND_INTERVAL_MINUTES).toBe(15);
    expect(register).toHaveBeenCalledWith(BACKGROUND_TASK, { minimumInterval: 15 });
  });

  it('does not register twice', async () => {
    isRegistered.mockResolvedValue(true);
    await ensureBackgroundTask(true);
    expect(register).not.toHaveBeenCalled();
  });

  it('unregisters when turned off, and not when there is nothing to remove', async () => {
    isRegistered.mockResolvedValue(true);
    await ensureBackgroundTask(false);
    expect(unregister).toHaveBeenCalledWith(BACKGROUND_TASK);
    unregister.mockClear();
    isRegistered.mockResolvedValue(false);
    await ensureBackgroundTask(false);
    expect(unregister).not.toHaveBeenCalled();
  });

  it('registers nothing and throws nothing while background work is restricted', async () => {
    status.mockResolvedValue(BackgroundTask.BackgroundTaskStatus.Restricted);
    await expect(ensureBackgroundTask(true)).resolves.toBeUndefined();
    expect(register).not.toHaveBeenCalled();
  });

  it('can still remove the task while restricted', async () => {
    status.mockResolvedValue(BackgroundTask.BackgroundTaskStatus.Restricted);
    isRegistered.mockResolvedValue(true);
    await ensureBackgroundTask(false);
    expect(unregister).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the status call', () => status.mockRejectedValue(new Error('restricted'))],
    ['registration', () => register.mockRejectedValue(new Error('refused'))],
    ['the registry lookup', () => isRegistered.mockRejectedValue(new Error('no native module'))],
  ])('tolerates %s failing', async (_name, arrange) => {
    arrange();
    await expect(ensureBackgroundTask(true)).resolves.toBeUndefined();
  });
});
