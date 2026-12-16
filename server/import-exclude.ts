/**
 * The folders an import leaves out, written the way mailcow's sync job wants them: one regular expression for imapsync's
 * --exclude, which imapsync matches (unanchored, `grep { /$exclude/ }` in its source) against every folder name as the server
 * lists it. Each name is escaped and anchored, so "Archive" never also leaves out "Archive/2020" or "My Archive".
 *
 * mailcow checks the pattern in PHP as `preg_match("/" . $exclude . "/", ...)` (functions.mailbox.inc.php, 2026-10; the
 * Imapsync JobService of 2026-11 does the same), so a slash has to be escaped too, and keeps at most 500 characters
 * (`exclude VARCHAR(500)` in init_db.inc.php). The pattern is built here from folder names the server itself listed; a pattern
 * written by the browser is never passed on.
 */

/** The size of mailcow's `exclude` column. */
export const MAX_EXCLUDE_CHARS = 500;
const REGEX_SPECIAL = /[\\^$.|?*+()[\]{}/]/g;
// eslint-disable-next-line no-control-regex -- control characters are exactly what a folder name here must not have
const CONTROL = /[\u0000-\u001f\u007f]/;

/** One folder name as a pattern that matches exactly that name. */
function exactly(path: string): string {
  return `^${path.replace(REGEX_SPECIAL, '\\$&')}$`;
}

/**
 * The --exclude pattern for these folder names: '' for none, a pattern for the rest, or undefined when it would not fit
 * into mailcow's field or a name has a control character (which no real folder name has).
 */
export function excludePattern(paths: readonly string[]): string | undefined {
  const unique = [...new Set(paths)];
  if (unique.some((path) => path === '' || CONTROL.test(path))) return undefined;
  const pattern = unique.map(exactly).join('|');
  return pattern.length <= MAX_EXCLUDE_CHARS ? pattern : undefined;
}

const DAYS_PER_MONTH = 30.4375;
const MAX_DAYS = 32_000;

/** Months as the whole days mailcow's `maxage` takes (1 to 32000); 0 (all mail) for null. */
export function monthsToDays(months: number | null): number {
  return months === null ? 0 : Math.min(MAX_DAYS, Math.max(1, Math.round(months * DAYS_PER_MONTH)));
}

const DAY_MS = 86_400_000;
/** Days added to "since the last import" so mail that arrived while that copy was still listing is looked at again. imapsync skips what is already there. */
const SINCE_MARGIN_DAYS = 2;

/** The `maxage` that covers everything from `sinceMs` until `nowMs`, plus a margin (1 to 32000 days). */
export function daysSince(sinceMs: number, nowMs: number): number {
  return Math.min(MAX_DAYS, Math.max(1, Math.ceil((nowMs - sinceMs) / DAY_MS) + SINCE_MARGIN_DAYS));
}
