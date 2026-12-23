#!/usr/bin/env bash
# Install the score-based human filter on a BirdNET-Pi (see human_filter.py).
#   ./install-human-filter.sh            install or update
#   ./install-human-filter.sh --remove   go back to BirdNET-Pi's own filter
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="$HOME/birdnet-flock"
DROPIN=/etc/systemd/system/birdnet_analysis.service.d/human-filter.conf
if [ "${1:-}" = "--remove" ]; then
  sudo rm -f "$DROPIN" && rm -f "$DEST/human_filter.py"
else
  mkdir -p "$DEST"
  [ "$HERE/human_filter.py" -ef "$DEST/human_filter.py" ] || install -m 644 "$HERE/human_filter.py" "$DEST/human_filter.py"
  sudo mkdir -p "$(dirname "$DROPIN")"
  printf '[Service]\nExecStart=\nExecStart=%s %s %s\n' "$HOME/BirdNET-Pi/birdnet/bin/python3" "$DEST/human_filter.py" /usr/local/bin/birdnet_analysis.py | sudo tee "$DROPIN" >/dev/null
fi
sudo systemctl daemon-reload
sudo systemctl restart birdnet_analysis
sleep 3
systemctl is-active birdnet_analysis
