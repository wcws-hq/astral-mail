import { useCallback } from 'react';
import { useTheme } from '@/theme/provider';
import { messageKey, type MessageItem } from '../actions';
import { beginRemoval } from './removal';

/**
 * Takes messages out of the lists with an Undo toast: `commit` runs when Undo is not used. Several messages leave one
 * after the other, unless the OS asks for less motion.
 */
export function useRemoval(): (items: readonly MessageItem[], message: string, commit: () => Promise<boolean>) => void {
  const { reduceMotion } = useTheme();
  return useCallback(
    (items, message, commit) => {
      beginRemoval({ keys: items.map(messageKey), message, commit, stagger: items.length > 1, still: reduceMotion });
    },
    [reduceMotion],
  );
}
