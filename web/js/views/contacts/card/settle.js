/** DOM-free helper: runs a task over items with a few in flight and reports every outcome, like Promise.allSettled. */

/**
 * @template T, R
 * @param {T[]} items
 * @param {number} limit most tasks in flight at once
 * @param {(item: T, index: number) => Promise<R>} task
 * @returns {Promise<PromiseSettledResult<R>[]>} one result per item, in order; a failing task never stops the others
 */
export async function settleLimit(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      [results[index]] = await Promise.allSettled([task(items[index], index)]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return results;
}
