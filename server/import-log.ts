/**
 * Reads the output of imapsync, which is what mailcow stores as the log of a sync job.
 *
 * mailcow runs imapsync and stores its whole output in the job row only when the run ends (the runner writes the output to a
 * file while imapsync runs and reads it back afterwards: data/Dockerfiles/dovecot/imapsync_runner.pl before the 2026-11
 * release and imapsync_runner.py since). While a job runs there is no log to read. So the end of the log is the one reliable
 * source: the "++++ Statistics" block and the "Exiting with return value" line. The folder and message lines in between are
 * read too, so a log that is only partly there still gives a count, but nothing here depends on them.
 *
 * The line formats come from imapsync's own source (`do_and_print_stats`, `exit_clean`, `eta`) and were checked against real
 * logs: mailcow issue #3441 (a mailcow run, `--nofoldersizes`) and imapsync discussion #463 (with the folder size listing and
 * ETA lines). Older imapsync releases print fewer lines, so every figure is optional.
 */

/** What went wrong, in terms a person can act on. The words for each are in import-problems.ts. */
export const PROBLEM_CODES = [
  'wrong_password',
  'app_password_required',
  'imap_disabled',
  'too_many_connections',
  'provider_limit',
  'cannot_connect',
  'tls_failed',
  'quota',
  'partial',
  'interrupted',
  'destination_problem',
  'unknown',
] as const;
export type ProblemCode = (typeof PROBLEM_CODES)[number];

export interface ParsedLog {
  /** The statistics block or the exit line is there: imapsync ended by itself. */
  readonly ended: boolean;
  readonly exitCode: number | undefined;
  /** The name after the exit code, for example EX_OK or EXIT_AUTHENTICATION_FAILURE_USER1. Older imapsync prints none. */
  readonly exitStatus: string | undefined;
  /** Folders imapsync decided to copy ("Looping on each one of 6 folders to sync"). */
  readonly foldersToSync: number | undefined;
  /** Folders that were finished: the number of the folder imapsync was in last minus one ("Folder 3/6 [INBOX]"), or the final count of synced folders. */
  readonly foldersDone: number | undefined;
  /** How many "msg ... copied to ..." lines the log holds. */
  readonly copiedLines: number;
  /** The message count of host1 when imapsync measured it (only without --nofoldersizes). */
  readonly sourceMessages: number | undefined;
  readonly transferred: number | undefined;
  readonly skipped: number | undefined;
  readonly bytes: number | undefined;
  readonly seconds: number | undefined;
  /** "Detected N errors". */
  readonly errors: number | undefined;
  /** The first line that explains a failure, shortened and cleaned; undefined when none was found. */
  readonly evidence: string | undefined;
  /** What the failure was, when the log shows one. */
  readonly problem: ProblemCode | undefined;
}

/** imapsync's exit codes (the `$EXIT_*` constants of its source) mapped to what they mean for the person. */
const BY_EXIT_CODE: Readonly<Record<number, ProblemCode>> = {
  6: 'interrupted',
  10: 'cannot_connect',
  12: 'tls_failed',
  16: 'wrong_password',
  101: 'cannot_connect',
  102: 'destination_problem',
  111: 'partial',
  112: 'partial',
  113: 'quota',
  114: 'partial',
  115: 'partial',
  116: 'partial',
  117: 'partial',
  118: 'provider_limit',
  119: 'partial',
  120: 'partial',
  121: 'partial',
  161: 'wrong_password',
  162: 'destination_problem',
};

/** The names mailcow keeps in `exit_status` (the text between the parenthesis and the colon of imapsync's last line). */
const BY_EXIT_STATUS: Readonly<Record<string, ProblemCode>> = {
  EXIT_BY_SIGNAL: 'interrupted',
  EXIT_CONNECTION_FAILURE: 'cannot_connect',
  EXIT_CONNECTION_FAILURE_HOST1: 'cannot_connect',
  EXIT_CONNECTION_FAILURE_HOST2: 'destination_problem',
  EXIT_TLS_FAILURE: 'tls_failed',
  EXIT_AUTHENTICATION_FAILURE: 'wrong_password',
  EXIT_AUTHENTICATION_FAILURE_USER1: 'wrong_password',
  EXIT_AUTHENTICATION_FAILURE_USER2: 'destination_problem',
  EXIT_WITH_ERRORS: 'partial',
  EXIT_WITH_ERRORS_MAX: 'partial',
  EXIT_OVERQUOTA: 'quota',
  EXIT_ERR_APPEND: 'partial',
  EXIT_ERR_APPEND_VIRUS: 'partial',
  EXIT_ERR_FETCH: 'partial',
  EXIT_ERR_FLAGS: 'partial',
  EXIT_ERR_SEARCH: 'partial',
  EXIT_ERR_CREATE: 'partial',
  EXIT_ERR_SELECT: 'partial',
  EXIT_TRANSFER_EXCEEDED: 'provider_limit',
  OAUTH_TOKEN_NOT_READY: 'destination_problem',
};

/**
 * Words that servers and imapsync use for a failure, tried in this order on the log's problem lines. A more specific reason
 * comes before a general one (a Gmail "application-specific password required" is a wrong password by exit code, but the line
 * says what to do). Servers phrase these differently, so this list only ever refines an answer that the exit code gave.
 */
const BY_TEXT: readonly (readonly [ProblemCode, RegExp])[] = [
  ['app_password_required', /application-specific password required|please log in via your web browser|web login required|app password/i],
  ['imap_disabled', /not enabled for imap|imap (?:access )?(?:is )?(?:disabled|not enabled|turned off)|enable imap/i],
  ['too_many_connections', /too many simultaneous connections|too many connections|maximum number of connections|connection limit/i],
  ['provider_limit', /exceeded command or bandwidth limits|bandwidth limit|download limit|rate limit|\bthrottl/i],
  ['quota', /\[overquota\]|over ?quota|quota exceeded|mailbox is full|disk quota/i],
  ['tls_failed', /ssl connect attempt failed|certificate verify failed|problem with encrypted connection|ssl_error|handshake failure|starttls failed/i],
  ['wrong_password', /authenticationfailed|invalid credentials|login failed|authentication failed|authenticate failed|login denied|error login on/i],
  ['cannot_connect', /can(?:not|'t) open imap connection|unable to connect|connection (?:timed out|refused|reset)|name or service not known|no route to host|network is unreachable|is an address of mailcow itself/i],
];

/** Reasons that a line of the log may sharpen. Every other reason the exit code names is final. */
const REFINABLE: readonly ProblemCode[] = ['wrong_password', 'cannot_connect', 'partial'];

const MAX_EVIDENCE_CHARS = 240;
const MAX_PROBLEM_LINES = 400;
/** A line that could carry a password: a raw LOGIN or AUTHENTICATE command (imapsync prints one only with its debug options, which this app never sets) or a password option on the command line. Nothing like it is ever kept. */
const SECRET_LINE = /^(?:Sending: )?\d+ (?:LOGIN|AUTHENTICATE) |--password[12]\b/i;
/** The lines that report a problem; the first that names a reason is kept as evidence. */
const PROBLEM_LINE = /\bfailure\b|\bfailed\b|\berror\b|can(?:not|'t) |unable to|\[alert\]|\bNO\b.*\[|^\*\s+BYE/i;

const EXIT_LINE = /^Exiting with return value (\d+)/;
const EXIT_NAME = /^ \(([^:)]+)/;
const FOLDER_LINE = /^Folder\s+(\d+)\/(\d+)\s+\[/;
const LOOPING_LINE = /^\+{4} Looping on each one of (\d+) folders? to sync/;
const SYNCED_LINE = /^Folders synced\s*:\s*(\d+)\/(\d+) synced/;
const TRANSFERRED_LINE = /^Messages transferred\s*:\s*(\d+)/;
const SKIPPED_LINE = /^Messages skipped\s*:\s*(\d+)/;
const BYTES_LINE = /^Total bytes transferred\s*:\s*(\d+)/;
const TIME_LINE = /^Transfer time\s*:\s*(\d+\.?\d*) sec/;
const ERRORS_LINE = /^Detected (\d+) errors?/;
const SOURCE_MESSAGES_LINE = /^Host1 Nb messages:\s*(\d+) messages/;
const COPIED_LINE = /^msg \S.* copied to /;

/** A log line as one short line of plain text. */
function clean(text: string): string {
  let cleaned = '';
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    cleaned += code < 32 || code === 127 ? ' ' : character;
  }
  return cleaned.replace(/\s+/g, ' ').trim().slice(0, MAX_EVIDENCE_CHARS);
}

const wholeNumber = (text: string | undefined): number | undefined => (text === undefined ? undefined : Number(text));

/** The reason a failed run gives, from its exit code or name first and from the words of its log second. */
function diagnose(exitCode: number | undefined, exitStatus: string | undefined, lines: readonly string[]): { problem: ProblemCode | undefined; evidence: string | undefined } {
  if (exitCode === 0) return { problem: undefined, evidence: undefined };
  const fromExit = (exitStatus === undefined ? undefined : BY_EXIT_STATUS[exitStatus]) ?? (exitCode === undefined ? undefined : BY_EXIT_CODE[exitCode]);
  let refined: ProblemCode | undefined;
  let evidence: string | undefined;
  for (const line of lines) {
    if (!PROBLEM_LINE.test(line) || SECRET_LINE.test(line)) continue;
    const found = BY_TEXT.find(([, pattern]) => pattern.test(line));
    if (!found) {
      evidence ??= clean(line);
      continue;
    }
    refined = found[0];
    evidence = clean(line);
    break;
  }
  // A line that names a reason sharpens a general exit code (a password problem can be an app password problem, a connection problem a TLS one)
  // but never turns a quota, limit or interruption exit into something else.
  const final = fromExit !== undefined && !REFINABLE.includes(fromExit);
  const problem = final ? fromExit : (refined ?? fromExit);
  return { problem: problem ?? (exitCode === undefined ? undefined : 'unknown'), evidence };
}

/** Reads a whole log (or the part of one that exists). Never throws: anything it does not recognise is simply not counted. */
export function parseImapsyncLog(log: string): ParsedLog {
  let exitCode: number | undefined;
  let exitStatus: string | undefined;
  let foldersToSync: number | undefined;
  let foldersDone: number | undefined;
  let copiedLines = 0;
  let sourceMessages: number | undefined;
  let transferred: number | undefined;
  let skipped: number | undefined;
  let bytes: number | undefined;
  let seconds: number | undefined;
  let errors: number | undefined;
  let statistics = false;
  const problemLines: string[] = [];

  for (const line of log.split('\n')) {
    const text = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (COPIED_LINE.test(text)) {
      copiedLines += 1;
      continue;
    }
    const exit = EXIT_LINE.exec(text);
    if (exit) {
      // The last one counts: the command line echoed at the top of the log can hold words that look like this one.
      exitCode = Number(exit[1]);
      exitStatus = EXIT_NAME.exec(text.slice(exit[0].length))?.[1]?.trim();
      continue;
    }
    if (text.startsWith('++++ Statistics')) {
      statistics = true;
      continue;
    }
    const folder = FOLDER_LINE.exec(text);
    if (folder) {
      foldersDone = Math.max(0, Number(folder[1]) - 1);
      foldersToSync ??= wholeNumber(folder[2]);
      continue;
    }
    foldersToSync = wholeNumber(LOOPING_LINE.exec(text)?.[1]) ?? foldersToSync;
    const synced = SYNCED_LINE.exec(text);
    if (synced) {
      foldersDone = Number(synced[1]);
      foldersToSync = Number(synced[2]);
      continue;
    }
    transferred = wholeNumber(TRANSFERRED_LINE.exec(text)?.[1]) ?? transferred;
    skipped = wholeNumber(SKIPPED_LINE.exec(text)?.[1]) ?? skipped;
    bytes = wholeNumber(BYTES_LINE.exec(text)?.[1]) ?? bytes;
    seconds = wholeNumber(TIME_LINE.exec(text)?.[1]) ?? seconds;
    errors = wholeNumber(ERRORS_LINE.exec(text)?.[1]) ?? errors;
    sourceMessages = wholeNumber(SOURCE_MESSAGES_LINE.exec(text)?.[1]) ?? sourceMessages;
    if (PROBLEM_LINE.test(text) && problemLines.length < MAX_PROBLEM_LINES) problemLines.push(text);
  }

  const ended = statistics || exitCode !== undefined;
  const { problem, evidence } = ended ? diagnose(exitCode, exitStatus, problemLines) : { problem: undefined, evidence: undefined };
  return { ended, exitCode, exitStatus, foldersToSync, foldersDone, copiedLines, sourceMessages, transferred, skipped, bytes, seconds, errors, evidence, problem };
}

/**
 * The reason for a failed run when mailcow gave no usable log (the log was too big to read, or the runner wrote its own words
 * instead): from the exit status mailcow keeps next to it, or undefined when that does not say.
 */
export function problemFromStatus(exitStatus: string | null | undefined): ProblemCode | undefined {
  return exitStatus === null || exitStatus === undefined ? undefined : BY_EXIT_STATUS[exitStatus];
}

/** The reason a mail server's own words give (for example the text of an IMAP NO answer), or undefined when they name none. */
export function problemFromText(text: string): ProblemCode | undefined {
  return BY_TEXT.find(([, pattern]) => pattern.test(text))?.[0];
}
