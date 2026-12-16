# Phone app support: device registry, push and change watching

This is the server side of the native iOS and Android app. It adds three things to the webmail, none of which changes how the
browser app behaves, and none of which touches mailcow:

1. A **registry of phones** per account, shown in Settings, Security centre.
2. **Push notifications** through Apple (APNs) and Google (FCM), private by default.
3. A **change watcher** that finds out when mail, the calendar or the address books changed, so a push can be sent without the app
   polling.

It also serves the two files that tie the native apps to this site (`apple-app-site-association` and `assetlinks.json`), lets
passkeys be used from the native apps (`PASSKEY_EXTRA_ORIGINS`), and, when `MAILCOW_API_KEY` is set, hands an iPhone a
configuration profile for real time calendar and contacts through Exchange ActiveSync (see "Exchange profile for the phone's
Calendar and Contacts").

Everything is off until it is configured. docs/reference.md has the short version; this file is the detailed reference.

```mermaid
flowchart LR
  P[Phone app] -->|session cookie + CSRF| W[Astral Mail server]
  P -.->|push| A[APNs / FCM]
  W -->|registry file, sealed tokens| V[(volume)]
  W -->|IDLE or STATUS, app password| I[mailcow IMAP]
  W -->|PROPFIND, REPORT, app password| D[SOGo DAV behind mailcow nginx]
  W -->|silent or generic push, per phone| A
  A --> P
```

## Switches and settings

| Variable | Default | Purpose |
|---|---|---|
| `MOBILE_DEVICE_STORE_PATH` | not set | The file that holds the registered phones, on the persistent volume (for example `/data/mobile-devices.json`). Setting it turns the device routes on. Needs `SCHEDULE_ENCRYPTION_KEY` in production, because it seals the push tokens. |
| `MOBILE_PUSH_ENABLED` | `false` | Turns push and the change watcher on. Needs `MOBILE_DEVICE_STORE_PATH`, `SCHEDULED_SEND_ENABLED=true` (the watcher uses the same background access app password) and `IMAP_HOST`. With no provider configured the server still starts, phones can register, and nothing is sent: the status route says `no_provider`. |
| `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID` | | Apple token-based credentials: the 10 character key id and team id, and the bundle id (the `apns-topic`). All three and a key are needed together. |
| `APNS_KEY` or `APNS_KEY_FILE` | | The `.p8` key as PEM text (a one-line value may write the line breaks as `\n`), or the path of the file. Exactly one. It must be an ES256 (P-256) key. |
| `APNS_ENVIRONMENT` | `production` | `production` uses `api.push.apple.com`, `sandbox` uses `api.sandbox.push.apple.com`. Tokens of a development build only work in the sandbox. |
| `FCM_SERVICE_ACCOUNT_JSON` or `FCM_SERVICE_ACCOUNT_FILE` | | The Google service account key file as JSON text, or its path. Exactly one. `project_id`, `client_email`, an RSA `private_key` and `token_uri` are used. |
| `MOBILE_MAX_IMAP_CONNECTIONS` | `64` | Most IMAP connections the watcher holds at once. People beyond the room kept for IDLE are polled instead. |
| `MOBILE_MAX_CONCURRENT_POLLS` | `3` | Most mailbox or DAV checks running at the same time. Must be below `LOGIN_MAX_FAILURES_GLOBAL`, so background checks can never use up the sign-in allowance (see "Load and abuse limits"). |
| `MOBILE_IOS_APP_ID` | not set | `TEAMID.bundleid` of the iOS app. Turns on `/.well-known/apple-app-site-association`. |
| `MOBILE_ANDROID_PACKAGE`, `MOBILE_ANDROID_SHA256_FINGERPRINTS` | not set | The Android application id and the SHA-256 fingerprints (colon separated hex, comma separated, up to 8) of its signing certificates. Turn on `/.well-known/assetlinks.json`. Both are needed together. |
| `PASSKEY_EXTRA_ORIGINS` | not set | Further origins a passkey response may name (see "Passkeys from the native apps"). Needs `PASSKEYS_ENABLED=true`. |
| `MOBILE_RESUME_STORE_PATH`, `MOBILE_RESUME_ENCRYPTION_KEY` | not set | Turn on "stay signed in" for phones (see "Staying signed in on a phone"): the file that holds the encrypted mailcow sessions of phones that opted in, and its key (`openssl rand -base64 32`, different from the other keys). Both or neither. Needs `MOBILE_DEVICE_STORE_PATH`. |
| `MOBILE_RESUME_DAYS` | `30` | How long a phone that is not used stays signed in (1 to 90). Every use starts the period again, up to 180 days in all. |

A setting that is switched on but cannot work stops the server from starting, and the message names the variable and never its
value. Provider settings without `MOBILE_PUSH_ENABLED=true` are refused too, so a forgotten switch is not mistaken for working
push.

### Background access gets calendar and contacts access

The watcher signs in to mailcow's IMAP and to SOGo's DAV endpoints with the person's background access app password (the one
used for scheduled send). When push is switched on and has a provider, the app password this server creates through the mailcow
API (`Set this up for me`, or automatically at sign-in) is created with **`smtp_access`, `imap_access` and `dav_access`**, and
nothing more: no EAS, POP3 or Sieve. Without push it is created exactly as before (`smtp_access`, `imap_access`). The server
checks mailcow's answer: a password that does not have exactly the protocols asked for is deleted again.

An app password created earlier, or pasted by hand, may have no DAV access. The first refused DAV login is tried once more after
five minutes; a second refusal stops calendar and contacts watching for that password, and the note is **written to the device
file**, so a restart does not ask again (every refused login counts against mailcow's own protection for this server's address).
Setting the app password up again replaces it, which clears the note. Mail watching carries on without DAV.

## The phone registry

The routes are for the signed-in person's own phones. They need the session cookie; every change needs the CSRF token (the
`csrfToken` of `GET /api/auth/session`, sent as `X-CSRF-Token`) like every other route of the app. A native client sends no
`Sec-Fetch-*` headers, which is allowed; a request a browser marks as cross-site is refused. Each route is rate limited.

All bodies are strict JSON: an unknown field is a 400. Errors have the app's usual shape `{error, message, requestId}`.

### `GET /api/mobile/status`

Always there (even without a registry), for any signed-in session.

```json
{
  "registry": true,
  "maxDevices": 10,
  "devices": 1,
  "push": { "state": "ready", "ios": "ready", "android": "unconfigured" },
  "watch": {
    "backgroundAccess": "ready",
    "mail": { "watching": "idle", "state": "ok", "lastCheckedAt": 1760000000000, "lastChangeAt": 1760000010000 },
    "calendar": { "watching": true, "state": "ok", "lastChangeAt": null },
    "contacts": { "watching": true, "state": "ok", "lastChangeAt": null }
  },
  "serverTime": 1760000020000
}
```

- `push.state`: `off` (`MOBILE_PUSH_ENABLED` is not set), `no_provider` (set, but neither APNs nor FCM is configured: nothing is
  sent), `ready`. `ios` and `android` are `ready`, `unconfigured` or `paused` (the service refused our credentials; pushes to it
  wait ten minutes).
- `watch` is `null` unless push is `ready`. `backgroundAccess`: `ready`, `missing` (no app password stored: set it up in the web
  Settings), `rejected` (the mail server refused it; scheduled send needs attention too) or `unreadable`.
- `mail.watching`: `idle` (one IDLE connection is held for this person), `poll` (STATUS every two minutes) or `off`.
  `state`: `starting`, `ok`, `unreachable` (backing off after an error) or `needs_attention` (the mail server refused the app
  password twice; nothing asks again until it is replaced).
- `calendar.state` and `contacts.state` are the same, plus `needs_access` (this app password has no DAV access).
- Times are milliseconds since the epoch. Nothing here contains a token, a password or anything from a message.

### `GET /api/mobile/devices`

`{ "devices": [Device], "max": 10 }`, most recently used first. Only this account's phones.

```json
{
  "id": "q3Zk0b1nQhK8m4m7yJq9Ug",
  "platform": "ios",
  "name": "Sam's iPhone",
  "appVersion": "1.2.3",
  "locale": "en-GB",
  "timeZone": "Europe/London",
  "capabilities": ["silent-push"],
  "createdAt": 1760000000000,
  "lastSeenAt": 1760000000000,
  "push": "registered",
  "notifications": {
    "mail": "alert",
    "calendar": true,
    "contacts": true,
    "showSenderAndSubject": false,
    "quietHours": { "enabled": false, "start": "22:00", "end": "07:00" }
  }
}
```

`push` is `registered` or `none`. **The push token is never returned.**

### `POST /api/mobile/devices`

Registers a phone (201), or refreshes it (200) when this account already registered the same push token, so an app that lost its
id does not add a second row.

| Field | Rules |
|---|---|
| `platform` | `ios` or `android` |
| `pushToken` | Optional or `null`: a phone without a token (notifications refused) is still listed. iOS: 32 to 200 hex characters (stored lower case). Android: 20 to 4096 characters from `A-Z a-z 0-9 _ : . -`. |
| `appVersion` | 1 to 32 characters, letters, digits and `. + _ -` |
| `deviceName` | 1 to 60 characters, no control characters |
| `locale` | for example `en-GB` |
| `timeZone` | an IANA zone the server knows, for example `Europe/London` (quiet hours use it) |
| `capabilities` | up to 16 words of `a-z 0-9 . _ -`, for information |
| `notifications` | optional, see below |

The answer is `{ "device": Device, "created": boolean }`. Limits: **10 phones per account** (409 `device_limit`), 5000 in total, and
20 registrations per account per hour (429 `too_many_requests`).

A push token that another phone, or another account, holds **moves to this registration**: a phone is used by one account at a
time, so one token never causes pushes for two people. The previous holder keeps its row without a token.

### `PATCH /api/mobile/devices/:id`

Any of `deviceName`, `pushToken` (a new token, or `null` to forget it), `appVersion`, `locale`, `timeZone`, `capabilities`,
`notifications`. The kind of phone cannot change. An empty body is allowed and counts as the phone being in use. Answer:
`{ "device": Device }`. A phone that is not this account's is a 404, the same as one that does not exist.

`notifications` is changed key by key (what is not named is kept):

| Key | Values | Meaning |
|---|---|---|
| `mail` | `alert`, `silent`, `off` | `alert`: a visible notification titled "New mail" for new mail, plus the silent update. `silent`: only the silent update (the app syncs, nothing is shown). `off`: nothing about mail. |
| `calendar`, `contacts` | `true`, `false` | Silent updates when events or contacts change. |
| `showSenderAndSubject` | `true`, `false` | Opt in: new mail alerts carry the sender and the subject. Off by default. See "Notification privacy". |
| `quietHours` | `{enabled, start, end}`, `HH:MM`, 24 hour | In the phone's own time zone, may run past midnight, `start` and `end` must differ. While they are on, alerts are sent as silent updates. Syncing is never blocked. |

### `DELETE /api/mobile/devices/:id`

204. Removes the phone and its push token. This does not end the phone's sign-in session.

### `POST /api/mobile/devices/:id/seen`

204. The app tells the server it is in use now. Call it when the app comes to the front and then about every five minutes while it
stays there. For 15 minutes after the last call (or registration, or `PATCH`) the person's phone counts as in use and the server
holds the inbox open with IDLE; after that it polls. The time is kept in memory and written with the next change.

### Signing out removes the phone

A phone is tied to the sign-in session that last spoke for it (an opaque one-way label, not the session id). **When that session
is signed out, or ended from Settings, Security centre, its phones are removed with their push tokens.** A session that ends by
itself (idle or total time) does not remove the phone: background sync is the point of push, and the phone signs in again when it
is next opened. The app should `DELETE` its registration before it signs out itself, and call `PATCH` or `POST .../seen` after
every sign-in so the registration follows the new session.

### Security centre and the log

Settings, Security centre has a **Phones** list (name, kind, version, when it was added and last seen, whether notifications are
on, and **Remove**). The security log records `device_added`, `device_removed` and `device_token_dropped` (the push service said a
token is no longer valid). Only the kind, the time and the client network are recorded.

### The file

`MOBILE_DEVICE_STORE_PATH` is one JSON file, written like the passkey and schedule stores: a temp file in the same directory
(mode 0600), flushed, then renamed over the old one; changes one at a time, undone in memory when they cannot be written; a damaged
or newer file stops the server from starting instead of being overwritten; leftover temp files are removed at start. Push tokens
are sealed with AES-256-GCM using the same key as the schedule store (`SCHEDULE_ENCRYPTION_KEY`, or a key derived from
`SESSION_SECRET` outside production), bound to the account and the phone's id, so a record moved to another account cannot be
opened. Readable in the file: the mailbox address, phone name, app version, locale, time zone, notification settings, times and
the calendar access note. Run a single replica.

## Push

A push is built by `PushDispatcher` (`server/mobile-push.ts`) and sent by one of two adapters. Both were written against the
providers' documentation, which is cited below.

### What a push contains

Every push carries only what the app needs to know **what to sync**: a version `v`, the kind of change `sync` (`mail`, `calendar` or
`contacts`) and, when known, a `count` of how many things changed. Never message text, never a subject, never an address, never an
event or contact detail.

| Case | APNs | FCM |
|---|---|---|
| Silent update | `apns-push-type: background`, `apns-priority: 5`, payload `{"aps":{"content-available":1},"v":1,"sync":"mail","count":2}` | data-only message `{"v":"1","sync":"mail","count":"2"}`, `android.priority: NORMAL`, `collapse_key: mail` |
| New mail alert, default | `apns-push-type: alert`, `apns-priority: 10`, `aps.alert.title` `New mail`, `sound`, `thread-id`, `content-available: 1`, plus the same keys | the same data, `android.priority: HIGH`, `android.notification` `{title: "New mail", channel_id: "mail", tag: "mail"}` |

Common to both: `apns-collapse-id` and `collapse_key` are the kind of change (at most three kinds, within FCM's limit of four
collapse keys), `apns-expiration` and `ttl` are one hour for an alert and 15 minutes for a silent update, `apns-topic` is the bundle
id, and an APNs payload over 4096 bytes is refused before it is sent. The Android app must create the notification channels
`mail` (and, if it shows them, `calendar` and `contacts`).

An alert is sent only for **new mail** (a change of kind `new`), only to a phone whose `mail` setting is `alert`, and not during
its quiet hours. Everything else is a silent update, so the app stays in step without a banner.

### Notification privacy

**By default nothing but the kind and the count leaves this server.** That is still a signal Apple and Google see (a user, a time,
"mail changed", a count), which is metadata inherent to push.

A phone can opt in with `showSenderAndSubject`. Then a new mail alert carries the **sender's display name (or address) and the
subject** of the newest new message, cut to 60 and 120 characters, with control, bidirectional-override and zero-width characters
removed; for several new messages the title is "3 new messages" and the body the newest sender and subject. **The trade-off, in
plain words: those words then pass through Apple's or Google's servers, and appear on the lock screen as the phone's own
settings allow.** The message body, attachments and addresses of other recipients never do. The setting is per phone and off
until the person turns it on; the server reads the envelope (sender and subject, nothing is marked as read) only while some phone
of that person would show it, and not during quiet hours.

The alternative that avoids this entirely is for the app to fetch the sender and subject itself after the silent update and show a
local notification: the default push already allows that.

### Coalescing, rate limits, backoff, bad tokens

- **Coalescing.** Per phone and kind of change there is at most one push per **30 seconds** for alerts and **60 seconds** for silent
  updates. Changes that arrive inside the gap are merged into one push sent when it is over (counts are added up, the newest
  preview is kept). Apple advises no more than two or three silent pushes an hour and may throttle more; the silent gap is a
  compromise between that and a fresh list.
- **Per-phone cap.** At most **90 pushes per phone per hour**, of any kind.
- **Retry with exponential backoff.** A 429 or 5xx, a timeout or a connection that fails is tried again after 1, 2 and 4 seconds
  (jittered by 25 percent), up to four attempts; a delay the service asks for (`Retry-After`; FCM's advice of one minute for
  `QUOTA_EXCEEDED`; 30 seconds for APNs `TooManyRequests`) is used instead, at most five minutes.
- **Invalid tokens are removed.** APNs `BadDeviceToken`, `DeviceTokenNotForTopic`, `Unregistered` and `ExpiredToken` (HTTP 400 and
  410), and FCM `UNREGISTERED` and HTTP 404, `SENDER_ID_MISMATCH` and a `BadRequest` that names the token field. The phone stays
  listed without a token (`push: none`) and the log gets `device_token_dropped`; the app sets a new token the next time it starts.
- **Our own credentials refused.** APNs `InvalidProviderToken` (and 403 in general), `BadTopic`; FCM 401 after a fresh access
  token, 403 `PERMISSION_DENIED`, and an OAuth exchange that fails with 4xx. Pushes to that service are paused for ten minutes and
  the status route shows `paused`. Nothing is dropped from the registry.
- A refusal of one push for another reason (`PayloadTooLarge`, `INVALID_ARGUMENT`) is logged with the provider's reason word and
  counted, and the token is left alone.

An unexpected failure never reveals a token: log lines carry the platform and the provider's short reason only.

### APNs

`server/mobile-apns.ts`, Node's `http2` module, one session per server reused for as long as it lives and opened again after an
error, `GOAWAY` or ten idle minutes. `POST /3/device/<token>` with `authorization: bearer <jwt>`, `apns-id`, `apns-push-type`,
`apns-topic`, `apns-priority`, `apns-expiration`, `apns-collapse-id`. The provider token is an ES256 JWT (`kid` the key id, `iss`
the team id, `iat`), signed with Node's crypto in IEEE P1363 form, **reused for 50 minutes** (Apple: refresh no more often than every
20 and no less often than every 60 minutes) and created again after `ExpiredProviderToken` when it is at least 20 minutes old.
Requests time out after ten seconds.

- Apple, [Sending notification requests to APNs](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns):
  HTTP/2, the two servers, the request headers, push types (a `background` push must use priority 5), the 4 KB payload limit.
- Apple, [Establishing a token-based connection to APNs](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns):
  the JWT claims, ES256, the refresh window.
- Apple, [Handling notification responses from APNs](https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns):
  status codes and reason strings, and which ones must not be retried.
- Apple, [Pushing background updates to your app](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app):
  `content-available`, no alert keys, priority 5, "don't try to send more than two or three per hour".

### FCM

`server/mobile-fcm.ts`, `fetch` and Node's crypto only; no SDK. A JWT signed RS256 with the service account key (`iss` the client
email, `scope` `https://www.googleapis.com/auth/firebase.messaging`, `aud` the `token_uri`, `exp` one hour after `iat`) is posted to
the `token_uri` with `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`; the access token is cached until a minute before it
expires and shared by sends that happen at once. Each push is `POST https://fcm.googleapis.com/v1/projects/<project>/messages:send`
with `Authorization: Bearer`, body `{"message": {"token", "data", "android"}}` (all `data` values are strings, `ttl` is `"900s"`).
Redirects are not followed and answers are size limited.

- Google, [projects.messages.send](https://firebase.google.com/docs/reference/fcm/rest/v1/projects.messages/send) and
  [the Message resource](https://firebase.google.com/docs/reference/fcm/rest/v1/projects.messages): the endpoint, `data`,
  `android.priority`, `collapse_key`, `ttl`, `android.notification`.
- Google, [FCM error codes](https://firebase.google.com/docs/reference/fcm/rest/v1/ErrorCode): `UNREGISTERED`, `INVALID_ARGUMENT`,
  `SENDER_ID_MISMATCH`, `QUOTA_EXCEEDED`, `UNAVAILABLE`, `INTERNAL` and the advice on backoff.
- Google, [Authorize send requests](https://firebase.google.com/docs/cloud-messaging/auth-server) and
  [OAuth 2.0 for server to server applications](https://developers.google.com/identity/protocols/oauth2/service-account): the
  scope and the JWT bearer exchange.

Create a dedicated Firebase project and service account for push and give the account only the role that lets it send messages;
the key is as valuable as the access that role grants.

## The change watcher

`server/mobile-watch.ts` (the scheduling and the rules), `server/mobile-imap.ts` (imapflow), `server/mobile-dav.ts` (CalDAV and
CardDAV). It watches only people who have **a phone with a push token that wants that kind of change** and a **readable background
access app password**; for anyone else it makes no request. It never stores or logs anything about a message, event or contact:
only numbers (UIDNEXT, counts, ctags, sync tokens) are compared, in memory.

### Mail

- **While a phone was in use in the last 15 minutes:** one IMAP IDLE connection per person (never one per phone) on the inbox, read
  only. IDLE is ended and started again every nine minutes, so a connection a router forgot is noticed. `EXISTS` growth is new
  mail; flag changes and expunges are updates. Events within 1.5 seconds become one change (marking 200 messages read is one
  update, not 200).
- **Otherwise:** `STATUS INBOX (MESSAGES UIDNEXT UIDVALIDITY UNSEEN [HIGHESTMODSEQ])` every **two minutes**
  (`HIGHESTMODSEQ` only when the server supports CONDSTORE, [RFC 7162](https://www.rfc-editor.org/rfc/rfc7162)). A larger UIDNEXT is
  new mail, a change of UNSEEN, HIGHESTMODSEQ or the message count is an update, a new UIDVALIDITY is an update.
- Switching from one to the other keeps what was learned, so mail that came in between is still reported. The first look after a
  start only records. Mail that arrived while the server was down is not announced (nothing is stored between runs).
- A phone speaking up opens IDLE at once, but never more often than every 30 seconds for one person and never while errors are
  backing off, so a client cannot turn heartbeats into logins.
- IDLE: [RFC 2177](https://www.rfc-editor.org/rfc/rfc2177).

### Calendar and contacts

Through SOGo's DAV endpoints, `https://<MAILCOW_URL>/SOGo/dav/<user>/Calendar/` and `/Contacts/`, with HTTP Basic and the app
password ([RFC 7617](https://www.rfc-editor.org/rfc/rfc7617)):

1. One `PROPFIND` with `Depth: 1` per kind asks for `resourcetype`, `getctag` (CalendarServer) and `sync-token`
   ([RFC 6578](https://www.rfc-editor.org/rfc/rfc6578)) of every collection: every **60 seconds** while a phone is in use, every
   **five minutes** otherwise. Only collections that are calendars (or address books) are kept, at most 50.
2. When a ctag or a sync token moved, one `sync-collection` `REPORT` (sync-level 1, asking for `getetag` only) with the previous
   token says how many members changed and how many went away: **counts only**, and the new token is the next baseline. At most ten
   reports per round; the rest count as one change each. A token the server no longer knows, a collection that appeared or one that
   went away counts as one change. A ctag that moved with nothing behind it announces nothing.
3. Event and contact bodies are never requested: the only methods used are `PROPFIND` and `REPORT`.

Requests go to the MAILCOW_URL origin only, redirects are not followed, certificates are checked, answers are limited to 2 MB and
15 seconds, and **every address the server names is checked to lie inside the person's own DAV home on that origin** (no other
host, no `..`, no backslash, no query) before it is used. XML is read by a small reader that refuses DOCTYPE and custom entities
and a document that is not a `multistatus`. [RFC 4918](https://www.rfc-editor.org/rfc/rfc4918) (PROPFIND),
[RFC 6578](https://www.rfc-editor.org/rfc/rfc6578) (sync-collection), [RFC 6764](https://www.rfc-editor.org/rfc/rfc6764)
(CalDAV/CardDAV discovery context), CalendarServer's `getctag`.

### Budgets, spreading and errors

- **Global budgets.** `MOBILE_MAX_IMAP_CONNECTIONS` bounds all IMAP connections (an eighth, at least one, is kept for short checks;
  people beyond the room for IDLE are polled). `MOBILE_MAX_CONCURRENT_POLLS` bounds checks that run at the same time. A check
  that finds no room waits a second or two, it is not an error.
- **Spreading.** Every timer is jittered by plus or minus 20 percent and first looks are spread over ten seconds, so people set up
  together do not all ask together. With `MOBILE_MAX_CONCURRENT_POLLS=3` and about 0.2 seconds a check, three slots can do on the order
  of a thousand checks a minute, which is about two thousand people polling every two minutes. [INFERENCE: the 0.2 seconds is an
  assumption, not measured against a live mailcow.]
- **Every login goes through the shared sign-in throttle** (`LoginThrottle`, client name `mobile-watch`) and is released when it
  succeeds, exactly like the scheduler's. mailcow bans by the address it sees, which is this server's, so a failure loop here must
  not use up the allowance people need to sign in: the throttle's global limit (`LOGIN_MAX_FAILURES_GLOBAL`) is why
  `MOBILE_MAX_CONCURRENT_POLLS` must be below it. When the throttle refuses, the check waits and nothing is sent.
- **Errors back off.** After a failure the wait is one minute and doubles, up to 30 minutes, until a check succeeds.
- **Refused app password.** The first refusal is tried once more after five minutes. The second in a row stops that source for good
  and records it: for mail, the stored password's IMAP state becomes `rejected` (the same mark the scheduler uses; scheduled send
  through SMTP is not touched), for calendars and contacts the note in the device file described above. Nothing asks again until the
  app password is replaced. The status route says `needs_attention` or `needs_access`.
- **No phones, no timers.** A person with no phone has no timer, no connection and no state. While anyone has a phone one slow
  timer (a minute) looks again at who has what, making no request to any server.
- **Shutdown.** `SIGTERM` stops every timer, closes every IDLE connection, lets pushes already on their way finish and writes the
  registry.

## App association files

Served only for the app that is configured, at exactly these addresses, with a JSON content type, publicly cacheable for an
hour, never redirected, and rate limited:

- `/.well-known/apple-app-site-association` (`MOBILE_IOS_APP_ID`): `webcredentials.apps` (passkeys and saved passwords for the iOS
  app) and `applinks` (links to a page of the web app, an address with a `#` route, open the app when it is installed). See
  Apple, [Supporting associated domains](https://developer.apple.com/documentation/xcode/supporting-associated-domains): the file
  must be served over https with a valid certificate and **with no redirects**. The app also needs the Associated Domains
  entitlement (`webcredentials:<host>` and, for links, `applinks:<host>`).
- `/.well-known/assetlinks.json` (`MOBILE_ANDROID_PACKAGE` and `MOBILE_ANDROID_SHA256_FINGERPRINTS`): one statement with the relations
  `delegate_permission/common.handle_all_urls` and `delegate_permission/common.get_login_creds`, as in Google's
  [Credential Manager guide](https://developer.android.com/identity/sign-in/credential-manager) and
  [Digital Asset Links](https://developers.google.com/digital-asset-links/v1/getting-started). It must answer 200 with a JSON type and
  no redirect. Use the fingerprints of **every** certificate the app is signed with (debug, release, Play app signing).

## Passkeys from the native apps

WebAuthn responses name the origin they were made for. Browsers report the site's origin; native apps report something else, and
the server only accepts origins it was told about:

- **iOS** reports `https://<relying party id>`. With the default settings that is the site's own origin and nothing needs to be
  added. If `PASSKEY_RP_ID` is a parent domain of the site (for example `example.com` for `mail.example.com`), add
  `https://example.com` to `PASSKEY_EXTRA_ORIGINS`. [INFERENCE: this is how the platform builds the client data for a native app;
  it is not stated in Apple's documentation. Confirm it with the first real sign-in: a rejected origin is the only symptom.]
- **Android** (Credential Manager) reports `android:apk-key-hash:<base64url of the SHA-256 of the signing certificate>`, see Google,
  [verify origin from client data JSON](https://developer.android.com/identity/sign-in/credential-manager). Convert a fingerprint with
  `echo AB:CD:... | tr -d : | xxd -r -p | base64 | tr '+/' '-_' | tr -d =`, and list the origin of **every** signing certificate.

`PASSKEY_EXTRA_ORIGINS` is a comma separated list, at most 10, and each entry is exactly one of: `android:apk-key-hash:` and 43
base64url characters, or a web origin (`https://host[:port]`, no path, no user, no wildcard, `http` only outside production) whose
host is `PASSKEY_RP_ID` or a subdomain of it. Anything else stops the server from starting. The list is passed to the WebAuthn
verifier as an array of allowed origins; the challenge, the relying party id, user verification and the counter are checked as
before. The passkey routes themselves are unchanged, so the app uses the same `/api/passkey/*` and `/api/passkeys/*` calls as the
web app (the passkey unlocks a password the app wrapped itself; see "Passkey sign-in" in docs/reference.md).

## Exchange profile for the phone's Calendar and Contacts

The in-app sync of calendars and contacts needs an "On My iPhone" source and only runs while the app does. On iOS the way to get
calendar and contacts that stay current without the app is a real account in the iPhone's own Calendar and Contacts. Astral Mail
installs one with a single tap: the app asks this server for an iOS configuration profile (`.mobileconfig`), opens it in Safari,
and iOS adds an **Exchange ActiveSync (EAS)** account that carries **calendar and contacts only**. mailcow serves ActiveSync through
SOGo at `/Microsoft-Server-ActiveSync` on the `MAILCOW_URL` host, so iOS gets push for changes instead of polling.

The routes exist exactly when `MAILCOW_API_KEY` is set (the same condition as the automatic app password setup, which also needs
`SCHEDULED_SEND_ENABLED=true`), and only when `MAILCOW_URL` is a plain host name or IPv4 address without a port, or
`MOBILE_EAS_HOST` names the host (see "Host and port"). The API key needs read and write access, as for scheduled send.

### The flow

1. In the app, the person chooses to add Calendar and Contacts to the iPhone. The app calls `POST /api/mobile/exchange-profile`.
2. The server creates an app password in mailcow named `astral-mail phone sync <YYYY-MM-DD>` (plus a short random suffix when that
   name is taken) with **`eas_access` only**: no SMTP, IMAP, DAV, POP3 or Sieve. It lists the password back and checks that mailcow
   stored exactly that; one that is not EAS-only is deleted again and the request fails.
3. The server builds the profile in memory, with that password inside, and keeps it under a random one-time token. It answers with
   the path of the download address.
4. The app opens that address in Safari (iOS cannot install a profile from an arbitrary app: it has to arrive through Safari, Files,
   AirDrop or Mail). Safari asks to **Allow** the download. Settings then shows **Profile Downloaded** near the top; the person
   taps it, chooses **Install** and enters the passcode. Those two confirmations, the Allow and the Install, are iOS's and cannot be
   skipped.
5. iOS adds the account. Calendar and Contacts start syncing. Mail is not added.

### Routes

All of them need a signed-in session, and every change the CSRF token (the usual `authorize()` guard), except the download. All are
rate limited per client address. Errors use the app's usual shape `{ "error", "message", "requestId" }`.

| Route | Answer |
|---|---|
| `GET /api/mobile/exchange-profile` | `{ "available": true, "host": string, "ssl": boolean, "passwords": [{ "id": number, "name": string }], "max": 5 }`: the host the profile uses, and the person's own phone sync passwords (names starting with `astral-mail phone sync`; scheduled send passwords are never listed). |
| `POST /api/mobile/exchange-profile` | No body (an empty object is accepted, anything else is a 400). `201 { "path": string, "expiresInSeconds": 300, "password": { "id": number, "name": string } }`. `path` is the one-time download address, relative to the site. The app password is **not** in the answer. |
| `GET /api/mobile/exchange-profile/:token/astral-mail.mobileconfig` | **Public** (no session). The profile, up to three times in five minutes. `Content-Type: application/x-apple-aspen-config`, `Content-Disposition: attachment; filename="astral-mail.mobileconfig"`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`. `404` for a token that is unknown, malformed, expired or used up. A `HEAD` request is not answered, so a link preview cannot use the token up. (In the route table the token is named `:id`, to share its place with the next route.) |
| `DELETE /api/mobile/exchange-profile/:id` | `204`. Deletes that app password in mailcow, and drops its profile if it was not downloaded yet. `404` for an id that is not one of the person's own phone sync passwords: another mailbox's, a scheduled send password, any other app password, or one that is gone. |

Failures: `503 mailcow_key_refused` (the key was not accepted, or calls are paused after a refusal), `503 mailcow_key_read_only`,
`502 mailcow_unavailable`, `502 mailcow_refused` (mailcow's password rules or the account's settings), `502 verification_failed`
(mailcow did not create what was asked), `409 exchange_limit` and `429 too_many_requests`.

### Why a one-time address

Safari opens the profile, and Safari has **no session cookie** for this site, so the download cannot be protected the usual way.
The token is 256 random bits, lives in memory only, works for **5 minutes**, and for **three reads**, because iOS asks for a profile
address more than once (the first request shows the "Allow" question, the next downloads the profile after Allow), and a single read
made the second request fail with "This link has expired or was already used". It is deleted by the third successful `GET`. It is looked up by its SHA-256, so a lookup never compares something an outsider chose bit by bit. Every other
outcome is the same `404`. The token is lost on a restart (the person starts again; the app password it carried stays listed and
can be revoked). The download is rate limited per client address (20 a minute).

The token is part of the address, so the server's request log (which records the request address) contains it. After its one read,
or two minutes, it opens nothing.

### What the profile contains, and why

One `com.apple.eas.account` payload inside a `Configuration` profile (`PayloadVersion` 1, a random `PayloadUUID` for the profile and
for the account, `PayloadRemovalDisallowed` false, display name "Astral Mail calendar and contacts", organization "Astral Mail",
and a description that says it adds calendar and contacts only). The identifiers are derived from the mailbox, so installing again
replaces the earlier profile instead of stacking a second account. Keys, as defined in Apple's
[`com.apple.eas.account` payload](https://github.com/apple/device-management/blob/release/mdm/profiles/com.apple.eas.account.yaml)
(also described in Apple Support, [Exchange ActiveSync (EAS) device management payload settings for Apple devices](https://support.apple.com/guide/deployment/depa9c22f8c/web)):

| Key | Value | Why |
|---|---|---|
| `EmailAddress`, `UserName` | the signed-in mailbox | The account identity. The mailbox is never taken from the request. |
| `Host` | the host of `MAILCOW_URL` | iOS finds `/Microsoft-Server-ActiveSync` on it. |
| `SSL` | `true` when `MAILCOW_URL` is https | Per Apple's definition, "the system enables SSL for authentication". |
| `Password` | the new EAS-only app password | See "The password is in the profile". |
| `EnableMail`, `EnableReminders`, `EnableNotes` | `false` | The per-service switches (iOS 13 and later) let one EAS account serve only some apps. The yaml says at least one service has to stay on. |
| `EnableMailUserOverridable` | `false` | Without it the person (or anyone holding the unlocked phone) could switch Mail on in Settings. The same is set for Reminders and Notes. |
| `EnableContacts`, `EnableCalendars` | `true` | The two services this is for. |
| `PreventAppSheet` | `true` | No other app may send mail through this account. |

**Mail is excluded in the profile, not by the server.** The EAS app password is EAS-only in mailcow, but EAS itself carries mail
(see the threat model below): `EnableMail` false keeps Mail from using the account on the phone. It is a setting of the account on
that phone, not a restriction in mailcow.

Every value is XML-escaped, characters XML cannot carry are refused, and the mailbox (a plain lower case address) and host (a plain
host name or IPv4 address) are validated before anything is created in mailcow. `plutil -lint` on macOS accepts the output
(checked by hand once, not part of the tests).

### The profile is unsigned

The profile is not signed (there is no certificate to sign it with), so iOS shows it as **Not Signed** in the install screen. That
is expected, and the person should be told so in the app before they tap Install. A signed profile would show the signer instead;
it needs a certificate that iOS trusts.

### The password is in the profile

Apple's yaml says of the `Password` key: "Use only with encrypted profiles". This profile is not encrypted (encrypting needs a
certificate on the device). In practice a profile that the person installs by hand with a password in it works, but be plain about
what that means: **the password is readable text inside a file that passes through Safari and the phone's download folder**. The
password is created for this one use, it is protocol limited, it is listed in Security centre and it can be revoked at any moment.
[INFERENCE: what iOS later shows or hides of an installed payload's password is not something Apple documents in the pages used
here, so nothing is claimed about it.]

The server keeps the password for as short as it can: it exists in the profile text in memory for at most five minutes (or until its
third read), in mailcow, and on the phone. It is never logged, never written to disk by this server, never in a JSON answer, never in
an audit entry and never in an error. The tests search every answer, log line and audit entry for it.

### Limits, revocation and the audit log

- **At most 5 phone sync passwords** per mailbox at once: a sixth creation is `409 exchange_limit` and nothing is sent to mailcow to
  create it. **5 creations an hour per account** (`429`, `Retry-After: 3600`); the number of attempts per client address is limited
  too (10 an hour). Creation for one account runs one at a time, so the limit of five cannot be raced.
- **Revoking** deletes the password in mailcow, so that phone's account stops syncing at its next contact. The mailcow client only
  lists, creates and deletes names that start with `astral-mail phone sync` (phone sync) or `astral-mail scheduled send`
  (scheduled send); neither prefix starts with the other, and a request never carries a mailbox of its own. Removing the profile on
  the phone (Settings, General, VPN & Device Management) does not delete the password in mailcow: revoke it in Settings, Security centre
  (Calendar and contacts sync passwords), which lists the person's phone sync passwords with a Revoke button.
- A password that was created but whose answer was lost, or that mailcow stored other than asked, is deleted again straight away;
  if even that fails it stays in the list for the person to revoke. There is no stored waiting list for phone sync passwords as there
  is for scheduled send.
- **Audit log** (Security centre, Security changes): `phone_sync_created` and `phone_sync_revoked`, with the kind, the time and the
  client network, as `app_password_created` does. Nothing else is recorded. Downloads are not recorded.

### Host and port

`Host` is the host name of `MAILCOW_URL`, and `SSL` is true when `MAILCOW_URL` is https. The profile has no place here for a port,
and a custom port (for example `https://mail.example.com:8443`) or an IPv6 literal switches the routes off, with a warning in the
log at start, instead of producing a profile that points at the wrong place. [INFERENCE: whether iOS accepts `host:port` in
`Host` is not stated in the yaml; it was left out on purpose.]

Two optional settings override this, both needing `MAILCOW_API_KEY` (the server refuses to start with either set and no key):

- `MOBILE_EAS_HOST`: a plain host name or IPv4 address (no scheme, port, path or brackets; IPv6 is refused; it is lower-cased). It
  becomes the profile's `Host` and turns the routes on even when `MAILCOW_URL` has a port or an IPv6 host. Use it when the
  ActiveSync endpoint the phone must reach is not the host in `MAILCOW_URL`.
- `MOBILE_EAS_SSL`: `true` or `false`. It becomes the profile's `SSL`; without it `SSL` follows `MAILCOW_URL` being https.

The override only changes what the profile says. The routes still talk to mailcow through `MAILCOW_URL`, and nothing checks that
the host in the profile reaches ActiveSync. The dev stack (`dev/stack.ts`) sets `MOBILE_EAS_HOST=127.0.0.1` and
`MOBILE_EAS_SSL=false`, so the profile installs in the iOS Simulator; it cannot sync there, because the mock has no ActiveSync.

### The alternative: CalDAV and CardDAV profile payloads

Apple also has `com.apple.caldav.account` (`CalDAVHostName`, `CalDAVUsername`, `CalDAVPassword`, `CalDAVUseSSL`, `CalDAVPort`,
`CalDAVPrincipalURL`) and `com.apple.carddav.account` (the `CardDAV*` equivalents). They involve no mail at all, so there would be
nothing to switch off. The trade-off is that iOS **polls** a DAV account on its own schedule (or when the app opens), where an
ActiveSync account gets **push**: changes arrive later. Exchange is the default here for that reason and the DAV variant is not
built. (The app's other route, a hand-added CalDAV and CardDAV account, is described in `docs/mobile-app.md`.)

### The SOGo ActiveSync worker risk

Each ActiveSync device that is connected for push holds a SOGo worker while it waits (the `Ping` command). In this deployment's own
SOGo logs, ActiveSync Ping workers were seen hung for up to **15 minutes** each. SOGo has a fixed number of workers shared with
webmail, DAV and everything else, so every iPhone added this way takes one for as long as its Ping lasts, and enough of them could
leave other requests waiting. Watch the number of busy SOGo workers after the first phones are added. The SOGo settings that bear on
it are `WOWorkersCount`, `SOGoMaximumPingInterval`, `SOGoMaximumSyncInterval` and `SOGoInternalSyncInterval`. **This feature does
not change any of them, and no value or effect has been verified here**: how many phones a given SOGo install can carry has to be
measured on it. Revoking a phone sync password ends that phone's use of a worker.

### Threat model for this feature

- **A hijacked session can mint an ActiveSync password.** Anyone with a signed-in session of the account (a stolen cookie, an
  unlocked browser) can call `POST /api/mobile/exchange-profile`, take the password from the profile they download, and use it. The
  password is EAS-only in mailcow, **but Exchange ActiveSync carries mail as well as calendar and contacts**, so with those
  credentials an ActiveSync client can read and send that account's mail. `EnableMail` false is a setting of the profile on the
  phone, not a limit in mailcow. So this feature gives a hijacked session a new, long-lived way into the mailbox that outlives the
  session, and ends only when the app password is revoked (whether mailcow also drops app passwords when the mailbox password
  changes is not verified here). Keep sessions short
  (`SESSION_IDLE_MINUTES`, `SESSION_MAX_HOURS`), revoke what you do not use, and read the Security changes list: every creation
  and revocation is recorded there, with the client network.
- The same hijacked session could already mint an app password for scheduled send with `smtp_access` and `imap_access` (and DAV
  with push), which is mail access too; this adds EAS to that set.
- **Cross-user isolation.** The mailbox is always the signed-in one. The mailcow client only touches rows of that mailbox, and only
  names with the phone sync prefix. Another account's password id, or a scheduled send password's id, is a `404` and is never sent
  to mailcow.
- **The token** is only as strong as its five minutes and three reads. Someone who can read the address in that window (a shared screen,
  the server's request log) can download the profile if the person has not used it up.
- **CSRF.** Everything but the download is behind the usual guard; the download needs no session by design, and `test/route-guards.test.ts`
  names it as the one public route of this feature and checks that the others still answer 401.

### What was verified, and what was not

Verified with the mock only (`dev/fake-mailcow.ts` and `node --test`): the profile's structure and escaping (`test/phone-sync-profile.test.ts`),
the mailcow client's phone sync methods and their isolation from scheduled send (`test/mailcow-api.test.ts`), and every route, the
limits, the one-time token, the headers, revocation, isolation between two accounts, the audit events, the failure answers and the
absence of secrets (`test/phone-sync-routes.test.ts`, `test/route-guards.test.ts`).

**Not verified, because it needs the real thing:**

- With a **real mailcow**: that the add call with `protocols: ["eas_access"]` is accepted and stored as asked (the mock follows
  mailcow's openapi.yaml and PHP, as for the other app passwords), that mailcow's password rules accept the generated password,
  that ActiveSync accepts an app password with `eas_access` only, and how many ActiveSync devices SOGo carries (see above).
- With a **real iPhone**: that Safari downloads the file and offers the profile, the exact wording of the Allow, Profile Downloaded,
  Install and Not Signed screens, that iOS accepts a profile with an unencrypted `Password`, that the per-service keys leave Mail
  out as described (they are documented for iOS 13 and later), that `PreventAppSheet` and the `...UserOverridable` keys behave as
  documented, that the account takes its name from the profile's display name, that installing again replaces the account, that
  calendar and contacts really sync through `/Microsoft-Server-ActiveSync`, and that push works.
- The **real `Content-Type` handling** of Safari for `application/x-apple-aspen-config` behind this deployment's reverse proxy.

## Threat model

**What is protected, and from whom.**

| An attacker who has... | What they get | What they do not get |
|---|---|---|
| **The volume** (the `/data` files) | Who has phones, their names, kinds, versions, locales and time zones, notification settings and quiet hours; the sealed push tokens and app passwords | The tokens or app passwords, without `SCHEDULE_ENCRYPTION_KEY` (or `SESSION_SECRET` where the key is derived from it) |
| **The environment** (this container's variables) | Everything the volume gives, now readable: all push tokens and every stored app password (IMAP, SMTP and DAV access to those mailboxes), the APNs key, the Google service account and the mailcow API key | |
| **A push token alone** | Nothing: APNs and FCM only accept a push from the holder of the provider credentials | The ability to send |
| **A token and the provider credentials** (the environment) | The ability to send any text to that phone as if it came from the app | |
| **A signed-in session of the account** | That account's phone list, edit and removal, and a registration of a token of their choosing | Any other account's phones, tokens or watch state |

Consequences that shape the design:

- **The app must treat a push as a hint, never as content.** It acts only on `sync` and `count`, and fetches what it shows from the
  server. A forged push can at most make it sync.
- **A push token that another account registers moves.** Someone who learns a victim's token (which needs the victim's phone or
  its traffic) can register it under their own account; the victim then gets pushes about the attacker's mailbox (a generic "New
  mail" and counts) and none about their own until the app starts again and registers anew. No mail content of the victim is
  involved.
- **Push metadata is visible to Apple and Google** (account-level activity and timing). The default carries no content; opting in
  to the sender and subject gives them those words as well (see "Notification privacy").
- **The service account and the `.p8` key are the new high-value secrets.** Keep them in the environment or a mode 600 file
  (`APNS_KEY_FILE`, `FCM_SERVICE_ACCOUNT_FILE`), never in the repository, an image or a build argument. They are read at start,
  never logged and never returned. Rotate them like any credential.
- **The pollers' load.** A signed-in person can only make the server watch **their own** mailbox with **their own** app password;
  every route is rate limited (reads 120 a minute, changes 30 a minute, heartbeats 60 a minute, registrations 20 an hour per
  account, per client address at the HTTP layer); a heartbeat can open IDLE at most every 30 seconds; the number of phones is
  capped at 10 per account and 5000 in all; IMAP connections and concurrent checks are globally bounded; errors back off; and the
  sign-in throttle protects mailcow's own bans (see "Budgets, spreading and errors"). A person who signs in on ten phones still has
  one IDLE connection.
- **Cross-user isolation.** The account for every operation comes from the session, never from a request field. Phones are named by
  random ids, and an id of another account answers 404 exactly like one that does not exist. Tokens are sealed with the account and
  phone id as authenticated data. Pushes are looked up by account; the watcher keeps its state per account. `test/mobile-routes.test.ts`,
  `test/mobile-devices.test.ts`, `test/mobile-push.test.ts`, `test/mobile-watch.test.ts` and `test/mobile-integration.test.ts` check
  each of these with two accounts.
- **CSRF.** Every state-changing route is behind the same guard as the rest of the app (session, CSRF token, `Origin` that matches
  the host, no cross-site `Sec-Fetch-Site`); `test/route-guards.test.ts` reads the route table and checks every route, including these.
  The association files and the one-time profile download (see "Exchange profile for the phone's Calendar and Contacts") are the
  only public routes here, and both are read-only.
- **No secrets in logs or answers.** Push tokens, app passwords, the APNs key and the service account never appear in a response,
  a log line or an error message; `test/mobile-routes.test.ts` and `test/mobile-integration.test.ts` search the answers and the log
  lines for them. The security log records kinds and times only.
- **Sessions.** A native client carries the same session cookie and CSRF token as the browser (the cookie is `httpOnly` and
  `Secure`, the CSRF token comes from `GET /api/auth/session`). Signing out removes the phone.

## Staying signed in on a phone

Sessions are in memory, and an app session ends after `SESSION_IDLE_MINUTES` (60) or `SESSION_MAX_HOURS` (12), so without this a phone user signs in
again after every deploy and most mornings. **Resumable phone sessions** let a phone that chose it get a new app session without the
mailbox password. **The mailbox password is not stored anywhere**: what is kept is the phone's mailcow session cookies, which are what a
browser holds after signing in.

Only a session that opts in (`stay-signed-in`) is ever written to disk; ordinary web sessions stay in memory. The feature is off unless
`MOBILE_RESUME_STORE_PATH` and `MOBILE_RESUME_ENCRYPTION_KEY` are both set (and the phone registry is on).

### The calls

- **`POST /api/mobile/devices/:id/stay-signed-in`** (session, CSRF, rate limited, empty or `{}` body) answers
  `200 {"deviceToken": "<43 characters>", "expiresAt": <ms>}`. The token is an opaque 256-bit random value, shown once; only its SHA-256 is
  stored. It is bound to that phone's registration and to the mailcow cookies of the **current** session. Calling it again replaces the
  token (the old one then simply stops working). 404 for a phone that is not the account's. The security log records
  `device_resume_enabled`.
- **`POST /api/mobile/session/resume`** (public: no cookie, no CSRF; body `{"deviceId", "deviceToken"}`) answers
  `200 {"csrfToken", "deviceToken", "expiresAt"}` and sets the app's session cookie, exactly as signing in does (same cookie, same
  `csrfToken` as `GET /api/auth/session`). `deviceToken` is **new** and the app must store it at once: the old one is spent.
  `401 {"code": "invalid_token"}` (wrong, unknown or malformed, all the same answer; an earlier token used again, see below) or
  `401 {"code": "session_expired"}` (the period ran out, or mailcow no longer knows the session): then the app asks for the mailbox
  password. `429` when tries are limited, `502` when mailcow cannot be asked (nothing was changed; try again). The error body is
  `{"error", "code", "message", "requestId"}`.
- `GET /api/mobile/devices` shows `staysSignedInUntil` (ms, or `null`) per phone, and the Security centre says "Stays signed in until
  <date>". `GET /api/mobile/status` has `staySignedIn: true` when the server offers it.

### What happens at a resume

1. Rate limits: 10 a minute per client address on the route, at most 20 failures in 10 minutes per client address and at most 5 per
   phone and client address (a spent budget answers 429 even for the right token). Browsers are refused (cross-site or another `Origin`: 403).
2. The token's hash is compared in constant time with the current and the previous hash (an unknown phone is compared with a dummy
   hash too).
3. One cheap SOGo request (`POST /SOGo/so/<user>/Preferences/jsonDefaults`, the call a sign-in ends with) with the stored cookies shows
   whether mailcow still knows the session: 401 or a redirect means no, and the record is deleted (`session_expired`).
4. The token is replaced (inside the one-at-a-time section, so two requests with the same token cannot both succeed), the expiry moves to
   `now + MOBILE_RESUME_DAYS` but never past 180 days from when the phone opted in, and a normal app session is created with the stored
   cookies. The phone's registration follows the new session, so signing that session out removes the phone like any other.

**Token reuse is theft.** The server remembers the hash of the one token before the current one. If that one is presented, a copy exists:
the phone is removed from the registry, its stored session is deleted, and the log records `device_resume_reuse`. A phone that loses the
answer to a resume (the network dropped) is treated the same way and signs in again; that is the price of rotation.

### Keepalive

mailcow ends a session after about three hours without activity. For every stored session the server uses it once about every **20
minutes** (jittered by 25 percent, two at a time at most, one minute backoff doubling to an hour when mailcow cannot be reached), which
counts as activity, and writes down any cookie mailcow renewed. A session mailcow ended is found by that request and its record is
deleted. Nothing is logged but a line without names. Stopping the server stops the timers and waits for pending writes.

### What deletes a stored session

The phone removed (`DELETE /api/mobile/devices/:id`, the Phones list in the Security centre), the session that registered it signed out
(the app's sign-out) or ended from the Security centre, a resume or keepalive that finds the mailcow session dead, an expired period, and
token reuse. A phone can leave the stored session out simply by not calling `stay-signed-in`, or call `DELETE` for the "forget this
phone" choice. Setting the password at mailcow again does not delete anything by itself, but it ends the mailcow sessions, so the next resume or keepalive does.

### The file

`MOBILE_RESUME_STORE_PATH` is one JSON file written like the other stores (temp file, flush, rename, mode 0600, one change at a time, a
change that cannot be written is undone, a damaged file stops the server instead of being overwritten). Each record has the phone's id, the
account, the hash of the token, the hash of the previous token, the display name, the times and the **cookie jar sealed with AES-256-GCM**
under `MOBILE_RESUME_ENCRYPTION_KEY`, with the account and the phone's id as authenticated data. A record that cannot be opened (another
key, moved to another account) or has run out is dropped when the file is read. The jar is the same object the live session uses, so a
cookie mailcow renews is seen by both. At most 5000 records.

### Threat model addendum

| Case | What happens |
|---|---|
| **Lost or stolen phone** | The owner removes it in Settings, Security centre, Phones (or signs the session out): the stored session is deleted and the token is useless. The token alone is also useless without the device id, which the app keeps beside it. An attacker with the unlocked phone has the app's access, as with any signed-in app; the app should keep the token in the keychain or keystore and **may gate a resume behind biometrics on the phone** (the server cannot enforce that). |
| **Server disk theft** (the volume) | The file holds token hashes and the jars **encrypted**; without `MOBILE_RESUME_ENCRYPTION_KEY` (environment only, never on the volume) neither is usable. Hashes of 256-bit random tokens cannot be reversed. With the volume **and** the environment an attacker has live mailcow sessions for every opted-in phone (the same reach as the app passwords of the schedule store, and less: no SMTP or API access, and each ends when mailcow ends it). |
| **Token theft or copy** | A token is spent at every use. Using a copy first makes the real phone's next resume present the earlier token: the phone is removed and the stored session deleted, so the thief's new token dies too. A thief who uses the token **after** the phone's last use gets one session until the phone next resumes; the phone then fails with `invalid_token` and the owner can see `device_resume_reuse` in the log. Guessing is not practical (256 bits) and is rate limited per phone and per address. |
| **mailcow bans** | A resume sends no password, only cookies, so it can never count as a failed login for mailcow's fail2ban, and does not use the sign-in throttle. The keepalive adds one request per phone every 20 minutes. Requests that mailcow refuses mean the session ended, not an attack, and are not retried. |
| **mailcow restart or password change** | Sessions at mailcow end. The next resume or keepalive sees 401 or a redirect, deletes the record, and the user signs in again with the password. Nothing about the old password is kept. |
| **Session lifetime** | The app session a resume creates has the normal idle (60 minutes) and total (12 hours) limits; what lasts is the stored mailcow session and the right to make a new app session, for `MOBILE_RESUME_DAYS` of not being used and 180 days at the most. |
| **Browsers** | The resume route refuses cross-site and other-origin requests; it is meant for the native app. |

[INFERENCE: that mailcow ends a session after about three hours without activity, and that a request counts as activity, is taken from the comment in `server/sogo.ts` and docs/reference.md; it has not been measured against a live mailcow, so check that a stored session really survives a day on a real deployment before announcing it.]

## Operating notes

- **Single replica.** The registry, the sessions and the watcher's state are per process.
- **A restart** drops sessions (phones sign in again and re-register through `PATCH`), stops IDLE (it opens again when the phone
  speaks up) and forgets the baseline (the first look after it only records).
- **Troubleshooting from `/api/mobile/status`.** `backgroundAccess: missing`: set up background access in the web Settings.
  `rejected`: the app password was refused, replace it. `mail.state: needs_attention`: the same for IMAP, `calendar.state:
  needs_access`: the app password has no DAV access (set it up again with push switched on, or add DAV to the app password in
  mailcow's own page). `push.ios: paused`: check the key id, team id, bundle id and environment (a sandbox token needs
  `APNS_ENVIRONMENT=sandbox`); the log says `the push service did not accept our credentials` with Apple's or Google's reason word.
- **Log lines** from this feature: `a phone push token was refused by the push service and removed`, `the push service refused a
  push`, `the push service did not accept our credentials; pushes to it are paused for a while`, `a push could not be delivered after
  several tries`, `the mail server refused the background access app password; this source is no longer watched`. None carries a
  token, an address or a password.

## Tests and what they prove

Run with `npm test` (no network, no phone, no mailcow).

| File | What it covers |
|---|---|
| `test/mobile-devices.test.ts` | the registry: caps, token moves, isolation, sealed tokens, restart, damaged files, rollback, quiet hours |
| `test/mobile-routes.test.ts` | every route: validation, isolation, sign-out and Security centre removal, audit events, limits, status states, no secrets |
| `test/mobile-push.test.ts` | the dispatcher: privacy rules, settings, quiet hours, coalescing, caps, backoff, bad tokens, paused providers |
| `test/mobile-apns.test.ts`, `test/mobile-fcm.test.ts` | the adapters against `dev/fake-push.ts` (a local HTTP/2 APNs that verifies the ES256 token and a fake FCM and OAuth endpoint that verify the RS256 assertion) |
| `test/mobile-imap.test.ts` | `ImapFlowWatcher` against the fake IMAP server with IDLE and CONDSTORE (`dev/fake-mail.ts`) |
| `test/mobile-dav.test.ts` | `DavClient` against `dev/fake-dav.ts` (SOGo-like multistatus, sync-collection, prefixes, hostile answers) |
| `test/mobile-watch.test.ts` | the watcher with injected probes and a manual clock: cadence, IDLE rules, budgets, throttle, backoff, refused passwords, DAV counting |
| `test/mobile-integration.test.ts` | the real adapters, the real watcher and the app together, against the fakes |
| `test/mobile-config.test.ts`, `test/mobile-association.test.ts`, `test/mobile-passkeys.test.ts`, `test/mobile-app-password.test.ts` | configuration, the association files, native passkey origins, the DAV scope of app passwords |
| `test/route-guards.test.ts` | the guard on every route, including the ones above |
| `test/phone-sync-profile.test.ts`, `test/phone-sync-routes.test.ts` | the Exchange profile: its structure and escaping, the routes, the one-time token, limits, revocation, isolation, audit events and secrecy |

**Not tested, because it needs the real thing:** delivery to a real phone, a real APNs or FCM account, a live mailcow or SOGo (the
DAV shapes follow SOGo's behaviour and the RFCs, and have not been compared with a live server), and iOS or Android handling of the
association files. Check these on a real deployment before announcing push: register a phone, send yourself mail and watch
`/api/mobile/status` and the log.
