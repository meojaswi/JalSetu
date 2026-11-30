#!/usr/bin/env bash
# Prepares a new Ubuntu 24.04 server. Run once as root, from the repository root.
# Install Node.js (version in .nvmrc) before running this.
set -euo pipefail

[[ $EUID -eq 0 ]] || { echo "Run as root" >&2; exit 1; }
command -v node >/dev/null || { echo "Install Node.js first" >&2; exit 1; }

apt-get update
apt-get install -y postgresql caddy git curl openssl

# Client logins must not reach any database except their own (D-014).
sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT ON DATABASE template1 FROM PUBLIC;
SQL

install -d -m 755 /opt/jalsetu /etc/jalsetu /etc/caddy/sites
grep -qF 'import sites/*' /etc/caddy/Caddyfile || echo 'import sites/*' >>/etc/caddy/Caddyfile
install -m 644 'deploy/jalsetu@.service' /etc/systemd/system/
systemctl daemon-reload
echo "Server ready. Next: deploy/add-client.sh"
