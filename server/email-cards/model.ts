/**
 * The normalized card model: the only thing that leaves the server. Extractors read markup into `Entity` values,
 * a normalizer turns one entity into one `Card` (or refuses it), and the browser draws cards. Nothing in a card is
 * markup: every string is plain text that has been cleaned and length-capped (values.ts).
 */

export type CardStatus =
  | 'confirmed'
  | 'cancelled'
  | 'updated'
  | 'pending'
  | 'processing'
  | 'payment-due'
  | 'in-transit'
  | 'ready'
  | 'delivered'
  | 'returned'
  | 'problem';

export type CardSource = 'jsonld' | 'microdata' | 'ical';

type FieldKind = 'text' | 'money' | 'date' | 'datetime' | 'link' | 'list';

/** One labelled value. `money` carries its ISO 4217 code in `currency`; `list` holds several strings; the rest hold one. */
interface CardField {
  readonly label: string;
  readonly kind: FieldKind;
  readonly value: string | readonly string[];
  readonly currency?: string;
}

type ActionType = 'link' | 'rsvp' | 'join' | 'track';

export interface CardAction {
  readonly label: string;
  readonly kind: 'primary' | 'secondary';
  readonly type: ActionType;
  /** An absolute http(s) address, or null for an action the page performs itself (the RSVP answers). */
  readonly url: string | null;
  /** The host of `url`, lower case, for the "leaving the app" confirmation. Null when there is no url. */
  readonly host: string | null;
  /** True when the host belongs to the sender's own domain (the page asks no question for those). */
  readonly sameDomain: boolean;
  /** For type 'rsvp': the iMIP answer this button gives. */
  readonly response?: 'accept' | 'decline' | 'tentative';
}

export interface Card {
  /** Stable for the same content: type plus the identifying values (order number, event UID and sequence). */
  readonly id: string;
  /** The registry key of the normalizer that made the card ('calendar', 'order', ...). */
  readonly type: string;
  readonly title: string;
  readonly subtitle: string;
  readonly status: CardStatus | null;
  /**
   * Named instants as ISO 8601: `2026-11-20T15:00:00+01:00` (zone known), `...Z` (UTC), `2026-11-20T15:00:00` (floating, the
   * wall clock of whoever reads it) or `2026-11-20` (a whole day, the end inclusive). Keys: start, end, due, ordered, ...
   */
  readonly dates: Readonly<Record<string, string>>;
  /** IANA name of the zone the dates were written in, when known. */
  readonly timeZone: string | null;
  readonly allDay: boolean;
  readonly fields: readonly CardField[];
  /** A signed same-origin path of the image proxy (never the sender's address), or null. */
  readonly image: string | null;
  readonly actions: readonly CardAction[];
  readonly source: CardSource;
  /** Every format the same card was found in (de-duplicated), the first being `source`. */
  readonly sources: readonly CardSource[];
  readonly confidence: { readonly hasAllRequired: true; readonly duplicates: number };
  /** The identifiers the sender printed: orderNumber, uid, ... */
  readonly ids: Readonly<Record<string, string>>;
  readonly sender: { readonly domain: string; readonly matchesLinks: boolean };
  /** Per-type structured values for the renderer (attendees, items, ...). JSON only. */
  readonly data: Readonly<Record<string, unknown>>;
}

/** Facts about the message every normalizer may need. */
export interface MessageContext {
  /** The sender's address domain, lower case ('' when unknown). */
  readonly senderDomain: string;
  /** The signed-in user's address, lower case. */
  readonly selfEmail: string;
  /** Turns an absolute image URL into the signed same-origin proxy path. */
  readonly proxyImage: (url: string) => string;
  /** The message's <base href> (absolute http or https), for relative addresses in markup; null when there is none. */
  readonly baseUrl: string | null;
  /** The current time (injected so tests are stable). */
  readonly now: number;
}

/** A node read from JSON-LD or Microdata: a type name list and named values. Values are text, numbers or nested things. */
export interface SchemaThing {
  readonly kind: 'schema';
  /** The item's own identifier (JSON-LD @id, Microdata itemid), when it has one. */
  readonly id?: string;
  readonly source: 'jsonld' | 'microdata';
  /** Short type names ('Order', 'Offer'): the schema.org prefix is already stripped. */
  readonly types: readonly string[];
  readonly props: ReadonlyMap<string, readonly SchemaValue[]>;
}
export type SchemaValue = string | number | boolean | SchemaThing;

/** An event read from a text/calendar part (extractors/ical.ts). Times are already resolved. */
export interface CalendarEntity {
  readonly kind: 'ical';
  readonly method: string | null;
  readonly uid: string;
  readonly sequence: number;
  readonly summary: string;
  readonly description: string;
  readonly location: string;
  readonly url: string;
  readonly status: string;
  readonly start: ResolvedTime | null;
  readonly end: ResolvedTime | null;
  readonly organizer: { readonly name: string; readonly email: string } | null;
  readonly attendees: readonly { readonly name: string; readonly email: string; readonly partstat: string; readonly role: string }[];
  readonly recurrence: RecurrenceRule | null;
  readonly recurrenceId: boolean;
  readonly conferenceUrls: readonly string[];
}

/** A resolved iCalendar time: `iso` follows the Card.dates forms; `zone` is an IANA name when the zone is known. */
export interface ResolvedTime {
  readonly iso: string;
  readonly zone: string | null;
  readonly allDay: boolean;
  readonly floating: boolean;
  /** The instant in milliseconds (UTC); for floating and all-day values the wall clock read as UTC, only good for comparing. */
  readonly ms: number;
}

export interface RecurrenceRule {
  readonly freq: 'SECONDLY' | 'MINUTELY' | 'HOURLY' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  readonly interval: number;
  /** RFC 5545 BYDAY values: 'MO' or with an ordinal '1MO', '-1FR'. */
  readonly byDay: readonly string[];
  readonly byMonthDay: readonly number[];
  readonly byMonth: readonly number[];
  readonly count: number | null;
  readonly until: string | null;
  /** True when the rule uses parts the card does not word (BYSETPOS, BYHOUR, BYWEEKNO, ...): the browser then says only how often it repeats. */
  readonly complex: boolean;
}

export type Entity = SchemaThing | CalendarEntity;

/**
 * One card type on the server. Adding a type is adding one of these (normalizers/<type>.ts) and one line in registry.ts.
 * `accepts` is cheap and decides whether `normalize` is asked; `normalize` returns null when the required fields are missing.
 */
export interface Normalizer {
  readonly type: string;
  readonly accepts: (entity: Entity) => boolean;
  readonly normalize: (entity: Entity, context: MessageContext) => Card | null;
}

/** Builds a Normalizer whose `normalize` receives the entity already narrowed by `accepts`. */
export function defineNormalizer<Narrowed extends Entity>(spec: {
  readonly type: string;
  readonly accepts: (entity: Entity) => entity is Narrowed;
  readonly normalize: (entity: Narrowed, context: MessageContext) => Card | null;
}): Normalizer {
  return {
    type: spec.type,
    accepts: spec.accepts,
    normalize: (entity, context) => (spec.accepts(entity) ? spec.normalize(entity, context) : null),
  };
}
