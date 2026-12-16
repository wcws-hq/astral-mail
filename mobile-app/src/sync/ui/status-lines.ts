/** The quiet status under a sync switch, in plain words, from the last report of that feature. */
import { FATAL_CANCELLED, FATAL_SESSION, type FeatureId, type FeatureReport } from '../feature';

export type StatusTone = 'quiet' | 'warn' | 'error';

export interface StatusLine {
  text: string;
  tone: StatusTone;
}

export interface FeatureStatus {
  headline: string;
  tone: StatusTone;
  details: StatusLine[];
}

const NOUNS: Record<FeatureId, { one: string; many: string }> = {
  calendar: { one: 'event', many: 'events' },
  contacts: { one: 'contact', many: 'contacts' },
};

const SHOWN_ERRORS = 3;

/** "just now", "5 minutes ago": the time since `then`, at the precision a person cares about. */
export function relativeTime(then: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - then) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes === 1 ? '1 minute ago' : `${String(minutes)} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? '1 hour ago' : `${String(hours)} hours ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 day ago' : `${String(days)} days ago`;
}

function items(feature: FeatureId, count: number): string {
  const noun = NOUNS[feature];
  return `${String(count)} ${count === 1 ? noun.one : noun.many}`;
}

/** "12 events copied to the phone, 3 to the server"; null when neither number is above zero. */
function pair(
  feature: FeatureId,
  toPhone: number,
  toServer: number,
  verb: string,
  phoneWords: string,
  serverWords: string,
): string | null {
  if (toPhone > 0 && toServer > 0) {
    return `${items(feature, toPhone)} ${verb} ${phoneWords}, ${String(toServer)} ${serverWords}`;
  }
  if (toPhone > 0) return `${items(feature, toPhone)} ${verb} ${phoneWords}`;
  if (toServer > 0) return `${items(feature, toServer)} ${verb} ${serverWords}`;
  return null;
}

function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

function problems(report: FeatureReport): StatusLine[] {
  const lines = report.errors
    .slice(0, SHOWN_ERRORS)
    .map((error): StatusLine => ({ text: sentence(error.message), tone: 'error' }));
  const more = report.errors.length - SHOWN_ERRORS;
  if (more > 0) lines.push({ text: `and ${String(more)} more`, tone: 'error' });
  return lines;
}

function changes(report: FeatureReport): StatusLine[] {
  const { feature, counts } = report;
  const lines: StatusLine[] = [];
  const copied = pair(
    feature,
    counts.createdNative + counts.updatedNative,
    counts.createdRemote + counts.updatedRemote,
    'copied',
    'to the phone',
    'to the server',
  );
  if (copied) lines.push({ text: `${copied}.`, tone: 'quiet' });
  const removed = pair(
    feature,
    counts.deletedNative,
    counts.deletedRemote,
    'removed',
    'from the phone',
    'from the server',
  );
  if (removed) lines.push({ text: `${removed}.`, tone: 'quiet' });
  if (counts.linked > 0) {
    lines.push({
      text: `${items(feature, counts.linked)} already on the phone ${counts.linked === 1 ? 'was' : 'were'} matched with the server copy instead of being added twice.`,
      tone: 'quiet',
    });
  }
  if (counts.reverted > 0) {
    lines.push({
      text: `${String(counts.reverted)} ${counts.reverted === 1 ? 'change' : 'changes'} made on the phone ${counts.reverted === 1 ? 'was' : 'were'} undone because the server does not allow ${counts.reverted === 1 ? 'it' : 'them'}.`,
      tone: 'warn',
    });
  }
  if (report.conflicts > 0) {
    const many = report.conflicts !== 1;
    lines.push({
      text: `${String(report.conflicts)} ${many ? 'items were' : 'item was'} changed on both sides; the server version was kept.`,
      tone: 'quiet',
    });
  }
  if (report.guarded > 0) {
    lines.push({
      text: `Deleting ${items(feature, report.guarded)} on the phone was not copied to the server. ${report.guarded === 1 ? 'It was' : 'They were'} restored.`,
      tone: 'warn',
    });
  }
  return lines;
}

function stopped(fatal: string): { headline: string; tone: StatusTone } {
  if (fatal === FATAL_SESSION) {
    return {
      headline: 'Sync stopped because the server no longer accepts this sign-in. Open the app and sign in again.',
      tone: 'error',
    };
  }
  if (fatal === FATAL_CANCELLED) return { headline: 'The last sync was interrupted.', tone: 'quiet' };
  return { headline: `Sync stopped. ${sentence(fatal)}`, tone: 'error' };
}

export function describeFeatureStatus(
  report: FeatureReport | undefined,
  options: { running: boolean; now: number },
): FeatureStatus {
  if (options.running) return { headline: 'Syncing now', tone: 'quiet', details: [] };
  if (!report) return { headline: 'Not synced yet', tone: 'quiet', details: [] };
  const details = [...changes(report), ...problems(report)];
  if (report.fatal !== undefined) return { ...stopped(report.fatal), details };
  const when = relativeTime(report.finishedAt, options.now);
  if (!report.ok) return { headline: `Synced ${when}, with problems`, tone: 'warn', details };
  if (details.length === 0) details.push({ text: 'Everything was already up to date.', tone: 'quiet' });
  return { headline: `Synced ${when}`, tone: 'quiet', details };
}
