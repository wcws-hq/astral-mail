import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Dimensions, Easing, Keyboard, Platform, StyleSheet, View, type KeyboardEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/theme/provider';
import { HAIRLINE, space } from '@/theme/tokens';

interface KeyboardPinnedProps {
  /** The scrolling part: fills the space above the footer. */
  children: ReactNode;
  /** Stays directly above the keyboard (or above the home indicator when there is none). */
  footer: ReactNode;
  testID?: string;
}

const FALLBACK_MS = 220;

/**
 * Keeps a footer pinned above the keyboard. The footer sits flush with the bottom of its screen, so the keyboard covers
 * exactly its own height of it. That holds in a modal sheet on a phone too, which is where KeyboardAvoidingView fails:
 * it measures from the top of the sheet, which is not the top of the screen, and ends up short by that much. The padding
 * follows the keyboard's own animation time. A keyboard that is not docked at the bottom (floating on a tablet) covers
 * nothing of the footer.
 */
export function KeyboardPinned({ children, footer, testID }: KeyboardPinnedProps) {
  const { palette, reduceMotion } = useTheme();
  const insets = useSafeAreaInsets();
  const [overlap] = useState(() => new Animated.Value(0));

  useEffect(() => {
    const move = (event: KeyboardEvent, hidden: boolean): void => {
      const { height, screenY } = event.endCoordinates;
      const docked = Math.abs(screenY + height - Dimensions.get('screen').height) < 2;
      const next = hidden || !docked ? 0 : height;
      if (reduceMotion) {
        overlap.setValue(next);
        return;
      }
      Animated.timing(overlap, {
        toValue: next,
        duration: event.duration > 0 ? event.duration : FALLBACK_MS,
        easing: Easing.bezier(0.25, 0.1, 0.25, 1),
        // Padding is a layout property: the native driver cannot move it.
        useNativeDriver: false,
      }).start();
    };
    const subscriptions =
      Platform.OS === 'ios'
        ? [
            Keyboard.addListener('keyboardWillChangeFrame', (event) => {
              move(event, false);
            }),
          ]
        : [
            Keyboard.addListener('keyboardDidShow', (event) => {
              move(event, false);
            }),
            Keyboard.addListener('keyboardDidHide', (event) => {
              move(event, true);
            }),
          ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, [overlap, reduceMotion]);

  // The home indicator inset is not needed once the keyboard covers it.
  const span = Math.max(insets.bottom - space[1], 1);
  const dock = overlap.interpolate({
    inputRange: [0, span],
    outputRange: [Math.max(insets.bottom, space[1]), space[1]],
    extrapolate: 'clamp',
  });

  return (
    <View style={styles.fill} testID={testID}>
      <Animated.View style={[styles.fill, { paddingBottom: overlap }]}>
        <View style={styles.fill}>{children}</View>
        <Animated.View
          style={[styles.footer, { borderTopColor: palette.border, backgroundColor: palette.bg, paddingBottom: dock }]}
        >
          {footer}
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  footer: { borderTopWidth: HAIRLINE },
});
