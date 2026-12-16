/** Pure rules of selecting messages, the actions a swipe stands for, and how labels are toggled on a selection. */
import type { SwipeAction } from '@/settings/preferences';
import type { IconName } from '@/ui/icon';
import type { ListRow } from '../message-list';
import type { MessageSummary } from '../messages';

export type SwipeDirection = 'left' | 'right';

export interface SwipeContext {
  read: boolean;
  inTrash: boolean;
  inArchive: boolean;
  snoozable: boolean;
}

/** The actions that take the message out of the list: the row leaves the screen when the swipe goes through. */
export const removesRow = (action: SwipeAction): boolean => action === 'archive' || action === 'trash';

export interface SwipeSpec {
  action: Exclude<SwipeAction, 'none'>;
  label: string;
  icon: IconName;
  tone: 'accent' | 'danger' | 'neutral';
  /** The toast that confirms it, empty when the change is visible by itself. */
  done: string;
}

/** The action a swipe in a direction does, from the person's settings. Swipe right is `swipeRight`. */
export const actionFor = (
  direction: SwipeDirection,
  prefs: { swipeLeft: SwipeAction; swipeRight: SwipeAction },
): SwipeAction => (direction === 'right' ? prefs.swipeRight : prefs.swipeLeft);

/** What a swipe shows and does for one message, or null when it does nothing here (no swipe, nowhere to snooze to). */
export function swipeSpec(action: SwipeAction, context: SwipeContext): SwipeSpec | null {
  switch (action) {
    case 'archive':
      return context.inArchive ? null : { action, label: 'Archive', icon: 'archive', tone: 'accent', done: 'Archived' };
    case 'trash':
      return context.inTrash
        ? { action, label: 'Delete', icon: 'trash', tone: 'danger', done: 'Deleted' }
        : { action, label: 'Trash', icon: 'trash', tone: 'danger', done: 'Moved to trash' };
    case 'read':
      return context.read
        ? { action, label: 'Mark unread', icon: 'mail', tone: 'neutral', done: 'Marked as unread' }
        : { action, label: 'Mark read', icon: 'mail-open', tone: 'neutral', done: 'Marked as read' };
    case 'snooze':
      return context.snoozable ? { action, label: 'Snooze', icon: 'clock', tone: 'neutral', done: '' } : null;
    case 'none':
      return null;
  }
}

export function toggleKey(selected: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(selected);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export const allKeys = (rows: readonly ListRow[]): Set<string> => new Set(rows.map((row) => row.key));

/** Keeps the selected keys that are still in the list (a message that was archived or moved leaves it). */
export function pruneSelection(selected: ReadonlySet<string>, rows: readonly ListRow[]): Set<string> {
  const present = allKeys(rows);
  const kept = [...selected].filter((key) => present.has(key));
  return kept.length === selected.size ? new Set(selected) : new Set(kept);
}

/** What a screen reader hears when the number of selected messages changes. */
export function selectionAnnouncement(count: number, total: number): string {
  if (count === 0) return 'No messages selected';
  if (count === total) return `All ${count} ${count === 1 ? 'message' : 'messages'} selected`;
  return `${count} ${count === 1 ? 'message' : 'messages'} selected`;
}

export interface BulkState {
  /** Every selected message is read, so the action offered is Mark unread. */
  allRead: boolean;
  allStarred: boolean;
}

/** From the headers of the selected rows. A row without a header counts as unread and not starred. */
export function bulkState(rows: readonly ListRow[]): BulkState {
  const loaded = rows.map((row) => row.message);
  return {
    allRead: rows.length > 0 && loaded.every((message) => message?.read === true),
    allStarred: rows.length > 0 && loaded.every((message) => message?.flagged === true),
  };
}

export type LabelState = 'all' | 'some' | 'none';

/** Whether a label is on all, some or none of the messages. */
export function labelState(labelId: string, messages: readonly (MessageSummary | undefined)[]): LabelState {
  const have = messages.filter((message) => message?.labels.includes(labelId) === true).length;
  if (have === 0) return 'none';
  return have === messages.length ? 'all' : 'some';
}

/** Choosing a label that is on all the messages removes it; otherwise it is added to those that lack it. */
export const labelOperation = (state: LabelState): 'add' | 'remove' => (state === 'all' ? 'remove' : 'add');

/** The flags of a message after a label is added or removed. */
export function withLabel(flags: readonly string[], labelId: string, operation: 'add' | 'remove'): string[] {
  const rest = flags.filter((flag) => flag !== labelId);
  return operation === 'add' ? [...rest, labelId] : rest;
}

export type RowActionName = 'select' | 'archive' | 'trash' | 'read' | 'star' | 'snooze';

export interface RowAction {
  name: RowActionName;
  label: string;
}

/** The actions a screen reader offers on a row: the same things a swipe or a long press does, without the gesture. */
export function rowActions(context: SwipeContext & { starred: boolean }): RowAction[] {
  return [
    { name: 'select', label: 'Select' },
    ...(context.inArchive ? [] : [{ name: 'archive' as const, label: 'Archive' }]),
    { name: 'trash', label: context.inTrash ? 'Delete' : 'Move to trash' },
    { name: 'read', label: context.read ? 'Mark unread' : 'Mark read' },
    { name: 'star', label: context.starred ? 'Remove star' : 'Star' },
    ...(context.snoozable ? [{ name: 'snooze' as const, label: 'Snooze' }] : []),
  ];
}
