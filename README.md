# qandle-autopunch

Clocks you in and out of [Qandle](https://www.qandle.com) automatically on weekdays, from a **free Cloudflare Worker** in your own account. Your password is stored as an encrypted secret there, so nobody else can see it, this project's maintainer included.

- **Clock-in:** a random moment between 08:50 and 09:00 IST. You can turn it off and clock in yourself.
- **Clock-out:** 9 h 10 min after your actual clock-in, plus a random 0–10 minutes.
- **Skips:** weekends, Qandle holidays, your approved leave (half days included), and days you mark off.
- **Notifications:** a Telegram message on every punch, and an alert if one fails. Optional and free.
- **Never double-punches:** every run reads Qandle first and punches only when needed.
- **Free:** it fits well inside Cloudflare's free plan.

## Set up (about 5 minutes)
You need:
- **A Mac or Linux terminal.** No other installs: if Node.js is missing, the installer fetches a private copy.
- **A free Cloudflare account.** You can create one when the browser opens during setup.
- **Telegram on your phone,** for notifications. Optional.

Check first that automated attendance punching is allowed where you work. Every punch is recorded under your name. Your Qandle login must be email and password, not an OTP or single sign-on.

Paste this into Terminal and answer the questions:

```bash
curl -fsSL https://raw.githubusercontent.com/sravan1213/qandle-autopunch/v1.5.2/install.sh | bash
```

The [setup guide](docs/setup-guide.md) shows every question and what to expect. In short, it:
1. **Asks** for your Qandle address, email and password (typed hidden), and how you want to punch.
2. **Checks your login,** read-only.
3. **Opens Cloudflare** in your browser to log in or sign up, then deploys.
4. **Offers Telegram notifications,** and sends a test message.
5. **Asks whether to go live** or start in test mode.
6. **Offers to add the `qandle` command** to your terminal.

Prefer to read the installer first? Download it, read it, then run `bash install.sh`:

```bash
curl -fsSL https://raw.githubusercontent.com/sravan1213/qandle-autopunch/v1.5.2/install.sh -o install.sh
```

## Everyday use
Everyday changes go through the `qandle` command. Each one updates your settings and redeploys in a few seconds.

| Command | What it does |
| --- | --- |
| `qandle status` | Shows the mode (live, test or paused), clock-in and clock-out times, days off, and notifications. |
| `qandle off 2026-12-24 2026-12-31` | Takes those days off. Holidays and approved leave are automatic. |
| `qandle on 2026-12-24` | Puts a day back. |
| `qandle pause` / `qandle resume` | Stops or restarts all punching. |
| `qandle test` / `qandle live` | Test mode (logs what it would do, never punches) or real punching. |
| `qandle logs` | Watches runs live, weekdays 08:50–09:05 and 17:00–22:55 IST. Ctrl+C to stop. |
| `qandle telegram` | Sets up or changes Telegram notifications. |
| `qandle setup` | Changes your Qandle details. |
| `qandle update` | Installs the latest release and keeps your settings. |
| `qandle uninstall` | Removes the Worker from Cloudflare. |

If you didn't add the command during setup, use `~/qandle-autopunch/qandle` instead.

## Notifications
In Telegram, from your own bot:
- **"Qandle: Clocked in at 08:54 IST."** and **"Qandle: Clocked out at 18:07 IST."**
- **"⚠️ Qandle: Qandle punch failed: …"** when a punch fails or isn't confirmed, so you can punch by hand. A problem that keeps repeating, like a changed password, alerts at most 9 times a day.
- **"Test mode: would clock in now"** while in test mode.

Routine checks stay silent. If no clock-in message arrives by about 09:10 on a workday, check Qandle.

To set it up or change it, run `qandle telegram`. It explains how to create a bot with @BotFather, picks your token out of whatever you paste, waits for you to tap Start, and sends a test message. To stop: `cd ~/qandle-autopunch && npx wrangler secret delete TELEGRAM_BOT_TOKEN`.

**ntfy** is also offered during setup, for people who don't use Telegram. It's reliable on Android, but on iPhone its alerts may only appear when you open the app.

Messages contain only punch times and errors, never your password.

## Settings
`qandle` covers the common changes. Everything is in `~/qandle-autopunch/wrangler.toml`. After editing it, run `npx wrangler deploy` from that folder.

| Setting | Default | Meaning |
| --- | --- | --- |
| `DRY_RUN` | `true` until you go live | Do everything except send the punch. |
| `PAUSED` | `false` | `true` = skip every day. |
| `AUTO_IN`, `AUTO_OUT` | `true` | `false` = never do that punch. |
| `IN_WINDOW` | `08:50-09:00` | Clock-in window, IST. If you change it, also move the first cron line (see the comment in the file). |
| `OUT_AFTER` | `9:10` | Clock out this long after your actual clock-in. |
| `OUT_RANDOM_MIN` | `10` | Add a random 0..N minutes to that. |
| `SKIP_DATES` | empty | Days off, `YYYY-MM-DD`, comma separated (`qandle off` manages it). |

**How the timing works:** the Worker wakes every 5 minutes on weekdays, 08:50–09:05 and 17:00–22:55 IST. Each day it picks one random punch time, the same on every run that day. Each run covers the 5 minutes until the next one, so every minute of the window is equally likely. Only that run punches; the others log "not yet". A run that finds the time just passed waits 2 minutes, in case the previous run is punching, and then reads Qandle, so you are never punched twice. Clock-ins up to about 13:30 get clocked out.

## Updating

```bash
qandle update
```

It shows the release-notes link, downloads the latest release, keeps your settings and secrets, and redeploys. Read the notes: this code receives your password.

## Security
- **Encrypted secrets:** your Qandle address, email, password and Telegram token are Cloudflare Worker secrets. They're encrypted, and nobody can read them back, you included.
- **No public address:** the Worker only runs on its schedule (`workers_dev = false`), so there's nothing on the internet to call.
- **Your account only:** the code runs in your Cloudflare account and talks only to Qandle, plus Telegram or ntfy if you turn notifications on.
- **Verified Node download:** the private Node.js copy, when the installer needs one, comes from nodejs.org and is checked against its published SHA-256.
- **Unique password:** use a Qandle password you don't use anywhere else.

## Troubleshooting
| Problem | Fix |
| --- | --- |
| Login check fails during setup | Check the address (`https://<company>.qandle.com`, no slash at the end), email and password, then run `qandle setup`. |
| "More than one account available" | Your Cloudflare login sees several accounts. Run `export CLOUDFLARE_ACCOUNT_ID=<id>` (the id is in the dashboard URL), then run the setup again. |
| No punch happened | Run `qandle status` and check the mode and days off. Run `qandle logs` around the punch time. |
| Telegram test didn't arrive | Run `qandle telegram` again, and make sure you tap **Start** in the chat with your own bot. |
| `TypeError … reading 'bind'` from wrangler | Your system Node.js is too old. Re-run the install command; it fetches a working copy. |

## Other ways to run it
- **GitHub Actions:** [`action.yml`](action.yml) and the [starter template](https://github.com/sravan1213/qandle-autopunch-starter). **On a free GitHub account, scheduled workflows didn't fire in a private repo**, and a public repo would expose your punch times in its logs. Use Cloudflare unless you know your account's schedules run.
- **Apple Shortcut:** [`shortcut/`](shortcut/) punches straight from an iPhone or Mac, with no server.
- **From your computer:** `cp .env.example .env`, fill it in, then `npm run status`.

## Limits
- **Time zone:** India (IST, UTC+5:30) only.
- **Unsupported setups:** Qandle "start/end time" self-reporting, and logins that need an OTP or single sign-on.
- **Optional holidays:** restricted holidays you take aren't in Qandle's holiday list, so mark them with `qandle off`.
- **Unofficial API:** Qandle has no public API. This uses the calls its web app makes ([docs/endpoints.md](docs/endpoints.md)), so a change on their side can break it.

## Develop

```bash
npm test
```

No dependencies. The Worker is `worker/`, the shared logic is in `src/`, and the scripts are `install.sh`, `setup-*.sh` and `qandle`.

## License
MIT. Not affiliated with Qandle.
