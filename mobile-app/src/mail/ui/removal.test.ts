import { useToastStore } from '@/ui';
import { ROW_EXIT_MS, UNDO_MS, beginRemoval, flushRemovals, registerRowAnimator, useHiddenRows } from './removal';

const hidden = (): string[] => [...useHiddenRows.getState().hidden].sort();
const undo = (): void => {
  useToastStore.getState().current?.onAction?.();
};

beforeEach(async () => {
  jest.useFakeTimers();
  await flushRemovals();
  useHiddenRows.setState({ hidden: new Set(), leaving: new Map() });
  useToastStore.setState({ current: null });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('removal', () => {
  it('hides the rows at once and offers Undo, but waits to ask the server', () => {
    const commit = jest.fn(() => Promise.resolve(true));
    beginRemoval({ keys: ['a:1', 'a:2'], message: 'Archived 2 messages', commit });
    expect(hidden()).toEqual(['a:1', 'a:2']);
    expect(useToastStore.getState().current).toMatchObject({
      message: 'Archived 2 messages',
      actionLabel: 'Undo',
      durationMs: UNDO_MS,
    });
    expect(commit).not.toHaveBeenCalled();
  });

  it('asks the server when the Undo offer runs out, and forgets the rows', async () => {
    const commit = jest.fn(() => Promise.resolve(true));
    beginRemoval({ keys: ['a:1'], message: 'Archived', commit });
    await jest.advanceTimersByTimeAsync(UNDO_MS);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(hidden()).toEqual([]);
  });

  it('brings the rows back and sends nothing when Undo is used', async () => {
    const commit = jest.fn(() => Promise.resolve(true));
    beginRemoval({ keys: ['a:1'], message: 'Archived', commit });
    undo();
    expect(hidden()).toEqual([]);
    await jest.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(commit).not.toHaveBeenCalled();
  });

  it('puts the rows back when the server refuses', async () => {
    beginRemoval({ keys: ['a:1'], message: 'Deleted', commit: () => Promise.resolve(false) });
    await jest.advanceTimersByTimeAsync(UNDO_MS);
    expect(hidden()).toEqual([]);
  });

  it('puts the rows back when asking the server throws', async () => {
    beginRemoval({ keys: ['a:1'], message: 'Deleted', commit: () => Promise.reject(new Error('offline')) });
    await jest.advanceTimersByTimeAsync(UNDO_MS);
    expect(hidden()).toEqual([]);
  });

  it('keeps the rows hidden while the server is answering', async () => {
    let answer: (done: boolean) => void = () => undefined;
    const pending = new Promise<boolean>((resolve) => {
      answer = resolve;
    });
    beginRemoval({ keys: ['a:1'], message: 'Deleted', commit: () => pending });
    await jest.advanceTimersByTimeAsync(UNDO_MS);
    expect(hidden()).toEqual(['a:1']);
    answer(true);
    await jest.advanceTimersByTimeAsync(0);
    expect(hidden()).toEqual([]);
  });

  it('sends what is waiting when the next removal starts', async () => {
    const first = jest.fn(() => Promise.resolve(true));
    const second = jest.fn(() => Promise.resolve(true));
    beginRemoval({ keys: ['a:1'], message: 'Archived', commit: first });
    beginRemoval({ keys: ['a:2'], message: 'Deleted', commit: second });
    await jest.advanceTimersByTimeAsync(0);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    expect(hidden()).toEqual(['a:2']);
    undo();
    expect(hidden()).toEqual([]);
  });

  it('sends what is waiting when the app goes to the background', async () => {
    // The app listener is added the first time something is removed, so use a fresh copy of the module.
    await jest.isolateModulesAsync(async () => {
      const native = jest.requireActual<typeof import('react-native')>('react-native');
      const listeners: ((state: string) => void)[] = [];
      jest.spyOn(native.AppState, 'addEventListener').mockImplementation((_type, listener) => {
        listeners.push(listener as (state: string) => void);
        return { remove: jest.fn() };
      });
      const fresh = jest.requireActual<typeof import('./removal')>('./removal');
      const commit = jest.fn(() => Promise.resolve(true));
      fresh.beginRemoval({ keys: ['a:1'], message: 'Archived', commit });
      expect(listeners).toHaveLength(1);
      listeners[0]?.('active');
      expect(commit).not.toHaveBeenCalled();
      listeners[0]?.('background');
      await jest.advanceTimersByTimeAsync(0);
      expect(commit).toHaveBeenCalledTimes(1);
    });
  });

  it('lets the list prepare before rows leave and when they come back, not when a removal is done', async () => {
    const prepare = jest.fn();
    const stop = registerRowAnimator(prepare);
    beginRemoval({ keys: ['a:1'], message: 'Archived', commit: () => Promise.resolve(true) });
    expect(prepare).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(UNDO_MS);
    expect(prepare).toHaveBeenCalledTimes(1);
    beginRemoval({ keys: ['a:2'], message: 'Archived', commit: () => Promise.resolve(false) });
    expect(prepare).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(UNDO_MS);
    expect(prepare).toHaveBeenCalledTimes(3);
    stop();
  });

  it('lets several rows slide out in turn, then closes the gap in one go', async () => {
    beginRemoval({
      keys: ['a:1', 'a:2', 'a:3'],
      message: 'Deleted 3 messages',
      commit: () => Promise.resolve(true),
      stagger: true,
    });
    expect(hidden()).toEqual([]);
    expect([...useHiddenRows.getState().leaving]).toEqual([
      ['a:1', 0],
      ['a:2', 45],
      ['a:3', 90],
    ]);
    await jest.advanceTimersByTimeAsync(90 + ROW_EXIT_MS);
    expect(hidden()).toEqual(['a:1', 'a:2', 'a:3']);
    expect(useHiddenRows.getState().leaving.size).toBe(0);
  });

  it('puts rows that were sliding out back when Undo is used', async () => {
    const commit = jest.fn(() => Promise.resolve(true));
    beginRemoval({ keys: ['a:1', 'a:2'], message: 'Deleted 2 messages', commit, stagger: true });
    undo();
    expect(useHiddenRows.getState().leaving.size).toBe(0);
    await jest.advanceTimersByTimeAsync(1000);
    expect(hidden()).toEqual([]);
    expect(commit).not.toHaveBeenCalled();
  });

  it('hides them all together when the OS asks for less motion', () => {
    beginRemoval({
      keys: ['a:1', 'a:2', 'a:3'],
      message: 'Deleted 3 messages',
      commit: () => Promise.resolve(true),
      stagger: true,
      still: true,
    });
    expect(hidden()).toEqual(['a:1', 'a:2', 'a:3']);
  });
});
