# Apple Shortcuts: auto, ask-first or reminder punches

Your iPhone (or Mac) starts the GitHub workflow; the workflow does the punch. The phone never holds your Qandle password: it stays in the repo's encrypted secrets. The phone holds only a GitHub token that can start runs of this one repo's workflows.

The workflow still does all the checks: holidays, approved leave, `skip-dates.txt`, `PAUSED`, the random moment in the window, and "only punch if Qandle shows it's needed". So a stray or repeated tap can't toggle you the wrong way.

| You want | Set up |
| --- | --- |
| **Auto clock-in / out** | Nothing extra: the GitHub schedule already does it. Or a time automation set to *Run Immediately*. |
| **Clock-in only with your OK** | `AUTO_IN=false`, plus a time automation set to *Run After Confirmation*: a notification appears, you tap it, it punches. Ignore it and nothing happens. |
| **Reminder only** | `AUTO_IN=false`, plus an automation that only shows a notification; you punch from the Shortcut or Qandle yourself. |
| **Clock in when you reach the office** | `AUTO_IN=false`, plus an *Arrive* (location) automation that runs the Shortcut with `in`. |

The same works for clock-out with `AUTO_OUT`.

## 1. Make a GitHub token for the phone
[github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new) (fine-grained token):
- **Token name:** `qandle shortcut`
- **Expiration:** up to a year. Set a reminder to renew it.
- **Repository access:** *Only select repositories* → this repo.
- **Permissions → Repository → Actions:** *Read and write*. Leave everything else at *No access*.

This token can start and cancel this repo's runs. It can't read your secrets, your code, or anything else on your account. If the phone is lost, delete the token on that page.

## 2. Turn the cron off for whatever the phone will own
Repo → Settings → Secrets and variables → Actions → Variables:

| Name | Value |
| --- | --- |
| `AUTO_IN` | `false` if the phone asks or reminds you about clock-in. Leave unset or `true` for fully automatic. |
| `AUTO_OUT` | Same for clock-out. |

```bash
gh variable set AUTO_IN --body "false"
```

The cron still runs and logs "cron clock-in is off". `--action status` shows the setting too.

## 3. Build the "Qandle" shortcut
Shortcuts app → **+** → name it **Qandle**. Add these actions in order:

1. **If** → *Shortcut Input* → *has any value*
   - **Set Variable** `action` to *Shortcut Input*.
   - **Otherwise:** **Choose from Menu** with the items `auto`, `in`, `out`, `status`. In each branch, add **Text** containing that word, then **Set Variable** `action` to that Text.
   - **End If**
2. **Get Contents of URL**
   - URL: `https://api.github.com/repos/<your-github-user>/<repo-name>/actions/workflows/punch.yml/dispatches`
   - Method: **POST**
   - Headers:
     - `Authorization`: `Bearer <the token from step 1>`
     - `Accept`: `application/vnd.github+json`
     - `X-GitHub-Api-Version`: `2022-11-28`
   - Request Body: **JSON**
     - `ref` (Text): `main` (your default branch)
     - `inputs` (Dictionary):
       - `action` (Text): the `action` variable
       - `dry_run` (Text): `false`
3. **Show Notification:** `Qandle: asked GitHub to run "action". You get an email if it fails.`

Run it once from the Shortcuts app and pick `status`. Then check Actions → Qandle punch in the repo: a new run should appear within a minute or so. If the request fails, the token or the URL is wrong. GitHub answers a good request with an empty response.

Don't share this shortcut. It has the token in its header.

## 4. Add automations
Shortcuts → **Automation** → **+**:

**Clock-in, ask first:**
- **Time of Day** 08:45, **Weekly** Mon–Fri.
- Choose **Run After Confirmation** (newer iOS) or keep **Ask Before Running** on (older iOS).
- Action: **Run Shortcut** → *Qandle*, input: Text `auto`.

At 08:45 you get a notification. Tap it, and the run punches at a random moment in 08:50–09:00, or right away if that window has already started. Holidays and leave are still skipped. If you don't tap, nothing happens.

**Clock-in, automatic from the phone:** same, but choose **Run Immediately**. Turn off "Notify When Run" if you don't want a banner.

**Reminder only:** **Time of Day** 08:50 weekdays, **Run Immediately**. Action: **Show Notification** `Clock in on Qandle`, optionally followed by **Open App** → Qandle.

**On arrival at the office:** **Arrive** → choose the office location, **Run Immediately** (or **Run After Confirmation**). Action: **Run Shortcut** → *Qandle*, input Text `in`. `in` punches straight away, ignoring the window, but it still won't punch if you're already clocked in.

**Clock-out:** same as above at 17:55, input `auto`. Or leave `AUTO_OUT` on and let the GitHub schedule do it.

## Notes
- `auto` refuses to punch if it runs more than 40 minutes before a window or 3 hours after one, and the run fails so you get an email. Use `in` or `out` to punch at any other time.
- GitHub usually starts a run within a minute. Each `auto` run uses Actions minutes while it waits for the window, like the cron does.
- The cron and a Shortcut can both fire, which is safe: runs queue up one at a time, and the second one sees you're already clocked in and does nothing.
- On a Mac, the same shortcut runs from the menu bar or Spotlight. Time automations need a macOS version whose Shortcuts app has an Automation tab.
