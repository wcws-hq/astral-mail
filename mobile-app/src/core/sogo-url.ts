/**
 * Paths of the server's SOGo proxy: /api/sogo/<user>/<segments>?<query>. `me` stands for the signed-in user, the server
 * swaps it for the real uid. Same shapes as web/js/core/api.js sogoUrl.
 */

const SOGO_PREFIX = '/api/sogo';
const SELF = 'me';

export type PathSegments = readonly (string | number)[] | string;
export type Query = Readonly<Record<string, string | number | boolean | null | undefined>>;

function encodePath(path: PathSegments): string {
  return Array.isArray(path) ? path.map((segment) => encodeURIComponent(String(segment))).join('/') : String(path);
}

export function queryString(query?: Query): string {
  if (!query) return '';
  const params: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null)
      params.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return params.length === 0 ? '' : `?${params.join('&')}`;
}

/** Path (no host) for a SOGo resource. `path` is either raw segments (each gets encoded) or an already encoded string. */
export function sogoPath(path: PathSegments, query?: Query, owner: string = SELF): string {
  return `${SOGO_PREFIX}/${encodeURIComponent(owner)}/${encodePath(path)}${queryString(query)}`;
}
