import { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { useTheme } from '@/theme/provider';

/** How long the small travel animations of the app take, in milliseconds. */
export const MOTION_MS = 180;

interface Motion {
  /** Pass to a Reanimated view's `entering`. Undefined when the OS asks for less motion. */
  entering: ReturnType<typeof FadeIn.duration> | undefined;
  exiting: ReturnType<typeof FadeOut.duration> | undefined;
  /** Pass to `layout`: siblings glide to their new place instead of jumping. */
  layout: ReturnType<typeof LinearTransition.duration> | undefined;
}

const MOVING: Motion = {
  entering: FadeIn.duration(MOTION_MS),
  exiting: FadeOut.duration(MOTION_MS / 1.5),
  layout: LinearTransition.duration(MOTION_MS),
};
const STILL: Motion = { entering: undefined, exiting: undefined, layout: undefined };

/** The layout animations of a view that appears, disappears or moves. Nothing travels when reduce motion is on. */
export function useMotion(): Motion {
  return useTheme().reduceMotion ? STILL : MOVING;
}
