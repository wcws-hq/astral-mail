/** What the event detail screen says: the date in words, the repeat, guests with their replies, the footer. Pure. */
import { dayOfWall, minuteOfDay } from '../dates';
import {
  ATTENDEE_ROLES,
  CLASSIFICATION_OPTIONS,
  PARTSTAT_LABELS,
  describeAlarm,
  eventRange,
  type EventModel,
  type Reply,
} from '../event-model';
import type { CalendarFormat } from '../format';
import { describeRepeat } from '../recurrence';

export interface GuestRow {
  key: string;
  name: string;
  email: string;
  /** 'Required, Accepted' style line. */
  detail: string;
  organizer: boolean;
}

type ReplyChoice = Exclude<Reply, 'needs-action' | 'delegated'>;

export const REPLY_CHOICES: readonly { reply: ReplyChoice; label: string; done: string }[] = [
  { reply: 'accepted', label: 'Accept', done: 'You accepted' },
  { reply: 'tentative', label: 'Maybe', done: 'You replied maybe' },
  { reply: 'declined', label: 'Decline', done: 'You declined' },
];

/** Whether the event repeats, or is one occurrence of a series. */
export function isRecurring(model: EventModel): boolean {
  return model.repeat.frequency !== 'never' || model.occurrenceId !== '';
}

/** The date and time as lines of words: 'Sunday, November 15' and '9:30 AM to 10:30 AM'. */
export function whenLines(model: EventModel, fmt: CalendarFormat): string[] {
  const range = eventRange(model);
  if (!range) return [];
  const startDay = dayOfWall(range.start);
  if (model.isAllDay) {
    const endDay = dayOfWall(range.end - 1);
    if (endDay.getTime() === startDay.getTime()) return [fmt.dayHeading(startDay), 'All day'];
    return [fmt.dayHeading(startDay), `to ${fmt.dayHeading(endDay)}`, 'All day'];
  }
  // An event that ends at midnight belongs to the day before.
  const endsAtMidnight = minuteOfDay(range.end) === 0 && range.end > range.start;
  const endDay = dayOfWall(endsAtMidnight ? range.end - 1 : range.end);
  if (endDay.getTime() === startDay.getTime()) {
    return [fmt.dayHeading(startDay), `${fmt.time(range.start)} to ${fmt.time(range.end)}`];
  }
  return [
    `${fmt.dayHeading(startDay)}, ${fmt.time(range.start)}`,
    `to ${fmt.dayHeading(endDay)}, ${fmt.time(range.end)}`,
  ];
}

/** The organizer first (when the guests do not include them), then the guests with their reply. */
export function guestRows(model: EventModel): GuestRow[] {
  if (model.attendees.length === 0) return [];
  const organizerEmail = model.organizer?.email?.toLowerCase() ?? '';
  const rows = model.attendees.map((guest): GuestRow => {
    const organizer = organizerEmail !== '' && guest.email.toLowerCase() === organizerEmail;
    const status = PARTSTAT_LABELS[guest.partstat] ?? guest.partstat;
    return {
      key: guest.email,
      name: guest.name || guest.email,
      email: guest.email,
      detail: `${organizer ? 'Organizer' : (ATTENDEE_ROLES.find((item) => item.value === guest.role)?.label ?? 'Required')}, ${status}`,
      organizer,
    };
  });
  if (model.organizer?.email && !rows.some((row) => row.organizer)) {
    const { name, email } = model.organizer;
    rows.unshift({ key: `organizer-${email}`, name: name || email, email, detail: 'Organizer', organizer: true });
  }
  return rows;
}

export interface DetailModel {
  title: string;
  when: string[];
  repeat: string | null;
  location: string;
  reminder: string | null;
  guests: GuestRow[];
  notes: string;
  links: string[];
  /** 'Public, shown as busy'. */
  footer: string;
  /** Present when the person is invited: the reply to show as chosen. */
  invitation: { reply: Reply } | null;
  recurring: boolean;
  /** Whether one occurrence can be told apart from the series. */
  canScope: boolean;
  canEdit: boolean;
  canDelete: boolean;
}

export function detailModel(model: EventModel, fmt: CalendarFormat): DetailModel {
  const privacy = CLASSIFICATION_OPTIONS.find((item) => item.value === model.classification)?.label ?? 'Public';
  const recurring = isRecurring(model);
  return {
    title: model.summary.trim() === '' ? 'No title' : model.summary,
    when: whenLines(model, fmt),
    repeat: model.repeat.frequency === 'never' ? null : describeRepeat(model.repeat),
    location: model.location,
    reminder: model.alarm.enabled ? describeAlarm(model.alarm) : null,
    guests: guestRows(model),
    notes: model.comment.trim(),
    links: model.attachUrls.map((item) => item.value).filter((value) => value.trim() !== ''),
    footer: `${privacy}, ${model.isTransparent ? 'shown as free' : 'shown as busy'}`,
    invitation: model.userHasRSVP ? { reply: model.reply } : null,
    recurring,
    canScope: recurring && model.occurrenceId !== '',
    canEdit: model.isEditable,
    canDelete: model.isErasable,
  };
}

/** The address a maps app opens for a place. */
export function mapsUrl(place: string, platform: string): string {
  const query = encodeURIComponent(place);
  return platform === 'ios' ? `https://maps.apple.com/?q=${query}` : `geo:0,0?q=${query}`;
}
