# qandle-autopunch

A GitHub Action that clocks you in and out of [Qandle](https://www.qandle.com) on a schedule. It runs in **your own private repo, with your own secrets**: nobody else, this project's maintainer included, can see your password.

- **Clock-in:** a random moment in a window, by default 08:50–09:00 IST, on weekdays.
- **Clock-out:** a set time after your actual clock-in, for example 9 h 10 min plus a random 0–10 minutes. Or use a fixed window instead.
- **Skips:** weekends, Qandle holidays, your approved leave (half days included), and dates you list.
- **Safe to re-run:** Qandle's punch flips your state, so the action always reads your state first and only punches when that moves you the right way. A repeated or late run does nothing.

## Before you start
- **Policy:** check that automated attendance punching is allowed where you work. Every punch is recorded under your name.
- **Login type:** you need a Qandle login with email and password. Accounts that need an OTP or single sign-on can't be automated.

## Set up (about 2 minutes)
Use the starter template. It creates **your own private repo** and asks for your details. Your password is typed hidden and goes straight into your repo's encrypted secrets.

You need the [GitHub CLI](https://cli.github.com) (`gh`), logged in:

```bash
gh auth login
```

Then run the setup script from the [starter template](https://github.com/sravan1213/qandle-autopunch-starter):

```bash
curl -fsSL https://raw.githubusercontent.com/sravan1213/qandle-autopunch-starter/main/setup.sh -o setup.sh
```

Read `setup.sh` before running it, as you should with any script from the internet. Then:

```bash
bash setup.sh
```

The script:
1. Creates your private repo from the template.
2. Stores your settings and secrets in it.
3. Runs a read-only status check, which should say "logged in" and show today's state.
4. Asks whether to start scheduled punching.

## Use the action directly
Your workflow, in a **private** repo:

```yaml
permissions:
  contents: read
jobs:
  punch:
    runs-on: ubuntu-latest
    timeout-minutes: 40
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1, for skip-dates.txt
      - uses: sravan1213/qandle-autopunch@<full commit SHA>  # v1.0.0
        with:
          qandle_email: ${{ secrets.QANDLE_EMAIL }}
          qandle_password: ${{ secrets.QANDLE_PASSWORD }}
          qandle_base_url: ${{ vars.QANDLE_BASE_URL }}
          out_after: '9:10'
```

The starter template's [`punch.yml`](https://github.com/sravan1213/qandle-autopunch-starter/blob/main/.github/workflows/punch.yml) has the full version, with the schedule and manual runs.

| Input | Default | Meaning |
| --- | --- | --- |
| `qandle_email`, `qandle_password` | required | Pass from your repo's **secrets**. |
| `qandle_base_url` | required | `https://<company>.qandle.com` |
| `action` | empty | Empty or `auto` = scheduled logic. `in` / `out` = punch now, ignoring the window and skip rules. `status` = read-only report. |
| `dry_run` | `false` | Do everything except send the punch. |
| `paused` | `false` | `true` = scheduled runs skip every day. |
| `auto_in`, `auto_out` | `true` | `false` = scheduled runs never do that punch. |
| `in_window` | `08:50-09:00` | Clock-in window in IST. Must end by 13:00. Schedule the cron about 15 minutes before it. |
| `out_after` | empty | `H:MM`, for example `9:10` = clock out that long after your real clock-in. Schedule clock-out checks every 20 minutes over the evening. |
| `out_random_min` | `10` | With `out_after`, add a random 0..N minutes. |
| `out_window` | `18:00-18:10` | Fixed clock-out window, used when `out_after` is empty. Must start at 13:00 or later. |
| `skip_dates_file` | `skip-dates.txt` | `YYYY-MM-DD` per line, in your checkout. |

## Security
- **Pin the action to a full commit SHA, not `@v1` or `@main`.** The action receives your password, and pinning means only code you've seen runs. The starter's Dependabot config proposes updates as pull requests for you to review.
- **Keep your repo private.** Actions logs in public repos are public, and they show your punch times.
- **Pass the email and password only as `secrets`.** GitHub encrypts them and hides them in logs. The action also hides the password again.
- **Never add others as collaborators on your punch repo.** Anyone with write access can change a workflow to print your secrets.
- **Use a Qandle password you don't use anywhere else.**

## Also included
- [`shortcut/`](shortcut/): an Apple Shortcut that punches straight from an iPhone or Mac, plus an optional macOS schedule. No GitHub needed.
- [`docs/endpoints.md`](docs/endpoints.md): the Qandle web API calls this relies on. Qandle has no public API, so a change on their side can break this.

## Limits
- **Time zone:** India (IST, UTC+5:30) only for now.
- **Unsupported setups:** Qandle "start/end time" self-reporting, and logins that need an OTP or single sign-on.
- **Optional holidays:** restricted holidays you take aren't marked in Qandle's holiday list, so add them to `skip-dates.txt`.
- **GitHub timing:** scheduled runs can be delayed. A delayed clock-out check still punches when it runs, and a clock-in run more than 3 hours late refuses and fails so you notice.

## Develop

```bash
npm test
```

No dependencies. Node 22 or later.

## License
MIT. Not affiliated with Qandle.
