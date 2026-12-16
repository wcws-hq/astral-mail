import { usePreventRemove } from 'expo-router';
import { useRef, useState } from 'react';

export interface DiscardGuard {
  /** A way out was tried while there are unsaved changes: ask the person. */
  asking: boolean;
  /** Leave and lose the changes. */
  discard: () => void;
  /** Stay and keep editing. */
  keep: () => void;
  /** Call right before leaving on purpose (after a save), so nothing is asked. */
  allowLeave: () => void;
}

/**
 * Stops the screen from closing while `dirty`: the Cancel button, the swipe down of a modal and the Android back key all
 * arrive as one blocked navigation, which is held until the person decides.
 */
export function useDiscardGuard(dirty: boolean): DiscardGuard {
  const [asking, setAsking] = useState(false);
  const blocked = useRef<(() => void) | null>(null);
  const allowLeave = usePreventRemove(dirty, ({ repeat }) => {
    blocked.current = repeat;
    setAsking(true);
  });
  return {
    asking,
    discard: () => {
      allowLeave();
      setAsking(false);
      blocked.current?.();
      blocked.current = null;
    },
    keep: () => {
      setAsking(false);
      blocked.current = null;
    },
    allowLeave,
  };
}
