/** Content identity. Two items are the same when their stable JSON is the same, whatever order the keys came in. */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

/**
 * JSON with object keys sorted at every depth. A key whose value is undefined is left out (as JSON.stringify does for
 * objects); an undefined array entry becomes null.
 */
export function stableStringify(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(record).sort()) {
    const entry = record[key];
    if (entry !== undefined) parts.push(`${JSON.stringify(key)}:${stableStringify(entry)}`);
  }
  return `{${parts.join(',')}}`;
}

/** SHA-256 of the stable JSON, in lower case hex. */
export function fingerprint(value: unknown): string {
  return bytesToHex(sha256(utf8ToBytes(stableStringify(value))));
}
