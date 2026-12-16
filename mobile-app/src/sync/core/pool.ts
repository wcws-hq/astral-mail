/**
 * Runs `work` for every item with at most `limit` in flight. `work` must handle its own failures. No new item starts
 * once `stop()` is true.
 */
export async function forEachLimited<I>(
  items: readonly I[],
  limit: number,
  work: (item: I) => Promise<void>,
  stop: () => boolean,
): Promise<void> {
  const iterator = items[Symbol.iterator]();
  const worker = async (): Promise<void> => {
    for (let step = iterator.next(); step.done !== true && !stop(); step = iterator.next()) {
      await work(step.value);
    }
  };
  const workers = Math.max(1, Math.min(Math.floor(limit), items.length));
  await Promise.all(Array.from({ length: workers }, worker));
}
