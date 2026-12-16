import { useEffect, type ReactNode } from 'react';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { ROW_EXIT_MS } from './removal';

const TRAVEL = 36;

interface RowExitProps {
  /** Null while the row stays. A number starts the row leaving after that many milliseconds (rows of a bulk action leave in turn). */
  leaveAfter: number | null;
  children: ReactNode;
}

/** The row slides a little to the side and fades, on the UI thread. It comes back if the removal is undone. */
export function RowExit({ leaveAfter, children }: RowExitProps) {
  const gone = useSharedValue(0);
  useEffect(() => {
    gone.set(
      leaveAfter === null
        ? withTiming(0, { duration: ROW_EXIT_MS })
        : withDelay(leaveAfter, withTiming(1, { duration: ROW_EXIT_MS, easing: Easing.out(Easing.cubic) })),
    );
  }, [leaveAfter, gone]);
  const style = useAnimatedStyle(() => ({
    opacity: 1 - gone.get(),
    transform: [{ translateX: -TRAVEL * gone.get() }],
  }));
  return <Animated.View style={style}>{children}</Animated.View>;
}
