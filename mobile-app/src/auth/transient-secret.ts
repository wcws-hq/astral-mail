/**
 * Holds the mailbox password in memory for the few minutes between signing in and the "make signing in easier" screen,
 * which may need it to add a passkey or to save it behind Face ID (only if the person chooses to). It is never written
 * anywhere, never put in a store that persists or reaches a log, and it is dropped as soon as the screen is left.
 */
const HOLD_MS = 5 * 60 * 1000;

let held: { username: string; password: string } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

export function holdSecret(username: string, password: string): void {
  clearSecret();
  held = { username, password };
  timer = setTimeout(clearSecret, HOLD_MS);
}

export function peekSecret(): { username: string; password: string } | null {
  return held;
}

export function clearSecret(): void {
  held = null;
  if (timer !== null) clearTimeout(timer);
  timer = null;
}
