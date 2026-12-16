/** DOM-free async helpers: a short-lived in-memory cache and a bounded parallel map. */

/**
 * Keeps results for `ttlMs` and shares one in-flight request between callers that ask for the same key.
 * Failures are never stored.
 * @param {number} ttlMs
 * @param {() => number} [now]
 */
export function createCache(ttlMs, now = Date.now) {
  const done = new Map();
  const pending = new Map();
  return {
    /** Cached value and when it was loaded, or undefined when missing or expired. */
    peek(key) {
      const entry = done.get(key);
      if (!entry) return undefined;
      if (now() - entry.at >= ttlMs) {
        done.delete(key);
        return undefined;
      }
      return entry;
    },
    /**
     * @template T
     * @param {string} key
     * @param {() => Promise<T>} loader
     * @param {{force?: boolean}} [options]
     * @returns {Promise<{value: T, at: number}>}
     */
    async load(key, loader, { force = false } = {}) {
      if (!force) {
        const hit = this.peek(key);
        if (hit) return hit;
        const running = pending.get(key);
        if (running) return running;
      }
      const run = (async () => {
        const value = await loader();
        const entry = { value, at: now() };
        done.set(key, entry);
        return entry;
      })();
      pending.set(key, run);
      try {
        return await run;
      } finally {
        if (pending.get(key) === run) pending.delete(key);
      }
    },
    clear() {
      done.clear();
      pending.clear();
    },
  };
}

/**
 * Runs `task` over `items` with at most `limit` in flight and resolves to the results in order. The first failure
 * rejects the whole call and stops starting new work.
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} task
 * @returns {Promise<R[]>}
 */
export async function mapLimit(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next;
      next += 1;
      try {
        results[index] = await task(items[index], index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return results;
}
