#!/usr/bin/env bash
# Installs or updates qandle-autopunch, then sets it up on a free Cloudflare Worker.
#
#   curl -fsSL https://raw.githubusercontent.com/sravan1213/qandle-autopunch/v1.5.1/install.sh | bash
#
# 1. Downloads release VERSION (below) into ~/qandle-autopunch (or $QANDLE_DIR). No git needed.
# 2. If this computer has no Node.js 22.15+, downloads a private copy of Node 24 from nodejs.org into
#    ~/qandle-autopunch/.node (checksum verified). Nothing is installed system-wide.
# 3. First time: runs setup-cloudflare.sh, which asks a few questions and deploys.
#    Already set up: keeps your settings and secrets, and redeploys the new code.
# 4. Offers to add the `qandle` command (pause, days off, logs, update...) to your terminal.
set -euo pipefail

# Everything runs inside main, called on the last line: piped into bash (`curl ... | bash`), the whole
# script is read before anything runs, so no command can swallow the rest of it from stdin.
main() {
  VERSION="v1.5.1"
  REPO="sravan1213/qandle-autopunch"
  DIR="${QANDLE_DIR:-$HOME/qandle-autopunch}"

  for cmd in curl tar; do command -v "$cmd" >/dev/null || fail "$cmd is required."; done

  bold "Downloading qandle-autopunch $VERSION into $DIR"
  mkdir -p "$DIR"
  curl -fsSL "https://github.com/$REPO/archive/refs/tags/$VERSION.tar.gz" | tar -xz -C "$DIR" --strip-components=1
  cd "$DIR"
  chmod +x setup-cloudflare.sh setup-telegram.sh qandle
  ensure_node

  if [ -f wrangler.toml ]; then
    echo "Found your settings (wrangler.toml)."
    fix_weekdays
    if interactive ask_yes "Update the code and redeploy with your current settings and secrets?"; then
      WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true npx --yes wrangler@4 deploy </dev/null >/dev/null
      echo "Updated to $VERSION."
      offer_command
      exit 0
    fi
  fi

  interactive ./setup-cloudflare.sh
  offer_command
}

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\nError: %s\n' "$*" >&2; exit 1; }
# Piped into bash, this script's stdin is the download, so questions are read from the terminal.
interactive() { if [ ! -t 0 ] && { : </dev/tty; } 2>/dev/null; then "$@" </dev/tty; else "$@"; fi; }
ask_yes() { local r=""; read -r -p "$1 [Y/n]: " r; [[ ! $r =~ ^[Nn] ]]; }

# Before v1.5.1 the crons said "1-5", which Cloudflare reads as Sunday-Thursday (1 = Sunday).
fix_weekdays() { [[ -f wrangler.toml ]] && node -e '
  const fs = require("fs"), s = fs.readFileSync("wrangler.toml", "utf8"), t = s.replace(/( \* \* )1-5"/g, "$1MON-FRI\"");
  if (t !== s) { fs.writeFileSync("wrangler.toml", t); console.log("Fixed the schedule to run Monday-Friday (it ran Sunday-Thursday before)."); }'; return 0; }

# Node.js 22.15+ (with zstd) is what Cloudflare's wrangler needs. Use the system one if it's new enough,
# else a private copy in $DIR/.node, downloading it once.
node_ok() { command -v node >/dev/null && node -e 'process.exit(require("zlib").createZstdDecompress ? 0 : 1)' 2>/dev/null; }
ensure_node() {
  [[ -x $DIR/.node/bin/node ]] && export PATH="$DIR/.node/bin:$PATH"
  node_ok && return 0
  local os arch base file sum got tmp
  case $(uname -s) in Darwin) os=darwin ;; Linux) os=linux ;; *) fail "Install Node.js 22.15+ from https://nodejs.org, then run this again." ;; esac
  case $(uname -m) in arm64 | aarch64) arch=arm64 ;; x86_64) arch=x64 ;; *) fail "Install Node.js 22.15+ from https://nodejs.org, then run this again." ;; esac
  bold "Getting Node.js 24 (a 50 MB download, kept in $DIR/.node and used only by qandle-autopunch)"
  base="https://nodejs.org/dist/latest-v24.x"
  read -r sum file < <(curl -fsSL "$base/SHASUMS256.txt" | grep -E "  node-v[0-9.]+-$os-$arch\.tar\.gz$" | head -1)
  [[ -n ${file:-} ]] || fail "Couldn't find Node.js for $os-$arch. Install Node.js 22.15+ from https://nodejs.org."
  tmp=$(mktemp -d)
  curl -fsSL "$base/$file" -o "$tmp/$file"
  if command -v shasum >/dev/null; then got=$(shasum -a 256 "$tmp/$file" | cut -d' ' -f1); else got=$(sha256sum "$tmp/$file" | cut -d' ' -f1); fi
  [[ $got == "$sum" ]] || { rm -rf "$tmp"; fail "Node.js download didn't match its published checksum. Try again later."; }
  rm -rf "$DIR/.node" && mkdir -p "$DIR/.node"
  tar -xzf "$tmp/$file" -C "$DIR/.node" --strip-components=1
  rm -rf "$tmp"
  export PATH="$DIR/.node/bin:$PATH"
  node_ok || fail "The downloaded Node.js didn't start."
  echo "Using Node.js $(node -v)."
}

# The `qandle` command: an alias in your shell's startup file, if you agree.
offer_command() {
  local rc="" line="alias qandle='$DIR/qandle'"
  case ${SHELL:-} in */zsh) rc="$HOME/.zshrc" ;; */bash) rc="$HOME/.bashrc" ;; esac
  if [[ -n $rc ]] && grep -qsF "$line" "$rc"; then
    echo "Everyday commands: qandle help"
    return
  fi
  if [[ -n $rc ]]; then
    echo
    if interactive ask_yes "Add the 'qandle' command to your terminal (one line in $rc)?"; then
      printf '\n# qandle-autopunch\n%s\n' "$line" >>"$rc"
      echo "Added. Open a new terminal, then try: qandle status"
      return
    fi
  fi
  echo "Everyday commands: $DIR/qandle help   (status, logs, off <date>, pause, resume, update...)"
}

main "$@"
