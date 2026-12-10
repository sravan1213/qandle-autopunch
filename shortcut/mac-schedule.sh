#!/bin/zsh
# Runs the Qandle shortcut on a schedule on this Mac, using launchd (no Shortcuts automations needed).
#
#   shortcut/mac-schedule.sh install     # set up (or update after editing the times below)
#   shortcut/mac-schedule.sh uninstall   # remove
#   shortcut/mac-schedule.sh status      # show what's installed and the last runs
#   shortcut/mac-schedule.sh run in|out|status   # run one job now, the way launchd would
#
# What happens is decided by the shortcut's Settings (modes): clock-in "ask" shows a confirm dialog,
# clock-out "after" punches 9 h after you clocked in. If the Mac is asleep at a run time, launchd
# runs the job when it wakes.
set -euo pipefail

# ---- times (24 h, Mac's local time) ---------------------------------------------------------
IN_TIME="09:00"
# Clock-out checks. With clock-out mode "after", each run handles the next 25 minutes, so keep
# them 20 minutes apart and cover the latest you'd finish (9 h after your latest clock-in).
OUT_TIMES=(17:40 18:00 18:20 18:40 19:00 19:20 19:40 20:00)
WEEKDAYS=(1 2 3 4 5)   # 0/7 Sunday, 1 Monday ... 6 Saturday
SHORTCUT_NAME="Qandle"
# ----------------------------------------------------------------------------------------------

LABEL_PREFIX="local.qandle-shortcut"
AGENTS="$HOME/Library/LaunchAgents"
SUPPORT="$HOME/Library/Application Support/qandle-shortcut"
LOG="$HOME/Library/Logs/qandle-shortcut.log"
DOMAIN="gui/$(id -u)"

calendar_entries() {  # <HH:MM>...  -> <dict> per weekday x time
  local t d
  for t in "$@"; do
    for d in $WEEKDAYS; do
      printf '    <dict><key>Weekday</key><integer>%d</integer><key>Hour</key><integer>%d</integer><key>Minute</key><integer>%d</integer></dict>\n' \
        "$d" "$((10#${t%%:*}))" "$((10#${t##*:}))"
    done
  done
}

write_job() {  # <in|out> <HH:MM>...
  local action=$1; shift
  local label="$LABEL_PREFIX.$action" runner="$SUPPORT/run.sh"
  cat > "$AGENTS/$label.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array><string>/bin/zsh</string><string>$runner</string><string>$action</string></array>
  <key>StartCalendarInterval</key>
  <array>
$(calendar_entries "$@")
  </array>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
EOF
  plutil -lint -s "$AGENTS/$label.plist"
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$AGENTS/$label.plist"
}

write_runner() {
  mkdir -p "$SUPPORT" "$(dirname "$LOG")"
  for a in in out status; do printf '%s' "$a" > "$SUPPORT/$a.txt"; done
  cat > "$SUPPORT/run.sh" <<EOF
#!/bin/zsh
# Written by mac-schedule.sh. Runs the "$SHORTCUT_NAME" shortcut with input in/out/status and logs the result.
dir=\$(mktemp -d); out="\$dir/out.txt"   # shortcuts won't write to a file that already exists
/usr/bin/shortcuts run "$SHORTCUT_NAME" --input-path "$SUPPORT/\$1.txt" --output-path "\$out" 2>&1 | sed 's/^/  error: /' >> "$LOG"
{ printf '%s %s: ' "\$(date '+%Y-%m-%d %H:%M')" "\$1"; tr '\n' ' ' < "\$out"; echo; } >> "$LOG"
rm -rf "\$dir"
EOF
}

case "${1:-}" in
  install)
    mkdir -p "$AGENTS"
    write_runner
    write_job in "$IN_TIME"
    write_job out $OUT_TIMES
    echo "Installed. Clock-in at $IN_TIME, clock-out checks at ${OUT_TIMES[*]}, weekdays ${WEEKDAYS[*]}."
    echo "Log: $LOG"
    ;;
  uninstall)
    for a in in out; do
      launchctl bootout "$DOMAIN/$LABEL_PREFIX.$a" 2>/dev/null || true
      rm -f "$AGENTS/$LABEL_PREFIX.$a.plist"
    done
    rm -rf "$SUPPORT"
    echo "Removed. The log stays at $LOG."
    ;;
  status)
    for a in in out; do
      if launchctl print "$DOMAIN/$LABEL_PREFIX.$a" >/dev/null 2>&1; then echo "$a: installed"; else echo "$a: not installed"; fi
    done
    echo "--- last runs ($LOG)"
    tail -n 10 "$LOG" 2>/dev/null || echo "(no runs yet)"
    ;;
  run)
    [[ "${2:-}" =~ ^(in|out|status)$ ]] || { echo "usage: $0 run in|out|status" >&2; exit 2; }
    /bin/zsh "$SUPPORT/run.sh" "$2"
    tail -n 1 "$LOG"
    ;;
  *)
    sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
