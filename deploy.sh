#!/usr/bin/env bash
# Sync hjemskjerm to a Raspberry Pi and install its own timer + nginx site.
# Touches nothing that belongs to other services on the Pi.
#
# Settings go in deploy.local.env (not in git):  PI="pi@raspberrypi.local"
# Optional: REMOTE_DIR (default /home/<user>/hjemskjerm), and deploy.local.sh for extra
# steps of your own; it is sourced with $PI and $REMOTE_DIR set, before nginx is reloaded.
set -euo pipefail
cd "$(dirname "$0")"

if [ -f deploy.local.env ]; then . ./deploy.local.env; fi
: "${PI:?Set PI=user@host in deploy.local.env}"
PI_USER="${PI%%@*}"
REMOTE_DIR="${REMOTE_DIR:-/home/$PI_USER/hjemskjerm}"
# Copies a file from the repo on the Pi into place, with @USER@ and @DIR@ filled in.
render="sed -e 's|@USER@|$PI_USER|g' -e 's|@DIR@|$REMOTE_DIR|g'"

echo "=== Syncing to $PI:$REMOTE_DIR ==="
rsync -av --exclude '.git' --exclude '.venv' --exclude 'web/data/' --exclude '__pycache__' \
  --exclude '.pytest_cache' --exclude 'config.local.json' --exclude 'deploy.local.*' ./ "$PI:$REMOTE_DIR/"

echo "=== Python venv ==="
ssh "$PI" "cd $REMOTE_DIR && { test -x .venv/bin/python || python3 -m venv .venv; } \
  && .venv/bin/pip install -q -r requirements.txt"

ssh "$PI" "test -f $REMOTE_DIR/config.local.json" || {
  echo "!! $REMOTE_DIR/config.local.json is missing on the Pi. Copy config.example.json there and fill in the links."; exit 1; }

echo "=== Fetch timer ==="
ssh "$PI" "$render $REMOTE_DIR/pi/hjemskjerm-fetch.service | sudo tee /etc/systemd/system/hjemskjerm-fetch.service >/dev/null \
  && sudo cp $REMOTE_DIR/pi/hjemskjerm-fetch.timer /etc/systemd/system/ \
  && sudo systemctl daemon-reload \
  && sudo systemctl enable --now hjemskjerm-fetch.timer \
  && sudo systemctl start hjemskjerm-fetch.service"

echo "=== hjemskjerm.local (mDNS) ==="
ssh "$PI" "{ command -v avahi-publish >/dev/null || sudo apt-get -o DPkg::Lock::Timeout=600 install -y -q avahi-utils; } \
  && sudo cp $REMOTE_DIR/pi/hjemskjerm-mdns.service /etc/systemd/system/ \
  && sudo systemctl daemon-reload \
  && sudo systemctl enable hjemskjerm-mdns.service \
  && sudo systemctl restart hjemskjerm-mdns.service"

echo "=== nginx (hjemskjerm.local) ==="
ssh "$PI" "$render $REMOTE_DIR/pi/nginx-locations.conf | sudo tee /etc/nginx/snippets/hjemskjerm-locations.conf >/dev/null \
  && sudo cp $REMOTE_DIR/pi/nginx-hjemskjerm.conf /etc/nginx/sites-available/hjemskjerm \
  && sudo ln -sf /etc/nginx/sites-available/hjemskjerm /etc/nginx/sites-enabled/hjemskjerm"

if [ -f deploy.local.sh ]; then . ./deploy.local.sh; fi

ssh "$PI" "sudo nginx -t && sudo systemctl reload nginx"

echo "=== Done: http://hjemskjerm.local/ ==="
