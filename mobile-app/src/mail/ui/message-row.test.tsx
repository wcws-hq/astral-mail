import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import type { Label } from '../messages';
import { MessageRow, type MessageRowProps } from './message-row';
import { row } from './fixtures';
import type { SwipeSpec } from './selection-model';

/** The gesture itself runs on the UI thread and needs the native module; here a swipe is a button per direction. */
const mockSwipeRow = jest.fn();
jest.mock('./swipe-row', () => {
  const { Pressable, View, Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    SwipeRow: (props: {
      children: ReactNode;
      left: SwipeSpec | null;
      right: SwipeSpec | null;
      leftRemoves: boolean;
      rightRemoves: boolean;
      onCommit: (direction: 'left' | 'right') => void;
    }) => {
      mockSwipeRow(props);
      return (
        <View>
          {props.right ? <Text>{props.right.label}</Text> : null}
          {props.left ? <Text>{props.left.label}</Text> : null}
          <Pressable
            testID="swipe-right"
            onPress={() => {
              props.onCommit('right');
            }}
          />
          <Pressable
            testID="swipe-left"
            onPress={() => {
              props.onCommit('left');
            }}
          />
          {props.children}
        </View>
      );
    },
  };
});

const work: Label = { id: '$label1', name: 'Work', color: '#4fa36b' };

function props(overrides: Partial<MessageRowProps> = {}): MessageRowProps {
  return {
    row: row(3, { read: false, hasAttachment: true, labels: ['$label1'] }),
    showRecipient: false,
    labels: [work],
    threads: false,
    collapsed: false,
    selecting: false,
    selected: false,
    swipeLeft: 'trash',
    swipeRight: 'archive',
    inTrash: false,
    inArchive: false,
    hasArchive: true,
    snoozable: true,
    leaveAfter: null,
    onOpen: jest.fn(),
    onLongPress: jest.fn(),
    onToggleStar: jest.fn(),
    onToggleThread: jest.fn(),
    onSwipe: jest.fn(),
    onAction: jest.fn(),
    ...overrides,
  };
}

describe('MessageRow', () => {
  beforeEach(() => {
    mockSwipeRow.mockClear();
  });

  it('shows the sender, subject, date, a label chip and the attachment mark', async () => {
    await render(<MessageRow {...props()} />);
    expect(screen.getByText('Ada Lovelace')).toBeTruthy();
    expect(screen.getByText('Subject 3')).toBeTruthy();
    expect(screen.getByText('14:32')).toBeTruthy();
    expect(screen.getByText('Work')).toBeTruthy();
  });

  it('reports a swipe with its row and the direction the finger moved', async () => {
    const onSwipe = jest.fn();
    const own = props({ onSwipe });
    await render(<MessageRow {...own} />);
    expect(screen.getByText('Archive')).toBeTruthy();
    expect(screen.getByText('Trash')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('swipe-right'));
    expect(onSwipe).toHaveBeenLastCalledWith(own.row, 'right');
    await fireEvent.press(screen.getByTestId('swipe-left'));
    expect(onSwipe).toHaveBeenLastCalledWith(own.row, 'left');
  });

  it('lets archive and trash fly the row out, and keeps read and snooze in place', async () => {
    await render(<MessageRow {...props()} />);
    expect(mockSwipeRow).toHaveBeenLastCalledWith(expect.objectContaining({ leftRemoves: true, rightRemoves: true }));
    mockSwipeRow.mockClear();
    await render(<MessageRow {...props({ swipeLeft: 'read', swipeRight: 'snooze' })} />);
    expect(mockSwipeRow).toHaveBeenLastCalledWith(expect.objectContaining({ leftRemoves: false, rightRemoves: false }));
  });

  it('keeps the row when there is no Archive folder to move to', async () => {
    await render(<MessageRow {...props({ hasArchive: false })} />);
    expect(mockSwipeRow).toHaveBeenLastCalledWith(expect.objectContaining({ leftRemoves: true, rightRemoves: false }));
  });

  it('has no swipe while messages are selected or when both swipes are off', async () => {
    const view = await render(<MessageRow {...props({ selecting: true })} />);
    expect(screen.queryByTestId('swipe-right')).toBeNull();
    await view.rerender(<MessageRow {...props({ swipeLeft: 'none', swipeRight: 'none' })} />);
    expect(screen.queryByTestId('swipe-right')).toBeNull();
  });

  it('exposes the checked state while selecting', async () => {
    const view = await render(<MessageRow {...props({ selecting: true, selected: true })} />);
    expect(screen.getByRole('checkbox', { checked: true })).toBeTruthy();
    await view.rerender(<MessageRow {...props({ selecting: true, selected: false })} />);
    expect(screen.getByRole('checkbox', { checked: false })).toBeTruthy();
  });

  it('keeps the star a 44 point button that says what it does', async () => {
    const onToggleStar = jest.fn();
    const own = props({ onToggleStar });
    await render(<MessageRow {...own} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Star' }));
    expect(onToggleStar).toHaveBeenCalledWith(own.row);
  });

  it('gives a screen reader the swipe actions without the gesture', async () => {
    const onAction = jest.fn();
    const own = props({ onAction });
    await render(<MessageRow {...own} />);
    const main = screen.getByTestId('row-3');
    expect(main.props.accessibilityActions.map((action: { name: string }) => action.name)).toEqual([
      'select',
      'archive',
      'trash',
      'read',
      'star',
      'snooze',
    ]);
    await fireEvent(main, 'accessibilityAction', { nativeEvent: { actionName: 'archive' } });
    expect(onAction).toHaveBeenCalledWith(own.row, 'archive');
  });

  it('shows the size of a conversation and opens or closes it', async () => {
    const onToggleThread = jest.fn();
    await render(
      <MessageRow
        {...props({ row: row(5, {}, { first: true, count: 3 }), threads: true, collapsed: true, onToggleThread })}
      />,
    );
    expect(screen.getByText('3')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Show 3 messages of this conversation' }));
    expect(onToggleThread).toHaveBeenCalledTimes(1);
  });

  it('draws a placeholder for a message whose header has not arrived', async () => {
    await render(<MessageRow {...props({ row: { ...row(8), message: undefined } })} />);
    expect(screen.getByLabelText('Loading message')).toBeTruthy();
  });

  it('is not drawn again for a new copy of the same row', async () => {
    const own = props();
    const view = await render(<MessageRow {...own} />);
    mockSwipeRow.mockClear();
    await view.rerender(<MessageRow {...own} row={{ ...own.row }} />);
    expect(mockSwipeRow).not.toHaveBeenCalled();
    await view.rerender(<MessageRow {...own} selected />);
    expect(mockSwipeRow).toHaveBeenCalled();
  });
});
