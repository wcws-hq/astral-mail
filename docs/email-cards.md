# Email cards: sources, decisions and the model

Email cards are the summaries shown above a message (an order, a calendar invitation, later a flight or a parcel).
They are built only from the structured markup the sender put in the message. Nothing is guessed from the visible text.
docs/reference.md has the user-facing description, the security model, the limits and the guide to adding a type; this file
holds the research and the contract between server and browser.

## Sources and decisions

What was read, and what this implementation relies on from each.

| Source | What is relied on |
| --- | --- |
| [Gmail markup: getting started](https://developers.google.com/workspace/gmail/markup/getting-started) | Gmail understands JSON-LD and Microdata; markup may sit anywhere in `<body>`; the same data can be written in either format; `https://schema.org` and `http://schema.org` are both used in the wild. |
| [Highlights](https://developers.google.com/workspace/gmail/markup/highlights) | The set of types that become cards (order, parcel delivery, the reservations, invoice) and their actions (View order, Track package, Check in, View tickets). This task builds Order and the calendar card; the rest are listed as future types. |
| [Order](https://developers.google.com/workspace/gmail/markup/reference/order) and [types/Order](https://developers.google.com/workspace/gmail/markup/reference/types/Order) | Required by Google: `acceptedOffer` (with `itemOffered.name`), `potentialAction` (ViewAction), `price`, `priceCurrency`, `seller.name`. Google's own examples write `merchant` where the table says `seller`; schema.org treats `merchant` as the older name of `seller`, so both are read. `orderNumber`, `orderDate`, `orderStatus` (`OrderProcessing`, `OrderDelivered`, ...), `url`, `priceSpecification`, `customer` are optional. |
| [types/Offer](https://developers.google.com/workspace/gmail/markup/reference/types/Offer), Product, Organization, PriceSpecification, QuantitativeValue | Line items are `acceptedOffer[].itemOffered` (a Product, with `name`, `image`, `url`, `sku`), with `price`, `priceCurrency` and `eligibleQuantity.value` on the offer. The schema.org `orderedItem` (an `OrderItem`) is read as the same thing. |
| [go-to actions](https://developers.google.com/workspace/gmail/markup/reference/go-to-action), ViewAction, ConfirmAction, EmailMessage | A `ViewAction` carries its address in `url` or `target`. `EmailMessage` with a `potentialAction` is the generic "button above the message" card. Only `ViewAction` addresses are used for the Order button, and only as http(s) links. |
| [types/ParcelDelivery](https://developers.google.com/workspace/gmail/markup/reference/types/ParcelDelivery) | Required: `carrier.name`, `deliveryAddress` (all five address parts), `expectedArrival`, `itemShipped.name`, `partOfOrder.orderNumber`, `partOfOrder.seller.name`. `trackingUrl` makes a Track action. Used for the proof type that shows how little it takes to add a card type. |
| Invoice, Event, EventReservation, FlightReservation, LodgingReservation, FoodEstablishmentReservation, TrainReservation, BusReservation, RentalCarReservation | Their required-field lists were read so the model is not shaped only by Order: every reservation needs `reservationNumber`, `reservationStatus`, `reservationFor` with a name and times, and (mostly) `underName.name`; times are `DateTime`, places are `Place`/`PostalAddress`, tickets and bookings have a main action. The model therefore keeps `fields` and `actions` generic and puts type-specific values in `data`. `Invoice` lists no required fields at all, so a later invoice card must choose its own minimum (this design suggests `provider` or `broker`, `totalPaymentDue` and either `confirmationNumber` or `paymentDue`). |
| [RFC 5545](https://www.rfc-editor.org/rfc/rfc5545) (iCalendar) | `VEVENT` properties `UID`, `SEQUENCE`, `DTSTART`, `DTEND` or `DURATION`, `RRULE`, `SUMMARY`, `LOCATION`, `DESCRIPTION`, `URL`, `ORGANIZER`, `ATTENDEE` (`CN`, `PARTSTAT`, `ROLE`, `RSVP`), `STATUS`, `RECURRENCE-ID`; `DATE` values are whole days and `DTEND` is then exclusive; a `TZID` parameter names a `VTIMEZONE` in the same file; a time without `Z` or `TZID` is floating. |
| [RFC 5546](https://www.rfc-editor.org/rfc/rfc5546) (iTIP) | The methods: `PUBLISH`, `REQUEST`, `REPLY`, `CANCEL` (plus `ADD`, `REFRESH`, `COUNTER`, `DECLINECOUNTER`, shown as plain events). There is no `UPDATE` method: a changed meeting is a `REQUEST` with a higher `SEQUENCE` for the same `UID`, which is what the card calls "Updated". A literal `METHOD:UPDATE` (some software writes one) is treated the same way. A `REPLY` carries one attendee's `PARTSTAT` to the organizer. |
| [RFC 6047](https://www.rfc-editor.org/rfc/rfc6047) (iMIP) | iTIP in mail: the calendar is a `text/calendar; method=...` part (or an attachment such as `invite.ics`, often both, with the same event). The `method` parameter must match the `METHOD` property. Both places are read and the duplicate is dropped. |
| [schema.org](https://schema.org/) Order, Offer, ParcelDelivery, Organization, PriceSpecification, OrderStatus | The authoritative property names and the `http://schema.org/OrderProcessing` style enumeration values. |

The Google pages were fetched through their `.md.txt` form (the sidebar of the type reference lists the same pages). Every
page named in the task was reachable. A few type pages (Invoice, Event, ViewAction) are almost empty in Google's reference;
there schema.org is the reference.

### Decisions that follow

1. **Detection is markup only.** JSON-LD, Microdata and iCalendar. No regular expression ever runs on visible text.
2. **A card needs its required fields or it is not shown.** For Order that is: a seller or merchant name, an order number, at
   least one named item, and a total with a currency. The View order action is optional because Google's own "basic order"
   example has none; without an address the card simply has no button. Dropping a required field is never "filled in".
3. **Both schema.org spellings.** `http://` and `https://` contexts and item types, `@type` as a string, a full URL or an array,
   `@graph`, arrays, nested objects, `@id` references inside a block.
4. **Both markup formats are one card.** The same order in JSON-LD and Microdata (same type and the same identifying values)
   becomes a single card that lists both sources.
5. **The server does the reading, once per message.** The message is fetched with the user's own session. `export` is used
   rather than `viewsource`: it returns the source unescaped (viewsource HTML-escapes it, so every `&` would need undoing).
   Only the card model leaves the server.
6. **iCalendar uses a library, wording stays in the browser.** `ical.js` parses; it does not turn an `RRULE` into words, and
   the one library that does (`rrule`) writes English only. The server sends the parsed rule and the browser words it with `Intl`.
7. **One invitation UI.** RSVP still goes through SOGo's own iMIP actions (accept, decline, tentative, delegate, add to
   calendar, update status, remove from calendar) because they also update the user's calendar. The card only decides which
   buttons to show from what SOGo offers for that message. See "Calendar invitation cards".
8. **One card per event, one card per order.** The same event in the `text/calendar` part and the `.ics` attachment (the usual
   shape) is read once, as the copy with the highest `SEQUENCE`. The same card found twice, in one format or in two, is merged by
   its `id`; the fuller copy is kept and `sources` lists every format.
9. **The cache key is the message address.** A message in a folder never changes under its UID, so account, folder and UID are the
   content's identity; a hash of the content would need the message fetched again, which is the cost the cache avoids. Entries are
   per user, expire after 15 minutes and are bounded per user and in total.
10. **Images are signed, https only, and through the proxy.** The server signs `(user, image URL)` for each image it extracted. An
    `http` address in markup is upgraded to `https` (the proxy fetches nothing else). Whether the browser shows the image at all is
    the user's existing remote-content decision for the message, or a setting that turns card images on.
11. **Dates are checked.** Only ISO 8601 dates in 1990 to 2100 are believed. An amount must be a plain non-negative number below a
    billion with a three-letter currency. Anything else makes that field absent, and a card whose required field is absent is not shown.

### Dependencies

| Package | Why this one |
| --- | --- |
| `parse5` 8.1.1 (MIT, one dependency) | Microdata and JSON-LD must be read the way a browser reads the HTML, which is how Gmail reads it. parse5 is the WHATWG tree builder behind jsdom: unclosed tags, stray end tags and `<template>`/`<noscript>` come out as a browser makes them. A lenient tokenizer (htmlparser2) would give a different tree for exactly the broken markup this feature has to survive. |
| `ical.js` 2.2.1 (MPL-2.0, no dependencies) | Mozilla's iCalendar library (Thunderbird): RFC 5545 parsing, `VTIMEZONE`, `RRULE` and `DURATION` values, bundled types. `node-ical` was the alternative; it brings two more packages and does not ship a better parser. Only the parser is used; the time zone arithmetic for an IANA `TZID` is done with `Intl`. MPL-2.0 is file-level copyleft and applies to the library's own files, which are not modified. |
| `postal-mime` 4.2.1 (MIT-0, no dependencies) | A MIME parser that decodes quoted-printable, base64 and the charsets of each part, and that has built-in limits for nesting depth, header size and part count, which the in-house parsing would have to reinvent. `mailparser` (eight dependencies) is heavier. |

`npm audit --omit=dev` reports no vulnerabilities with these three added.

## Pipeline

```
message source (SOGo export)
  -> MIME parse (postal-mime, caps on size, depth and parts)
  -> extractors: jsonld.ts, microdata.ts (parse5 DOM), ical.ts (ical.js)      -> Entity[]
  -> normalizers (registry.ts): one per card type                             -> Card[]
  -> de-duplicate, order, cap                                                 -> Card[]
  -> cache (per user, per message)  -> POST /api/cards  -> browser renderers
```

`Entity` is either a `SchemaThing` (type names and named values, from JSON-LD or Microdata) or a `CalendarEntity` (an event with
resolved times). Extractors know nothing about card types. A normalizer knows one type; it reads entities and returns a `Card` or
null.

## The card model

`server/email-cards/model.ts` is the definition. As built:

```ts
interface Card {
  id: string;                  // type + identifying values; stable for the same content
  type: string;                // registry key: 'calendar', 'order', ...
  title: string;  subtitle: string;
  status: 'confirmed' | 'cancelled' | 'updated' | 'pending' | 'processing' | 'payment-due'
        | 'in-transit' | 'ready' | 'delivered' | 'returned' | 'problem' | null;
  dates: Record<string, string>;  // start, end, due, ordered...: ISO 8601 (see below)
  timeZone: string | null;        // IANA name when the sender gave one
  allDay: boolean;
  fields: { label: string; kind: 'text' | 'money' | 'date' | 'datetime' | 'link' | 'list';
            value: string | string[]; currency?: string }[];
  image: string | null;           // signed same-origin proxy path, never the sender's address
  actions: { label: string; kind: 'primary' | 'secondary'; type: 'link' | 'rsvp' | 'join' | 'track';
             url: string | null; host: string | null; sameDomain: boolean;
             response?: 'accept' | 'decline' | 'tentative' }[];
  source: 'jsonld' | 'microdata' | 'ical';
  sources: ('jsonld' | 'microdata' | 'ical')[];   // every format the card was found in
  confidence: { hasAllRequired: true; duplicates: number };
  ids: Record<string, string>;    // orderNumber, uid, ...
  sender: { domain: string; matchesLinks: boolean };
  data: Record<string, unknown>;  // per-type values, see below
}
```

Only complete cards are sent, so `hasAllRequired` is always `true` on the wire; it stays in the model so a later type may send a
partial card on purpose.

**Dates** come in four shapes, all ISO 8601: `2026-11-20T15:00:00+01:00` (zone known, with the offset it had), `2026-11-20T14:00:00Z`
(UTC), `2026-11-20T15:00:00` (floating: the wall clock of whoever reads it) and `2026-11-20` (a whole day; an `end` of this form is
the last day, inclusive, unlike the iCalendar `DTEND`). The browser formats them in the user's SOGo time zone (`SOGoTimeZone` in
`jsonDefaults`, else the browser's), except floating and whole-day values, which are shown as written.

**Calendar `data`**: `method`, `uid`, `sequence`, `organizer {name,email}`, `attendees [{name,email,status,role,self}]` (at most 50,
`status` is `accepted | declined | tentative | needs-action | delegated`, `self` marks the signed-in user), `attendeeCount`,
`location`, `join {url, provider, host}` (`provider` is `meet | zoom | teams | webex | other`), `description` (trimmed),
`recurrence {freq, interval, byDay, byMonthDay, byMonth, count, until, complex}` (`complex` is true when the rule uses parts the
card does not word, such as BYSETPOS; the browser then says only how often it repeats), `recurring`.

**Order `data`**: `merchant`, `orderNumber`, `orderDate`, `total {amount, currency}`, `itemCount`, `items [{name, quantity, price
{amount, currency}, image}]` (at most 10, `image` is the proxy path), `moreItems`.

**Parcel `data`**: none; the card is its `fields` (expected arrival, carrier, tracking number, address, order) and its Track
package action.

## Routes

`POST /api/cards` with `{ "segments": [account, "folder...", ..., uid] }` (the same shape the unsubscribe routes take). Signed in
and CSRF-protected like every other change, rate limited per user. The answer is `{ "cards": Card[] }` (at most 8). A message with no
cards answers `{ "cards": [] }`; a message that cannot be read answers 404 or 502 like the unsubscribe routes.

`GET /api/cards/image?u=<https URL>&s=<signature>`: the image proxy. The browser never gets the sender's image address; the server
signs `(user, URL)` for every image it extracted, and the proxy fetches only what it signed. See docs/reference.md for its limits.

## Browser structure

`web/js/views/mail/cards/`: `container.js` (the stack, "Show more", skeleton, footer), `registry.js` (loads the renderer for a
`type`), `types/<type>.js` (one renderer per type), plus shared helpers. `web/css/email-cards.css` holds the palette. A renderer
module exports `{ type, accent, icon, render(card, tools) }`; `render` returns markup built with the escaping `html` tag.

## Accent palette

Each type owns one accent, chosen from a fixed palette in `email-cards.css` (dark and light variants, text contrast at least 4.5:1
on the card's tinted background in both themes, checked by a test). Calendar is blue, Order is teal; the rest of the palette is
reserved: amber, slate, violet, sky, indigo, orange, green, cyan, rose, brown.
