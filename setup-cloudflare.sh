#!/usr/bin/env bash
# One-time setup: runs qandle-autopunch on a free Cloudflare Worker that clocks you in and out
# on a schedule. Re-run it any time to change your details.
#
#   ./setup-cloudflare.sh
#
# What it does:
#   1. checks Node.js, then asks for your Qandle address, email, password (hidden) and preferences
#   2. checks that login works, from this computer, read-only
#   3. logs in to Cloudflare (browser), deploys the Worker, stores your details as encrypted secrets
#   4. starts in test mode unless you say otherwise
#
# Your password is held only in this script's memory and piped to Cloudflare's secret store
# (`wrangler secret put`). It is not written to disk or put on a command line.
set -euo pipefail
cd "$(dirname "$0")"
[[ -x .node/bin/node ]] && export PATH="$PWD/.node/bin:$PATH"   # private Node from install.sh

WRANGLER=(npx --yes wrangler@4)
export WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true

say()  { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\nError: %s\n' "$*" >&2; exit 1; }
ask()  { local prompt=$1 default=${2:-} reply; read -r -p "$prompt${default:+ [$default]}: " reply; printf '%s' "${reply:-$default}"; }
yes_no() { local reply; read -r -p "$1 [y/N]: " reply; [[ $reply =~ ^[Yy] ]]; }
no_yes() { local reply; read -r -p "$1 [Y/n]: " reply; [[ ! $reply =~ ^[Nn] ]]; } # Enter = yes
rand_id() { node -e 'process.stdout.write(require("crypto").randomBytes(+process.argv[1]).toString("hex"))' "$1"; }
set_var() { # set_var NAME value  (in wrangler.toml's [vars])
  local name=$1 value=$2
  NAME="$name" VALUE="$value" node -e '
    const fs = require("fs"); const f = "wrangler.toml"; const { NAME, VALUE } = process.env;
    const s = fs.readFileSync(f, "utf8"); const re = new RegExp(`^${NAME} = "[^"]*"`, "m");
    if (!re.test(s)) throw new Error(`${NAME} not found in ${f}`);
    fs.writeFileSync(f, s.replace(re, `${NAME} = ${JSON.stringify(VALUE)}`));'
}

# --- 0. Requirements ------------------------------------------------------------------------
command -v node >/dev/null || fail "Node.js not found. Use the one-line installer (it fetches Node for you), or install Node.js 22.15+ from https://nodejs.org."
node -e 'process.exit(require("zlib").createZstdDecompress ? 0 : 1)' 2>/dev/null \
  || fail "Your Node.js ($(node -v)) is too old for Cloudflare's tools. Use the one-line installer (it fetches Node for you), or install Node 22.15+."

say "qandle-autopunch: Cloudflare setup"
echo "Check first that automated attendance punching is allowed where you work."
echo "Your Qandle login must be email + password (no OTP or single sign-on)."

# --- 1. Your details --------------------------------------------------------------------------
URL=$(ask "Your Qandle address, e.g. https://yourcompany.qandle.com")
URL=${URL%/}
[[ $URL =~ ^https://[A-Za-z0-9.-]+$ ]] || fail "The address should look like https://yourcompany.qandle.com"
EMAIL=$(ask "Qandle login email")
[[ -n $EMAIL ]] || fail "Email is required."
read -r -s -p "Qandle password (typing is hidden): " PASSWORD; echo
[[ -n $PASSWORD ]] || fail "Password is required."

echo
echo "Clock-in: a random moment between 08:50 and 09:00 IST on weekdays."
AUTO_IN=true
no_yes "Clock in automatically? (No = you clock in yourself; it still clocks you out)" || AUTO_IN=false
OUT_AFTER=$(ask "Clock out how long after you clock in? (H:MM, plus a random 0-10 min)" "9:10")
[[ $OUT_AFTER =~ ^[0-9]{1,2}:[0-5][0-9]$ ]] || fail "Use hours:minutes, like 9:10"

# --- 2. Check the login (read-only) -----------------------------------------------------------
say "Checking your Qandle login (read-only, nothing is punched)"
QANDLE_BASE_URL=$URL QANDLE_EMAIL=$EMAIL QANDLE_PASSWORD=$PASSWORD OUT_AFTER=$OUT_AFTER AUTO_IN=$AUTO_IN \
  node src/punch.js --action status \
  || fail "That didn't work. Check the address, email and password, then run this again."

# --- 3. Cloudflare -----------------------------------------------------------------------------
[[ -f wrangler.toml ]] || cp wrangler.example.toml wrangler.toml
set_var DRY_RUN true
set_var AUTO_IN "$AUTO_IN"
set_var OUT_AFTER "$OUT_AFTER"

say "Logging in to Cloudflare (a browser window opens; create a free account if you need one)"
if ! "${WRANGLER[@]}" whoami 2>/dev/null | grep -q "You are logged in"; then
  "${WRANGLER[@]}" login
fi

deploy() { # prints wrangler's output; creates the account's workers.dev subdomain if it's missing
  local out
  out=$("${WRANGLER[@]}" deploy 2>&1) || true
  if grep -q "10063" <<<"$out"; then
    # A new Cloudflare account needs a workers.dev subdomain before cron schedules can be added.
    # The Worker itself gets no public URL (workers_dev = false).
    local account token name
    account=$(grep -oE '/accounts/[0-9a-f]{32}/' <<<"$out" | head -1 | cut -d/ -f3)
    token=$("${WRANGLER[@]}" auth token 2>/dev/null | grep -E '^[A-Za-z0-9._-]{20,}$' | tail -1)
    name="qandle-$(rand_id 3)"
    echo "Creating your account's workers.dev subdomain ($name), which Cloudflare requires for schedules."
    curl -fsS -X PUT "https://api.cloudflare.com/client/v4/accounts/$account/workers/subdomain" \
      -H "Authorization: Bearer $token" -H "Content-Type: application/json" \
      --data "{\"subdomain\":\"$name\"}" >/dev/null \
      || fail "Couldn't create it. Open the Workers page once at https://dash.cloudflare.com, then run this again."
    out=$("${WRANGLER[@]}" deploy 2>&1) || true
  fi
  grep -qE "schedule: " <<<"$out" || { echo "$out"; fail "Deploy failed (output above)."; }
  grep -E "schedule: " <<<"$out"
}

say "Deploying the Worker (test mode)"
deploy

say "Saving your details as encrypted Cloudflare secrets"
printf '%s' "$URL"      | "${WRANGLER[@]}" secret put QANDLE_BASE_URL >/dev/null
printf '%s' "$EMAIL"    | "${WRANGLER[@]}" secret put QANDLE_EMAIL >/dev/null
printf '%s' "$PASSWORD" | "${WRANGLER[@]}" secret put QANDLE_PASSWORD >/dev/null
unset PASSWORD
echo "Saved. Nobody can read secrets back, you included; re-run this script to change them."

# --- Notifications (optional) ------------------------------------------------------------------
echo
echo "Phone notifications (free): a message on every punch, and an alert if one fails."
echo "  1) Telegram  - recommended; reliable alerts on iPhone and Android"
echo "  2) ntfy app  - no account; on iPhone, alerts may only show when you open the app"
echo "  3) None"
NOTIFY=$(ask "Choose 1, 2 or 3" "1")
if [[ $NOTIFY == 1 ]]; then
  ./setup-telegram.sh || echo "Telegram setup didn't finish. Run ./setup-telegram.sh any time to add it."
elif [[ $NOTIFY == 2 ]]; then
  TOPIC="qandle-$(rand_id 12)"
  printf '%s' "$TOPIC" | "${WRANGLER[@]}" secret put NTFY_TOPIC >/dev/null
  cat <<NOTE

  1. Install "ntfy" from the App Store or Google Play (no account needed).
  2. Tap + (Subscribe to topic) and enter this topic, server ntfy.sh:

       $TOPIC

  Keep it private: anyone who knows the topic name can read your notifications.
  The messages contain only punch times and errors, never your password.
NOTE
  read -r -p "Press Enter once you've subscribed, to send a test notification..." _
  if curl -fsS -H "Title: Qandle" -H "Tags: white_check_mark" \
       -d "Notifications work. You'll hear from qandle-autopunch when you're clocked in or out, or if something fails." \
       "https://ntfy.sh/$TOPIC" >/dev/null; then
    echo "Sent. If it didn't arrive, check the topic name in the app."
  else
    echo "Couldn't reach ntfy.sh right now; the Worker will still try for real punches."
  fi
fi

# --- 4. Start ----------------------------------------------------------------------------------
echo
if no_yes "Start punching for real now? (No = stay in test mode)"; then
  set_var DRY_RUN false
  deploy >/dev/null
  echo "Live. It punches on weekdays and skips Qandle holidays, approved leave and SKIP_DATES."
else
  echo "Test mode: runs log what they would do. To go live: set DRY_RUN = \"false\" in wrangler.toml, then npx wrangler deploy"
fi

say "Done"
cat <<'EOF'
Everyday commands (from the qandle-autopunch folder, or anywhere once the 'qandle' command is added):
  qandle status            what it will do, days off, notifications
  qandle off 2026-12-24    take a day off          qandle pause / resume
  qandle logs              watch runs live         qandle help  (everything else)
EOF
