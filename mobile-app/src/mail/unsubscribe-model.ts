/**
 * What the unsubscribe feature needs without a browser, DOM-free: the senders this person has unsubscribed from (so the
 * message view can say "You unsubscribed on <date>"), the bulk mail hint, and the composer link for a mailto: method.
 * The list is stored in settings.AstralMail.unsubscribed, newest first, capped, each entry
 * {email, at, how}: the sender address (lower case), the time in milliseconds, and how it was done.
 */

export const UNSUBSCRIBED_PATH = 'unsubscribed';
export const MAX_UNSUBSCRIBED = 200;
/** One-click POST by the server, a mailto message the person sent, or the sender's page the person opened. */
export const HOW = ['one-click', 'email', 'web'] as const;

export type UnsubscribeHow = (typeof HOW)[number];

export interface UnsubscribedEntry {
  email: string;
  at: number;
  how: UnsubscribeHow;
}

const isHow = (value: unknown): value is UnsubscribeHow => (HOW as readonly unknown[]).includes(value);
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The list as stored, with entries that do not fit the shape dropped and duplicates (same address) merged, newest kept. */
export function normalizeUnsubscribed(raw: unknown): UnsubscribedEntry[] {
  if (!Array.isArray(raw)) return [];
  const valid: UnsubscribedEntry[] = [];
  for (const entry of raw as unknown[]) {
    if (
      !isRecord(entry) ||
      typeof entry.email !== 'string' ||
      typeof entry.at !== 'number' ||
      !Number.isFinite(entry.at) ||
      !isHow(entry.how)
    )
      continue;
    const email = entry.email.trim().toLowerCase();
    if (EMAIL.test(email)) valid.push({ email, at: Math.trunc(entry.at), how: entry.how });
  }
  const seen = new Set<string>();
  return valid
    .sort((a, b) => b.at - a.at)
    .filter((entry) => !seen.has(entry.email) && seen.add(entry.email))
    .slice(0, MAX_UNSUBSCRIBED);
}

/** The list with `email` added (or moved to the front with the new time), capped. Returns a new list. */
export function rememberUnsubscribed(
  list: UnsubscribedEntry[],
  { email, how, at }: { email: string; how: string; at: number },
): UnsubscribedEntry[] {
  const key = String(email).trim().toLowerCase();
  if (!EMAIL.test(key) || !isHow(how)) return list;
  return [{ email: key, at, how }, ...list.filter((entry) => entry.email !== key)].slice(0, MAX_UNSUBSCRIBED);
}

/** The entry for a sender address, or undefined. */
export function findUnsubscribed(list: UnsubscribedEntry[], email: unknown): UnsubscribedEntry | undefined {
  const key = String(email ?? '')
    .trim()
    .toLowerCase();
  return key === '' ? undefined : list.find((entry) => entry.email === key);
}

/** Words that mark a bulk mailing in the languages people most often receive them in. */
const UNSUBSCRIBE_WORDS =
  /unsubscri|opt[\s-]?out|manage (?:your )?(?:email )?(?:preferences|subscription)|abmelden|austragen|d[eé]sinscri|d[eé]sabonn|darse de baja|cancelar (?:la )?suscripci|annulla (?:l')?iscrizione|disiscri|uitschrijven|afmelden|avsluta prenumeration|wypisz|odhl[aá]sit/i;

/**
 * True when a message looks like bulk mail: it carries trackers or mentions unsubscribing. Only then is the message
 * source fetched on its own to look for the List-Unsubscribe header; for other mail it waits for the menu.
 * `bodies` are the parts from collectParts(), `scan` the tracker analysis.
 */
export function looksLikeBulkMail(
  bodies: { html: string }[],
  scan: { pixels: unknown[]; clicks: unknown[]; extraPixels: number },
): boolean {
  return (
    scan.pixels.length + scan.extraPixels + scan.clicks.length > 0 ||
    bodies.some((body) => UNSUBSCRIBE_WORDS.test(String(body.html)))
  );
}

/** Compose URL query for an unsubscribe mailto: the composer reads to, cc, subject and body (compose-model mailtoPrefill). */
export function composeQuery(mailto: { to: string[]; cc: string[]; subject: string; body: string }): string {
  const params = new URLSearchParams({ to: mailto.to.join(',') });
  if (mailto.cc.length > 0) params.set('cc', mailto.cc.join(','));
  if (mailto.subject !== '') params.set('subject', mailto.subject);
  if (mailto.body !== '') params.set('body', mailto.body);
  return params.toString();
}

/** What the banner says about a remembered sender. */
export function rememberedText(entry: Pick<UnsubscribedEntry, 'how'>, name: string, date: string): string {
  if (entry.how === 'one-click') return `You unsubscribed on ${date}. ${name} may keep sending for a few days.`;
  if (entry.how === 'email') return `You started unsubscribing from ${name} by email on ${date}.`;
  return `You opened the unsubscribe page of ${name} on ${date}.`;
}
