/** Pure view-model of one message row: what to show and what a screen reader says. */
import type { ListRow } from '../message-list';
import { addressLabel, type Address, type Label } from '../messages';

/** Labels shown on a row before the rest are folded into "+N". */
export const MAX_ROW_LABELS = 2;
/** Deepest indentation of a reply in a thread, in steps. */
const MAX_LEVEL = 3;

export interface RowContext {
  /** Sent and Drafts show who the message went to. */
  showRecipient: boolean;
  labels: readonly Label[];
  /** The server reports threads for this list and the person wants them grouped. */
  threads: boolean;
  /** Root uids (as text) of collapsed threads. */
  collapsed: ReadonlySet<string>;
}

export interface RowModel {
  key: string;
  uid: number;
  /** False while the header of the message has not arrived. */
  loaded: boolean;
  unread: boolean;
  flagged: boolean;
  hasAttachment: boolean;
  /** The sender, or "To: ..." for Sent and Drafts. */
  primary: string;
  avatarName: string;
  avatarEmail: string;
  subject: string;
  /** SOGo's own short date (RelativeDate). */
  date: string;
  labels: Label[];
  moreLabels: number;
  thread: { count: number; collapsed: boolean } | null;
  /** Indentation step of a reply inside a thread, 0 for everything else. */
  level: number;
  accessibilityLabel: string;
}

const NO_SUBJECT = '(no subject)';

/** The names of the people a message went to, or what to say when there are none. */
export function recipientsText(to: readonly Address[]): string {
  const names = to.map(addressLabel).filter(Boolean);
  return names.length > 0 ? names.join(', ') : 'No recipient';
}

/** The label definitions among a message's flags, in the order of the definitions. */
export function labelsOf(flags: readonly string[], defs: readonly Label[]): Label[] {
  const set = new Set(flags);
  return defs.filter((label) => set.has(label.id));
}

export function rowModel(row: ListRow, context: RowContext): RowModel {
  const message = row.message;
  const base = { key: row.key, uid: row.entry.uid };
  if (!message) {
    return {
      ...base,
      loaded: false,
      unread: false,
      flagged: false,
      hasAttachment: false,
      primary: '',
      avatarName: '',
      avatarEmail: '',
      subject: '',
      date: '',
      labels: [],
      moreLabels: 0,
      thread: null,
      level: 0,
      accessibilityLabel: 'Loading message',
    };
  }
  const sender = message.from[0];
  const first = (context.showRecipient ? message.to[0] : sender) ?? sender;
  const primary = context.showRecipient
    ? `To: ${recipientsText(message.to)}`
    : sender
      ? addressLabel(sender) || 'Unknown sender'
      : 'Unknown sender';
  const subject = message.subject.trim() === '' ? NO_SUBJECT : message.subject.trim();
  const all = labelsOf(message.labels, context.labels);
  const shown = all.slice(0, MAX_ROW_LABELS);
  const entry = row.entry;
  const thread =
    context.threads && entry.first && entry.count > 1
      ? { count: entry.count, collapsed: context.collapsed.has(String(entry.uid)) }
      : null;
  const level = context.threads && !entry.first ? Math.min(Math.max(entry.level, 0), MAX_LEVEL) : 0;
  const unread = !message.read;
  const spoken = [
    unread ? 'Unread' : '',
    message.flagged ? 'Starred' : '',
    context.showRecipient ? primary : `From ${primary}`,
    subject,
    message.date,
    message.hasAttachment ? 'Has an attachment' : '',
    thread ? `Conversation of ${thread.count} messages${thread.collapsed ? ', collapsed' : ''}` : '',
    all.length > 0 ? `Labels: ${all.map((label) => label.name).join(', ')}` : '',
  ].filter(Boolean);
  return {
    ...base,
    loaded: true,
    unread,
    flagged: message.flagged,
    hasAttachment: message.hasAttachment,
    primary,
    avatarName: first ? first.name : '',
    avatarEmail: first ? first.email : '',
    subject,
    date: message.date,
    labels: shown,
    moreLabels: all.length - shown.length,
    thread,
    level,
    accessibilityLabel: `${spoken.join('. ')}.`,
  };
}
