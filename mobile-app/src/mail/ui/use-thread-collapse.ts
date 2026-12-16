import { useCallback, useRef, useState } from 'react';
import type { ListRow } from '../message-list';
import { toggleKey } from './selection-model';

export interface ThreadCollapse {
  /** Root uids (as text) of the conversations that show only their first message. */
  collapsed: ReadonlySet<string>;
  /** Collapses the conversations that have not been seen yet in the list named by `scope`; a new scope starts afresh. */
  seed: (rows: readonly ListRow[], scope: string) => void;
  toggle: (uid: number) => void;
}

/** Conversations start collapsed; the person opens one with its count. The state lives only as long as the screen. */
export function useThreadCollapse(): ThreadCollapse {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const seen = useRef(new Set<string>());
  const scope = useRef('');

  const seed = useCallback((rows: readonly ListRow[], next: string) => {
    if (scope.current !== next) {
      scope.current = next;
      seen.current = new Set();
      setCollapsed(new Set());
    }
    const fresh = rows
      .filter((row) => row.entry.first && row.entry.count > 1 && !seen.current.has(String(row.entry.uid)))
      .map((row) => String(row.entry.uid));
    if (fresh.length === 0) return;
    for (const uid of fresh) seen.current.add(uid);
    setCollapsed((previous) => new Set([...previous, ...fresh]));
  }, []);

  const toggle = useCallback((uid: number) => {
    setCollapsed((previous) => toggleKey(previous, String(uid)));
  }, []);

  return { collapsed, seed, toggle };
}
