#!/usr/bin/env bash
# Removes the birdnet-flock add-on from a BirdNET-Pi station: the links in the
# web root, then the add-on's own folder. BirdNET-Pi itself is not touched.
#
#   ./uninstall.sh [--dir PATH] [--web-root PATH]
set -euo pipefail

DEST="${HOME}/birdnet-flock"
WEB_ROOT=""
CADDYFILE="${CADDYFILE:-/etc/caddy/Caddyfile}"
FILES=(detections-since.php recent-detections.php)

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DEST="$2"; shift 2 ;;
    --web-root) WEB_ROOT="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done
if [ -z "$WEB_ROOT" ] && [ -r "$CADDYFILE" ]; then
  WEB_ROOT="$(awk '$1 == "root" { print $NF; exit }' "$CADDYFILE")"
fi
[ -n "$WEB_ROOT" ] || WEB_ROOT="${HOME}/BirdSongs/Extracted"

for f in "${FILES[@]}"; do
  link="$WEB_ROOT/$f"
  # Only remove links that point at this add-on.
  if [ -L "$link" ] && [ "$(readlink "$link")" = "$DEST/$f" ]; then
    rm -f "$link"
    echo "Removed $link"
    [ -e "$link.before-birdnet-flock" ] && mv "$link.before-birdnet-flock" "$link" && echo "Restored the earlier $f"
  fi
  rm -f "$DEST/$f"
done
rm -f "$DEST/config.php" "$DEST/uninstall.sh"
rmdir "$DEST" 2>/dev/null || true
echo "birdnet-flock add-on removed."
