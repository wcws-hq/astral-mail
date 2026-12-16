/**
 * Plain-language highlights computed from the loaded data. A sentence is only produced when the data behind it was
 * loaded and the statement is true; sources that failed or have not loaded simply contribute nothing.
 */
import { eventsAtOffset, nextEvent } from './agenda.js';
import { busiestDay } from './aggregate.js';
import { DAY_COUNT } from './queries.js';

const MAX_HIGHLIGHTS = 5;

export const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function unreadSentence(unseen) {
  if (!Number.isFinite(unseen)) return null;
  if (unseen === 0) return 'Your inbox has no unread messages.';
  return `${plural(unseen, 'message')} ${unseen === 1 ? 'is' : 'are'} unread in your inbox.`;
}

function eventSentences(groups) {
  const today = eventsAtOffset(groups, 0);
  const tomorrow = eventsAtOffset(groups, 1);
  const out = [];
  if (today > 0) out.push(`You have ${plural(today, 'event')} left today.`);
  if (tomorrow > 0) out.push(`You have ${plural(tomorrow, 'event')} tomorrow.`);
  return out;
}

/**
 * @param {{
 *   inboxUnseen?: number | null,
 *   buckets?: object[] | null,
 *   topSender?: {name: string, count: number} | null,
 *   eventGroups?: object[] | null,
 *   taskSplit?: {overdue: object[]} | null,
 *   formatDay: (date: Date) => string,
 * }} data
 * @returns {string[]} at most five sentences, most useful first
 */
export function buildHighlights(data) {
  const out = [];
  const unread = unreadSentence(data.inboxUnseen ?? Number.NaN);
  if (unread) out.push(unread);

  if (data.eventGroups) {
    const sentences = eventSentences(data.eventGroups);
    out.push(...sentences);
    if (sentences.length === 0) {
      const next = nextEvent(data.eventGroups);
      if (next) out.push(`Your next event is ${next.event.title || 'untitled'} on ${data.formatDay(next.date)}.`);
    }
  }

  const overdue = data.taskSplit?.overdue.length ?? 0;
  if (overdue > 0) out.push(`${plural(overdue, 'task')} ${overdue === 1 ? 'is' : 'are'} overdue.`);

  if (data.topSender && data.topSender.count > 1) {
    out.push(`Most mail this week came from ${data.topSender.name}, ${plural(data.topSender.count, 'message')}.`);
  }

  const busiest = data.buckets ? busiestDay(data.buckets) : null;
  if (busiest) out.push(`Your busiest day in the last ${DAY_COUNT} days was ${data.formatDay(busiest.date)}, with ${plural(busiest.total, 'message')}.`);

  return out.slice(0, MAX_HIGHLIGHTS);
}
