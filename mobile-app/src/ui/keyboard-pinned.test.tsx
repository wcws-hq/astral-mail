import { act, render, screen } from '@testing-library/react-native';
import { Dimensions, Keyboard, StyleSheet, Text } from 'react-native';
import { KeyboardPinned } from './keyboard-pinned';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);

type Listener = (event: { endCoordinates: { height: number; screenY: number }; duration: number }) => void;
let listeners: Record<string, Listener> = {};

beforeEach(() => {
  jest.useFakeTimers();
  listeners = {};
  jest.spyOn(Keyboard, 'addListener').mockImplementation((name, listener) => {
    listeners[name] = listener as Listener;
    return { remove: jest.fn() };
  });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const SCREEN = Dimensions.get('screen').height;

async function show(height: number, screenY = SCREEN - height): Promise<void> {
  await act(async () => {
    listeners.keyboardWillChangeFrame?.({ endCoordinates: { height, screenY }, duration: 250 });
    await jest.advanceTimersByTimeAsync(300);
  });
}

function padding(): number {
  const lifted = screen.getByTestId('pinned').children[0] as unknown as { props: { style: unknown } };
  const flat = StyleSheet.flatten(lifted.props.style as never) as { paddingBottom: number };
  return flat.paddingBottom;
}

describe('KeyboardPinned', () => {
  it('draws the content and the footer', async () => {
    await render(
      <KeyboardPinned footer={<Text>tools</Text>} testID="pinned">
        <Text>body</Text>
      </KeyboardPinned>,
    );
    expect(screen.getByText('body')).toBeTruthy();
    expect(screen.getByText('tools')).toBeTruthy();
    expect(padding()).toBe(0);
  });

  it('lifts the footer by the height of a docked keyboard and drops it when the keyboard goes', async () => {
    await render(
      <KeyboardPinned footer={<Text>tools</Text>} testID="pinned">
        <Text>body</Text>
      </KeyboardPinned>,
    );
    await show(300);
    expect(padding()).toBe(300);
    await show(0, SCREEN);
    expect(padding()).toBe(0);
  });

  it('ignores a keyboard that floats and covers nothing at the bottom', async () => {
    await render(
      <KeyboardPinned footer={<Text>tools</Text>} testID="pinned">
        <Text>body</Text>
      </KeyboardPinned>,
    );
    await show(300, 200);
    expect(padding()).toBe(0);
  });
});
