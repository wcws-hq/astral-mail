import type { Requester } from './app-password.ts';
import type { SignInLog } from './audit.ts';
import { daysSince, excludePattern, monthsToDays } from './import-exclude.ts';
import { SSL_PORT, STARTTLS_PORT, type ProbeFailure, type SourceEndpoint, type SourceFolder, type SourceProbe } from './import-imap.ts';
import { parseImapsyncLog, problemFromStatus, type ParsedLog, type ProblemCode } from './import-log.ts';
import { findPreset, PRESETS, presetView, skipReason, type Preset, type PresetView, type Security, type SpecialUse } from './import-presets.ts';
import type { AddResult, ImportRecord, ImportStore } from './import-store.ts';
import { estimateSeconds, NO_LIVE_FACTS, viewOf, type JobView, type LiveFacts, type Sample } from './import-view.ts';
import { MailcowApiError, type MailcowApi, type MailcowFailure } from './mailcow-api.ts';
import type { MailboxStats, NewSyncJob, SyncJobRow } from './mailcow-syncjobs.ts';
import { normalizeOwner } from './schedule-store.ts';
import { WindowLimiter } from './window-limiter.ts';

const MS_PER_SECOND = 1_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const CHECKS_PER_WINDOW = 10;
const STARTS_PER_HOUR = 5;
/** Imports one person may have waiting or running at once. */
export const MAX_ACTIVE_PER_USER = 2;
const TICK_MS = 15_000;
/** Two reads of the same person's imports closer than this share one answer from mailcow. */
const REFRESH_MIN_MS = 3_000;
const MAX_SAMPLES = 40;
const MAX_MONTHS = 120;
const MAX_FOLDERS_SENT = 1_000;
const DEFAULT_SSL = 'SSL';
const DEFAULT_STARTTLS = 'TLS';
/** imapsync's own Gmail mode sleeps at most this long between messages once it is throttling. */
const THROTTLE_MAX_SLEEP = '2';

interface Log {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
}

/** The provider and the account, as the form sends them. The password is used for the call and never kept. */
export interface SourceInput {
  readonly preset: string;
  readonly host?: string | undefined;
  readonly port?: number | undefined;
  readonly security?: Security | undefined;
  readonly username: string;
  readonly password: string;
}

export interface StartInput extends SourceInput {
  /** Folders not to copy, by the `path` the check returned. */
  readonly skipFolders: readonly string[];
  readonly maxAgeMonths: number | null;
  readonly removeWhenDone: boolean;
  /**
   * An earlier import of this person that finished, from the same account. Only mail that arrived since it began is looked at
   * (imapsync still skips anything already in the mailbox), so the copy does not start from the beginning. Not with an age limit.
   */
  readonly sinceImportId?: string | undefined;
}

interface CheckFolder {
  readonly path: string;
  readonly name: string;
  readonly specialUse: SpecialUse | null;
  readonly messages: number;
  readonly skip: boolean;
  readonly skipReason: string | null;
}

type ImportFailure =
  | ProbeFailure
  | 'invalid_request'
  | 'preset_unavailable'
  | 'rate_limited'
  | 'too_many_imports'
  | 'no_folders'
  | 'exclude_too_long'
  | 'import_exists'
  | 'key_refused'
  | 'key_read_only'
  | 'mailcow_unavailable'
  | 'mailcow_refused'
  | 'not_found'
  | 'still_active'
  | 'since_unavailable'
  | 'since_other_account';

export type Failed = { readonly ok: false; readonly reason: ImportFailure; readonly preset?: string; readonly retryAfterSeconds?: number };
export type CheckResult = { readonly ok: true; readonly folders: readonly CheckFolder[]; readonly totalMessages: number } | Failed;
export type JobResult = { readonly ok: true; readonly job: JobView } | Failed;
export type RemoveResult = { readonly ok: true } | Failed;

export interface MailImportOptions {
  readonly api: MailcowApi;
  readonly store: ImportStore;
  readonly probe: SourceProbe;
  readonly audit: SignInLog;
  readonly log: Log;
  readonly now?: () => number;
}

function failureFor(kind: MailcowFailure): ImportFailure {
  switch (kind) {
    case 'unauthorized':
    case 'blocked':
      return 'key_refused';
    case 'forbidden':
      return 'key_read_only';
    case 'rejected':
    case 'invalid_mailbox':
      return 'mailcow_refused';
    default:
      return 'mailcow_unavailable';
  }
}

/** Why a call to mailcow failed, as the person is told. A job that already exists for this account gets a reason of its own. */
function failureOf(error: unknown): ImportFailure {
  if (!(error instanceof MailcowApiError)) return 'mailcow_unavailable';
  return error.kind === 'rejected' && error.reason === 'exists' ? 'import_exists' : failureFor(error.kind);
}

const isActive = (entry: ImportRecord): boolean => entry.state === 'waiting' || entry.state === 'running';

/** The server of a preset, or of the form for "another IMAP server". The server of a named provider is never taken from the form. */
function endpointOf(preset: Preset, input: SourceInput): SourceEndpoint | undefined {
  if (preset.host !== null && preset.port !== null && preset.security !== null) return { host: preset.host, port: preset.port, security: preset.security };
  if (input.host === undefined || input.security === undefined) return undefined;
  return { host: input.host.trim().toLowerCase(), port: input.port ?? (input.security === 'ssl' ? SSL_PORT : STARTTLS_PORT), security: input.security };
}

/** Which user names to try: the one typed, and for iCloud the part before the @ first, as Apple describes it. */
function userNamesOf(preset: Preset, typed: string): string[] {
  const name = typed.trim();
  const at = name.indexOf('@');
  return preset.userNames === 'local-part-first' && at > 0 ? [name.slice(0, at), name] : [name];
}

function foldersFor(preset: Preset, folders: readonly SourceFolder[]): CheckFolder[] {
  return folders.map((folder) => {
    const reason = skipReason(preset, folder.specialUse);
    return { path: folder.path, name: folder.name, specialUse: folder.specialUse, messages: folder.messages, skip: reason !== null, skipReason: reason };
  });
}

/**
 * Copies mail in from another IMAP provider by creating a mailcow sync job (imapsync) for the signed-in person, and follows it.
 *
 * The person is always the signed-in one: every method takes the mailbox from the session, never from the request, and an import
 * is only reached through that person's own records (ImportStore.get), so one person can never see, cancel or remove another's.
 * mailcow keeps the provider's password inside the sync job until the job is deleted; this server never stores it. It is used
 * for the check and handed to mailcow once, and an error never carries it.
 *
 * mailcow shows no progress while a job runs (the log only exists once it has ended), so how far a copy is comes from outside:
 * the provider's own message counts taken before it started, and the number of messages in the mailbox now against the number
 * before. See docs/import.md for what that does and does not tell.
 */
export class MailImport {
  private readonly api: MailcowApi;
  private readonly store: ImportStore;
  private readonly probe: SourceProbe;
  private readonly audit: SignInLog;
  private readonly log: Log;
  private readonly now: () => number;
  private readonly checks: WindowLimiter;
  private readonly starts: WindowLimiter;
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly lastRefresh = new Map<string, number>();
  private readonly live = new Map<string, { copied: number | null; paused: boolean; samples: Sample[] }>();
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;

  public constructor(options: MailImportOptions) {
    this.api = options.api;
    this.store = options.store;
    this.probe = options.probe;
    this.audit = options.audit;
    this.log = options.log;
    this.now = options.now ?? Date.now;
    this.checks = new WindowLimiter(CHECKS_PER_WINDOW, 10 * MINUTE_MS, this.now);
    this.starts = new WindowLimiter(STARTS_PER_HOUR, HOUR_MS, this.now);
  }

  /** The providers the page offers. */
  public presets(): PresetView[] {
    return PRESETS.map(presetView);
  }

  /** Begins following imports that are still running (after a restart) and keeps following them while there are any. */
  public start(): void {
    this.timer ??= setInterval(() => {
      void this.tick();
    }, TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  public stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  // ---- the check ------------------------------------------------------------------------------------------------

  /** Signs in at the provider and lists its folders with their message counts. Changes nothing. */
  public async check(who: Requester, input: SourceInput): Promise<CheckResult> {
    const prepared = this.prepare(input);
    if (!prepared.ok) return prepared;
    if (!this.checks.take(normalizeOwner(who.username))) return { ok: false, reason: 'rate_limited', retryAfterSeconds: 10 * 60 };
    const outcome = await this.probe.probe(prepared.endpoint, userNamesOf(prepared.preset, input.username), input.password);
    if (!outcome.ok) return { ok: false, reason: outcome.reason, preset: prepared.preset.id };
    const folders = foldersFor(prepared.preset, outcome.folders);
    return { ok: true, folders, totalMessages: folders.reduce((total, folder) => total + folder.messages, 0) };
  }

  // ---- starting -------------------------------------------------------------------------------------------------

  /** Signs in again (so a wrong password is found now, not by a job that fails later), then creates the sync job and records the import. */
  public begin(who: Requester, input: StartInput): Promise<JobResult> {
    return this.locked(who.username, () => this.create(who, input));
  }

  private async create(who: Requester, input: StartInput): Promise<JobResult> {
    const owner = normalizeOwner(who.username);
    const prepared = this.prepare(input);
    if (!prepared.ok) return prepared;
    const { preset, endpoint } = prepared;
    if (input.maxAgeMonths !== null && (!Number.isInteger(input.maxAgeMonths) || input.maxAgeMonths < 1 || input.maxAgeMonths > MAX_MONTHS)) return { ok: false, reason: 'invalid_request' };
    if (input.skipFolders.length > MAX_FOLDERS_SENT) return { ok: false, reason: 'invalid_request' };
    let base: ImportRecord | undefined;
    if (input.sinceImportId !== undefined) {
      if (input.maxAgeMonths !== null) return { ok: false, reason: 'invalid_request' };
      base = this.store.get(owner, input.sinceImportId);
      if (base?.state !== 'finished' || base.provider !== preset.id) return { ok: false, reason: 'since_unavailable' };
    }
    if (this.api.retryAfterSeconds > 0) return { ok: false, reason: 'key_refused', retryAfterSeconds: this.api.retryAfterSeconds };
    const own = this.store.forOwner(owner);
    if (own.filter(isActive).length >= MAX_ACTIVE_PER_USER) return { ok: false, reason: 'too_many_imports' };
    if (!this.starts.take(owner)) return { ok: false, reason: 'rate_limited', retryAfterSeconds: HOUR_MS / MS_PER_SECOND };

    const outcome = await this.probe.probe(endpoint, userNamesOf(preset, input.username), input.password);
    if (!outcome.ok) return { ok: false, reason: outcome.reason, preset: preset.id };
    if (base !== undefined && base.account !== outcome.userName) return { ok: false, reason: 'since_other_account' };

    const known = new Set(outcome.folders.map((folder) => folder.path));
    if (input.skipFolders.some((path) => !known.has(path))) return { ok: false, reason: 'invalid_request' };
    const skipped = new Set(input.skipFolders);
    const included = outcome.folders.filter((folder) => !skipped.has(folder.path));
    const expected = included.reduce((total, folder) => total + folder.messages, 0);
    if (included.length === 0 || expected === 0) return { ok: false, reason: 'no_folders' };
    const exclude = excludePattern([...input.skipFolders, ...outcome.unselectable]);
    if (exclude === undefined) return { ok: false, reason: 'exclude_too_long' };

    const maxAgeDays = base === undefined ? monthsToDays(input.maxAgeMonths) : daysSince(base.startedAt, this.now());
    const job = this.jobFor(preset, endpoint, outcome.userName, input.password, exclude, maxAgeDays);
    let baseline: MailboxStats;
    let created: { id: number; sourceId: number | undefined };
    try {
      baseline = await this.api.mailboxStats(owner);
      created = await this.api.createSyncJob(owner, job);
    } catch (error) {
      this.log.warn({ kind: error instanceof MailcowApiError ? error.kind : 'unreachable' }, 'creating the import sync job in mailcow failed');
      return { ok: false, reason: failureOf(error) };
    }

    let added: AddResult | undefined;
    try {
      added = await this.store.add({
        owner,
        provider: preset.id,
        providerName: preset.name,
        account: outcome.userName,
        state: 'waiting',
        jobId: created.id,
        ...(created.sourceId === undefined ? {} : { sourceId: created.sourceId }),
        startedAt: this.now(),
        removeWhenDone: input.removeWhenDone,
        skippedFolders: input.skipFolders.length,
        foldersPlanned: included.length,
        expectedMessages: expected,
        expectedExact: !preset.skipCrossDuplicates && maxAgeDays === 0,
        baseline: baseline.messages,
        client: who.client,
      });
    } catch {
      added = undefined;
    }
    if (!added?.ok) {
      // Nothing records the job, so it is removed again at once: a job this server does not know of could never be cleaned up.
      await this.dropConnection(owner, { jobId: created.id, sourceId: created.sourceId });
      return { ok: false, reason: 'mailcow_unavailable' };
    }
    this.audit.recordAction(who.username, 'import_started', who.client);
    this.log.info({ provider: preset.id }, 'mail import started');
    return { ok: true, job: this.view(added.record) };
  }

  /** The preset and its server, or the failure the form should be told about. */
  private prepare(input: SourceInput): { readonly ok: true; readonly preset: Preset; readonly endpoint: SourceEndpoint } | Failed {
    const preset = findPreset(input.preset);
    if (!preset) return { ok: false, reason: 'invalid_request' };
    if (!preset.available) return { ok: false, reason: 'preset_unavailable', preset: preset.id };
    const endpoint = endpointOf(preset, input);
    if (endpoint === undefined || input.username.trim() === '' || input.password === '') return { ok: false, reason: 'invalid_request', preset: preset.id };
    return { ok: true, preset, endpoint };
  }

  /** The sync job as mailcow takes it: a copy that never deletes anything, with the provider's own habits (Gmail's limits) in mind. */
  private jobFor(preset: Preset, endpoint: SourceEndpoint, user: string, password: string, exclude: string, maxAgeDays: number): NewSyncJob {
    const throttle = preset.throttle;
    return {
      host: endpoint.host,
      port: endpoint.port,
      encryption: endpoint.security === 'ssl' ? DEFAULT_SSL : DEFAULT_STARTTLS,
      user,
      password,
      exclude,
      maxAgeDays,
      skipCrossDuplicates: preset.skipCrossDuplicates,
      bytesPerSecond: throttle?.bytesPerSecond ?? 0,
      options: throttle === undefined ? [] : [{ name: 'maxbytesafter', value: String(throttle.afterBytes) }, { name: 'maxsleep', value: THROTTLE_MAX_SLEEP }],
    };
  }


  // ---- reading --------------------------------------------------------------------------------------------------

  /** The person's imports with their current state, newest first. mailcow is asked first when any of them is still going. */
  public async list(who: Requester): Promise<JobView[]> {
    const owner = normalizeOwner(who.username);
    await this.locked(owner, () => this.refreshThrottled(owner));
    return this.store.forOwner(owner).map((entry) => this.view(entry));
  }

  private view(entry: ImportRecord): JobView {
    const facts = this.live.get(entry.id);
    const live: LiveFacts = facts === undefined ? NO_LIVE_FACTS : { copied: facts.copied, paused: facts.paused, etaSeconds: entry.expectedExact && entry.expectedMessages !== null ? (estimateSeconds(facts.samples, entry.expectedMessages) ?? null) : null };
    return viewOf(entry, live, this.now());
  }

  // ---- ending ---------------------------------------------------------------------------------------------------

  /**
   * Stops an import and removes the saved connection: the sync job (and the password inside it) and its source are deleted in
   * mailcow. A job that finished but kept its connection loses only the connection. A copy that is already running inside mailcow
   * cannot be interrupted (mailcow has no call for that); it ends by itself and nothing records its result.
   */
  public cancel(who: Requester, id: string): Promise<JobResult> {
    const owner = normalizeOwner(who.username);
    return this.locked(owner, async () => {
      const entry = this.store.get(owner, id);
      if (!entry) return { ok: false, reason: 'not_found' };
      if (!isActive(entry) && entry.jobId === undefined) return { ok: true, job: this.view(entry) };
      if (!(await this.dropConnection(owner, entry))) return { ok: false, reason: 'mailcow_unavailable' };
      const wasActive = isActive(entry);
      const updated = await this.store.update(id, { jobId: undefined, sourceId: undefined, ...(wasActive ? { state: 'cancelled' as const, finishedAt: this.now() } : {}) });
      if (!updated) return { ok: false, reason: 'not_found' };
      this.live.delete(id);
      if (wasActive) this.audit.recordAction(who.username, 'import_cancelled', who.client);
      return { ok: true, job: this.view(updated) };
    });
  }

  /** Removes a finished, failed or cancelled import from the list, and its saved connection if mailcow still holds one. */
  public remove(who: Requester, id: string): Promise<RemoveResult> {
    const owner = normalizeOwner(who.username);
    return this.locked(owner, async () => {
      const entry = this.store.get(owner, id);
      if (!entry) return { ok: false, reason: 'not_found' };
      if (isActive(entry)) return { ok: false, reason: 'still_active' };
      if (!(await this.dropConnection(owner, entry))) return { ok: false, reason: 'mailcow_unavailable' };
      await this.store.remove(id);
      this.live.delete(id);
      return { ok: true };
    });
  }

  /** Deletes the sync job and its source in mailcow. True when nothing of it is left there (it may have been gone already). */
  private async dropConnection(owner: string, entry: { readonly jobId?: number | undefined; readonly sourceId?: number | undefined }): Promise<boolean> {
    try {
      if (entry.jobId !== undefined) await this.api.deleteSyncJob(owner, entry.jobId);
      if (entry.sourceId !== undefined) await this.api.deleteSyncSource(owner, entry.sourceId);
      return true;
    } catch (error) {
      this.log.warn({ kind: error instanceof MailcowApiError ? error.kind : 'unreachable' }, 'deleting an import sync job in mailcow failed; it is tried again');
      return false;
    }
  }

  // ---- following ------------------------------------------------------------------------------------------------

  /** Looks at every person's imports that are still going, once. Never overlaps itself and never throws. */
  public async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const owners = new Set(this.store.following().map((entry) => entry.owner));
      for (const owner of owners) {
        try {
          await this.locked(owner, () => this.refresh(owner));
        } catch (error) {
          this.log.warn({ kind: error instanceof Error ? error.name : 'unknown' }, 'following the mail imports of one person failed');
        }
      }
    } catch (error) {
      this.log.warn({ kind: error instanceof Error ? error.name : 'unknown' }, 'following the mail imports failed');
    } finally {
      this.ticking = false;
    }
  }

  private async refreshThrottled(owner: string): Promise<void> {
    const last = this.lastRefresh.get(owner);
    if (last !== undefined && this.now() - last < REFRESH_MIN_MS) return;
    await this.refresh(owner);
  }

  /** Brings one person's imports up to date with what mailcow says. A mailcow that cannot be reached leaves them as they were. */
  private async refresh(owner: string): Promise<void> {
    const entries = this.store.forOwner(owner).filter((entry) => isActive(entry) || entry.jobId !== undefined);
    if (entries.length === 0) return;
    this.lastRefresh.set(owner, this.now());
    let rows: SyncJobRow[];
    try {
      rows = await this.api.listSyncJobs(owner, { log: false });
    } catch (error) {
      this.log.warn({ kind: error instanceof MailcowApiError ? error.kind : 'unreachable' }, 'reading the sync jobs from mailcow failed');
      return;
    }
    let stats: MailboxStats | undefined;
    if (entries.some(isActive)) stats = await this.api.mailboxStats(owner).catch(() => undefined);
    for (const entry of entries) await this.advance(owner, entry, rows.find((row) => row.id === entry.jobId), stats);
  }

  /** Moves one import to the state its mailcow job is in. */
  private async advance(owner: string, entry: ImportRecord, row: SyncJobRow | undefined, stats: MailboxStats | undefined): Promise<void> {
    const now = this.now();
    if (!isActive(entry)) {
      if (entry.jobId === undefined) return;
      if (row === undefined) await this.store.update(entry.id, { jobId: undefined, sourceId: undefined });
      else if (entry.removeWhenDone && !row.running && (await this.dropConnection(owner, entry))) await this.store.update(entry.id, { jobId: undefined, sourceId: undefined });
      return;
    }
    const copied = stats === undefined ? null : Math.max(0, stats.messages - entry.baseline);
    const facts = this.live.get(entry.id) ?? { copied: null, paused: false, samples: [] };
    facts.copied = copied;
    facts.paused = row !== undefined && !row.active && !row.running;
    if (copied !== null && row?.running === true) facts.samples = [...facts.samples, { at: now, copied }].slice(-MAX_SAMPLES);
    this.live.set(entry.id, facts);

    if (row === undefined) {
      this.live.delete(entry.id);
      if (entry.sourceId !== undefined) await this.dropConnection(owner, { jobId: undefined, sourceId: entry.sourceId });
      await this.store.update(entry.id, { state: 'cancelled', finishedAt: now, jobId: undefined, sourceId: undefined, removedInMailcow: true });
      return;
    }
    if (row.running) {
      if (entry.state !== 'running') await this.store.update(entry.id, { state: 'running', runningSince: now });
      return;
    }
    if (row.success === null) {
      if (entry.state !== 'waiting') await this.store.update(entry.id, { state: 'waiting' });
      return;
    }
    await this.finish(owner, entry, row, copied);
  }

  /** The job ended: reads its log, records the result, and removes the saved connection when asked to. */
  private async finish(owner: string, entry: ImportRecord, row: SyncJobRow, copied: number | null): Promise<void> {
    const parsed = await this.readLog(owner, entry.jobId);
    const success = row.success === true;
    const code: ProblemCode | undefined = success ? undefined : (parsed?.problem ?? problemFromStatus(row.exitStatus) ?? 'unknown');
    const transferred = parsed?.transferred ?? (parsed === undefined ? copied : parsed.copiedLines);
    const removed = entry.removeWhenDone ? await this.dropConnection(owner, entry) : false;
    const updated = await this.store.update(entry.id, {
      state: success ? 'finished' : 'failed',
      finishedAt: this.now(),
      summary: {
        transferred,
        skipped: parsed?.skipped ?? null,
        errors: parsed?.errors ?? null,
        durationSeconds: parsed?.seconds === undefined ? null : Math.round(parsed.seconds),
        bytes: parsed?.bytes ?? null,
        foldersDone: parsed?.foldersDone ?? null,
        foldersTotal: parsed?.foldersToSync ?? null,
      },
      problem: code === undefined ? undefined : { code, evidence: parsed?.evidence ?? null },
      ...(removed ? { jobId: undefined, sourceId: undefined } : {}),
    });
    this.live.delete(entry.id);
    if (!updated) return;
    this.audit.recordAction(owner, success ? 'import_finished' : 'import_failed', entry.client);
    this.log.info({ provider: entry.provider, success }, 'mail import ended');
  }

  /** The parsed log of a finished job, or undefined when it cannot be had (too large, or not there). */
  private async readLog(owner: string, jobId: number | undefined): Promise<ParsedLog | undefined> {
    if (jobId === undefined) return undefined;
    try {
      const row = (await this.api.listSyncJobs(owner, { log: true })).find((candidate) => candidate.id === jobId);
      return row === undefined || row.log === '' ? undefined : parseImapsyncLog(row.log);
    } catch (error) {
      this.log.warn({ kind: error instanceof MailcowApiError ? error.kind : 'unreachable' }, 'reading the log of a finished sync job failed');
      return undefined;
    }
  }

  /** Runs `work` after everything already running for the same person has finished, so two requests cannot race on one person's imports. */
  private locked<T>(username: string, work: () => Promise<T>): Promise<T> {
    const key = normalizeOwner(username);
    const result = (this.chains.get(key) ?? Promise.resolve()).then(work);
    const settled = result.catch(() => undefined);
    this.chains.set(key, settled);
    void settled.finally(() => {
      if (this.chains.get(key) === settled) this.chains.delete(key);
    });
    return result;
  }
}

