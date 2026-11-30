#!/usr/bin/env bash
# Creates the user, database, secret and HTTPS site for one client.
# Usage: sudo deploy/add-client.sh <client> <port> <domain> <config.yaml>
set -euo pipefail

if [[ $EUID -ne 0 || $# -ne 4 ]]; then
  echo "Usage: sudo $0 <client> <port> <domain> <config.yaml>" >&2
  exit 1
fi
client=$1 port=$2 domain=$3 config=$4
[[ $client =~ ^[a-z][a-z0-9]{1,20}$ ]] || { echo "Client: lowercase letters and digits only" >&2; exit 1; }
[[ $port =~ ^[0-9]{4,5}$ ]] || { echo "Invalid port" >&2; exit 1; }
[[ $domain =~ ^[a-z0-9.-]+$ ]] || { echo "Invalid domain" >&2; exit 1; }
[[ -f $config ]] || { echo "Config not found: $config" >&2; exit 1; }
etc=/etc/jalsetu/$client
[[ ! -e $etc ]] || { echo "$client already exists" >&2; exit 1; }
if grep -rqs "^PORT=$port$" /etc/jalsetu; then echo "Port $port is in use" >&2; exit 1; fi

db=jalsetu_$client
password=$(openssl rand -hex 24)
# The password goes through stdin so that it never appears in the process list.
sudo -u postgres psql -v ON_ERROR_STOP=1 <<SQL
CREATE ROLE $db LOGIN PASSWORD '$password';
CREATE DATABASE $db OWNER $db;
REVOKE CONNECT ON DATABASE $db FROM PUBLIC;
SQL

useradd --system --no-create-home --shell /usr/sbin/nologin "jalsetu-$client"
install -d -m 750 -g "jalsetu-$client" "$etc"
install -m 640 -g "jalsetu-$client" "$config" "$etc/config.yaml"
printf 'HOST=127.0.0.1\nPORT=%s\n' "$port" >"$etc/service.env"
printf 'postgres://%s:%s@127.0.0.1:5432/%s' "$db" "$password" "$db" |
  systemd-creds encrypt --name=database_url - "$etc/database_url.cred"

printf '%s {\n\treverse_proxy 127.0.0.1:%s\n}\n' "$domain" "$port" >"/etc/caddy/sites/$client"
systemctl reload caddy
echo "Client $client added. Next: sudo deploy/deploy.sh $client <git ref>"
