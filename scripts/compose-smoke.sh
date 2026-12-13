#!/bin/sh
set -eu
umask 077

archive=${1:-dist/dhcp-monitor-$(node -p 'require("./package.json").version').tar.gz}
archive=$(cd "$(dirname "$archive")" && pwd -P)/$(basename "$archive")
(cd "$(dirname "$archive")" && sha256sum -c "$(basename "$archive").sha256")
export DHCP_MONITOR_UID=$(id -u)
export DHCP_MONITOR_GID=$(id -g)
[ "$DHCP_MONITOR_UID" -ne 0 ] || { printf '%s\n' 'Run as a non-root test account with access to Docker.' >&2; exit 1; }
scratch=$(mktemp -d)
release="$scratch/release"
mkdir "$release" "$scratch/preserved"
export COMPOSE_PROJECT_NAME=dhcp-monitor-smoke-$(basename "$scratch" | tr '[:upper:]' '[:lower:]' | tr -cd '[:alnum:]')
export DHCP_MONITOR_IMAGE=$COMPOSE_PROJECT_NAME
export DHCP_MONITOR_PORT=33051
export DHCP_MONITOR_CONFIG_DIR="$scratch/config"
export DHCP_MONITOR_LEASES_DIR="$scratch/leases"
export DHCP_MONITOR_DHCP_CONFIG_DIR="$scratch/dhcp"
export DHCP_MONITOR_HISTORY_DIR="$scratch/history"
export DHCP_MONITOR_STATE_DIR="$scratch/state"

cleanup() {
  if [ -f "$release/compose.yaml" ]; then
    (cd "$release" && docker compose down --remove-orphans)
  fi
  # Every file here comes from the isolated fixture or from the test service.
  rm -r -- "$scratch"
}
trap cleanup EXIT
tar --no-same-owner --same-permissions -xzf "$archive" -C "$scratch/preserved"
[ -z "$(find "$scratch/preserved" -mindepth 1 -type d ! -perm 0755 -print)" ]
[ -z "$(find "$scratch/preserved" -type f -name '*.sh' ! -perm 0755 -print)" ]
[ -z "$(find "$scratch/preserved" -type f ! -name '*.sh' ! -perm 0644 -print)" ]
tar --no-same-permissions -xzf "$archive" -C "$release"
[ "$(stat -c '%a' "$release/public" "$release/public/locales" "$release/src" "$release/scripts" | sort -u)" = 700 ]
cd "$release"
mkdir -p "$scratch/config/tls" "$scratch/leases" "$scratch/dhcp" "$scratch/history" "$scratch/state"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=localhost' \
  -addext 'subjectAltName=DNS:localhost' -keyout "$scratch/config/tls/key.pem" \
  -out "$scratch/config/tls/cert.pem"
node --input-type=module - "$scratch/config/config.json" <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';
const config = JSON.parse(readFileSync('deployment/config.compose.example.json'));
config.listen.allowedHosts = ['localhost:' + process.env.DHCP_MONITOR_PORT];
writeFileSync(process.argv[2], JSON.stringify(config));
NODE
printf '%s\n' 'subnet 192.0.2.0 netmask 255.255.255.0 { range 192.0.2.10 192.0.2.12; }' > "$scratch/dhcp/dhcpd.conf"
printf '%s\n' 'lease 192.0.2.10 { binding state active; ends never; }' > "$scratch/leases/dhcpd.leases"

docker compose config --quiet
docker compose build monitor
docker compose run --rm --no-deps monitor doctor --config /etc/dhcp-monitor/config.json
docker compose up -d --wait monitor
docker compose exec -T monitor node --input-type=module -e '
  import assert from "node:assert/strict";
  import { accessSync, constants, statSync } from "node:fs";
  assert.equal(process.getuid(), Number(process.argv[1]));
  assert.equal(process.getgid(), Number(process.argv[2]));
  for (const dir of [".", "src", "public", "public/locales", "scripts"]) assert.equal(statSync(dir).mode & 0o777, 0o755);
  for (const file of ["package.json", "src/cli.js", "public/index.html", "public/locales/en-US.json", "scripts/healthcheck.js"]) {
    assert.equal(statSync(file).mode & 0o777, 0o644);
  }
  assert.equal(statSync("/usr/local/LICENSE").mode & 0o777, 0o644);
  assert.throws(() => accessSync("/inputs/leases/dhcpd.leases", constants.W_OK), { code: /EACCES|EROFS/ });
' "$DHCP_MONITOR_UID" "$DHCP_MONITOR_GID"
curl --silent --show-error --fail --cacert "$scratch/config/tls/cert.pem" \
  "https://localhost:$DHCP_MONITOR_PORT/api/context" | grep -q '"mode":"setup"'
code=$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
  --cacert "$scratch/config/tls/cert.pem" "https://localhost:$DHCP_MONITOR_PORT/api/overview")
[ "$code" = 401 ]
docker compose run --rm --no-deps monitor backup --config /etc/dhcp-monitor/config.json \
  --output /var/lib/dhcp-monitor/smoke-backup.sqlite3
docker compose up -d --wait --force-recreate monitor
docker compose down
[ -s "$scratch/state/monitor.sqlite3" ]
[ -s "$scratch/state/smoke-backup.sqlite3" ]
[ "$(stat -c '%a' "$scratch/state")" = 700 ]
[ "$(stat -c '%a' "$scratch/config/config.json" "$scratch/config/tls/key.pem" "$scratch/state/monitor.sqlite3" | sort -u)" = 600 ]
printf '%s\n' 'Archive modes, restrictive extraction, Compose HTTPS, non-root UID/GID, read-only inputs and state retention passed.'
