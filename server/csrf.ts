import { createHmac, timingSafeEqual } from 'node:crypto';

/** Per-session token the browser must echo in the X-CSRF-Token header on every state-changing request. */
export function csrfToken(secret: string, sessionId: string): string {
  return createHmac('sha256', secret).update(sessionId).digest('base64url');
}

export function isValidCsrfToken(secret: string, sessionId: string, candidate: string | undefined): boolean {
  if (candidate === undefined) return false;
  const expected = Buffer.from(csrfToken(secret, sessionId));
  const actual = Buffer.from(candidate);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
