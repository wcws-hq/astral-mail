import { AppState } from 'react-native';
import { useToastStore } from '@/ui';
import { createUndoController, holdSend, type UndoEvent } from './undo-send';

describe('undo controller', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('sends nothing until the delay has passed', async () => {
    const controller = createUndoController();
    const send = jest.fn().mockResolvedValue('ok');
    const onSent = jest.fn();
    controller.begin({ delayMs: 10_000, send, onSent });
    await jest.advanceTimersByTimeAsync(9_999);
    expect(send).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(onSent).toHaveBeenCalledWith('ok');
  });

  it('announces queued, sending and sent in order', async () => {
    const controller = createUndoController();
    const events: UndoEvent['type'][] = [];
    controller.subscribe((event) => events.push(event.type));
    controller.begin({ delayMs: 5_000, send: () => Promise.resolve(null) });
    await jest.advanceTimersByTimeAsync(5_000);
    expect(events).toEqual(['queued', 'sending', 'sent']);
  });

  it('does not send what was undone, and tells who asked', async () => {
    const controller = createUndoController();
    const send = jest.fn().mockResolvedValue(null);
    const onUndo = jest.fn();
    const id = controller.begin({ delayMs: 10_000, send, onUndo });
    await jest.advanceTimersByTimeAsync(4_000);
    expect(controller.undo(id)).toBe(true);
    expect(onUndo).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(send).not.toHaveBeenCalled();
    expect(controller.undo(id)).toBe(false);
  });

  it('cannot undo a message that is already on its way', async () => {
    const controller = createUndoController();
    let finish: () => void = () => undefined;
    const id = controller.begin({
      delayMs: 1_000,
      send: () =>
        new Promise<null>((resolve) => {
          finish = () => {
            resolve(null);
          };
        }),
    });
    await jest.advanceTimersByTimeAsync(1_000);
    expect(controller.undo(id)).toBe(false);
    finish();
  });

  it('flushes every waiting message at once', async () => {
    const controller = createUndoController();
    const first = jest.fn().mockResolvedValue(null);
    const second = jest.fn().mockResolvedValue(null);
    controller.begin({ delayMs: 30_000, send: first });
    controller.begin({ delayMs: 20_000, send: second });
    await controller.flush();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(first).toHaveBeenCalledTimes(1);
  });

  it('reports a failed send and carries on', async () => {
    const controller = createUndoController();
    const failure = new Error('refused');
    const onFailed = jest.fn();
    const onSent = jest.fn();
    controller.begin({ delayMs: 1_000, send: () => Promise.reject(failure), onFailed, onSent });
    await jest.advanceTimersByTimeAsync(1_000);
    expect(onFailed).toHaveBeenCalledWith(failure);
    expect(onSent).not.toHaveBeenCalled();
  });

  it('stops listening when asked', () => {
    const controller = createUndoController();
    const listener = jest.fn();
    controller.subscribe(listener)();
    controller.begin({ delayMs: 1_000, send: () => Promise.resolve(null) });
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('holdSend', () => {
  let background: (state: string) => void = () => undefined;

  beforeAll(() => {
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
      background = handler as (state: string) => void;
      return { remove: jest.fn() };
    });
  });
  beforeEach(() => {
    jest.useFakeTimers();
    useToastStore.setState({ current: null });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows a toast with Undo that lasts as long as the delay, and Undo cancels the send', async () => {
    const send = jest.fn().mockResolvedValue(null);
    const onUndo = jest.fn();
    holdSend(10, { send, onUndo });
    const toast = useToastStore.getState().current;
    expect(toast).toMatchObject({ message: 'Message will be sent', actionLabel: 'Undo', durationMs: 10_000 });
    toast?.onAction?.();
    expect(onUndo).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(send).not.toHaveBeenCalled();
  });

  it('says so when the message went out', async () => {
    holdSend(5, { send: () => Promise.resolve(null) });
    await jest.advanceTimersByTimeAsync(5_000);
    expect(useToastStore.getState().current?.message).toBe('Message sent');
  });

  it('sends held messages when the app goes to the background', async () => {
    const send = jest.fn().mockResolvedValue(null);
    holdSend(30, { send });
    background('inactive');
    expect(send).not.toHaveBeenCalled();
    background('background');
    await jest.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
