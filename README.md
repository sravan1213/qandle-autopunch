# qandle-autopunch

Clocks you in and out of [Qandle](https://www.qandle.com) automatically, on weekdays, from a **free Cloudflare Worker**. It runs in your own Cloudflare account with your own encrypted secrets, so nobody else can see your password, this project's maintainer included.

- **Clock-in:** a random moment between 08:50 and 09:00 IST. You can turn it off and clock in yourself.
- **Clock-out:** 9 h 10 min after your actual clock-in, plus a random 0–10 minutes.
- **Skips:** weekends, Qandle holidays, your approved leave (half days included), and dates you list.
- **Phone notifications (optional):** a free Telegram or [ntfy](https://ntfy.sh) message when you're clocked in or out, or when something fails.
- **Never double-punches:** Qandle's punch button flips your state, so every run reads your state first and punches only when that moves you the right way.
- **Free:** it uses 4 of the 5 schedules Cloudflare's free plan allows, and 76 short runs a day against a limit of 100,000.

## Before you start
- **Policy:** check that automated attendance punching is allowed where you work. Every punch is recorded under your name.
- **Login type:** your Qandle login must be email and password. Accounts that need an OTP or single sign-on can't be automated.
- **Node.js:** you need [Node.js](https://nodejs.org) **22.15 or newer** (24 recommended). Check with `node -v`.
- **Cloudflare account:** a free [Cloudflare](https://dash.cloudflare.com/sign-up) account. The setup script can take you through sign-up.

## Set up (about 5 minutes)
Paste this into Terminal (macOS/Linux) and answer the questions:

```bash
curl -fsSL https://raw.githubusercontent.com/sravan1213/qandle-autopunch/v1.4.0/install.sh | bash
```

Prefer to read a script before running it? Download it first:

```bash
curl -fsSL https://raw.githubusercontent.com/sravan1213/qandle-autopunch/v1.4.0/install.sh -o install.sh
```

Read it, then run it:

```bash
bash install.sh
```

It downloads release v1.4.0 into `~/qandle-autopunch` (no git needed) and runs [`setup-cloudflare.sh`](setup-cloudflare.sh), which:
1. **Asks** for your Qandle address (like `https://yourcompany.qandle.com`), email and password (typed hidden), whether to clock in automatically, and how long to stay clocked in.
2. **Checks your login** from your computer. This is read-only and shows today's state.
3. **Logs in to Cloudflare** in your browser and deploys the Worker.
4. **Saves** your address, email and password as encrypted Cloudflare secrets.
5. **Offers phone notifications** through Telegram or the free ntfy app.
6. **Asks whether to start punching**, or to stay in test mode, where runs only log what they would do.

To change your details later, run `~/qandle-autopunch/setup-cloudflare.sh`.

## Everyday use
Your settings are in `~/qandle-autopunch/wrangler.toml`. After editing it, run this from that folder:

```bash
npx wrangler deploy
```

| Task | How |
| --- | --- |
| Take days off | `SKIP_DATES = "2026-12-24,2026-12-31"`. Holidays and approved leave are skipped automatically. |
| Pause everything | `PAUSED = "true"` |
| Test mode | `DRY_RUN = "true"`: runs log what they would do and never punch. |
| Clock in yourself | `AUTO_IN = "false"`: it still clocks you out. |
| Watch runs | `npx wrangler tail`, or Cloudflare dashboard → Workers → `qandle-autopunch` → Logs. |
| Remove it | `npx wrangler delete` |

**Settings in `wrangler.toml`:**

| Setting | Default | Meaning |
| --- | --- | --- |
| `DRY_RUN` | `true` until you go live | Do everything except send the punch. |
| `PAUSED` | `false` | `true` = skip every day. |
| `AUTO_IN`, `AUTO_OUT` | `true` | `false` = never do that punch. |
| `IN_WINDOW` | `08:50-09:00` | Clock-in window, IST. If you change it, also move the first cron line (see the comment in the file). |
| `OUT_AFTER` | `9:10` | Clock out this long after your actual clock-in. |
| `OUT_RANDOM_MIN` | `10` | Add a random 0..N minutes to that. |
| `SKIP_DATES` | empty | Extra days off, `YYYY-MM-DD`, comma separated. |

**How the timing works:** the Worker wakes every 5 minutes, 08:50–09:05 and 17:00–22:55 IST, on weekdays. Each day it picks one random punch time, the same one on every run that day. Only the run within 4 minutes of that time punches. The others log "not yet", and a later run never punches twice because it reads Qandle first. Clock-ins up to about 13:30 are covered.

## Notifications
The setup script offers free phone notifications, or add them later from the `qandle-autopunch` folder.

You get a message:
- **On every punch:** "Clocked in at 08:54 IST." and "Clocked out at 18:07 IST."
- **In test mode:** "Test mode: would clock in now".
- **When something fails:** a failed or unconfirmed punch alerts at once. A repeating problem, like a changed password, alerts on a few runs a day (at most 9) instead of every 5 minutes.

The routine "not yet" checks stay silent. If you get no clock-in message by about 09:10 on a workday, check Qandle.

**Telegram (recommended):** reliable alerts on iPhone and Android, and private to your own bot.

```bash
./setup-telegram.sh
```

It walks you through creating a bot with @BotFather, reads the bot token hidden, finds your chat ID automatically, stores both as Worker secrets, and sends a test message. To stop: `npx wrangler secret delete TELEGRAM_BOT_TOKEN`.

**ntfy:** no account needed. Choose it in `setup-cloudflare.sh`, which creates a random topic (the `NTFY_TOPIC` secret) for the free ntfy app ([iPhone](https://apps.apple.com/app/ntfy/id1625396347), [Android](https://play.google.com/store/apps/details?id=io.heckel.ntfy)). On iPhone, alerts can fail to pop up and only appear when you open the app; Android is reliable. Messages go through the public ntfy.sh server, readable by anyone who knows your random topic name. To stop: `npx wrangler secret delete NTFY_TOPIC`.

Messages contain only punch times and errors, never your password. If both are set up, both get every message.

## Updating
Run the install command again with the new version number from the [releases page](https://github.com/sravan1213/qandle-autopunch/releases). Read the release notes first: this code receives your password. It keeps your `wrangler.toml` and secrets, and redeploys.

## Security
- **Encrypted secrets:** your Qandle address, email and password are Cloudflare Worker secrets. They're encrypted, and nobody can read them back, you included.
- **No public address:** the Worker only runs on its schedule (`workers_dev = false`), so there's nothing on the internet to call.
- **Your account only:** the code runs in your Cloudflare account. Nothing is sent anywhere except Qandle.
- **Unique password:** use a Qandle password you don't use anywhere else.

## Troubleshooting
| Problem | Fix |
| --- | --- |
| `TypeError: Cannot read properties of undefined (reading 'bind')` from wrangler | Your Node.js is too old. Install 22.15+ or 24. |
| "You need a workers.dev subdomain" | The setup script creates one. Or open the Workers page once in the Cloudflare dashboard, then deploy again. |
| No punch happened | Run `npx wrangler tail` around the punch time, and check `DRY_RUN`, `PAUSED` and `SKIP_DATES`. |
| "More than one account available" | Your login can see several Cloudflare accounts. Pick one: run `export CLOUDFLARE_ACCOUNT_ID=<id>` (the id is in the dashboard URL), then run the setup again. |
| Login check fails | Check the address (`https://<company>.qandle.com`, no slash at the end), email and password. Re-run the setup. |

Without notifications, Cloudflare doesn't tell you when a run fails, so set them up or check Qandle for the first few days.

## Other ways to run it
- **GitHub Actions:** [`action.yml`](action.yml) and the [starter template](https://github.com/sravan1213/qandle-autopunch-starter) run the same code from a repo. **On a free GitHub account, scheduled workflows did not fire in a private repo** (manual runs worked), and a public repo would expose your punch times in its logs. Use Cloudflare unless you know your account's schedules run.
- **Apple Shortcut:** [`shortcut/`](shortcut/) punches straight from an iPhone or Mac, with no server.
- **From your computer:** `cp .env.example .env`, fill it in, then `npm run status` or `node --env-file=.env src/punch.js --action in`.

## Limits
- **Time zone:** India (IST, UTC+5:30) only.
- **Unsupported setups:** Qandle "start/end time" self-reporting, and logins that need an OTP or single sign-on.
- **Optional holidays:** restricted holidays you take aren't marked in Qandle's holiday list, so add them to `SKIP_DATES`.
- **Unofficial API:** Qandle has no public API. This uses the calls its web app makes ([docs/endpoints.md](docs/endpoints.md)), so a change on their side can break it.

## Develop

```bash
npm test
```

No dependencies. The Worker is `worker/`; the shared logic is in `src/`.

## License
MIT. Not affiliated with Qandle.
