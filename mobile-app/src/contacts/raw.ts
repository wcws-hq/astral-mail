/** Helpers for reading untyped SOGo JSON. */

export type Raw = Record<string, unknown>;

/** The value as an object, or an empty one. */
export function asRecord(value: unknown): Raw {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {};
}

/** The value when it is a string, else ''. */
export function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** The trimmed value when it is a string, else ''. */
export function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
