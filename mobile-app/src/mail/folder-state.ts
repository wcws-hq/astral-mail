/** Which folders of the tree are open, kept on the device. */
import { create } from 'zustand';
import { KV_KEYS, kv } from '@/core/kv';

const KEY = `${KV_KEYS.preferences}.expanded`;

interface FolderState {
  expanded: ReadonlySet<string>;
  toggle: (id: string) => void;
  expand: (ids: string[]) => void;
}

export const useFolderState = create<FolderState>((set, get) => ({
  expanded: new Set(kv.getJson<string[]>(KEY, [])),
  toggle: (id) => {
    const next = new Set(get().expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    kv.setJson(KEY, [...next]);
    set({ expanded: next });
  },
  expand: (ids) => {
    const next = new Set([...get().expanded, ...ids]);
    kv.setJson(KEY, [...next]);
    set({ expanded: next });
  },
}));
