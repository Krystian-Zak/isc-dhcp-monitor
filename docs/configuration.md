# Configuration

The configuration is a UTF-8 JSON file with `"version": 1`. Unknown properties are rejected. Paths resolve from the application configuration directory unless absolute. The [native example](../config.example.json) uses common Debian-family paths. The [Compose example](../deployment/config.compose.example.json) uses mounted container paths.

## Listener and transport

| Field | Behavior |
| --- | --- |
| `listen.host` | A literal IPv4 or IPv6 listener address. Default `127.0.0.1`. |
| `listen.port` | Default 3005. Use an unprivileged port. |
| `listen.transport` | `local` binds only to `127.0.0.1` or `::1` over HTTP. `tls` terminates HTTPS in the monitor. `proxy` requires a trusted HTTPS reverse proxy. |
| `listen.allowedHosts` | Exact, case-insensitive HTTP Host values with a port when the client sends one. Include brackets for IPv6. Loopback defaults to the listener and `localhost` with the configured port. |
| `listen.cert`, `listen.key` | Certificate chain in PEM format and readable private key for direct TLS. TLS 1.2 and above. |
| `listen.trustedProxies` | Exact proxy IP addresses in proxy mode. The monitor requires a trusted immediate peer and ignores trusted hops on the right of a bounded address chain. |
| `stateDir` | Dedicated local directory for the SQLite database. Production requires owner-only permissions and the same non-root identity for CLI and monitor. |

Proxy mode expects exactly one `X-Forwarded-Proto: https` and takes its origin from an allowed `Host`. See the [reverse proxy guide](reverse-proxy.md) for client address handling, local health checks and examples for Nginx Proxy Manager, Nginx, Caddy and Traefik. Use a different hostname for simultaneous installs because browser cookies are scoped by hostname.

## Sources

Configure 1–16 distinct sources. Each uses a stable `id` and a display `label`. The dashboard keeps source capacity and event identity separate. Rename labels freely. Changes to source IDs start a new source lineage for history and annotations.

| Field | Meaning |
| --- | --- |
| `leases` | Required local ISC DHCPv4 lease file. Opened again by path on each refresh. |
| `config` | ISC configuration parser input. Optional if explicit pools are provided. |
| `includeRoots` | Additional allowed directories for resolved includes. Direct root config and reservation file parent directories are allowed. |
| `reservations` | Additional local files containing host declarations. Files already reached by an include are read once as top-level inputs. |
| `pools` | Explicit dynamic pool definitions that override ranges extracted from config. Reservation and peer metadata can still be read from `config`. |
| `unit` | Optional systemd unit label and exact filter for journal JSON records. |
| `vendors` | Optional local text file of six hexadecimal OUI digits, whitespace and a vendor label. Locally administered MACs are flagged separately. |
| `history` | Optional local file adapter. Omit it for an explicit disabled state. |

Example pool override with synthetic values:

~~~json
{
  "id": "sample",
  "label": "Example DHCP",
  "leases": "/var/lib/dhcp/dhcpd.leases",
  "pools": [
    {
      "id": "lab",
      "label": "Lab",
      "network": "Example shared network",
      "subnet": "192.0.2.0/24",
      "ranges": [["192.0.2.40", "192.0.2.110"]]
    }
  ]
}
~~~

The ISC parser recognizes numeric IPv4 subnets, local pools, ranges, shared networks, reservations, bounded includes, configured peer attributes and recorded lease and peer state. Relative include paths resolve from the including file. Conditional declarations, hostname resolution, IPv6 and full ISC configuration evaluation are outside this parser's scope. Use explicit pools when diagnostics or known deployment syntax call for an override. The latest complete lease declaration for an address wins. UTC dates, epoch seconds and `never` are supported. [ISC configuration reference](https://kb.isc.org/docs/isc-dhcp-44-manual-pages-dhcpdconf) · [ISC lease reference](https://kb.isc.org/docs/isc-dhcp-44-manual-pages-dhcpdleases)

Overlapping dynamic ranges count once per source. Per-pool card values describe each pool's own range. Reservation totals count entries and unique addresses independently. Standalone installs can have no peers. Last modification time is reported separately from successful reads, so a quiet lease file is still readable. An elapsed expiry is shown alongside the recorded state. Historical client fields on free and backup leases are labelled in the inventory.

The collector checks open lease-file identity, size and timestamps and reopens its pathname on every poll. It caches the parsed configuration and its includes, leases and local OUI file. It refreshes expiry-derived counts when the clock crosses a lease expiry. Keep parent directories mounted so atomic replacement reaches the container. History liveness checks continue on quiet inputs. SQLite commits new history and cursor progress together, and writes capacity samples on a new bucket or a changed reading.

## History and limits

Common ISO-timestamped syslog and RFC 3164-style dhcpd lines are supported. Specify a dedicated log file. Classic syslog lacks a year and offset, so the closest year is inferred and `utcOffsetMinutes` applies a fixed UTC offset. Use timezone-bearing ISO logs or journal JSON when daylight saving or exact timestamps matter. Uncertain records are labelled. Unknown messages that arrive from a scoped source remain inspectable as Other.

Event classification covers pool balancing and pool requests, peer state transitions, general failover messages and routine service messages. The history page reports the oldest and newest retained event independently of the configured retention ceiling. Charts show observed quiet periods at zero and leave gaps outside known collection coverage. Entries already stored as Other keep their original category.

~~~json
{
  "format": "syslog",
  "path": "/var/log/dhcp/dhcpd.log",
  "rotatedPath": "/var/log/dhcp/dhcpd.log.1",
  "initialMiB": 2,
  "utcOffsetMinutes": 0
}
~~~

The file adapter uses identity, an offset and a recent-content checkpoint. Configure a single uncompressed rotated predecessor if available. The `journal-json` adapter accepts newline-delimited journal JSON with timestamps, messages and cursors. It deduplicates cursors per source. Initial import is limited to 1–16 MiB and old timestamps are removed according to retention. Rotation that occurs between reads, compressed history, clock jumps and bounded snapshots can leave gaps. Export limits apply to at most 5,000 matching events.

| Collection field | Default and permitted range |
| --- | --- |
| `intervalSeconds` | 15 seconds (5–600). Source checks and collection are independent of browser refresh. |
| `retentionDays` | 14 days (1–90), subject to event cap. |
| `maxEvents` | 50,000 (1,000–250,000), across all sources. |
| `maxDatabaseMiB` | 256 MiB (64–1,024) for SQLite pages. Budget separately for WAL, backups and exports. |
| `maxLeaseMiB` | 16 MiB (1–64) per lease input, subject to parser resource limits. |
| `warningPercent`, `criticalPercent` | 75% and 90% on recorded active utilization, with warning strictly below critical. |

The web process retains its last successful snapshot in memory on a source error. Ingestion uses bounded batches and a transaction that stores events together with their cursor. Samples are stored in 15-minute buckets. Device annotations persist until removed. Keep source IDs and explicit pool IDs stable across upgrades to preserve continuity.
