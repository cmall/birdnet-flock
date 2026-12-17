#!/usr/bin/env bash
# birdnet-flock add-on for BirdNET-Pi
#
# Gives a BirdNET-Pi station a small read-only JSON API, so a birdnet-flock
# collector can read its detections:
#
#   /detections-since.php?since=<rowid>&limit=<n>   every row after a cursor
#   /recent-detections.php?hours=<n>                a rolling window
#
# Run it on the Pi. Either straight from GitHub:
#
#   curl -fsSL https://raw.githubusercontent.com/cmall/birdnet-flock/main/birdnet-pi/install.sh | bash
#   curl -fsSL .../install.sh | bash -s -- --token      (with options)
#
# or from this folder:
#
#   ./install.sh                 install or update
#   ./install.sh --token         also require a shared secret (one is generated)
#   ./install.sh --token VALUE   ... with a secret you choose
#   ./install.sh --no-token      stop requiring the secret
#
# It copies the endpoints to ~/birdnet-flock (outside the BirdNET-Pi checkout, so
# a BirdNET-Pi update can't remove them) and links them into the web root. It
# changes nothing in BirdNET-Pi itself, and uninstall.sh takes it all out again.
#
# Options:  --dir PATH        where to keep the files   (default ~/birdnet-flock)
#           --web-root PATH   BirdNET-Pi's web root     (default: read from Caddy)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-.}")" && pwd)"
# Where the files are fetched from when install.sh is run by itself (curl | bash).
SOURCE_URL="${FLOCK_SOURCE_URL:-https://raw.githubusercontent.com/cmall/birdnet-flock/main/birdnet-pi}"
DEST="${HOME}/birdnet-flock"
WEB_ROOT=""
TOKEN_MODE="keep"   # keep | set | off
TOKEN=""
CADDYFILE="${CADDYFILE:-/etc/caddy/Caddyfile}"
FILES=(detections-since.php recent-detections.php)

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DEST="$2"; shift 2 ;;
    --web-root) WEB_ROOT="$2"; shift 2 ;;
    --token)
      TOKEN_MODE="set"
      if [ $# -gt 1 ] && [ "${2#--}" = "$2" ]; then TOKEN="$2"; shift 2; else shift; fi ;;
    --no-token) TOKEN_MODE="off"; shift ;;
    -h|--help)
      echo "birdnet-flock add-on for BirdNET-Pi. Options:"
      echo "  --token [VALUE]   require a shared secret (generated if no value is given)"
      echo "  --no-token        stop requiring the secret"
      echo "  --dir PATH        where to keep the files (default ~/birdnet-flock)"
      echo "  --web-root PATH   BirdNET-Pi's web root (default: read from Caddy)"
      exit 0 ;;
    *) echo "Unknown option: $1 (try --help)" >&2; exit 2 ;;
  esac
done

# --- find the web root --------------------------------------------------------
if [ -z "$WEB_ROOT" ] && [ -r "$CADDYFILE" ]; then
  WEB_ROOT="$(awk '$1 == "root" { print $NF; exit }' "$CADDYFILE")"
fi
[ -n "$WEB_ROOT" ] || WEB_ROOT="${HOME}/BirdSongs/Extracted"
if [ ! -d "$WEB_ROOT" ]; then
  echo "Can't find BirdNET-Pi's web root (looked at: $WEB_ROOT)." >&2
  echo "Find it with:  grep -E '^\\s*root ' $CADDYFILE   then re-run with --web-root PATH" >&2
  exit 1
fi

# --- run by itself (curl | bash)? fetch the other files first -----------------------
if [ ! -f "$HERE/${FILES[0]}" ]; then
  command -v curl >/dev/null 2>&1 || { echo "curl is needed to download the add-on." >&2; exit 1; }
  HERE="$(mktemp -d)"
  trap 'rm -rf "$HERE"' EXIT
  echo "Downloading the add-on ..."
  for f in "${FILES[@]}" uninstall.sh; do
    curl -fsSL -m 30 "$SOURCE_URL/$f" -o "$HERE/$f" || { echo "Could not download $f from $SOURCE_URL" >&2; exit 1; }
  done
  # A web page instead of the file (a typo in the address, a private repo) must not be installed.
  grep -q '<?php' "$HERE/${FILES[0]}" || { echo "The download from $SOURCE_URL is not the add-on." >&2; exit 1; }
fi

# --- copy the endpoints and link them in ----------------------------------------
mkdir -p "$DEST"
for f in "${FILES[@]}"; do
  [ -f "$HERE/$f" ] || { echo "Missing $f next to install.sh" >&2; exit 1; }
  # Run from the install folder itself (an update in place): nothing to copy.
  [ "$HERE/$f" -ef "$DEST/$f" ] || install -m 644 "$HERE/$f" "$DEST/$f"
  if [ -e "$WEB_ROOT/$f" ] && [ ! -L "$WEB_ROOT/$f" ]; then
    # A copy dropped in by hand earlier: keep it aside rather than overwrite it.
    mv "$WEB_ROOT/$f" "$WEB_ROOT/$f.before-birdnet-flock"
    echo "Moved an existing $f aside to $f.before-birdnet-flock"
  fi
  ln -sfn "$DEST/$f" "$WEB_ROOT/$f"
done
cp -f "$HERE/uninstall.sh" "$DEST/uninstall.sh" 2>/dev/null && chmod +x "$DEST/uninstall.sh" || true

# --- the optional shared secret ---------------------------------------------------
CONFIG="$DEST/config.php"
if [ "$TOKEN_MODE" = "set" ]; then
  if [ -z "$TOKEN" ]; then
    TOKEN="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  fi
  case "$TOKEN" in *[!A-Za-z0-9._-]*) echo "The token may only contain letters, digits, dot, dash and underscore." >&2; exit 2 ;; esac
  printf "<?php\n// Written by birdnet-flock's install.sh. Requests must send this as the X-Birds-Token header.\nreturn ['token' => '%s'];\n" "$TOKEN" > "$CONFIG"
  chmod 644 "$CONFIG"
elif [ "$TOKEN_MODE" = "off" ]; then
  rm -f "$CONFIG"
elif [ -f "$CONFIG" ]; then
  TOKEN="$(sed -n "s/.*'token' => '\([^']*\)'.*/\1/p" "$CONFIG")"
fi

# --- check it answers ----------------------------------------------------------------
echo
echo "Installed in $DEST and linked into $WEB_ROOT"
if command -v curl >/dev/null 2>&1; then
  URL="${FLOCK_TEST_URL:-http://localhost}/detections-since.php?since=0&limit=1"
  if OUT="$(curl -fsS -m 10 ${TOKEN:+-H "X-Birds-Token: $TOKEN"} "$URL" 2>/dev/null)" && printf '%s' "$OUT" | grep -q '"apiVersion"'; then
    echo "The API answers:  $URL"
  else
    echo "Installed, but the API did not answer at $URL" >&2
    echo "Check that BirdNET-Pi's web server is running, then open that address in a browser." >&2
  fi
fi

echo
echo "Next, on the computer that runs the family site:  node bin/birds.js setup"
echo "and give it this Pi's web address when it asks."
if [ -n "$TOKEN" ]; then
  echo "This station requires a token. Setup will ask for it:"
  echo "  $TOKEN"
else
  echo "Anyone who can reach this Pi's web address can read its detections. To require a"
  echo "shared secret, re-run with --token (or put the station behind your own access control)."
fi
