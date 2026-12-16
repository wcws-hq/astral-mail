/**
 * The session cookie, handled by hand. React Native's native cookie jars differ between iOS and Android and cannot be
 * wiped on demand, so requests go out with credentials omitted and carry an explicit Cookie header instead. The server
 * sets one cookie (`__Host-wm_sid` over https, `wm_sid` on plain http during development); this jar keeps whatever the
 * server sets for it and drops what it clears.
 */

export interface SetCookie {
  name: string;
  value: string;
  /** True when the server is clearing the cookie (empty value, Max-Age 0 or an Expires in the past). */
  expired: boolean;
}

/** A comma that starts the next cookie: what follows is name=. The comma in "Expires=Sun, 16 Nov ..." is followed by a number and a space, so it never matches. */
const COOKIE_BOUNDARY = /,\s*(?=[^\s;,=]+=)/;
const EXPIRES_ATTRIBUTE = /^expires=(.*)$/i;
const MAX_AGE_ATTRIBUTE = /^max-age=(-?\d+)$/i;

/**
 * Reads one or several Set-Cookie headers as React Native hands them over: a single string with the headers joined by
 * commas.
 */
export function parseSetCookies(header: string | null | undefined, now: number = Date.now()): SetCookie[] {
  if (header === null || header === undefined || header.trim() === '') return [];
  const cookies: SetCookie[] = [];
  for (const raw of header.split(COOKIE_BOUNDARY)) {
    const [pair = '', ...attributes] = raw.split(';').map((part) => part.trim());
    const equals = pair.indexOf('=');
    if (equals <= 0) continue;
    const name = pair.slice(0, equals).trim();
    const value = pair.slice(equals + 1).trim();
    let expired = value === '';
    for (const attribute of attributes) {
      const maxAge = MAX_AGE_ATTRIBUTE.exec(attribute);
      if (maxAge && Number(maxAge[1]) <= 0) expired = true;
      const expires = EXPIRES_ATTRIBUTE.exec(attribute);
      if (expires) {
        const at = Date.parse(expires[1] ?? '');
        if (!Number.isNaN(at) && at <= now) expired = true;
      }
    }
    cookies.push({ name, value, expired });
  }
  return cookies;
}

/** In-memory cookie jar for one server. */
export class CookieJar {
  private readonly cookies = new Map<string, string>();

  /** Applies a Set-Cookie header. Returns true when the jar changed. */
  apply(header: string | null | undefined): boolean {
    let changed = false;
    for (const cookie of parseSetCookies(header)) {
      if (cookie.expired) {
        changed = this.cookies.delete(cookie.name) || changed;
      } else if (this.cookies.get(cookie.name) !== cookie.value) {
        this.cookies.set(cookie.name, cookie.value);
        changed = true;
      }
    }
    return changed;
  }

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  isEmpty(): boolean {
    return this.cookies.size === 0;
  }

  clear(): void {
    this.cookies.clear();
  }

  /** Restores a header written by header(). */
  load(header: string): void {
    this.cookies.clear();
    for (const part of header.split(';')) {
      const equals = part.indexOf('=');
      if (equals > 0) this.cookies.set(part.slice(0, equals).trim(), part.slice(equals + 1).trim());
    }
  }
}
