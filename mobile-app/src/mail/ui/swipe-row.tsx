/**
 * Swipe actions on a list row. The whole gesture runs on the UI thread (a pan handler and Reanimated worklets), so the row
 * follows the finger frame by frame even while JavaScript is busy: it resists when there is nothing to do on that side, a
 * tick tells the person when letting go will do the action, and letting go either flies the row out of the screen (when the
 * action removes it, the list then closes the gap) or springs it back.
 */
import { memo, useLayoutEffect, useState, type ReactNode } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import * as Haptics from 'expo-haptics';
import Animated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  Extrapolation,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';
import { Icon, Text } from '@/ui';
import type { SwipeDirection, SwipeSpec } from './selection-model';

/** How far the row must travel before letting go does the action, in points. */
export const THRESHOLD = 96;
/** The width the action label and icon are laid out in. */
const PANEL = 96;
/** A fast flick does the action from this distance on, at this speed (points per second). */
const FLICK_DISTANCE = 40;
const FLICK_SPEED = 900;
const EXIT_MS = 170;
const RESIST = 0.14;

interface SwipeRowProps {
  /** Revealed when the row is dragged to the right. Null: nothing happens that way. */
  right: SwipeSpec | null;
  /** Revealed when the row is dragged to the left. */
  left: SwipeSpec | null;
  /** Whether the action takes the row out of the list. Those rows fly out; the others spring back. */
  rightRemoves: boolean;
  leftRemoves: boolean;
  enabled: boolean;
  /** Changes when the row shows another message (list rows are reused). */
  resetKey: string;
  /** Called when the swipe went through: `direction` is the way the finger moved. */
  onCommit: (direction: SwipeDirection) => void;
  children: ReactNode;
}

function tick(): void {
  void Haptics.selectionAsync();
}

function Panel({ spec, side, travel, armed, on }: PanelProps) {
  const { palette } = useTheme();
  const background = { accent: palette.accent, danger: palette.danger, neutral: palette.surface3 }[spec.tone];
  const color = spec.tone === 'neutral' ? palette.text : palette.onAccent;
  const sign = side === 'left' ? 1 : -1;
  const shell = useAnimatedStyle(() => ({ opacity: travel.get() * sign > 0 ? 1 : 0 }));
  const content = useAnimatedStyle(() => {
    const distance = Math.abs(travel.get());
    // Past the panel width the icon stays at the edge of the row instead of sitting still.
    const follow = Math.max(distance - PANEL, 0) * sign;
    return {
      opacity: interpolate(distance, [12, 56], [0, 1], Extrapolation.CLAMP),
      transform: [{ translateX: follow }, { scale: withSpring(armed.get() === sign ? 1.12 : 1, SPRING_POP) }],
    };
  });
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.panel,
        { backgroundColor: background, alignItems: side === 'left' ? 'flex-start' : 'flex-end' },
        shell,
      ]}
    >
      {on ? (
        <Animated.View style={[styles.content, content]}>
          <Icon name={spec.icon} size={22} color={color} />
          <Text variant="label" color={color}>
            {spec.label}
          </Text>
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

const SPRING_POP = { damping: 14, stiffness: 400, mass: 0.5 } as const;
const SPRING_BACK = { damping: 26, stiffness: 320, mass: 0.7 } as const;

interface PanelProps {
  spec: SwipeSpec;
  side: 'left' | 'right';
  travel: ReturnType<typeof useSharedValue<number>>;
  armed: ReturnType<typeof useSharedValue<number>>;
  on: boolean;
}

export const SwipeRow = memo(function SwipeRow({
  right,
  left,
  rightRemoves,
  leftRemoves,
  enabled,
  resetKey,
  onCommit,
  children,
}: SwipeRowProps) {
  const { reduceMotion } = useTheme();
  const [started, setStarted] = useState(false);
  const travel = useSharedValue(0);
  const width = useSharedValue(400);
  // 1 right swipe is armed, -1 left swipe is armed, 0 neither.
  const armed = useSharedValue(0);
  const hasRight = right !== null;
  const hasLeft = left !== null;

  // A recycled row starts in the middle again.
  useLayoutEffect(() => {
    travel.set(0);
    armed.set(0);
  }, [resetKey, travel, armed]);

  const pan = usePanGesture({
    enabled,
    activeOffsetX: [-12, 12],
    failOffsetY: [-14, 14],
    onActivate: () => {
      'worklet';
      scheduleOnRN(setStarted, true);
    },
    onUpdate: (event) => {
      'worklet';
      const x = event.translationX;
      const allowed = x > 0 ? hasRight : hasLeft;
      // Nothing to do on this side: the row only gives a little, like a rubber band.
      const next = allowed ? x : x * RESIST;
      travel.set(Math.max(-width.get(), Math.min(width.get(), next)));
      const sign = x > 0 ? 1 : -1;
      const now = allowed && Math.abs(next) >= THRESHOLD ? sign : 0;
      if (now !== armed.get()) {
        armed.set(now);
        if (now !== 0) scheduleOnRN(tick);
      }
    },
    onDeactivate: (event) => {
      'worklet';
      const x = travel.get();
      const sign = x > 0 ? 1 : -1;
      const allowed = sign > 0 ? hasRight : hasLeft;
      const flick = event.velocityX * sign > FLICK_SPEED && Math.abs(x) > FLICK_DISTANCE;
      const goes = allowed && (Math.abs(x) >= THRESHOLD || flick);
      armed.set(0);
      if (!goes) {
        travel.set(
          reduceMotion ? withTiming(0, { duration: 0 }) : withSpring(0, { ...SPRING_BACK, velocity: event.velocityX }),
        );
        return;
      }
      const direction: SwipeDirection = sign > 0 ? 'right' : 'left';
      const removes = sign > 0 ? rightRemoves : leftRemoves;
      if (!removes) {
        // The action changes the row in place (read, snooze): spring back and do it.
        travel.set(reduceMotion ? 0 : withSpring(0, SPRING_BACK));
        scheduleOnRN(onCommit, direction);
        return;
      }
      travel.set(
        withTiming(
          sign * width.get(),
          { duration: reduceMotion ? 0 : EXIT_MS, easing: Easing.out(Easing.cubic) },
          (finished) => {
            if (finished) scheduleOnRN(onCommit, direction);
          },
        ),
      );
    },
  });

  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: travel.get() }] }));
  const measure = (event: LayoutChangeEvent): void => {
    width.set(event.nativeEvent.layout.width);
  };

  return (
    <View onLayout={measure} style={styles.container}>
      {right ? <Panel spec={right} side="left" travel={travel} armed={armed} on={started} /> : null}
      {left ? <Panel spec={left} side="right" travel={travel} armed={armed} on={started} /> : null}
      <GestureDetector gesture={pan}>
        <Animated.View style={slide}>{children}</Animated.View>
      </GestureDetector>
    </View>
  );
});

const styles = StyleSheet.create({
  container: { overflow: 'hidden' },
  panel: { ...StyleSheet.absoluteFill, justifyContent: 'center' },
  content: { width: PANEL, alignItems: 'center', justifyContent: 'center', gap: space[1] },
});
