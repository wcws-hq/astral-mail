/** Waiting for a condition instead of sleeping. */

/**
 * Calls `check` until it returns something truthy and resolves to that value. Rejects with `message` (and the last value
 * or error seen) after `timeout` milliseconds. An error thrown by `check` counts as "not yet" unless it is the last one.
 * @template T
 * @param {() => T | Promise<T>} check
 * @param {{timeout?: number, interval?: number, message?: string}} [options]
 * @returns {Promise<NonNullable<T>>}
 */
export async function until(check, { timeout = 10_000, interval = 100, message = 'condition was not met' } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  for (;;) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  const detail = last instanceof Error ? last.message : JSON.stringify(last);
  throw new Error(`${message} within ${timeout} ms (last: ${detail})`, last instanceof Error ? { cause: last } : undefined);
}
