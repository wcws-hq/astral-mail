# Importing mail, contacts and calendars

Settings, Import brings mail, contacts and calendars over from another provider into the signed-in mailcow account.

- **Mail** is copied by a mailcow sync job (imapsync) that this server creates for the signed-in person and then follows.
- **Contacts and calendars** are `.vcf` and `.ics` files uploaded through the existing SOGo proxy (`Contacts/<book>/import`, `Calendar/<calendar>/import`).

Mail import needs `MAILCOW_API_KEY` (read and write) and `SCHEDULED_SEND_ENABLED=true` (its list of imports lives in the schedule store directory as `imports.json`). Without them the Mail card says so; contacts and calendars still work.

## Verified and not verified

Nothing here was run against a real mailcow, a real provider, or any real account.

| Verified | How |
| --- | --- |
| mailcow has two sync job models: legacy (to 2026-10, remote server in the job) and sources (2026-11 and later, `source_id`) | Read the 2026-10 and 2026-11 release sources and the 2026-11 release notes ("Sync job API ... breaking change") |
| `mins_interval` must be 1 to 43800, so mailcow has no "run once"; the job is deleted when the copy ends | 2026-10 `functions.mailbox.inc.php`, 2026-11 `JobService.php` |
| The log (`returned_text`) is stored only when a run ends, so there is no live log | `imapsync_runner.pl` (2026-10) and `imapsync_runner.py` (2026-11) write the output to a file and store it afterwards |
| The runner looks for due jobs every minute | `docker-compose.yml` ofelia label `0 * * * * *` |
| `exclude` is checked as `preg_match("/" . $exclude . "/")` (a slash must be escaped) and the column holds 500 characters | PHP source, `init_db.inc.php` |
| imapsync matches `--exclude` unanchored against the folder names as listed | imapsync source (`grep { /$exclude/ } @requested_folder`) |
| imapsync log formats | imapsync source and two real mailcow logs (below) |
| Gmail names its system folders with special-use attributes (`\All`, `\Junk`, `\Trash`, `\Important`) and `[Gmail]` is not selectable | Google IMAP extensions page |
| SOGo import behavior (BOM, one file per request, attendees removed, new UIDs) | SOGo 5.12 source (`UIxCalFolderActions.m`, `UIxContactFolderActions.m`, `SOGoAppointmentFolder.m`) |
| Parser, presets, exclude pattern, SSRF rules, mailcow request mapping in both models, the service (progress, ETA, cancel, restart, removal retry, isolation between people, audit entries), the routes (session, CSRF, rate limits, the person from the session only, error wording), the config switch, and the full flow in a browser | `test/import-log.test.ts`, `test/import-server.test.ts`, `test/mail-import.test.ts`, `test/import-routes.test.ts`, `test/import-config.test.ts`, `test/route-guards.test.ts`, `e2e/import.e2e.js`, all against the fakes in `dev/fake-syncjobs.ts` and `dev/fake-import-source.ts` |

Not verified: the real mailcow answers (shapes follow the sources above), whether `get/mailbox` `messages` updates live during a copy, any provider's current behavior, imapsync's handling of the `maxbytesafter` and `maxsleep` options on mailcow, what mailcow does with a running job when it is deleted (the runner source never stops the child process, so a running copy is assumed to finish), the TLS handshake and `STATUS` behavior of imapflow against a real provider (only a fake IMAP server with a throwaway certificate was used, with the certificate check off through `IMPORT_DEV_TARGETS`), and the browser UI against the real server.

## How progress is known (and not known)

mailcow shows nothing while a job runs. So the page uses three things, and says "about":

1. The provider's own message counts per folder, taken by the server before the job is created (`STATUS`).
2. The number of messages in the mailbox now minus the number when the import started (`GET get/mailbox/<mailbox>`, field `messages`). Mail that arrives in the meantime is counted too.
3. After the run ends, the exact figures from imapsync's `++++ Statistics` block.

A percentage is shown only when the total is exact: no age filter and no cross-duplicate skipping (Gmail skips duplicates, so Gmail shows counts without a percentage). The time left is shown only after three counts over at least 30 seconds, between 2 and 98 percent.

## Providers

| Preset | Server | What the person must do | Source |
| --- | --- | --- | --- |
| Gmail | `imap.gmail.com` 993 SSL | Turn on 2-Step Verification, create an app password, paste it without spaces. Work or school accounts often cannot. IMAP is always on for personal accounts since January 2025. | https://support.google.com/accounts/answer/185833, https://support.google.com/mail/answer/7126229 |
| Yahoo Mail | `imap.mail.yahoo.com` 993 SSL | Create an app password under External connections. | https://help.yahoo.com/kb/SLN4075.html, https://help.yahoo.com/kb/SLN15241.html |
| iCloud Mail | `imap.mail.me.com` 993 SSL | Two-factor on, generate an app-specific password. User name usually the part before `@icloud.com`, the full address if that fails (both are tried). | https://support.apple.com/en-us/102525, https://support.apple.com/en-us/102654 |
| Fastmail | `imap.fastmail.com` 993 SSL | App password with mail access. Basic plans have no IMAP. | https://www.fastmail.help/hc/en-us/articles/1500000278342-Server-names-and-ports, https://www.fastmail.help/hc/en-us/articles/360058752854-App-passwords |
| Outlook.com, Microsoft 365 | not offered | Microsoft no longer allows password sign-in over IMAP: Outlook.com since 16 September 2024, Exchange Online for all tenants since early 2023 (and app passwords stop working with it). mailcow 2026-11 can sign in with OAuth, but only through a source an administrator sets up, and the sign-in is done on mailcow's own page. | https://support.microsoft.com/en-US/Support/known-issues/modern-authentication-methods-now-needed-to-continue-syncing-outlook-email-in-non-microsoft-email-ap, https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/deprecation-of-basic-authentication-exchange-online, https://docs.mailcow.email/post_installation/firststeps-sync_jobs_migration/ |
| Another IMAP server | typed | Public host name, port 993 (SSL) or 143 (STARTTLS) only. | |

### Gmail and All Mail

Gmail shows labels as folders. `[Gmail]/All Mail` (`\All`) holds a copy of every message, so it is never copied by default (for every provider, any folder with the `\All` attribute). `[Gmail]/Important` is skipped too, and Spam and Trash are skipped by default; each can be ticked on the check screen. Gmail also gets imapsync's cross-duplicate skipping, so a message with several labels is copied once into the first folder that holds it (imapsync FAQ for Gmail: https://imapsync.lamiral.info/FAQ.d/FAQ.Gmail.txt).

**Trade-off, stated plainly:** a message you archived in Gmail and never labelled exists only in All Mail (https://support.google.com/mail/answer/6576), so it is not copied. The page tells the person to label such mail first. imapsync's own Gmail mode (`--gmail1`) copies All Mail last with cross-duplicate skipping so nothing is lost; that is a possible alternative if this trade-off is not acceptable, but it was not used because the requirement was never to import All Mail.

Google caps IMAP downloads at 2,500 MB a day on Workspace and may suspend an account for 1 to 24 hours (https://knowledge.workspace.google.com/admin/gmail/gmail-bandwidth-limits). The Gmail job slows down after 3 GB (`maxbytespersecond` 300000, `maxbytesafter` 3000000000, `maxsleep` 2), the values of imapsync's `--gmail1`. Those are empirical.

## Importing only new mail

A finished import has an **Import new mail** button. It opens the form for the same provider and account (the password is asked for again; it is never kept) and sends `sinceImportId` with the start request. The server then:

- accepts only a finished import of the same person, the same provider and the same account name, and refuses otherwise (`since_unavailable`, `since_other_account`); it cannot be combined with an age limit;
- sets the sync job's `maxage` to the days since that earlier import **began**, rounded up, plus 2 days of margin, so mail that arrived while the earlier copy was still listing is looked at again;
- shows counts without a percentage, because the provider's count is everything in the folders, not what is new.

imapsync itself skips messages that are already in the mailbox (it matches them by header), so the margin and any overlap copy nothing twice. Anything older than the window is not looked at, so mail deleted in the mailbox from before that date does not come back. Folders skipped in the earlier import are not caught up; a folder ticked now that was skipped before only gets the recent mail. Not verified against a real mailcow: how `maxage` and imapsync's duplicate detection behave on a real server.

If the earlier migration was not started from this page (for example, directly in mailcow), there is no record to continue from; use "Only copy mail from the last" with the shortest choice (3 months) instead; imapsync skips what is already there.

## What the server does

- The mailbox is always the signed-in one, taken from the session. An import is only reached through that person's records in `imports.json`; another person's id answers 404. Deletes also go through mailcow's own list for that mailbox.
- The provider's server comes from the preset. Only "another IMAP server" takes a host from the form.
- Check and start sign in with `imapflow`: only ports 993 (TLS) and 143 (STARTTLS required), only plain public host names, every resolved address must be public, the connection is made to the checked address (DNS rebinding), certificates always verified, short time limits, at most 1,000 folders. Nothing is logged and no server text reaches the browser.
- The password is used for the check, the second check at start, and the mailcow API call. This server never stores it. mailcow keeps it inside the sync job until the job is deleted; the Remove when done switch (on by default) deletes the job, and in the sources model its source, as soon as the run ends. Cancel does too. A copy that is already running cannot be stopped through mailcow's API; it ends by itself.
- Nothing is deleted at the source or in the mailbox: delete1, delete2 and delete2duplicates are 0.
- Limits: 10 checks per 10 minutes and 5 starts per hour per person, 2 imports at a time, 20 kept per person, route limits per address. Audit entries: `import_started`, `import_finished`, `import_failed`, `import_cancelled`.
- If `imports.json` is lost while a job exists, that job stays in mailcow (Mailbox, Sync jobs) and has to be removed there.
- `IMPORT_DEV_TARGETS` (`host:port=connectHost:connectPort`) lets the dev stack answer a provider's name with a fake server. It is refused in production.

## Contacts and calendars

SOGo (5.12 source): one file per request, the file must start with `BEGIN:` (a BOM or leading blank lines import nothing, so the page strips them), contacts accept vCard and LDIF, calendars import events and tasks only, remove attendees and the organizer and give every event a new UID, so importing a file twice duplicates its events. Google Calendar's export is a `.zip` of `.ics` files (https://support.google.com/calendar/answer/37111).

A remote CalDAV or CardDAV pull is not built. Google only accepts OAuth 2.0 for both (https://developers.google.com/people/carddav, https://developers.google.com/workspace/calendar/caldav/v2/guide), so a Gmail account cannot be pulled with a password; export from Google and upload the files.

## Real log samples used in the tests

mailcow-dockerized issues #3441 and #2734, imapsync issues #178 and discussion #463 (`test/fixtures/imapsync/`, anonymized where needed).
