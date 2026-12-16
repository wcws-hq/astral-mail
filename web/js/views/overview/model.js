/**
 * DOM-free page model: turns the per-source states into everything the cards show. A source state is
 * {status: 'loading' | 'ready' | 'error', data?, error?}; a card whose sources are not ready gets no derived values.
 */
import { groupEvents, splitTasks } from './agenda.js';
import { attachmentShare, busiestDay, rankFolders, rankSenders, sumTotals, topSenderInDays, weekComparison, weekdayProfile } from './aggregate.js';
import { buildHighlights } from './highlights.js';

export const LOADING = { status: 'loading' };

/** Combines source states for a card: the first error wins, then loading, otherwise ready. */
export function combine(...states) {
  const failed = states.find((state) => state?.status === 'error');
  if (failed) return { status: 'error', error: failed.error };
  if (states.some((state) => !state || state.status === 'loading')) return LOADING;
  return { status: 'ready' };
}

const dataOf = (state) => (state?.status === 'ready' ? state.data : null);

/**
 * @param {Record<'mail'|'counts'|'volume'|'recent'|'events'|'tasks'|'contacts', {status: string, data?: any, error?: Error}>} states
 * @param {{
 *   today: Date, nowWall: number, firstDay: number, ownEmails: Set<string>, formatDay: (date: Date) => string,
 *   liveUnseen?: number | null, quota?: {percent: number, label: string} | null,
 * }} context liveUnseen and quota come from the shared mail store, which the sidebar keeps current
 */
export function derive(states, context) {
  const counts = dataOf(states.counts);
  const volume = dataOf(states.volume);
  const recent = dataOf(states.recent);
  const events = dataOf(states.events);
  const tasks = dataOf(states.tasks);
  const out = { contacts: dataOf(states.contacts), recent, quota: context.quota ?? null };

  const inboxCounts = counts?.entries.find((entry) => entry.type === 'inbox' && entry.total !== null) ?? null;
  out.inboxTotal = inboxCounts?.total ?? recent?.inboxTotal ?? null;
  out.inboxUnseen = Number.isFinite(context.liveUnseen) ? context.liveUnseen : (inboxCounts?.unseen ?? null);

  if (counts) {
    out.folders = rankFolders(counts.entries);
    out.foldersOmitted = counts.omitted;
  }

  if (volume) {
    const { buckets } = volume;
    out.buckets = buckets;
    out.total = sumTotals(buckets, 0, buckets.length);
    out.unreadInPeriod = buckets.reduce((sum, bucket) => sum + bucket.unread, 0);
    out.average = buckets.length > 0 ? out.total / buckets.length : 0;
    out.week = weekComparison(buckets);
    out.profile = weekdayProfile(buckets, context.firstDay);
    out.busiest = busiestDay(buckets);
  }

  if (recent) {
    out.senders = rankSenders(recent.messages, context.ownEmails, 5);
    out.attachments = attachmentShare(recent.messages);
    out.topSender = volume ? topSenderInDays(recent.messages, volume.buckets, 7, context.ownEmails) : null;
  }

  if (events) out.eventGroups = groupEvents(events.events, context.today, context.nowWall);
  if (tasks) out.taskSplit = splitTasks(tasks.tasks, context.today, context.nowWall);

  out.highlights = buildHighlights({
    inboxUnseen: out.inboxUnseen,
    buckets: out.buckets ?? null,
    topSender: out.topSender ?? null,
    eventGroups: out.eventGroups ?? null,
    taskSplit: out.taskSplit ?? null,
    formatDay: context.formatDay,
  });
  return out;
}
