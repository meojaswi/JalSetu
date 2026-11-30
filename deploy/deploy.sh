#!/usr/bin/env bash
# Deploys one version to one client and checks its health.
# Usage: sudo deploy/deploy.sh <client> <tag, commit or origin/main>
# The first deploy of a client also needs REPO_URL.
set -euo pipefail

if [[ $EUID -ne 0 || $# -ne 2 ]]; then
  echo "Usage: sudo $0 <client> <git ref>" >&2
  exit 1
fi
client=$1 ref=$2
etc=/etc/jalsetu/$client
app=/opt/jalsetu/$client/app
[[ -d $etc ]] || { echo "Unknown client. Run add-client.sh first" >&2; exit 1; }

if [[ ! -d $app/.git ]]; then
  git clone "${REPO_URL:?Set REPO_URL for the first deploy}" "$app"
fi
cd "$app"
previous=$(git rev-parse HEAD)
git fetch --tags origin
git checkout --detach "$ref"
npm ci
npm run build
npm run config:validate -- "$etc/config.yaml"
npm prune --omit=dev

# Migrations and the first seed run when the service starts.
systemctl enable "jalsetu@$client"
systemctl restart "jalsetu@$client"

port=$(sed -n 's/^PORT=//p' "$etc/service.env")
if curl --silent --fail --retry 15 --retry-delay 2 --retry-all-errors \
  "http://127.0.0.1:$port/health" >/dev/null; then
  echo "Deployed $ref to $client"
else
  echo "Health check failed. Logs: journalctl -u jalsetu@$client" >&2
  echo "Previous version: $previous" >&2
  exit 1
fi
