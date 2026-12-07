#!/bin/sh
set -eu
origin=$(tr -d '\r' < /opt/driveup/private/team-fixed-url.txt)
case "$origin" in
  https://*.ngrok-free.dev|https://*.ngrok-free.app) ;;
  *) echo 'Expected an assigned ngrok HTTPS development domain' >&2; exit 2 ;;
esac
exec /usr/bin/ngrok http http://127.0.0.1:8020 --url="$origin" \
  --config=/etc/driveup/ngrok.yml --inspect=false \
  --traffic-policy-file=/opt/driveup/deploy/ngrok-team-policy.json
