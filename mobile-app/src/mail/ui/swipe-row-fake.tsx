/** Stands in for the swipe gesture in tests (it needs the native UI runtime): one button per direction commits a swipe. */
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import type { SwipeDirection, SwipeSpec } from './selection-model';

interface FakeProps {
  children: ReactNode;
  left: SwipeSpec | null;
  right: SwipeSpec | null;
  onCommit: (direction: SwipeDirection) => void;
}

export function SwipeRow({ children, onCommit }: FakeProps) {
  return (
    <View>
      <Pressable
        testID="swipe-right"
        onPress={() => {
          onCommit('right');
        }}
      />
      <Pressable
        testID="swipe-left"
        onPress={() => {
          onCommit('left');
        }}
      />
      {children}
    </View>
  );
}
