import { describeProblem } from './import-problems.ts';
import type { ImportRecord } from './import-store.ts';

/** What the Import page draws for one import. Every sentence in it is written here; the page adds none of its own about the import. */
export interface JobView {
  readonly id: string;
  readonly provider: string;
  readonly providerName: string;
  readonly account: string;
  readonly state: ImportRecord['state'];
  readonly stage: string;
  readonly startedAt: number;
  readonly finishedAt: number | null;
  readonly elapsedSeconds: number;
  /** 0 to 1, or null when it cannot be said how far the copy is (the bar then shows that it is working, not how far). */
  readonly progress: number | null;
  /** `estimate` while the copy runs (the figures are counted from outside: see docs/import.md), `final` once it ended. */
  readonly progressKind: 'estimate' | 'final' | null;
  readonly messagesDone: number | null;
  readonly messagesTotal: number | null;
  readonly foldersDone: number | null;
  readonly foldersTotal: number | null;
  /** Only when the speed so far is steady enough to say. */
  readonly etaSeconds: number | null;
  readonly summary: { readonly transferred: number | null; readonly skipped: number | null; readonly errors: number | null; readonly durationSeconds: number | null; readonly bytes: number | null } | null;
  readonly problem: { readonly code: string; readonly title: string; readonly detail: string; readonly evidence: string | null } | null;
  readonly removeWhenDone: boolean;
  /** True while mailcow still holds the password inside the sync job. */
  readonly connectionSaved: boolean;
  readonly skippedFolders: number;
}

/** What is known about an import right now from outside its record. */
export interface LiveFacts {
  /** Messages that arrived in the mailbox since the import started, or null when mailcow could not be asked. */
  readonly copied: number | null;
  /** The job exists in mailcow but is switched off there. */
  readonly paused: boolean;
  readonly etaSeconds: number | null;
}

export const NO_LIVE_FACTS: LiveFacts = { copied: null, paused: false, etaSeconds: null };

const MS_PER_SECOND = 1_000;
/** Below this the bar would show a guess from a handful of messages. */
const MIN_SAMPLES = 3;
const MIN_SPAN_MS = 30_000;
const MIN_FRACTION = 0.02;
const MAX_FRACTION = 0.98;
const MAX_ETA_SECONDS = 48 * 3_600;
const ETA_ROUNDING_SECONDS = 10;

export interface Sample {
  readonly at: number;
  readonly copied: number;
}

/**
 * Seconds left, from the messages counted so far and how fast they came in the last stretch: only when at least three counts
 * span at least 30 seconds, the number of messages keeps rising, and the copy is between 2 and 98 percent of what was expected
 * (earlier it is a guess from nothing, later it is not worth saying). Undefined otherwise.
 */
export function estimateSeconds(samples: readonly Sample[], expected: number): number | undefined {
  const first = samples[0];
  const last = samples.at(-1);
  if (first === undefined || last === undefined || samples.length < MIN_SAMPLES || expected <= 0) return undefined;
  const span = last.at - first.at;
  const gained = last.copied - first.copied;
  const fraction = last.copied / expected;
  if (span < MIN_SPAN_MS || gained <= 0 || fraction < MIN_FRACTION || fraction > MAX_FRACTION) return undefined;
  const seconds = ((expected - last.copied) / gained) * (span / MS_PER_SECOND);
  if (!Number.isFinite(seconds) || seconds > MAX_ETA_SECONDS) return undefined;
  return Math.max(ETA_ROUNDING_SECONDS, Math.round(seconds / ETA_ROUNDING_SECONDS) * ETA_ROUNDING_SECONDS);
}

function stageOf(entry: ImportRecord, live: LiveFacts): string {
  switch (entry.state) {
    case 'waiting':
      return live.paused ? 'Paused in mailcow. Turn the sync job on in mailcow, or cancel this import.' : 'Waiting for mailcow to start the copy';
    case 'running':
      return 'Copying your mail';
    case 'finished':
      return 'Finished';
    case 'failed':
      return entry.problem === undefined ? 'The copy ended with an error' : describeProblem(entry.problem.code, entry.provider).title;
    case 'cancelled':
      return entry.removedInMailcow === true ? 'The sync job was removed in mailcow' : 'Cancelled';
  }
}

/** How far along the bar is: only a copy whose size is known exactly gets a percentage. */
function progressOf(entry: ImportRecord, copied: number | null): { progress: number | null; kind: JobView['progressKind'] } {
  if (entry.state === 'finished') return { progress: 1, kind: 'final' };
  const exact = entry.expectedExact && entry.expectedMessages !== null && entry.expectedMessages > 0 ? entry.expectedMessages : undefined;
  if (exact === undefined) return { progress: null, kind: null };
  if (entry.state === 'waiting') return { progress: 0, kind: 'estimate' };
  if (entry.state === 'running') return { progress: copied === null ? null : Math.min(MAX_FRACTION + 0.01, copied / exact), kind: copied === null ? null : 'estimate' };
  const done = entry.summary?.transferred;
  return done === undefined || done === null ? { progress: null, kind: null } : { progress: Math.min(1, done / exact), kind: 'final' };
}

export function viewOf(entry: ImportRecord, live: LiveFacts, now: number): JobView {
  const ended = entry.state === 'finished' || entry.state === 'failed' || entry.state === 'cancelled';
  const finishedAt = ended ? (entry.finishedAt ?? now) : null;
  const copied = entry.state === 'running' || entry.state === 'waiting' ? live.copied : (entry.summary?.transferred ?? live.copied);
  const { progress, kind } = progressOf(entry, entry.state === 'running' ? live.copied : copied);
  const summary = entry.summary;
  const problem = entry.problem === undefined ? null : { ...describeProblem(entry.problem.code, entry.provider), evidence: entry.problem.evidence };
  const exactTotal = entry.expectedExact ? entry.expectedMessages : null;
  return {
    id: entry.id,
    provider: entry.provider,
    providerName: entry.providerName,
    account: entry.account,
    state: entry.state,
    stage: stageOf(entry, live),
    startedAt: entry.startedAt,
    finishedAt,
    elapsedSeconds: Math.max(0, Math.round(((finishedAt ?? now) - entry.startedAt) / MS_PER_SECOND)),
    progress,
    progressKind: kind,
    messagesDone: copied,
    messagesTotal: entry.state === 'cancelled' ? null : exactTotal,
    foldersDone: summary?.foldersDone ?? null,
    foldersTotal: summary?.foldersTotal ?? null,
    etaSeconds: entry.state === 'running' ? live.etaSeconds : null,
    summary: summary === undefined ? null : { transferred: summary.transferred, skipped: summary.skipped, errors: summary.errors, durationSeconds: summary.durationSeconds, bytes: summary.bytes },
    problem: problem === null ? null : { code: problem.code, title: problem.title, detail: problem.detail, evidence: problem.evidence },
    removeWhenDone: entry.removeWhenDone,
    connectionSaved: entry.jobId !== undefined,
    skippedFolders: entry.skippedFolders,
  };
}
