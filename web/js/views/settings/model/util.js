/** Small DOM-free helpers shared by the settings models. */

const EMAIL_PATTERN = /^[^\s@,;<>()[\]]+@[^\s@,;<>()[\]]+\.[^\s@,;<>()[\]]+$/;

/** Deep copy of JSON-compatible data. */
export function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/** SOGo stores flags as 0/1, true/false or the strings "0"/"1". */
export function truthy(value) {
  if (typeof value === 'string') return value !== '' && value !== '0' && value.toLowerCase() !== 'false';
  return Boolean(value);
}

/** Flag value in the form SOGo's own UI writes (ng-true-value="1" / ng-false-value="0"). */
export function flag(value) {
  return value ? 1 : 0;
}

/** parseInt that falls back to `fallback` for anything that is not a number. */
export function toInt(value, fallback = 0) {
  const number = Number.parseInt(String(value), 10);
  return Number.isNaN(number) ? fallback : number;
}

export function isEmail(value) {
  return EMAIL_PATTERN.test(String(value ?? '').trim());
}

/** Splits "a@b.c, d@e.f" (also ; and whitespace) into trimmed non-empty parts. */
export function splitAddresses(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value !== 'string') return [];
  return value
    .split(/[\s,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Removes duplicates, keeping the first occurrence (case-insensitive). */
export function uniqueAddresses(list) {
  const seen = new Set();
  return list.filter((item) => {
    const key = item.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Reads "a.b.c" from an object; arrays are addressed by numeric segments. */
export function getPath(target, path) {
  let current = target;
  for (const key of path.split('.')) {
    if (current === null || current === undefined) return undefined;
    current = current[key];
  }
  return current;
}

/** Writes "a.b.c", creating intermediate objects. */
export function setPath(target, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  let current = target;
  for (const key of keys) {
    if (current[key] === null || typeof current[key] !== 'object') current[key] = {};
    current = current[key];
  }
  current[last] = value;
}
