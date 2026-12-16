import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Dimensions,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/theme/provider';
import { radius, space } from '@/theme/tokens';
import { Text } from './text';

interface SheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  testID?: string;
}

const CLOSE_DISTANCE = 80;
const CLOSE_VELOCITY = 0.8;
const CLOSE_MS = 200;
/** Opens with a short, well damped spring: it settles without bouncing. */
const OPEN_SPRING = { damping: 30, stiffness: 320, mass: 0.9 } as const;
const BACK_SPRING = { damping: 28, stiffness: 400, mass: 0.8 } as const;

/** A bottom sheet: flat surface, hairline top edge, dragged down or tapped outside to close. Motion runs on the UI thread. */
export function Sheet({ visible, onClose, title, children, testID }: SheetProps) {
  const { palette, reduceMotion } = useTheme();
  const insets = useSafeAreaInsets();
  const [mounted, setMounted] = useState(visible);
  const offset = useSharedValue(Dimensions.get('window').height);
  const fade = useSharedValue(0);

  // Opening mounts at once (adjusting state while rendering, not in an effect); closing unmounts when the exit finishes.
  if (visible && !mounted) setMounted(true);

  useEffect(() => {
    const height = Dimensions.get('window').height;
    if (visible) {
      offset.set(reduceMotion ? 0 : height);
      fade.set(reduceMotion ? 1 : 0);
      if (!reduceMotion) {
        offset.set(withSpring(0, OPEN_SPRING));
        fade.set(withTiming(1, { duration: 200 }));
      }
      return undefined;
    }
    if (reduceMotion) {
      const timer = setTimeout(() => {
        setMounted(false);
      }, 0);
      return () => {
        clearTimeout(timer);
      };
    }
    offset.set(withTiming(height, { duration: CLOSE_MS, easing: Easing.in(Easing.cubic) }));
    fade.set(withTiming(0, { duration: CLOSE_MS }));
    const timer = setTimeout(() => {
      setMounted(false);
    }, CLOSE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [visible, reduceMotion, offset, fade]);

  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) => gesture.dy > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
        onPanResponderMove: (_event, gesture) => {
          if (gesture.dy > 0) offset.set(gesture.dy);
        },
        onPanResponderRelease: (_event, gesture) => {
          if (gesture.dy > CLOSE_DISTANCE || gesture.vy > CLOSE_VELOCITY) onClose();
          else offset.set(withSpring(0, BACK_SPRING));
        },
      }),
    [offset, onClose],
  );

  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: offset.get() }] }));
  const scrimStyle = useAnimatedStyle(() => ({ opacity: fade.get() }));

  if (!mounted) return null;
  return (
    <Modal
      transparent
      visible
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
      supportedOrientations={['portrait', 'landscape']}
    >
      <View style={styles.fill} accessibilityViewIsModal testID={testID}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: palette.scrim }, scrimStyle]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={StyleSheet.absoluteFill}
            onPress={onClose}
          />
        </Animated.View>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.end}
          pointerEvents="box-none"
        >
          <Animated.View
            style={[
              styles.sheet,
              {
                backgroundColor: palette.surface,
                borderColor: palette.border,
                paddingBottom: insets.bottom + space[3],
              },
              sheetStyle,
            ]}
          >
            <View
              {...pan.panHandlers}
              style={styles.handleArea}
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel="Drag down to close"
            >
              <View style={[styles.handle, { backgroundColor: palette.surface3 }]} />
            </View>
            {title ? (
              <Text variant="heading" style={styles.title} accessibilityRole="header">
                {title}
              </Text>
            ) : null}
            {children}
          </Animated.View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  end: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  sheet: {
    // On a tablet the sheet is a column in the middle, not a slab as wide as the screen.
    width: '100%',
    maxWidth: 560,
    maxHeight: '88%',
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  handleArea: { height: 28, alignItems: 'center', justifyContent: 'center' },
  handle: { width: 36, height: 4, borderRadius: 2 },
  title: { paddingHorizontal: space[4], paddingBottom: space[2] },
});
