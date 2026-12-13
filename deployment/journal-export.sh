#!/bin/sh
set -eu

unit=${DHCP_MONITOR_JOURNAL_UNIT:?Set DHCP_MONITOR_JOURNAL_UNIT to the ISC DHCP systemd unit}
printf '%s\n' "$unit" | grep -Eq '^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,95}\.service$' || exit 2
output=/var/lib/dhcp-monitor-export
umask 027
snapshot=$(mktemp "$output/.journal.XXXXXX")
trap 'rm -f -- "$snapshot"' EXIT
journalctl --quiet --no-pager --unit="$unit" --since="2 hours ago" --lines=1200 \
  --output=json --output-fields=MESSAGE,_HOSTNAME,_SYSTEMD_UNIT > "$snapshot"
chmod 0640 "$snapshot"
mv -fT -- "$snapshot" "$output/journal.ndjson"
