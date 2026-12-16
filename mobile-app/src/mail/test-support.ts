/** Narrows a lookup result in a test: fails with a clear message instead of an optional chain hiding a missing item. */
export function must<T>(value: T | null | undefined, what = 'value'): T {
  if (value === undefined || value === null) throw new Error(`expected ${what} to exist`);
  return value;
}
