/** DOM-free rules for the mail import jobs: how counts, time and size read, what a state looks like, and which changes deserve a toast. */

const NUMBERS = new Intl.NumberFormat('en-US');
const BYTE_UNITS = ['KB', 'MB', 'GB', 'TB'];
const BYTES_PER_UNIT = 1024;

/** What each job state is called and which tone its chip and bar take. */
const STATES = {
  waiting: { label: 'Waiting', tone: 'gray' },
  running: { label: 'Copying', tone: 'blue' },
  finished: { label: 'Finished', tone: 'green' },
  failed: { label: 'Needs attention', tone: 'red' },
  cancelled: { label: 'Cancelled', tone: 'gray' },
};

/** @param {string} state */
export function describeState(state) {
  return STATES[state] ?? { label: state, tone: 'gray' };
}

/** A job that is still queued or copying. */
export function isActive(job) {
  return job.state === 'waiting' || job.state === 'running';
}

export const formatNumber = (value) => NUMBERS.format(value);

export function formatBytes(bytes) {
  if (bytes < BYTES_PER_UNIT) return `${bytes} B`;
  let value = bytes;
  let unit = -1;
  while (value >= BYTES_PER_UNIT && unit < BYTE_UNITS.length - 1) {
    value /= BYTES_PER_UNIT;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${BYTE_UNITS[unit]}`;
}

/** A length of time as people say it: "less than a minute", "14 min", "2 h 05 min". */
export function formatDuration(seconds) {
  const minutes = Math.round(Math.max(0, seconds) / 60);
  if (seconds < 45) return 'less than a minute';
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

/** "about 12 min left (estimate)". The server only sends a time when it thinks it is honest. */
export function formatEta(seconds) {
  if (seconds < 45) return 'less than a minute left (estimate)';
  return `about ${formatDuration(Math.ceil(seconds / 60) * 60)} left (estimate)`;
}

/** Seconds the job has been going: the server's figure plus the time since it arrived, while the job is still active. */
export function elapsedNow(job, receivedAt, now) {
  return isActive(job) ? job.elapsedSeconds + Math.max(0, (now - receivedAt) / 1000) : job.elapsedSeconds;
}

export function elapsedText(job, seconds) {
  return job.state === 'waiting' ? `Waiting for ${formatDuration(seconds)}` : `Running for ${formatDuration(seconds)}`;
}

/** "1,204 of about 5,300 messages · 12 of 40 folders"; empty when the server knows nothing yet. */
export function describeCounts(job) {
  const parts = [];
  if (job.messagesDone !== null && job.messagesTotal !== null) {
    parts.push(`${formatNumber(job.messagesDone)} of ${job.progressKind === 'estimate' ? 'about ' : ''}${formatNumber(job.messagesTotal)} messages`);
  } else if (job.messagesDone !== null) {
    parts.push(`${formatNumber(job.messagesDone)} ${job.messagesDone === 1 ? 'message' : 'messages'} copied so far`);
  }
  if (job.foldersDone !== null && job.foldersTotal !== null) parts.push(`${formatNumber(job.foldersDone)} of ${formatNumber(job.foldersTotal)} folders`);
  return parts.join(' \u00b7 ');
}

/**
 * What the bar shows. `percent` is null for an indeterminate bar. Finished fills it green, failed turns it red and
 * keeps how far it got, cancelled stays grey.
 */
export function barModel(job) {
  const known = job.progress === null ? null : Math.round(Math.min(1, Math.max(0, job.progress)) * 100);
  if (job.state === 'finished') return { percent: 100, tone: 'green' };
  if (job.state === 'failed') return { percent: known ?? ((job.messagesDone ?? 0) > 0 ? 100 : 0), tone: 'red' };
  if (job.state === 'cancelled') return { percent: known ?? 0, tone: 'gray' };
  return { percent: known, tone: 'accent' };
}

/** The quiet facts under a finished job. */
export function summaryItems(job) {
  const items = [];
  const { summary } = job;
  if (summary) {
    if (summary.transferred !== null) items.push(`${formatNumber(summary.transferred)} ${summary.transferred === 1 ? 'message' : 'messages'} copied`);
    if (summary.skipped !== null && summary.skipped > 0) items.push(`${formatNumber(summary.skipped)} skipped`);
    if (summary.errors !== null && summary.errors > 0) items.push(`${formatNumber(summary.errors)} ${summary.errors === 1 ? 'error' : 'errors'}`);
    if (summary.bytes !== null) items.push(formatBytes(summary.bytes));
    if (summary.durationSeconds !== null) items.push(`took ${formatDuration(summary.durationSeconds)}`);
  }
  if (job.skippedFolders > 0) items.push(`${formatNumber(job.skippedFolders)} ${job.skippedFolders === 1 ? 'folder' : 'folders'} left out`);
  return items;
}

/** Whether the password is still inside the mailcow sync job, said plainly. */
export function connectionNote(job) {
  if (isActive(job)) {
    return job.removeWhenDone
      ? 'The saved connection is removed from mailcow when the import ends.'
      : 'The saved connection stays in mailcow after the import, so you can remove it yourself.';
  }
  return job.connectionSaved
    ? 'The connection, including the password for the other account, is still saved in mailcow.'
    : 'The saved connection has been removed from mailcow.';
}

/** The line in the sidebar while something is copying, or null when nothing is. */
export function pillModel(jobs) {
  const active = jobs.filter(isActive);
  if (active.length === 0) return null;
  const lead = active.find((job) => job.state === 'running') ?? active[0];
  const more = active.length - 1;
  const percent = lead.progress === null ? null : Math.round(Math.min(1, Math.max(0, lead.progress)) * 100);
  return { text: `Importing from ${lead.providerName}${more > 0 ? ` and ${more} more` : ''}`, percent };
}

/**
 * The jobs that ended between two looks at the list: seen active before, finished or failed now. Nothing is reported on
 * the first look (`previous` is null), so reloading the page does not replay old results.
 */
export function endedJobs(previous, next) {
  if (previous === null) return [];
  const before = new Map(previous.map((job) => [job.id, job]));
  return next.filter((job) => (job.state === 'finished' || job.state === 'failed') && before.has(job.id) && isActive(before.get(job.id)));
}

/** @returns {{message: string, type: 'success' | 'error'}} */
export function endToast(job) {
  if (job.state === 'failed') return { message: `Import from ${job.providerName} needs attention`, type: 'error' };
  const copied = job.summary?.transferred ?? null;
  const detail = copied === null ? '' : `: ${formatNumber(copied)} ${copied === 1 ? 'message' : 'messages'} copied`;
  return { message: `Import from ${job.providerName} finished${detail}`, type: 'success' };
}
