#!/usr/bin/env bash
# Installs or updates qandle-autopunch, then sets it up on a free Cloudflare Worker.
#
#   curl -fsSL https://raw.githubusercontent.com/sravan1213/qandle-autopunch/v1.3.0/install.sh | bash
#
# 1. Downloads release VERSION (below) into ~/qandle-autopunch (or $QANDLE_DIR). No git needed.
# 2. First time: runs setup-cloudflare.sh, which asks for your Qandle details and deploys.
#    Already set up: keeps your wrangler.toml and secrets, and redeploys the new code.
set -euo pipefail

# Everything runs inside main, called on the last line: piped into bash (`curl ... | bash`), the whole
# script is read before anything runs, so no command can swallow the rest of it from stdin.
main() {

  VERSION="v1.3.0"
  REPO="sravan1213/qandle-autopunch"
  DIR="${QANDLE_DIR:-$HOME/qandle-autopunch}"

  fail() { printf '\nError: %s\n' "$*" >&2; exit 1; }
  for cmd in curl tar node; do
    command -v "$cmd" >/dev/null || fail "$cmd is required. Install Node.js 22.15+ from https://nodejs.org if node is missing."
  done
  node -e 'process.exit(require("zlib").createZstdDecompress ? 0 : 1)' 2>/dev/null \
    || fail "Your Node.js ($(node -v)) is too old for Cloudflare's tools. Install Node 22.15+ or 24 from https://nodejs.org."

  printf '\033[1m%s\033[0m\n' "Downloading qandle-autopunch $VERSION into $DIR"
  mkdir -p "$DIR"
  curl -fsSL "https://github.com/$REPO/archive/refs/tags/$VERSION.tar.gz" | tar -xz -C "$DIR" --strip-components=1
  cd "$DIR"
  chmod +x setup-cloudflare.sh

  # Piped into bash, this script's stdin is the download, so questions are read from the terminal.
  interactive() { if [ ! -t 0 ] && { : </dev/tty; } 2>/dev/null; then "$@" </dev/tty; else "$@"; fi; }

  if [ -f wrangler.toml ]; then
    echo "Found your settings (wrangler.toml)."
    reply=""
    read_reply() { read -r -p "Update the code and redeploy with your current settings and secrets? [Y/n]: " reply; }
    interactive read_reply || true
    if [[ ! $reply =~ ^[Nn] ]]; then
      WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true npx --yes wrangler@4 deploy </dev/null
      echo "Updated to $VERSION. To change your details instead, run: $DIR/setup-cloudflare.sh"
      exit 0
    fi
  fi

  interactive ./setup-cloudflare.sh
  echo "Installed in $DIR. Run commands like 'npx wrangler tail' from that folder."
}

main "$@"
