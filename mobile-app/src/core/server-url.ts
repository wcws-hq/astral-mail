/**
 * The address of the Astral Mail server the app talks to. People type it on first launch; a build can carry a default
 * (EXPO_PUBLIC_SERVER_URL, see app.config.ts). Everything is https. Plain http is accepted only for a server on this
 * machine or on the emulator host alias, and only in development builds.
 */

export type ServerUrlProblem = 'empty' | 'invalid' | 'insecure';
export type ServerUrlResult = { ok: true; url: string } | { ok: false; problem: ServerUrlProblem };

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '10.0.2.2']);

export const SERVER_URL_MESSAGES: Record<ServerUrlProblem, string> = {
  empty: 'Enter the address of your mail server.',
  invalid: 'That does not look like a web address. Try something like mail.example.com.',
  insecure: 'The address must start with https. Plain http is only allowed for testing on this device.',
};

export function isLocalHost(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname.toLowerCase());
}

/**
 * Turns what a person typed into the server's origin. A missing scheme means https. Paths, queries and fragments are
 * dropped: the API lives at the root of the server.
 */
export function normalizeServerUrl(input: string, options: { allowInsecureLocal?: boolean } = {}): ServerUrlResult {
  const typed = input.trim();
  if (typed === '') return { ok: false, problem: 'empty' };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, problem: 'invalid' };
  }
  if (parsed.hostname === '' || parsed.username !== '' || parsed.password !== '')
    return { ok: false, problem: 'invalid' };
  if (parsed.protocol === 'https:') return { ok: true, url: parsed.origin };
  if (parsed.protocol === 'http:') {
    const allowed = (options.allowInsecureLocal ?? __DEV__) && isLocalHost(parsed.hostname);
    return allowed ? { ok: true, url: parsed.origin } : { ok: false, problem: 'insecure' };
  }
  return { ok: false, problem: 'invalid' };
}
