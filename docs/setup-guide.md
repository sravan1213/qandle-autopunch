# Setup guide

Every step of the one-line install, with the questions you'll see and what to answer. It takes about 5 minutes. You can press Ctrl+C at any point, and nothing punches until the last question.

**Before you start:**
- **Policy:** check that automated punching is allowed where you work.
- **Your Qandle login:** your company's Qandle address (`https://<company>.qandle.com`), your email and your password.
- **Optional:** Telegram on your phone, for notifications.

## 1. Run the installer
Open **Terminal** (on a Mac: Spotlight, then type "Terminal") and paste:

```bash
curl -fsSL https://raw.githubusercontent.com/sravan1213/qandle-autopunch/v1.5.1/install.sh | bash
```

It downloads qandle-autopunch into `~/qandle-autopunch`.

If your Mac has no recent Node.js, you'll also see **"Getting Node.js 24 (a 50 MB download…)"**. That's a private copy, kept inside `~/qandle-autopunch/.node` and checked against nodejs.org's published checksum. Nothing is installed system-wide.

## 2. Your Qandle details

| Question | Answer |
| --- | --- |
| `Your Qandle address, e.g. https://yourcompany.qandle.com` | The address you use to open Qandle in a browser, with no slash at the end. |
| `Qandle login email` | Your Qandle email. |
| `Qandle password (typing is hidden)` | Your password. Nothing appears as you type or paste; that's normal. |
| `Clock in automatically? [Y/n]` | **Enter** for yes: it clocks you in between 08:50 and 09:00 IST. Type `n` to clock in yourself; it still clocks you out. |
| `Clock out how long after you clock in? [9:10]` | **Enter** for 9 h 10 min, or type another time like `8:30`. A random 0–10 minutes is added. |

## 3. Login check
**"Checking your Qandle login (read-only, nothing is punched)"** prints today's state, for example:

```
Status 2026-12-11 IST: not clocked in.
Scheduled clock-in today (window 08:50-09:00 IST): punch.
```

If it fails, the address, email or password is wrong. Run the install command again.

## 4. Cloudflare
**"Logging in to Cloudflare"** opens your browser:
- **No account:** click **Sign up**. It's free and needs no card.
- **Have an account:** log in.

Then click **Allow** to let the setup deploy. Back in Terminal, it deploys the Worker and saves your details as encrypted secrets. A brand-new account also gets its required `workers.dev` subdomain created automatically.

## 5. Notifications
```
  1) Telegram  - recommended; reliable alerts on iPhone and Android
  2) ntfy app  - no account; on iPhone, alerts may only show when you open the app
  3) None
Choose 1, 2 or 3 [1]:
```

**Telegram (press Enter):**
1. In Telegram, search for **@BotFather**, open it, and send `/newbot`.
2. Pick a name, for example "My Qandle", and a username ending in `bot`, for example `myname_qandle_bot`.
3. BotFather replies with a token like `8123456789:AAH…`. Copy it, or the whole message; either works. Paste it at **"Paste the bot token (hidden)"**.
4. The setup shows a link like `https://t.me/myname_qandle_bot`. Open it and tap **Start**. Terminal is waiting and continues by itself.
5. You get **"Qandle: notifications work…"** in Telegram.

To set this up or change it later, run `qandle telegram`.

## 6. Go live
`Start punching for real now? [Y/n]`:
- **Enter:** it punches from the next window on.
- **`n`:** test mode. Runs log, and notify, what they would do, without punching. Switch later with `qandle live`.

## 7. The `qandle` command
`Add the 'qandle' command to your terminal? [Y/n]`: press **Enter** to add one line to your shell settings. Then **open a new Terminal window** and try:

```bash
qandle status
```

```
Mode:        LIVE (punching)
Clock-in:    random moment in 08:50-09:00 IST, weekdays
Clock-out:   9:10 after clock-in, +0-10 min
Days off:    none (holidays and approved leave are automatic)
Notify:      Telegram
```

## What happens next
- **Weekdays 08:50–09:00 IST:** you're clocked in, and Telegram says "Clocked in at 08:54 IST."
- **About 9 h 10 min later:** you're clocked out, with a message.
- **Holidays, approved leave and days you mark off:** nothing happens.
- **If a punch fails:** you get a ⚠️ alert, so you can punch by hand.

Common commands are `qandle off 2026-12-24` for a day off, `qandle pause` and `qandle resume`, and `qandle logs`. See [Everyday use](../README.md#everyday-use) for the rest.
