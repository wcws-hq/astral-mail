# Astral Mail for iOS and Android

A native client for the existing Astral Mail server, in `mobile-app/`. One Expo (SDK 58) and React Native codebase builds both platforms. It is a thin client: it talks to the same `/api` routes as the web app (the `/api/sogo/me/...` proxy to SOGo, `/api/auth`, `/api/passkey`, `/api/passkeys`, `/api/scheduled`, `/api/reminders`, `/api/cards`, `/api/unsubscribe`). Nothing changes in mailcow, and the app is its own project: it is not a root workspace, and the root `npm run lint`, `npx tsc --noEmit` and `npx knip` do not look at it.

Server side support for the phone (association files for passkeys, device registration, push) is described in `docs/mobile-server.md`.

## What exists in this release

- Onboarding: server address (https only; plain http only for localhost, 127.0.0.1 and 10.0.2.2 in development builds), the address is checked against `/api/app-version`, a build can carry a default (`EXPO_PUBLIC_SERVER_URL`).
- Sign-in: email and password, the mailcow two-factor code step, the server's error codes mapped to the web app's words, passkey sign-in, an optional saved sign-in behind Face ID or a fingerprint.
- Mail: folder drawer (pinned Inbox, Sent, Trash, Starred, Drafts, Scheduled, Reminders, Archive, Spam, custom folder tree, labels with colors, real unread counts, quota), message list with filter chips, infinite scroll, pull to refresh, threads when the server reports them, swipe actions (the row follows the finger on the UI thread, a tick at the threshold, archive and delete fly the row out and the list closes the gap), Undo for archive, delete, move and spam (the change is sent to SOGo when the Undo toast runs out, so Undo is real; a refusal puts the rows back), long press multi-select with a bulk bar (archive, delete, read, star, move, spam, label, snooze), search with scopes over a folder, Starred or all folders, recent searches.
- Reader: header and recipients, labels, sanitized HTML in a script-less WebView, remote images blocked with a Load images button, tracker banner and details, attachments with download and preview or share, unsubscribe, email cards (calendar, order, parcel), invitation RSVP, read receipts, view source.
- Composer: new, reply, reply all, forward, edit draft, identities and signatures, contact autocomplete, Cc and Bcc, attachments from files, photos and the camera, draft autosave, undo send, schedule send through `/api/scheduled`, snippets, priority and receipt options.
- Offline: folders, lists and opened messages are saved on the device and readable offline with an offline banner. Messages written offline go to a visible outbox and are sent when the connection returns.
- Settings: account, appearance (system, dark, light), swipe actions, undo send delay, outbox, scheduled messages, reminders, security (passkeys, saved sign-in, app lock), about, change server, sign out.
- Calendar: month, week, day and agenda views, event detail, create, edit and delete events (all-day, repeats, reminders, invitees found through the address books, privacy, free or busy), choosing this event or the whole series for repeating events, RSVP to invitations, several calendars with colors and visibility toggles, create, rename, recolor and delete calendars, pull to refresh. See "Calendar, contacts and native sync".
- Contacts: list with search and an A-Z index, contact detail with call, message and email actions, create, edit and delete, several address books (own, shared, global), contact groups (SOGo lists): view, email everyone, create, edit, delete.
- Calendar and contacts sync. iPhone, the main route: a real Exchange ActiveSync account for calendar and contacts only (Mail stays off), installed with one configuration profile that the app downloads through Safari; iOS then syncs the Calendar and Contacts apps on its own, with push when the server has it. It needs the two confirmations iOS always asks for (Allow in Safari, then Profile Downloaded, Install and the passcode), and the profile is unsigned. Opt in, off by default: "Copy without an account (advanced)", the phone's Calendar and Contacts apps copied from inside the app in both directions with a documented conflict rule (needs an "On My iPhone" account), and a client for the server's silent push hints. Android: the app does not add accounts and says how to add one yourself. See "Calendar, contacts and native sync".
- Accessibility: roles, labels and states on every control, 44 point targets, text follows the OS font size up to a cap (1.5), reduce motion respected, contrast of both palettes is checked in tests (4.5:1 for text).

## Not in this release (next phase)

- Mail notifications (alerts, badges, notification actions). The client side of the server's push is built only as far as calendar and contacts sync need it (device registration, silent hints), see "Calendar, contacts and native sync".
- Home screen widgets, share extension, Android and iOS quick actions.
- Shared folders and extra accounts in the drawer, SOGo settings screens (filters, vacation, identities), tasks, calendar sharing and subscriptions by address, free and busy grid, contact and calendar import and export.
- Android: StrongBox backed storage for the saved sign-in (see Security model).
- A per-device revocable credential (see Auth layer).

## Folder structure

```
mobile-app/
  app.config.ts        name, bundle id, associated domain, plugins; all deployment values come from the environment
  src/app/             Expo Router routes only (never put tests here: Metro would bundle them as routes)
    _layout.tsx        providers, session gate (Stack.Protected), connectivity, privacy gate
    server.tsx  sign-in.tsx
    (app)/             everything behind sign-in: index (mail), message, compose, search, outbox,
                       scheduled, reminders, make-easier, settings/*
  src/core/            api client, cookie jar, runtime singleton, errors, connectivity, query cache, kv store, server url rules
  src/auth/            session store, auth api, passkey codec, passkey native flow, vault (saved sign-in) and its policy, app lock
  src/mail/            ported web logic (paths, query, messages, parts, folders, compose-model, sanitize rules, trackers,
                       label colors, snooze, scheduled, reminders ...), SOGo api, queries, list hook, actions
  src/mail/render/     sanitizer for message HTML (htmlparser2 allowlist) and the WebView document
  src/mail/ui|reader|compose/   the mail screens' components, hooks and view models
  src/ui/  src/theme/  design tokens and the component set (Button, ListRow, Avatar, Chip, Sheet, Dialog, Toast, ...)
  src/settings/        device-only preferences and settings helpers
  src/calendar/        ported web calendar logic (dates, recurrence, event model, listing, layout, calendars, format), SOGo api, query hooks
  src/calendar/ui/     the calendar screens, their view models and tests
  src/contacts/        ported web contacts logic (books, cards, card form, lists, sections for the A-Z index), SOGo api, query hooks
  src/contacts/ui/     the contacts screens, their view models and tests
  src/sync/            the generic sync engine (core/), the runner, settings store and registry, device registration, push and
                       background tasks, the host component, the settings screens (ui/)
  src/sync/exchange/   the Exchange profile route (iPhone): API client, stored state, words, hook; the card is in ui/
  src/sync/calendar|contacts/   one adapter pair each: canonical item, phone mapping, server adapter, phone adapter, feature
```

Run its checks from `mobile-app/`: `npm run typecheck`, `npm run lint`, `npm test`, `npm run format`.

## How requests work

Native requests carry no `Sec-Fetch-*` headers, so the server requires the CSRF token on every request, reads included (`server/app.ts` `authorize()`). `src/core/api-client.ts` sends `X-CSRF-Token` and a `Cookie` header on every request. The session cookie is handled by hand (`src/core/cookies.ts`): requests are made with `credentials: 'omit'`, `Set-Cookie` is read from the response, and the cookie (`__Host-wm_sid` over https, `wm_sid` on plain http in development) is kept in an in-memory jar and in the OS secure store. This behaves the same on both platforms, and sign-out can wipe it on demand, which the native cookie jars do not allow. Verified against the dev stack on iOS: a request without the token is answered 403, with it 200. A 401 with `session_expired` or `unauthenticated` ends the session and returns to sign-in; timeouts and offline are typed errors.

The SOGo request shapes are the web app's: the pure functions are ported into `src/mail/*.ts` with the web tests' fixtures copied beside them, so the two stay identical. Nothing is imported from `web/` at runtime.

## Run it

1. Start the mock stack (a real server against a mock mailcow and SOGo), on free ports:
   `APP_PORT=4811 MOCK_PORT=4812 MOCK_SMTP_PORT=4813 MOCK_IMAP_PORT=4814 MOCK_MAILCOW_API_PORT=4815 node dev/stack.ts` (demo@example.test / demo-password).
2. In `mobile-app/`: `npm install`.
3. iOS simulator: `npx expo run:ios` (a development build: native modules such as react-native-passkey and the secure store need it, Expo Go is not enough). Enter `http://127.0.0.1:4811` on the first screen (`http://10.0.2.2:4811` from the Android emulator, which also needs `APP_ALLOW_CLEARTEXT=1` when you build).
4. Android: `npx expo run:android`. To only check that both platforms bundle: `npm run export`.

`EXPO_PUBLIC_SERVER_URL=https://mail.example.com` builds a default server into the app. The bundle id is `APP_BUNDLE_ID`. Set it to an id of your own (for example `com.example.astralmail`): the default belongs to this project, and Apple does not let two developer teams register the same id. Nothing secret is in the repository.

## Security model

What is stored on the phone, and how:

| Item | Where | Notes |
|---|---|---|
| Device token ("Stay signed in", on by default after a sign-in, one tap to turn off) | OS secure store, this device only, after first unlock | A credential for this phone only, not the password. The server rotates it on every use and ends it after 30 days or when the phone is removed. Only its id and expiry date (not secret) are in the key-value store. With the app lock on it is read only after the app was unlocked. |
| Mailbox password | Nowhere by default | Held in memory for the few minutes between sign-in and the "make signing in easier" screen, then dropped. Never logged, never in the query cache or a store that persists. |
| Session cookie | OS secure store (Keychain, Android Keystore backed), this device only, after first unlock | Expires on the server (idle 60 minutes, 12 hours in total by default). Wiped on sign-out and server change. |
| Saved sign-in (opt in, off by default) | OS secure store with biometric access control | See below. |
| Mail cache (folders, lists, opened messages) | App sandbox, expo-sqlite key-value store | Only queries marked for persistence are saved. Not encrypted by the app: it relies on the OS sandbox and file protection. Wiped on sign-out, when another mailbox signs in and on a server change. Seven days at most. |
| Settings, last session summary, outbox | Same key-value store | The last session summary has no token. The outbox holds unsent messages in plain text and is wiped on sign-out. |
| Unsent attachments | Not kept offline | A message with attachments cannot be queued offline, the composer says so. |

**Sign-in and coming back:**

0. **Stay signed in on this phone** (recommended, on by default). After a password sign-in a calm screen offers it; Settings, Security shows the expiry date and "Forget this phone". The phone registers with the server (a push token is not needed), asks `POST /api/mobile/devices/:id/stay-signed-in` and keeps the returned device token. When the cookie is refused, on a cold start or on any request, the app calls `POST /api/mobile/session/resume` once for all the requests that failed together (single flight, never a loop), swaps the cookie and CSRF token, and replays the request. The new token is written next to the old one before it replaces it, so a stop in between loses nothing. A refused token (`session_expired`, `invalid_token`) is wiped and the person is sent to sign-in with a short message; no connection keeps the token and shows offline mode. Sign-out and "Forget this phone" delete the phone on the server and the token on the phone. The server side needs `MOBILE_DEVICE_STORE_PATH`, `MOBILE_RESUME_STORE_PATH` and `MOBILE_RESUME_ENCRYPTION_KEY` (see `docs/mobile-server.md`); on a server without them the app says it cannot keep the phone signed in. The password options below sit under Advanced on that screen.
1. **Passkey** (needs a paid Apple team on iOS, see availability messages in the app). The server stores only a ciphertext of the mailbox password that needs the passkey's WebAuthn PRF secret to open. Nothing readable is kept on the phone. Flow: email, `/api/passkey/options`, the platform passkey sheet with PRF, `/api/passkey/verify`, unwrap on the phone, `/api/auth/login` (so mailcow's two-factor code still applies). The wrapping is a port of `web/js/core/passkey-codec.js` with `@noble` (HKDF-SHA256 and AES-256-GCM); a test unwraps a ciphertext produced by the web app's WebCrypto code, so passkeys made in the browser work in the app and the other way round. The passkey library is `react-native-passkey` 3.6, which supports the PRF extension on iOS 18 and later and on Android through Credential Manager.
2. **Password** (and the mailcow code when asked). Always works.
3. **Save password with Face ID or fingerprint** (opt in, off by default, under Advanced). Offered after a password sign-in and in Settings, Security, behind a screen that says: the mailbox password will be kept encrypted on this phone, unlocked by your face or fingerprint, and can be removed at any time. iOS: Keychain, `WhenPasscodeSetThisDeviceOnly`, access control `biometryCurrentSet` (never synced to iCloud, not in backups, removed by the OS when the passcode is removed, invalid when the enrolled faces or fingers change). Android: a Keystore key that needs user authentication for every use. It is wiped after 30 days unused, after 5 failed unlocks, on sign-out, on a server change, when the phone no longer has a secure screen lock, and when the password stops working (rules in `src/auth/vault-policy.ts`, tested). On start, if the session expired and a saved sign-in exists, the app asks for the biometric and signs in again.

**App lock.** Optional (Settings, Security): Face ID, a fingerprint or the device passcode when coming back after 0, 1, 5, 15 or 60 minutes, and on a cold start. Whenever the app is not active, a solid cover replaces the screen so the app switcher never shows mail. It is opaque rather than blurred, which hides more.

**Device threat model.**

- *Lost or stolen phone:* the mail is behind the OS lock and, when enabled, the app lock. The session cookie expires on the server and can be ended from the web Security centre. The saved sign-in needs the owner's biometric and is wiped after 5 failures. The password is not on the phone unless the person chose the saved sign-in.
- *Backups:* the saved sign-in and the cookie use this-device-only Keychain classes, so they are not in iCloud or iTunes backups and do not move to another phone. The mail cache lives in the app sandbox and is part of a normal device backup unless the OS excludes it: treat the backup as sensitive, or turn on the OS backup encryption.
- *Malware, jailbreak and root:* an attacker with code execution in the app can read the cache and the session. A jailbroken or rooted device weakens every protection above; the app does not try to detect it. Message HTML cannot run script (it is sanitized and shown with JavaScript disabled and a CSP), and links open in the system browser.
- *Shoulder surfing:* the app switcher cover, the app lock, and a password field that can be hidden. Message bodies are not hidden on screen while the app is in use.
- *Server compromise or a phishing server:* the server address is chosen by the person, https only, and the passkey is bound to the relying party id, so a look-alike server cannot receive a passkey assertion for the real one.

**Known gaps.**

- Android uses `expo-secure-store`, which creates a Keystore key that needs user authentication but does not request StrongBox. Moving to StrongBox where the device has it needs a small local native module; the vault is behind an interface (`VaultProvider`) so that swap touches nothing else.
- The mail cache is not encrypted by the app (see the table).
- Passkeys were verified here only by unit tests (the codec against the web app's output, the native flow against a fake platform) and by the failure path on the iOS simulator, which has no associated domain. The end to end flow on a real iPhone (iOS 18 or later) and a real Android device is not verified: PRF support depends on the passkey provider, and iOS hashes the PRF salt itself, which must give the same secret as the browser for a web-made passkey to open in the app. Test that pair first.

## Auth layer and a future device credential

Screens only use the session store (`src/auth/session-store.ts`: `signInWithPassword`, `signInWithVault`, `completeSignIn`, `signOut`) and `VaultProvider` (`src/auth/vault.ts`: `isSupported`, `status`, `enable`, `unlock`, `enforcePolicy`, `wipe`). The store depends on the interface, not on the stored password. The server-issued, per-device revocable credential now exists as the device token (`src/auth/resume.ts`); it does not need the password at all, which is the direction to take. The saved password stays an opt-in under Advanced.

## Build and install on an iPhone

**"No script URL provided. Make sure the packager is running or you have embedded a JS bundle" means the app on the phone is a Debug build.** A Debug build loads its JavaScript from the Metro bundler on the developer's Mac and shows that red screen when Metro is not running. No code change fixes it. The cause is one of these, so check them in order:

1. Someone pressed Run in Xcode, or ran `expo run:ios` without `--configuration Release`, which replaced the installed Release app with a Debug build. Do neither for a phone.
2. A fresh `expo prebuild --clean` reset the Xcode scheme. `app.config.ts` sets the scheme's Run action to Release on every prebuild (`withDeviceBuildDefaults`), so this should not recur. If it does, check that plugin first.
3. Xcode was open while the project was regenerated and still holds the old scheme. Quit Xcode (Cmd+Q) and reopen it.

**The one way to put the app on a phone:**

```bash
cd mobile-app
IOS_DEVICE=<Identifier from: xcrun devicectl list devices> \
APPLE_TEAM_ID=<your team id> \
APP_BUNDLE_ID=<your bundle id, for example com.example.astralmail> \
APP_FREE_TEAM=1 \
EXPO_PUBLIC_SERVER_URL=https://mail.example.com \
npm run ios:device
```

Leave out `APP_FREE_TEAM=1` with a paid Apple team. The script runs a clean prebuild, a Release build and an install and launch on exactly that device. Release carries its JavaScript, so no Mac or Metro is needed afterwards.

- **Target the phone by its device Identifier.** Several devices can be listed. Never rely on whichever device Xcode has selected.
- **Free Apple team:** the profile cannot carry Push Notifications or Associated Domains, so with a free team set `APP_FREE_TEAM=1`. That removes those entitlements. Passkeys and push do not work in such a build (they need a paid team and the server's `apple-app-site-association` file, see "Passkeys on a real iPhone: setup" below). A free team's build stops opening after 7 days: run the script again.
- **Signing errors:** `Signing requires a development team` means `APPLE_TEAM_ID` was not set for the prebuild. `doesn't include the Associated Domains / Push Notifications capability` means `APP_FREE_TEAM=1` was missing. `No Accounts` is harmless when a wildcard development profile exists.
- **A locked phone** makes `devicectl` fail with `Locked` or `unavailable`: unlock it, plug it in and retry.
- `mobile-app/ios/`, `mobile-app/android/`, `.env` and build outputs are generated and git-ignored. Do not commit them.
- Debug builds and Metro (`npm run start`) are for developers iterating on screens, with the phone on the same Wi-Fi as the Mac.

If a new iOS or Xcode version breaks the script, fix the script or `app.config.ts`, not the app code.

## Passkeys on a real iPhone: setup

Passkey sign-in does not work until the app, the phone and the server all agree. These are the values you must supply. Nothing here can be fixed from the app code.

1. **A paid Apple Developer Program team.** A free (personal) team cannot sign the Associated Domains capability, so iOS refuses passkeys for the app. You need the 10 character **Team ID** (developer.apple.com, Membership details).
2. **Build the app for the server address.** Set `EXPO_PUBLIC_SERVER_URL=https://mail.example.com` (your real https host, no path) when you run `npx expo prebuild` or `npx expo run:ios`. `app.config.ts` then adds the associated domain `webcredentials:mail.example.com`. If the build was made for another host, or with no address, the app says so on the sign-in screen and in Settings, Security, and hides the passkey button.
3. **Publish the association file on the server.** In the server environment set `MOBILE_IOS_APP_ID=<TEAM ID>.<bundle id>` (the Team ID, a dot, then the bundle id you set in `APP_BUNDLE_ID`). The server then answers `https://mail.example.com/.well-known/apple-app-site-association` with `webcredentials.apps` set to that id. Check it with `curl -i https://mail.example.com/.well-known/apple-app-site-association`: it must be status 200, `application/json`, no redirect.
4. **Turn passkeys on in the server.** `PASSKEYS_ENABLED=true`, `PASSKEY_STORE_PATH=/data/passkeys.json` (a file on the persistent volume) and `PUBLIC_URL=https://mail.example.com`. Leave `PASSKEY_RP_ID` unset: it defaults to the host of `PUBLIC_URL`, which is what iOS uses. Set `PASSKEY_EXTRA_ORIGINS=https://<parent domain>` only if you set `PASSKEY_RP_ID` to a parent domain. For Android also set `MOBILE_ANDROID_PACKAGE` and `MOBILE_ANDROID_SHA256_FINGERPRINTS`, and add `android:apk-key-hash:<hash>` to `PASSKEY_EXTRA_ORIGINS` (see `docs/mobile-server.md`, Passkeys from the native apps).
5. **iOS 18 or later on the phone**, with iCloud Keychain or another passkey provider that supports the PRF extension. Add the passkey first in Settings, Security (signed in with the password); only then does the sign-in screen offer it for that address.

What the app tells the person, and when. It checks these before showing the button, so nothing fails silently:

| Situation | What the app says |
|---|---|
| iOS older than 18 | Signing in with a passkey needs iOS 18 or later, and the iOS version of this phone. |
| Server address is http, an IP address or localhost | Passkeys need a server with a domain name and https. |
| iOS build without `webcredentials:<server host>` | This copy of the app was not built for passkeys on that host (needs a paid team). |
| The platform refuses at sign-in (`BadConfiguration`, "RP ID cannot be validated") | The app is not linked to the server: publish `apple-app-site-association` for this exact app and build for this address. |
| No passkey on this phone for the account | Passkeys made on another device appear only when iCloud Keychain syncs them. |

Where it is shown: the sign-in screen (a note once the email address is complete), Make signing in easier, and Settings, Security. Whether the server has passkeys turned on, and whether the association file is published, cannot be known by the app before a try; the server answers "no passkey" the same way for both, on purpose.

A bug fixed on the way: `react-native-passkey` rejects with a plain `{ error, message }` object, and `passkey.ts` read it as text, so every platform refusal showed the generic "could not be used" message. It now reads the error name.

## What the server owner must provide for passkeys

Passkeys on a phone need the app and the site to vouch for each other.

- **iOS:** serve `https://<host>/.well-known/apple-app-site-association` with `{"webcredentials":{"apps":["<APPLE_TEAM_ID>.<bundle id>"]}}` (content type `application/json`, no redirect), and build the app with `EXPO_PUBLIC_SERVER_URL` set so `app.config.ts` adds the `webcredentials:<host>` associated domain.
- **Android:** serve `https://<host>/.well-known/assetlinks.json` with a `delegate_permission/common.get_login_creds` statement for the application id and the SHA-256 of the signing certificate.
- **Server:** a passkey response made in an Android app names the origin `android:apk-key-hash:<hash>`, which the server must accept next to the site origin (`PASSKEY_EXTRA_ORIGINS`). The relying party id stays the site's host.

The server owner's side of this is in `docs/mobile-server.md`; the app side is `app.config.ts`.

## Calendar, contacts and native sync

### What it is, and what it cannot be

The screens (`src/calendar/ui`, `src/contacts/ui`) use the SOGo JSON API the web app uses, through the same proxy and client as mail. The logic is a port of `web/js/views/calendar` and `web/js/views/contacts` with the web tests' fixtures (`src/calendar/*.ts`, `src/contacts/*.ts`).

The in-app sync (`src/sync`) copies calendars and contacts between SOGo and the phone's Calendar and Contacts apps, both ways. **It is not an account and it is not ActiveSync.** On iOS and Android a third party app cannot be an account provider that the OS syncs on its own schedule (that needs an Apple account extension that Apple only ships for its own types, or an Android authenticator and sync adapter, which needs custom native code that Expo does not give). So the copy runs only while Astral Mail runs or is woken, and on iPhone it needs a local ("On My iPhone") calendar source and contact container, which a phone that keeps everything in iCloud or another online account does not have. For real time sync on iPhone use the Exchange account below: the app installs it with one configuration profile. The other native route is a CalDAV and CardDAV account, see "The alternative: a real CalDAV and CardDAV account".

Everything is opt in and off by default (Settings, Calendar and contacts). The switches explain the permission before the OS asks. Turning a switch off removes what was added to the phone and leaves the mailbox alone.

### What is created on the phone

| | iPhone | Android |
|---|---|---|
| Calendar | One calendar per SOGo calendar, titled `<name> (Astral Mail)`, in the **local** source ("On My iPhone") and colored like the SOGo calendar. Never in iCloud or another account, so events do not leave the phone through some other account. A phone with no local source cannot take the copy at all: the run raises `SyncError('no-local-source')`, the engine records it as `fatalCode` of the report, and the runner turns the switch off, keeps no failed report and sets a neutral flag, so the page shows a calm note pointing to the Exchange card instead of an error. | One calendar per SOGo calendar in a local account named 'Astral Mail' (not verified, no Android device or emulator was used). |
| Contacts | A group `<book name> (Astral Mail)` in the local container. iOS does not let an app create a contact container or an account, so a group is the closest dedicated place. A contact you add to that group in the Contacts app is uploaded to that address book. Nothing else on the phone is read or touched. A phone with no local container (iCloud only setups) is handled the same way as for calendars: the switch turns itself off and the note points to the Exchange card. | No groups API: contacts are created without an account and tracked only through the id map. A contact created in the Contacts app is **not** picked up; edits and deletions of synced ones are (not verified). |

### Sync through an Exchange account (iPhone: the main route)

**Why.** An app cannot be an account provider on iOS: Apple ships the account types and a third party app cannot add one. What an app can do is hand iOS a configuration profile that creates an account of Apple's own Exchange type, and mailcow serves Exchange ActiveSync through SOGo at `/Microsoft-Server-ActiveSync` on the `MAILCOW_URL` host. iOS then syncs the Calendar and Contacts apps by itself, and with ActiveSync push (the phone keeps a Ping request open) a change on the server reaches the phone without Astral Mail running, which the in-app copy below cannot do. The in-app copy also needs an "On My iPhone" account, and a phone that keeps everything in online accounts (the owner's does) has none.

**What the person does.** Settings, Calendar and contacts, the card "Sync with the Calendar and Contacts apps" (iPhone only, first on the page). It says in plain words what is created: a dedicated app password limited to Exchange, shown nowhere, held only inside the profile, removable at any time on the same card. "Set up" first shows the two things iOS asks and cannot be skipped: (1) Safari asks to allow a configuration profile, tap Allow; (2) Settings shows Profile Downloaded near the top, tap it, then Install, and enter the passcode. The profile says Not Signed: that is expected, the profile is not signed by a certificate authority (signing would need a certificate the phone trusts and a signing step on the server, neither exists here). It also says Mail is already switched off for this account.

**What the app and the server do.**

1. `POST /api/mobile/exchange-profile` (no body). The server creates a mailcow app password named `astral-mail phone sync <date>` with `eas_access` only (no SMTP, IMAP, DAV, POP3 or Sieve), builds the profile in memory and keeps it under a random 256 bit token for 2 minutes, single use, lost on a restart. The answer is `{ path, expiresInSeconds, password: { id, name } }`: the password itself is in no JSON answer, no log and no file. At most 5 phone sync passwords per mailbox (409 `exchange_limit`) and 5 creations per hour per account (429).
2. The app opens `<server address><path>` with `Linking.openURL`, and the profile is downloaded from `GET /api/mobile/exchange-profile/:token/astral-mail.mobileconfig`, a public route (Safari has no session cookie) that answers once with `application/x-apple-aspen-config`, `Content-Disposition: attachment`, `Cache-Control: no-store`. **Why not `expo-web-browser`:** on iOS its `openBrowserAsync` is a `SFSafariViewController` shown inside the app (`expo-web-browser/ios/WebBrowserSession.swift`). Apple's documentation has profiles arriving through Safari, Files, AirDrop or Mail, so the app hands the address to the system with `Linking.openURL` instead of relying on the in-app browser. Not verified: that `SFSafariViewController` cannot install a profile, and what happens when the person has chosen another default browser than Safari.
3. The app cannot see what iOS does with the profile, so the card shows a waiting state with Done and Remove. Done is the person's word, nothing more. The state (password id, name, start time, done) is in the private key-value store under `sync.exchange.v1` and is wiped on sign-out and on a server change with the rest of the sync data (`wipeSyncData`). Signing out does not remove the Exchange account from the phone and does not revoke its password: the card lists every phone sync password of the mailbox (`GET /api/mobile/exchange-profile`) with a Revoke each, which also covers a profile installed earlier or on another phone.
4. Remove asks first, then revokes the password in mailcow (`DELETE /api/mobile/exchange-profile/:id`; only the person's own phone sync passwords, never the scheduled send ones). The account stops working at once, even before the profile is removed from the phone, which the person does in Settings, General, VPN and Device Management, Astral Mail calendar and contacts, Remove Profile (or the equivalent place on other iOS versions). Removing the profile takes the account's calendars and contacts off the phone.

**What the profile contains.** One `com.apple.eas.account` payload inside a `Configuration` profile (`PayloadVersion` 1, random `PayloadUUID`s, display name "Astral Mail calendar and contacts", organization "Astral Mail", `PayloadRemovalDisallowed` false). Keys, from Apple's device management description of the payload ([com.apple.eas.account.yaml](https://github.com/apple/device-management/blob/release/mdm/profiles/com.apple.eas.account.yaml)) and Apple Support, "Exchange ActiveSync (EAS) device management payload settings for Apple devices":

| Key | Value | Meaning |
|---|---|---|
| `EmailAddress`, `UserName` | the signed-in mailbox | |
| `Host`, `SSL` | the host of `MAILCOW_URL`, true when it is https | |
| `Password` | the new app password | See the note below. |
| `EnableCalendars`, `EnableContacts` | true | iOS 13 and later: the per service switches. |
| `EnableMail`, `EnableReminders`, `EnableNotes` | false | Mail is kept off: at least one service must stay true, and two are. |
| `EnableMailUserOverridable` | false | The person cannot switch Mail back on. |
| `PreventAppSheet` | true | |

The yaml says `Password` is for encrypted profiles. This profile is not encrypted and not signed. A manually installed profile that carries a password is generally accepted, but that was not tested on a device here. The app password has Exchange access only, but an Exchange account can read and send mail over ActiveSync, so anyone who obtains the profile file could use it: that is why the download address works once and for 2 minutes, and why Revoke exists. Before iOS 13 the per service switches do not exist and the account would include Mail.

**The alternative, not built.** Two separate payloads, `com.apple.caldav.account` (`CalDAVHostName`, `CalDAVUsername`, `CalDAVPassword`, `CalDAVUseSSL`, `CalDAVPort`, `CalDAVPrincipalURL`) and `com.apple.carddav.account` (the `CardDAV` equivalents), would give calendar and contacts with no mail question at all. The cost is that iOS asks the server on its own schedule instead of receiving ActiveSync push, so changes arrive later. The screen "Add to Calendar and Contacts apps natively" lists the values for adding such accounts by hand, with the same tradeoff.

**Server risk, honestly.** SOGo's ActiveSync worker, not Astral Mail, carries the push. In the owner's own SOGo logs, ActiveSync Ping workers were seen hung for up to 15 minutes, and each push connected device holds a worker for its Ping. Many phones can therefore starve SOGo's workers, and the webmail and the other DAV clients share them. Watch the SOGo worker count after enabling this. SOGo settings that bear on it are `WOWorkersCount`, `SOGoMaximumPingInterval`, `SOGoMaximumSyncInterval` and `SOGoInternalSyncInterval`; their values and effects on the owner's server were not verified here. The limits of 5 phone sync passwords per mailbox and 5 creations per hour cap how many devices one person can add.

**Two ways at once.** The Exchange account and the in-app copy below both put the same events and contacts on the phone, so with both on they can appear twice. The card says so once when the profile was started and a copy switch is on.

**Android.** Astral Mail does not provision accounts on Android. Settings, Calendar and contacts says what is supported: add the account yourself in Android Settings, Passwords and accounts, Add account, Exchange (with an app password that has Exchange access), or use a CalDAV and CardDAV app such as DAVx5. The "Native accounts" screen lists the values to copy.

The sections from "What is created on the phone" to "When it syncs" describe the in-app copy, which on iPhone is shown as "Copy without an account (advanced)".

### How changes are found

SOGo's JSON API has no ETag, ctag or sync token for events or cards (the server's DAV change watcher uses ctags, but only sends counts, see `docs/mobile-server.md`). So change detection is by content:

- Both sides are turned into one **canonical item**: a plain object holding exactly the fields SOGo and the phone can both represent. Events: title, location, notes, all-day, start, end (wall clock in the SOGo time zone), first reminder (minutes before), busy or free. Contacts: names, nickname, organization, job title, emails, phones, web addresses, addresses, birthday.
- A **fingerprint** (sha256 of the stable JSON) of the canonical item is the ETag. The **id map** (`src/sync/core/id-map.ts`, private key-value store, wiped on sign-out) keeps for every item: the server key, the phone id, the canonical content both sides held after the last sync (`base`) and its fingerprint, and the listing signature of the server item then.
- The server listing is cheap (`eventsblocks` for one range, the contacts `view` and `headers` pages). A row whose **signature** (a hash of its listed fields) is unchanged is not loaded again. Changed rows are loaded (`view`) and compared with `base` by fingerprint. Contacts: the listing does not carry addresses, web addresses or the birthday, so a light pass can miss those; a **deep pass** (every card loaded and compared) runs at most every 6 hours and always for a push hint, a manual sync and right after turning contacts on.
- Things the canonical item does not carry (attendees, categories, contact notes, photos, other alarms) are never lost: a write to the server loads the full record, patches only the canonical fields onto it and saves; a write to the phone patches only the supported fields of the existing phone item.

### The rules (what happens to each item)

These are the planner's rules (`src/sync/core/plan.ts`, with tests):

- Changed on one side only: the change is copied to the other side.
- Changed on both sides: a three way merge **field by field** against `base`. A field changed on only one side keeps that side's value (the last writer of that field wins). A field changed on both sides to different values keeps **the server's value** and counts as a conflict (shown in Settings). Lists (emails, phones, addresses, web addresses) merge as sets: entries added on either side survive, entries removed on either side go.
- Deleted on one side: the deletion is copied, **unless the other side changed the item since the last sync**: then the change wins and the item comes back. A deletion that could not be sent (offline, server error) is kept as a **tombstone** in the id map and retried on every run, so it is not forgotten.
- Deleted on the phone in bulk: if one run would delete 5 or more items of a collection and at least half of what is mapped there, **none are sent** and the items are restored from the server. Someone who deletes a whole calendar on the phone must not empty the mailbox. Delete in the app to delete everywhere.
- Read-only collections (a read-only share, a web calendar) and items you may not edit (an invitation you only attend) are never written to: edits on the phone are undone.
- Outside the window: events from 30 days ago to one year ahead are synced. An event that falls out of the window is removed from the phone only, never from the server.
- Repeating events are synced as the occurrences SOGo computes (so exceptions and deleted occurrences are right). Editing or deleting one on the phone saves that occurrence. A repeating event created on the phone is pushed as a series, then replaced on the phone by its occurrences on the next run.
- A lost id map (reinstall) is not fatal: identical items on both sides are linked, not duplicated.
- A server that lists no collections at all while items are mapped is treated as an error, not as "everything was deleted".

### When it syncs

| Trigger | What happens |
|---|---|
| App comes to the front | Sync of the features that are on (throttled to once per 20 seconds) and a heartbeat to `/api/mobile/devices/:id/seen` (about every 5 minutes while in the foreground). |
| Pull to refresh on the calendar, contacts and agenda screens | Refetch, then a sync. |
| Saving or deleting in the app | A sync after 2 seconds, so the phone's apps follow. |
| A change in the phone's Contacts app while Astral Mail is running | A sync after 3 seconds (`addContactsChangeListener`). |
| Silent push hint from the server | A sync of that feature (`{v: 1, sync: 'calendar'|'contacts'|'mail', count}`; the payload is validated strictly and never trusted as content). |
| Background task (`expo-background-task`) | A sync, when the OS decides to run it (15 minutes at the very least, in practice hours). |
| Settings: Sync now | A sync now. |

**What is real time and what is not, in plain words.** Server to phone changes arrive within seconds only if (a) the server administrator has turned on push and given it APNs or FCM credentials (`docs/mobile-server.md`), (b) the person turned on Instant updates (notification permission, device token registered at `POST /api/mobile/devices`), and (c) the OS delivers the silent push. On iOS the push is `content-available` with priority 5: Apple throttles it (it advises two or three per hour), drops it when the user force quit the app or Low Power Mode is on, and does not wake a terminated app reliably. So on iOS this is best effort. Phone to server changes made in the Calendar app are sent the next time Astral Mail comes to the front or a background task runs; there is no OS callback for calendar edits when the app is not running. Contacts edits are noticed while the app is running.

**The session.** A background run uses the session cookie that is already on the phone (the app starts headless for a silent push or the background task and reads it). The server ends a session after 60 idle minutes (12 hours at most), and the saved sign-in needs a biometric prompt, so a background run cannot sign in again. After a session ends, syncing resumes the next time the app is opened and signed in. A per-device revocable credential (see Auth layer) would remove that limit.

**Registration client.** `src/sync/devices.ts` registers the phone with `POST /api/mobile/devices` when Instant updates is turned on (platform, native APNs or FCM token, app version, name, locale, time zone, `capabilities`, and `notifications: {mail: 'off', calendar, contacts}`), refreshes it with `PATCH` when the token or switches change, heartbeats with `POST .../seen`, and removes it with `DELETE` when switched off and before signing out. A phone without a token (simulator, a build without push credentials) is not left listed. Notification channels `mail`, `calendar` and `contacts` are created on Android. Build settings: `APP_PUSH_MODE=production` for TestFlight and store builds, `GOOGLE_SERVICES_FILE` for Android (`app.config.ts`).

### The alternative: a real CalDAV and CardDAV account

Settings, Calendar and contacts, "Add to Calendar and Contacts apps natively" shows what to enter in the phone's account setup, derived only from the addresses SOGo itself reports for the person's calendars and address books (`urls.calDavURL`, `urls.cardDavURL`, which come from the server's SOGo configuration; the app never guesses a host): the server host, the mailbox address as user name, the CalDAV and CardDAV home addresses (`https://<host>/SOGo/dav/<user>/`) and every calendar's and address book's own address, each copyable. The password is the mailbox password, or an app password with DAV access (needed when two step sign-in is on; the server creates app passwords with `dav_access` when push is on). It opens the app's page in the phone's Settings (an app cannot open the account setup screen directly). Use this or the copying above for one calendar, not both, or events appear twice. With a real account iOS and Android sync by their own rules (iOS push through Apple's own CalDAV push for supported servers, otherwise fetch intervals).

### Not synced

Tasks, attendees and notifications to attendees (a phone edit never emails invitees), event attachments, categories, contact notes (iOS restricts the field), contact photos, middle names (SOGo has none), contact lists, global directories, repeat patterns the phone cannot express. Android: no weekly or monthly repeat creation from the phone (expo-calendar cannot read the weekdays).

## Dependencies beyond Expo

| Package | Why |
|---|---|
| `@tanstack/react-query` and its persist packages | Server state, with the on-device copy for offline reading. |
| `zustand` | Small UI stores (session, lock, toasts, outbox). |
| `react-native-passkey` | Native passkeys with PRF on iOS 18+ and Android. No Expo module does this yet. |
| `@noble/ciphers`, `@noble/hashes` | HKDF and AES-GCM for the passkey wrapping; React Native has no WebCrypto. Audited, pure JavaScript. |
| `htmlparser2` | DOM-free tokenizer for the message sanitizer (there is no DOM, so DOMPurify cannot run). |
| `react-native-webview` | Shows sanitized message HTML with JavaScript disabled. |
| `@shopify/flash-list` | Virtualized message list. |
| `react-native-svg` | The icon set, ported from the web app. |
| `react-native-gesture-handler`, `react-native-reanimated` | Swipe actions on rows. |
| `@expo-google-fonts/inter` | Inter 400 and 500, as on the web. |
| `expo-calendar`, `expo-contacts` | The phone's Calendar and Contacts for the native sync. Their config plugins add the permission texts. |
| `expo-notifications`, `expo-background-task`, `expo-task-manager`, `expo-device` | Device registration, silent push handling, the periodic background task, the device name. |
| `@react-native-community/datetimepicker` | Date and time pickers in the event and contact editors. |

Development: `jest-expo`, `@testing-library/react-native`, ESLint 9 (typescript-eslint strict type checked; ESLint 10 is not supported by `eslint-plugin-react` yet) and Prettier.

## Verification done and not done

Done in this change, from `mobile-app/`: `npx tsc --noEmit`, `npx eslint --max-warnings 0 .`, `npx prettier --check .` clean, `npx jest` 154 suites and about 2090 tests passing (the earlier mail and auth suites, plus the calendar and contacts ports with the web tests' fixtures, the sync engine (id map, planner, field merge, conflicts, tombstones, mass delete guard, window eviction, adoption after a lost id map, failure isolation), both adapters end to end against in-memory fakes of SOGo and of the phone, the runner, device registration against the server's validation rules, push payload parsing, the foreground scheduler, the sign-out and wipe hooks, and component tests of every new screen), `npx expo export` for iOS and Android (both bundles build).

On an iOS 26.5 simulator (own device, development build made from a copy of the project with the new native modules, against the dev stack mock, light mode only): the Contacts list (sections, A-Z rail, search field), contact detail and editor; the Calendar month and week views; Settings, Calendar and contacts, the consent dialog; calendar sync turned on with the permission granted through `simctl privacy`: 190 events copied to the phone, and in the phone's own Calendar app the `(Astral Mail)` calendars in "On My iPhone" with the SOGo colors and the events on the right days, including the repeating standup as occurrences, a multi-day all-day event and all-day birthdays; an event created on the server afterwards arrived at the next foreground sync (server to phone). Contacts sync turned on: two `(Astral Mail)` groups in the phone's local container with 8 and 3 contacts. Two real bugs were found this way and fixed: turning contacts sync on crashed the app (expo-contacts' next API raises an Objective-C exception when a birthday with a year is written without a calendar; birthdays are now written through the legacy API and validated), and events marked free on the server flipped back to busy on every run because a local iOS calendar cannot store free or busy (free or busy is no longer synced).

Not done or not verified: a real iOS or Android device, passkeys end to end, biometric prompts (the simulator has no enrolled biometrics), the Android emulator and a native Android build (every Android path of the sync is written from the type definitions and is unverified), the VoiceOver and TalkBack passes. For calendar and contacts specifically: phone to server changes in the simulator (that direction is covered by the engine and adapter tests with fakes only; edit an event or contact in the phone's own app and watch the server on a real phone before relying on it), a real APNs or FCM push and the device registration with a real token (the simulator has no device token and the dev stack reports push off), a simulated silent push (`xcrun simctl push` with `content-available` and the hint payload reached the app as a background fetch action but did not start a sync in the simulator; the cause was not found, so the silent push to sync path is unverified end to end), the periodic background task firing, an iPhone with iCloud Contacts and no "On My iPhone" container (the switch is meant to turn itself off and show a calm note that points to the Exchange card; this is covered by tests only), dark mode of the new screens, a second phone on the same account, and a live SOGo (request shapes follow the SOGo source and the mock, as for mail). A crash in the middle of a first contacts sync can leave a few stray copies of contacts outside the Astral Mail group on the phone; they are not touched by the sync and can be deleted by hand.

Sync with the Calendar and Contacts apps (the Exchange profile): unit and component tests only. The API client against a mocked request function (every status and error code of the contract mapped to plain words, answers checked before use, no field passed on that is not listed), the stored state (saved fields only, wiped by `wipeSyncData`), the card (the two steps shown before anything is created, nothing created on Cancel, the one-time address opened with `Linking.openURL`, waiting, Done, Remove with its explanation, a failed revoke kept and said plainly, a password that is already gone, the list with Revoke, the limit, a server without the routes, offline), the runner turning a copy switch off for the missing local source without recording an error, the Settings home subtitle, and Android showing no card. Nothing of this feature was run on a simulator or a device when this was written, so these are not verified: a real iPhone installing the profile (Allow, Profile Downloaded, Install, passcode), that iOS accepts a manually installed unsigned profile that carries a password and shows no Mail switch, a real mailcow ActiveSync with the app password and its `eas_access`, push latency, whether the system opens the address in Safari when another browser is the default, and the SOGo ActiveSync worker load described in "Sync through an Exchange account". The server half is described in `docs/mobile-server.md`.

## Manual QA checklist

Run on an iPhone and an Android phone, in dark and light, with the largest text size.

- First launch: wrong address, http address, a server that is not Astral Mail, a good address; the default server build skips the step.
- Sign-in: wrong password; two-factor code; too many attempts; server down; session expiry while the app is open returns to sign-in with a notice.
- Passkey: add in Settings, Security; sign in with it; remove it; change the mailbox password and see the "no longer unlocks" message; a passkey made in the browser opens in the app.
- Saved sign-in: off by default; the explanation screen appears before anything is saved; Face ID unlock after the session expires; 5 wrong unlocks wipe it; turning off the passcode wipes it; sign-out wipes it.
- App lock: lock after the chosen time, cold start, the app switcher shows the cover.
- Lists: pull to refresh, infinite scroll, filters, Starred, labels, threads, swipe both ways, multi-select and every bulk action, search in a folder and everywhere.
- Reader: images blocked and Load images, tracker banner, links open outside, attachments (image, PDF, other), invitation RSVP, cards, unsubscribe, read receipt.
- Compose: reply, forward, autosave and discard, contact autocomplete, attachments from camera and library, undo send, schedule send, snippets.
- Offline: airplane mode shows the banner, saved mail opens, a sent message waits in the outbox and goes when back online, a message with attachments says it cannot wait.
- Sign-out removes cached mail and the saved sign-in; another mailbox on the same phone does not see the first one's mail.
- Calendar: every view, new event with repeat, reminder and an invitee, edit one occurrence and the whole series, delete with the scope sheet, RSVP, hide and show a calendar, create and delete a calendar.
- Contacts: search, A-Z rail, new contact with two phones and an address, edit, delete, a group (email everyone, add and remove members), a read-only shared book.
- Sync (iPhone, real device): turn on calendar sync, see the `(Astral Mail)` calendars; edit an event in the Calendar app, open Astral Mail, see it on the server; edit the same title on both sides before syncing and see the server's value; delete one event on each side; delete a whole calendar on the phone and see it restored; turn it off and see the calendars removed; same for contacts with the group; Instant updates with real APNs credentials: change an event in the web app and watch the phone.
- Sync with the Calendar and Contacts apps (iPhone, real device, a real mailcow with ActiveSync): the card is first on Settings, Calendar and contacts; Set up shows the two steps; Safari asks to allow the profile; Settings shows Profile Downloaded, Install, passcode, and the profile says Not Signed; the Exchange account has Calendars and Contacts and no Mail switch (and no Reminders or Notes); calendars and address books arrive; an event created in the web app arrives without opening Astral Mail (push) and the delay is noted; Remove revokes the password (the account stops working, check in the web Security centre or mailcow) and the profile is removed in Settings, General, VPN and Device Management; the list shows a password made earlier and Revoke removes it; with the profile and a copy switch both on, events appear twice and the card warned once; on a phone without On My iPhone a copy switch turns itself off with the calm note and no red error.
- Accessibility: VoiceOver and TalkBack reach every control with a sensible label, 44 point targets, nothing is lost at the largest font, reduce motion removes the travel animations.
