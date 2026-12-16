/** A horizontal swipe that steps a period forward or back, with a short slide-in of the new period unless the OS asks for less motion. */
import { useMemo, useState } from 'react';
import { Animated, PanResponder } from 'react-native';
import { useTheme } from '@/theme/provider';

/** Movement before a drag counts as a swipe, and how much more sideways than up or down it must be. */
const SWIPE_START = 16;
const DOMINANCE = 1.6;
const SWIPE_DISTANCE = 56;
const SWIPE_VELOCITY = 0.5;
const SLIDE = 28;
const SLIDE_MS = 180;
const DIM = 0.4;

/** `onStep` should keep its identity between renders (useCallback), or the gesture is rebuilt on each one. */
export function useSwipeStep(onStep: (direction: -1 | 1) => void) {
  const { reduceMotion } = useTheme();
  const [slide] = useState(() => new Animated.Value(0));
  const [fade] = useState(() => new Animated.Value(1));
  const responder = useMemo(
    () =>
      PanResponder.create({
        // Capture, so a swipe over an event or a day still steps, while a vertical drag is left to the scroll view.
        onMoveShouldSetPanResponderCapture: (_event, gesture) =>
          Math.abs(gesture.dx) > SWIPE_START && Math.abs(gesture.dx) > Math.abs(gesture.dy) * DOMINANCE,
        onPanResponderRelease: (_event, gesture) => {
          if (Math.abs(gesture.dx) < SWIPE_DISTANCE && Math.abs(gesture.vx) < SWIPE_VELOCITY) return;
          const direction = gesture.dx < 0 ? 1 : -1;
          onStep(direction);
          if (reduceMotion) return;
          slide.setValue(direction * SLIDE);
          fade.setValue(DIM);
          Animated.parallel([
            Animated.timing(slide, { toValue: 0, duration: SLIDE_MS, useNativeDriver: true }),
            Animated.timing(fade, { toValue: 1, duration: SLIDE_MS, useNativeDriver: true }),
          ]).start();
        },
      }),
    [onStep, reduceMotion, slide, fade],
  );

  return { handlers: responder.panHandlers, style: { opacity: fade, transform: [{ translateX: slide }] } };
}
