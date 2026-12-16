# Astral Mail

A modern webmail for your own [mailcow](https://mailcow.email) server. People sign in with their normal mailbox address and password and get mail, calendar, tasks, contacts, sharing and every preference SOGo offers, in a clean, fast interface. There is also a native iPhone and Android app.

Astral Mail runs as one small container next to your mailcow. It does not install anything on mailcow and does not change it. It uses only what mailcow already publishes over HTTPS: the normal user login page and the SOGo web endpoints behind it.

- Your users keep their mailbox password. The server never stores it.
- mailcow's own two-factor code is supported.
- Optional extras, all off by default: passkey sign-in, scheduled send, snooze and follow-up reminders, mail import from other providers, phone push notifications.

## What you need

- A running mailcow server that people can reach over HTTPS.
- A computer to run Astral Mail on, with [Docker](https://docs.docker.com/get-docker/) and Docker Compose.
- A domain name for the webmail (for example `webmail.example.com`) and a way to serve it over HTTPS, such as Caddy, Traefik or nginx. Browsers will not keep the sign-in cookie without HTTPS.

## Install in five steps

1. Get the code.

   ```bash
   git clone https://github.com/wcws-hq/astral-mail.git
   cd astral-mail
   ```

2. Create your settings file.

   ```bash
   cp .env.example .env
   ```

3. Open `.env` and set the two required values:

   - `MAILCOW_URL`: the address of your mailcow web page, for example `https://mail.example.com`.
   - `SESSION_SECRET`: a long random string. Make one with `openssl rand -base64 48`.

4. Start it.

   ```bash
   docker compose up -d --build
   ```

   The app now listens on `127.0.0.1:3000` of that computer.

5. Put HTTPS in front of it. With [Caddy](https://caddyserver.com) this is the whole configuration:

   ```
   webmail.example.com {
     reverse_proxy 127.0.0.1:3000
   }
   ```

   Open `https://webmail.example.com` and sign in with a mailbox address and password.

Check that it is healthy:

- `https://webmail.example.com/healthz` answers when the app is running.
- `https://webmail.example.com/readyz` answers when the app is running and can reach mailcow.

If `readyz` fails, `MAILCOW_URL` is wrong or mailcow is not reachable from this computer.

## Settings

Everything is an environment variable in `.env`. The container refuses to start when a required value is missing, and the error names the variable.

| Variable | Required | Default | What it does |
|---|---|---|---|
| `MAILCOW_URL` | yes | | Address of your mailcow web page. Must be https. |
| `SESSION_SECRET` | yes | | Random string of at least 32 characters. |
| `TRUST_PROXY_HOPS` | no | `1` | Number of reverse proxies in front of the app. Use `1` with Caddy, Traefik or nginx, `0` with none. A wrong value weakens the rate limits. |
| `COOKIE_SECURE` | no | `true` | Leave it `true`. Use `false` only to try the app on plain http on your own machine. |
| `SESSION_IDLE_MINUTES` | no | `60` | Sign out after this many minutes without use. |
| `SESSION_MAX_HOURS` | no | `12` | Longest a session can last. |

`.env.example` lists every other setting with a short comment. The full explanation of each is in [docs/reference.md](docs/reference.md).

## Optional features

Each feature is off until you turn it on. Most of them keep a little state in the `/data` volume, which `docker-compose.yml` already creates.

| Feature | How to turn it on | Details |
|---|---|---|
| Passkey sign-in | `PASSKEYS_ENABLED=true`, `PUBLIC_URL`, `PASSKEY_STORE_PATH` | "Passkey sign-in" in [docs/reference.md](docs/reference.md) |
| Scheduled send, snooze, follow-up reminders | `SCHEDULED_SEND_ENABLED=true` plus `SMTP_HOST`, `SCHEDULE_ENCRYPTION_KEY` | "Schedule send" in [docs/reference.md](docs/reference.md) |
| Automatic app password setup | `MAILCOW_API_KEY` (a powerful key, read the warning first) | "Automatic app password setup" in [docs/reference.md](docs/reference.md) |
| Import mail, contacts and calendars | `MAILCOW_API_KEY` and scheduled send | [docs/import.md](docs/import.md) |
| Phone app support and push notifications | `MOBILE_DEVICE_STORE_PATH`, `MOBILE_PUSH_ENABLED` | [docs/mobile-server.md](docs/mobile-server.md) |

## Update

```bash
git pull
docker compose up -d --build
```

Restarting the app signs everyone out of the web page. Run one copy of the app, not several.

## Try it without mailcow

A demo stack with a fake mailcow and sample mail lets you look around before you install. It needs Node 24.

```bash
npm ci
npm run dev:stack
```

Open `http://127.0.0.1:3917` and sign in with `demo@example.test` and `demo-password`. These are fake and only work in the demo.

## Phone app

The `mobile-app/` folder holds the iPhone and Android app, built with Expo and React Native. You build it yourself for your own server and your own bundle id. See [docs/mobile-app.md](docs/mobile-app.md), including "Build and install on an iPhone".

## When sign-in fails

| What people see | What to check |
|---|---|
| "Incorrect email address or password." | The full mailbox address and the mailbox password. App passwords do not work for webmail sign-in. |
| "The mail server is not reachable right now." | `MAILCOW_URL`, that `/readyz` is healthy, and that mailcow's login page loads from the computer running Astral Mail. |
| "The mail server asked for a pause." | mailcow may have banned the address of this computer. In the mailcow admin, open Configuration, Fail2ban and allow it. |
| "Too many sign-in attempts." | The app's own limit, which protects the mailcow ban list. It clears after the `LOGIN_WINDOW_SECONDS` window. |

More cases are in "Troubleshooting sign-in" in [docs/reference.md](docs/reference.md).

## Good to know

- mailcow does not publish its login page and SOGo endpoints as a stable interface. The automated tests run against a mock of mailcow, not a live server. After you update mailcow or SOGo, sign in once and try mail, calendar and contacts.
- The app limits wrong passwords before they reach mailcow, so one attacker cannot get your server's address banned for everyone.
- Never commit your `.env` file. It is ignored by git. The repository holds no real credentials, hostnames or keys, and every value specific to your server comes from the environment.

## Development

Needs Node 24.

```bash
npm ci
npm run dev:stack   # demo stack: app on :3917, fake mailcow on :8025
npm run typecheck
npm run lint
npm run knip
npm test
npm run e2e         # browser tests, needs Google Chrome
```

The phone app has its own checks: `cd mobile-app`, then `npm ci`, `npm run typecheck`, `npm run lint` and `npm test`.

## Documentation

- [docs/reference.md](docs/reference.md): every setting, feature and security decision.
- [docs/import.md](docs/import.md): importing mail, contacts and calendars.
- [docs/email-cards.md](docs/email-cards.md): the summary cards shown above some messages.
- [docs/mobile-app.md](docs/mobile-app.md): the iPhone and Android app.
- [docs/mobile-server.md](docs/mobile-server.md): what the server does for the phone app.

## License

Astral Mail is free software under the [GNU Affero General Public License version 3](LICENSE). If you run a modified version for other people, the license requires you to offer them your changes.

Copyright (c) WCWS Internet, https://wcws.net
