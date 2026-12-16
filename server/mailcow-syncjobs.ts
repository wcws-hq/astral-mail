/**
 * The shapes of mailcow's sync job API: what to send to create a job and how to read the rows it answers with. The client
 * that sends them is MailcowApi (server/mailcow-api.ts); everything here is plain data in and out.
 *
 * mailcow has two models of a sync job, and a server can run either:
 *
 *  - `legacy` (mailcow up to 2026-10): the job itself carries the remote server (host1, port1, enc1) and `custom_params` is one
 *    string of imapsync options.
 *  - `sources` (mailcow 2026-11 and later, the "imapsync rework"): the remote server lives in a reusable sync source that the
 *    job refers to by `source_id`; host1, port1 and enc1 are ignored on the job and no longer returned; `custom_params` is a
 *    list of {o, v} pairs. The release notes call this a breaking change of add/syncjob.
 *
 * Sources: mailcow-dockerized 2026-11 release notes ("Sync job API"), data/web/api/openapi.yaml of that release, and
 * data/web/inc/lib/mailcow/Imapsync/*. Legacy: openapi.yaml and functions.mailbox.inc.php of 2026-10. Neither was run
 * against a real server; docs/import.md lists what was and was not verified.
 */
import { z } from 'zod';

/** Every sync source this server creates in mailcow (the new model only) starts with this, so it only ever removes ones it made itself. */
export const SYNC_SOURCE_PREFIX = 'astral-mail import ';

export type SyncModel = 'sources' | 'legacy';

/** One imapsync option and its value (empty for a switch), for options mailcow's allow list accepts: see $IMAPSYNC_OPTIONS in data/web/inc/vars.inc.php. */
interface SyncOption {
  readonly name: string;
  readonly value: string;
}

export interface NewSyncJob {
  readonly host: string;
  readonly port: number;
  readonly encryption: 'SSL' | 'TLS';
  readonly user: string;
  readonly password: string;
  /** A regular expression of folders imapsync leaves out, or '' for none. mailcow stores at most 500 characters. */
  readonly exclude: string;
  /** Only messages up to this many days old; 0 for all. */
  readonly maxAgeDays: number;
  readonly skipCrossDuplicates: boolean;
  /** Bytes per second the copy is limited to; 0 for no limit. */
  readonly bytesPerSecond: number;
  readonly options: readonly SyncOption[];
}

export interface SyncJobRow {
  readonly id: number;
  /** The local mailbox the job copies into. */
  readonly mailbox: string;
  /** The remote account. */
  readonly user: string;
  readonly active: boolean;
  readonly running: boolean;
  /** mailcow's timestamp (its own time zone, no zone given) of the last run, or null before the first. */
  readonly lastRun: string | null;
  /** null while the job has not finished a run (or is running one). */
  readonly success: boolean | null;
  /** The name imapsync gave its exit, for example EX_OK or EXIT_AUTHENTICATION_FAILURE_USER1. */
  readonly exitStatus: string | null;
  /** Only in the `sources` model. */
  readonly sourceId: number | undefined;
  /** The output of the last run; '' unless the log was asked for, and before the first run ends. */
  readonly log: string;
}

export interface SyncSourceRow {
  readonly id: number;
  readonly name: string;
  readonly users: readonly string[];
}

export interface MailboxStats {
  readonly messages: number;
  readonly usedBytes: number;
}

/** Longest interval mailcow accepts (43,800 minutes, about 30 days): a job runs once at once and is not due again for that long. mailcow has no "run once". */
const MINS_INTERVAL = '43800';
const MAX_OPTION_VALUE = /^[A-Za-z0-9._]{0,64}$/;
const OPTION_NAME = /^[a-z][a-z0-9]{0,39}$/;

const flag = z.union([z.number(), z.string(), z.boolean()]).transform((value) => value === 1 || value === '1' || value === true);
const nullableFlag = z.union([z.number(), z.string(), z.boolean(), z.null()]).transform((value) => (value === null ? null : value === 1 || value === '1' || value === true));
const identifier = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,17}$/)]).transform((value) => Number(value));
const count = z.union([z.number().int().nonnegative(), z.string().regex(/^\d{1,15}$/)]).transform((value) => Number(value));
const text = (max: number) => z.string().max(max);

const jobRow = z.object({
  id: identifier,
  user2: text(254),
  user1: text(255),
  active: flag,
  is_running: flag.optional(),
  last_run: text(64).nullish(),
  success: nullableFlag.optional(),
  exit_status: text(64).nullish(),
  source_id: identifier.optional(),
  log: z.string().nullish(),
});
const sourceRow = z.object({ id: identifier, name: text(255), users: z.array(text(254)).nullish() });
const mailboxRow = z.object({ username: text(254), messages: count, quota_used: count.optional() });
/** mailcow answers `{}` (not `[]`) when there is nothing to list. */
const emptyObject = z.strictObject({});

/** The parts of the add/syncjob body that both models share. Flags are the strings "1" and "0", as mailcow's own examples have them. */
function commonBody(mailbox: string, job: NewSyncJob): Record<string, unknown> {
  return {
    username: mailbox,
    user1: job.user,
    password1: job.password,
    mins_interval: MINS_INTERVAL,
    subfolder2: '',
    exclude: job.exclude,
    maxage: String(job.maxAgeDays),
    maxbytespersecond: String(job.bytesPerSecond),
    // Nothing is ever deleted: not at the source, and not duplicates or extra messages in the mailbox that receives the copy.
    delete1: '0',
    delete2: '0',
    delete2duplicates: '0',
    automap: '1',
    skipcrossduplicates: job.skipCrossDuplicates ? '1' : '0',
    subscribeall: '1',
    dry: '0',
    active: '1',
  };
}

/** Options as mailcow takes them: `[{o, v}]` in the sources model, one string of `--name=value` words in the legacy one (a value with a space or a dash cannot be told apart from the next option there). */
function optionsBody(model: SyncModel, options: readonly SyncOption[]): unknown {
  for (const option of options) {
    if (!OPTION_NAME.test(option.name) || !MAX_OPTION_VALUE.test(option.value)) throw new RangeError('an imapsync option has a name or value that is not accepted');
  }
  if (model === 'sources') return options.map((option) => ({ o: option.name, v: option.value }));
  return options.map((option) => (option.value === '' ? `--${option.name}` : `--${option.name}=${option.value}`)).join(' ');
}

/** The body of POST add/syncjob. `sourceId` is required in the sources model and ignored in the legacy one. */
export function jobBody(model: SyncModel, mailbox: string, job: NewSyncJob, sourceId: number | undefined): Record<string, unknown> {
  const body = { ...commonBody(mailbox, job), custom_params: optionsBody(model, job.options) };
  if (model === 'sources') return { ...body, source_id: String(sourceId ?? 0) };
  return { ...body, host1: job.host, port1: String(job.port), enc1: job.encryption };
}

/** The body of POST add/syncjob_source (sources model): a source only this mailbox can see, with certificate checks on. */
export function sourceBody(mailbox: string, name: string, job: Pick<NewSyncJob, 'host' | 'port' | 'encryption'>): Record<string, unknown> {
  return {
    name,
    description: 'Created by Astral Mail for a one-time import. It is removed when the import ends.',
    host: job.host,
    port: String(job.port),
    enc: job.encryption,
    verify_cert: '1',
    auth_type: 'PLAIN',
    active: '1',
    scope: 'user',
    users: [mailbox],
  };
}

/** The jobs in an answer of get/syncjobs, or undefined when the answer is not one. Rows of another mailbox are dropped. */
export function parseJobRows(answer: unknown, mailbox: string): SyncJobRow[] | undefined {
  if (emptyObject.safeParse(answer).success) return [];
  const parsed = z.array(jobRow).safeParse(answer);
  if (!parsed.success) return undefined;
  return parsed.data
    .filter((row) => row.user2.toLowerCase() === mailbox)
    .map((row) => ({
      id: row.id,
      mailbox: row.user2.toLowerCase(),
      user: row.user1,
      active: row.active,
      running: row.is_running ?? false,
      lastRun: row.last_run ?? null,
      success: row.success ?? null,
      exitStatus: row.exit_status ?? null,
      sourceId: row.source_id,
      log: row.log ?? '',
    }));
}

/** The sources in an answer of get/syncjob_source/all, or undefined when the answer is not one. */
export function parseSourceRows(answer: unknown): SyncSourceRow[] | undefined {
  if (emptyObject.safeParse(answer).success) return [];
  const parsed = z.array(sourceRow).safeParse(answer);
  return parsed.success ? parsed.data.map((row) => ({ id: row.id, name: row.name, users: (row.users ?? []).map((user) => user.toLowerCase()) })) : undefined;
}

/** The one source in an answer of get/syncjob_source/<id> ({} or [] when there is none), or undefined when the answer is not that. */
export function parseSourceRow(answer: unknown): SyncSourceRow | null | undefined {
  if (emptyObject.safeParse(answer).success || (Array.isArray(answer) && answer.length === 0)) return null;
  const parsed = sourceRow.safeParse(answer);
  return parsed.success ? { id: parsed.data.id, name: parsed.data.name, users: (parsed.data.users ?? []).map((user) => user.toLowerCase()) } : undefined;
}

/** The message count and size of a mailbox from get/mailbox/<mailbox>, or undefined when the answer is not that mailbox. */
export function parseMailboxStats(answer: unknown, mailbox: string): MailboxStats | undefined {
  const parsed = mailboxRow.safeParse(answer);
  if (!parsed.success || parsed.data.username.toLowerCase() !== mailbox) return undefined;
  return { messages: parsed.data.messages, usedBytes: parsed.data.quota_used ?? 0 };
}
