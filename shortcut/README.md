# Qandle Apple Shortcut

`Qandle.shortcut` clocks you in and out of Qandle from your iPhone (or Mac), with no GitHub or server involved. The **first time you run it**, it asks for:

| Question | Example |
| --- | --- |
| Qandle login email | you@company.com |
| Qandle password | |
| Qandle address | `https://<company>.qandle.com` (no slash at the end) |
| Clock-in mode | Ask |
| Clock-out mode | Auto |

It saves the answers to `Shortcuts/Qandle/config.json`, in iCloud Drive (or On My iPhone if iCloud Drive is off), and later runs just read that file. To change them, run the shortcut and pick **Settings**.

**Modes**, one for each punch:
- `auto`: punches without asking.
- `ask`: pops up "Clock-in now?" first. Cancel does nothing.
- `remind`: only shows a notification, and you punch yourself.
- `off`: does nothing.
- `after` (clock-out only): clocks out once you've worked **9 hours**, plus a random 0–10 minutes, counted from your actual clock-in time.

## What a run does
1. **Chooses the punch.** It uses `in` or `out` if the automation passes one. Input `status` only logs in and reports, and never punches. Run by hand from the Shortcuts app or home screen, it shows a menu: **Status / Clock in / Clock out**. A punch picked from the menu happens straight away, whatever the mode.
2. **Applies the mode** for that punch.
3. **Logs in to Qandle** and reads today's state.
4. **Punches only if it moves you the right way.** Qandle's punch is a toggle, so the shortcut won't clock you out when you meant to clock in, and running it twice is harmless.
5. **Reads the state again** after 5 s, and once more after 10 s if needed, then tells you "Clocked in, done at 08:53" or "check Qandle".

## Install
1. Get `Qandle.shortcut` onto the iPhone: AirDrop it from the Mac, or save it to iCloud Drive and tap it in the Files app.
2. Tap **Add Shortcut**. There are no questions at this point.
3. Run *Qandle* once from the Shortcuts app. It asks the setup questions and saves them. Allow it to access the file when asked.
4. **Test without punching:** run it again and choose **Status (no punch)**. You should get "Qandle status: login OK" and what a clock-in or clock-out would do right now.
5. The first login asks to allow connections to your Qandle address. Choose **Always Allow**, or automations will stop to ask.

To change an answer later, run the shortcut and pick **Settings**. Each question starts with your current answer filled in.

## On a Mac: one command, no automations
`mac-schedule.sh` runs the shortcut from launchd, the Mac's own scheduler:
- **Clock-in:** 09:00 on weekdays.
- **Clock-out checks:** every 20 minutes, 17:40–20:00.

The shortcut's Settings still decide what each run does: *Ask* shows a confirm dialog, and *After 9 hours* clocks you out 9 h after you clocked in. If the Mac is asleep at a run time, the job runs when it wakes.

```bash
shortcut/mac-schedule.sh install
```

```bash
shortcut/mac-schedule.sh status
```

To change the times, edit `IN_TIME`, `OUT_TIMES` and `WEEKDAYS` at the top of the script, then run `install` again. `uninstall` removes it. Each run adds a line to `~/Library/Logs/qandle-shortcut.log`.

A shortcut can't create its own schedule (Apple only allows automations made by hand), which is why this is a script. On an iPhone, use the automations below.

## Automations (iPhone)
Recommended setup: **ask** before clocking in, and **clock out automatically after 9 hours**. Run the shortcut, pick **Settings**, and choose clock-in mode *Ask* and clock-out mode *After 9 hours…*.

Shortcuts → **Automation** → **+** → **Time of Day**, Weekly Mon–Fri, **Run Immediately**:

| When | Action |
| --- | --- |
| 08:53 | **Run Shortcut** → Qandle, input Text `in`. You get "Clock-in now?" and tap OK. |
| 17:40, 18:00, 18:20, 18:40, 19:00, 19:20, 19:40, 20:00 | **Run Shortcut** → Qandle, input Text `out`. |

**Why so many clock-out runs?** Shortcuts can't schedule a run for "9 hours after you clocked in", so the shortcut checks every 20 minutes:
- **More than 25 minutes to go:** it stops quietly.
- **Within 25 minutes:** it waits for the 9-hour mark, waits another random 0–10 minutes, re-checks Qandle and clocks you out. You get a "Clocked out" notification.
- **Already out, or never clocked in:** it stops quietly.

Cover the latest you'd ever finish. If you clock in at 10:30, you'd need runs until about 19:50. Add more times, or move them later.

The waiting run has to keep going for up to about 35 minutes. That's fine on a Mac that stays awake. On an iPhone, iOS may stop a long background run. If clock-out is ever missed, the next 20-minute run picks it up, since by then the mark has passed and it punches straight away.

**Clock in on arrival instead:** **Arrive** → office location → **Run Shortcut** → Qandle, input `in`.

Turn off **Notify When Run** on each automation so the 20-minute checks stay silent.

**Status** (run by hand, pick *Status*) shows how long you've been clocked in, the time to the 9-hour mark, and your modes.

## What it doesn't do (the GitHub version does)
- **Holidays and leave:** it doesn't skip Qandle holidays or approved leave. The automations' Mon–Fri setting skips weekends. On a holiday or leave day, use `ask` mode and cancel, or turn the automation off for the day. Shortcuts → Automation → toggle.
- **Running with both:** if you also run the GitHub schedule, you can use both. Whichever punches first wins, and the other sees "nothing to do".

## Privacy
The password is saved in plain text in `Shortcuts/Qandle/config.json`. Anyone who can open the Files app on your unlocked phone or Mac, or who gets into your iCloud Drive, can read it. To keep it safer:
- Don't share that file or the Qandle folder.
- Use a Qandle password you don't use anywhere else.
- Turn on **Advanced Data Protection** for iCloud (Settings → your name → iCloud) if you want synced data end-to-end encrypted.

## Rebuilding
`build.py` generates the shortcut. Edit it, then on a Mac signed in to iCloud:

```bash
python3 -I shortcut/build.py
```

It checks the punch-decision patterns, writes `Qandle.unsigned.shortcut`, and signs it into `Qandle.shortcut` with `shortcuts sign`.
