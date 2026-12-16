/** The same contract as the IndexedDB backend, in memory. Like IndexedDB it holds the CryptoKey objects themselves. */
export function memoryBackend() {
  const keys = new Map();
  const meta = new Map();
  const records = new Map();
  return {
    keys,
    meta,
    records,
    getKeys: async (userId) => keys.get(userId),
    putKeys: async (userId, value) => void keys.set(userId, value),
    getMeta: async (userId) => meta.get(userId),
    getRecord: async (id) => records.get(id),
    commit: async ({ userId, entries, puts, deletes }) => {
      for (const [id, record] of puts) records.set(id, record);
      for (const id of deletes) records.delete(id);
      meta.set(userId, entries);
    },
    clearAll: async () => {
      keys.clear();
      meta.clear();
      records.clear();
    },
  };
}
