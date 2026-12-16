/**
 * Reads the HTML of mailcow's own user login (data/web/index.php with user_index.twig and the footer modals). The page
 * is the only interface mailcow has for a password login, so the few facts this app needs are taken from it with narrow
 * patterns. Anything that does not look like what mailcow renders yields undefined or 'unknown', and the caller fails
 * closed.
 *
 * The page is walked tag by tag and each pattern only ever sees one short tag, so the time this takes grows with the size
 * of the page and nothing else. (Patterns run over the whole page needed seconds for a few kilobytes of repeated
 * `<input name="csrf_token" ` and would not have finished for a megabyte; the page comes from the mail server, but
 * reading it must never be what stops this one.)
 */

/** mailcow's CSRF token is bin2hex(random_bytes(32)); a little room is allowed for a longer one. */
const TOKEN = /^[0-9a-f]{32,128}$/i;
/** mailcow's tags are a few hundred characters long. A longer one is not read. */
const MAX_TAG_CHARS = 2048;
/** How far around a tag the script call that wraps it is looked for, and how long one authenticator entry may be. */
const CALL_BEFORE_CHARS = 64;
const CALL_AFTER_CHARS = 256;
const MAX_ENTRY_CHARS = 4096;

/** `$('` or `$("` right before a tag: the start of `$('<input type="hidden" value="TOKEN">').attr('name', 'csrf_token')` in the page's inline script (base.twig). */
const CALL_OPEN = /\$\(\s*(['"])$/;
const CALL_CLOSE = /^(['"])\s*\)\s*\.attr\(\s*['"]name['"]\s*,\s*['"]csrf_token['"]\s*\)/;
const TFA_MODAL = /\bid=["']ConfirmTFAModal["']/i;
const TOTP_CLASS = /\btotp-authenticator-selection\b/;
const AUTHENTICATOR_ID = /^\d{1,12}$/;
const WORD_CHARACTER = /\w/;
const ALERT_CALL = /mailcow_alert_box\(\s*'((?:[^'\\]|\\.)*)'\s*,\s*'([a-z]+)'\s*\)/gi;
/** Wording of mailcow's own refusals that mean "wait" (English; other locales fall back to the generic outcome). */
const WAIT_WORDING = /too many|try again later|locked|banned|blocked|rate.?limit/i;

const MAX_TOTP_METHODS = 3;

export type LoginPageKind =
  | { readonly kind: 'login'; readonly csrfToken: string | undefined; readonly alerts: readonly string[] }
  | {
      readonly kind: 'second_step';
      readonly csrfToken: string | undefined;
      /** Ids of the account's active time-based authenticators, in mailcow's order (at most a few are ever tried). */
      readonly totpIds: readonly string[];
      readonly alerts: readonly string[];
    }
  | { readonly kind: 'unknown' };

interface Tag {
  /** The tag as written, from `<` to `>`. */
  readonly text: string;
  readonly start: number;
  /** The position after the closing `>`. */
  readonly end: number;
}

/**
 * The `<name ...>` tags of a page in order, found by position. A tag ends at the next `>` and the search goes on after
 * it, so the page is read once however it is written. `lower` is the page in lower case.
 */
function* tagsOf(html: string, lower: string, name: string, from = 0, to = html.length): Generator<Tag> {
  const open = `<${name}`;
  for (let start = lower.indexOf(open, from); start !== -1 && start < to; ) {
    const close = lower.indexOf('>', start);
    if (close === -1 || close >= to) return;
    if (close - start < MAX_TAG_CHARS && !WORD_CHARACTER.test(lower.charAt(start + open.length))) yield { text: html.slice(start, close + 1), start, end: close + 1 };
    start = lower.indexOf(open, close + 1);
  }
}

/** The attributes this reader looks at: `name="..."` in single or double quotes, which a script may have written escaped. */
const ATTRIBUTES = {
  name: /\bname=\\?["']([^"'\\>]*)\\?["']/i,
  value: /\bvalue=\\?["']([^"'\\>]*)\\?["']/i,
  type: /\btype=\\?["']([^"'\\>]*)\\?["']/i,
  class: /\bclass=\\?["']([^"'\\>]*)\\?["']/i,
} as const;

/** The value of an attribute of one tag. */
function attribute(tag: string, name: keyof typeof ATTRIBUTES): string | undefined {
  return ATTRIBUTES[name].exec(tag)?.[1];
}

/** Whether the tag is the argument of `$('...').attr('name', 'csrf_token')`: the hidden field mailcow's script adds to every form. */
function isTokenCall(html: string, tag: Tag): boolean {
  const quote = CALL_OPEN.exec(html.slice(Math.max(0, tag.start - CALL_BEFORE_CHARS), tag.start))?.[1];
  return quote !== undefined && CALL_CLOSE.exec(html.slice(tag.end, tag.end + CALL_AFTER_CHARS))?.[1] === quote;
}

interface Fields {
  readonly csrfToken: string | undefined;
  readonly hasUser: boolean;
  readonly hasPassword: boolean;
}

/** One pass over the page's input tags: the CSRF token (the script's own first, else a plain hidden input) and the two login fields. */
function readFields(html: string, lower: string): Fields {
  let scripted: string | undefined;
  let plain: string | undefined;
  let hasUser = false;
  let hasPassword = false;
  for (const tag of tagsOf(html, lower, 'input')) {
    const name = attribute(tag.text, 'name');
    if (name === 'login_user') hasUser = true;
    if (name === 'pass_user') hasPassword = true;
    const value = attribute(tag.text, 'value');
    if (value === undefined || !TOKEN.test(value)) continue;
    if (scripted === undefined && isTokenCall(html, tag)) scripted = value;
    else if (plain === undefined && name === 'csrf_token') plain = value;
  }
  return { csrfToken: scripted ?? plain, hasUser, hasPassword };
}

/** The CSRF token of a mailcow page, or undefined when the page carries none. */
export function parseCsrfToken(html: string): string | undefined {
  return readFields(html, html.toLowerCase()).csrfToken;
}

/** What a page rendered by mailcow's index.php is: the login form, the second step of a login, or something else. */
export function classifyLoginPage(html: string): LoginPageKind {
  const lower = html.toLowerCase();
  const alerts = parseAlerts(html);
  const { csrfToken, hasUser, hasPassword } = readFields(html, lower);
  if (TFA_MODAL.test(html)) return { kind: 'second_step', csrfToken, totpIds: parseTotpIds(html, lower), alerts };
  if (hasUser && hasPassword) return { kind: 'login', csrfToken, alerts };
  return { kind: 'unknown' };
}

/** Danger alerts in the page's script (twig has escaped them for JavaScript, so \u0020 and friends are decoded here). */
export function parseAlerts(html: string): string[] {
  const alerts: string[] = [];
  for (const match of html.matchAll(ALERT_CALL)) {
    if (match[2]?.toLowerCase() === 'danger' && match[1] !== undefined) alerts.push(decodeJsEscapes(match[1]));
  }
  return alerts;
}

/** Whether mailcow's own message says to wait (a locked second factor, an unreachable identity provider). */
export function asksToWait(alerts: readonly string[]): boolean {
  return alerts.some((alert) => WAIT_WORDING.test(alert));
}

/** The ids of the time-based authenticators: the hidden input inside each `<a class="... totp-authenticator-selection">` entry. */
function parseTotpIds(html: string, lower: string): string[] {
  const ids: string[] = [];
  let entryEnd = 0;
  for (const entry of tagsOf(html, lower, 'a')) {
    if (!TOTP_CLASS.test(attribute(entry.text, 'class') ?? '')) continue;
    // The end of an entry is looked for once and reused while it still lies ahead, so many entries cost one pass.
    if (entryEnd < entry.end) entryEnd = lower.indexOf('</a>', entry.end);
    if (entryEnd === -1) break;
    if (entryEnd - entry.end > MAX_ENTRY_CHARS) continue;
    for (const input of tagsOf(html, lower, 'input', entry.end, entryEnd)) {
      const id = attribute(input.text, 'type')?.toLowerCase() === 'hidden' ? attribute(input.text, 'value') : undefined;
      if (id === undefined || !AUTHENTICATOR_ID.test(id)) continue;
      if (!ids.includes(id)) ids.push(id);
      break;
    }
    if (ids.length === MAX_TOTP_METHODS) break;
  }
  return ids;
}

function decodeJsEscapes(text: string): string {
  return text.replace(/\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|\\(.)/gi, (_all, unicode: string | undefined, hex: string | undefined, plain: string | undefined) =>
    unicode !== undefined || hex !== undefined ? String.fromCharCode(Number.parseInt(unicode ?? hex ?? '0', 16)) : (plain ?? ''),
  );
}
