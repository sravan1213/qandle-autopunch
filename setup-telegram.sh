#!/usr/bin/env bash
# Sends qandle-autopunch notifications to you on Telegram: a message on every punch, an alert when one
# fails. Run it from the qandle-autopunch folder, after setup-cloudflare.sh. Re-run to change bots.
#
#   ./setup-telegram.sh
#
# Your bot token is read hidden, kept in memory, and stored as the TELEGRAM_BOT_TOKEN Worker secret.
# It is never put on a command line (curl reads the address from stdin) or written to disk.
set -euo pipefail
cd "$(dirname "$0")"
[[ -x .node/bin/node ]] && export PATH="$PWD/.node/bin:$PATH"   # private Node from install.sh

WRANGLER=(npx --yes wrangler@4)
export WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true

say()  { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\nError: %s\n' "$*" >&2; exit 1; }
# tg METHOD [JSON]: call the Telegram Bot API without the token appearing in any process list.
tg() {
  local method=$1 body=${2:-}
  if [[ -n $body ]]; then
    printf 'url = "https://api.telegram.org/bot%s/%s"\nheader = "Content-Type: application/json"\ndata = %s\n' \
      "$TOKEN" "$method" "$(node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$body")" | curl -sS -K -
  else
    printf 'url = "https://api.telegram.org/bot%s/%s"\n' "$TOKEN" "$method" | curl -sS -K -
  fi
}
# json EXPR: evaluate EXPR on the JSON read from stdin (as `d`), print the result.
json() { node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const d=JSON.parse(s);const v=('"$1"');process.stdout.write(v==null?"":String(v));});'; }

[[ -f wrangler.toml ]] || fail "Run ./setup-cloudflare.sh first (no wrangler.toml here)."

say "Telegram notifications for qandle-autopunch"
cat <<'STEPS'
1. In Telegram, open @BotFather and send:  /newbot
2. Pick any name and username. BotFather replies with a token like 123456789:AAE...
STEPS
read -r -s -p "Paste the bot token (hidden): " PASTED; echo
# Accept the token with spaces or BotFather's surrounding text pasted along with it.
if [[ $PASTED =~ ([0-9]{6,}:[A-Za-z0-9_-]{30,}) ]]; then TOKEN=${BASH_REMATCH[1]}; else TOKEN=""; fi
unset PASTED
[[ -n $TOKEN ]] || fail "No bot token found in what you pasted. Copy the token from BotFather's reply (123456789:AAE...)."

ME=$(tg getMe)
[[ $(json 'd.ok' <<<"$ME") == true ]] || fail "Telegram didn't accept that token."
BOT=$(json 'd.result.username' <<<"$ME")

echo
echo "3. Open https://t.me/$BOT in Telegram and tap Start (or send it any message)."
printf '   Waiting for your message'
CHAT=""
for _ in $(seq 1 60); do # up to 2 minutes
  CHAT=$(tg getUpdates | json '(d.result||[]).map(u=>(u.message||u.my_chat_member||{}).chat).filter(c=>c&&c.type==="private").map(c=>c.id).pop()' 2>/dev/null) || CHAT="" # a network blip just means try again
  [[ -n $CHAT ]] && break
  printf '.'
  sleep 2
done
echo
[[ -n $CHAT ]] || fail "No message from you reached @$BOT. Open https://t.me/$BOT, tap Start, and run this again."

say "Saving the token and your chat ID as encrypted Worker secrets"
printf '%s' "$TOKEN" | "${WRANGLER[@]}" secret put TELEGRAM_BOT_TOKEN >/dev/null
printf '%s' "$CHAT"  | "${WRANGLER[@]}" secret put TELEGRAM_CHAT_ID >/dev/null

SENT=$(tg sendMessage "{\"chat_id\":$CHAT,\"text\":\"Qandle: notifications work. You'll hear from me when you're clocked in or out, or if something fails.\"}")
unset TOKEN
[[ $(json 'd.ok' <<<"$SENT") == true ]] || fail "Saved, but the test message failed to send."
echo "Done: a test message is in your chat with @$BOT."
echo "To stop: npx wrangler secret delete TELEGRAM_BOT_TOKEN"
