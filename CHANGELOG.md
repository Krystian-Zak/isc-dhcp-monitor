# Changelog

## 1.0.0

First public release of DHCP Monitor. The monitor is MIT-licensed and runs offline as an unprivileged user with zero npm runtime dependencies.

### Monitoring

- Read-only ISC DHCPv4 collection from multiple sources, with shared networks, subnets, dynamic pools, static reservations and recorded failover peer states.
- Searchable lease inventory with address sorting, allocation states, unrecorded slots, duplicate reservation links and optional local MAC vendor mapping.
- Dashboard with capacity trends, recorded utilization, warning thresholds, source freshness and diagnostics.
- Bounded incremental collection with input and vendor caching, expiry refresh, lease replacement and log rotation handling.

### History and devices

- Searchable event history with filters, client breakdown, raw message inspection and CSV or JSON export. Classifies lease exchanges, pool balancing, failover transitions and service messages.
- Live syslog and scoped journal JSON ingestion, with optional bounded backfill and deduplication. Retention and recorded history coverage are shown separately.
- Device profiles with hostnames, reservation and lease details, MAC vendors, last observations, aliases, tags and local notes. Profiles also cover reservations without captured events.
- Responsive dark and light interfaces, English, Polish and German locale packs, and an isolated synthetic demo.

### Security and operations

- Local administrator initialization and password reset, scrypt password storage, revocable sessions, Origin and CSRF checks, and protected cookies over HTTPS.
- Direct TLS and trusted proxy deployments, including Nginx Proxy Manager, Nginx, Caddy and Traefik. Compose supports a shared private backend with a loopback-only health probe.
- Optional restricted DHCP inventory export, retained local SQLite state, redacted diagnostics, backup, rollback and deployment preflight.
- Docker Compose and native Linux systemd installation, with versioned amd64 and arm64 images that combine the pinned Node.js runtime with a minimal Debian 13 Distroless base.
- Release archives carry explicit directory and file modes. Docker builds normalize application files independently of the extraction umask. Preflight checks runtime assets as the service UID/GID and reports inaccessible resources without printing private paths.

See the [installation guide](docs/install.md) and [operations guide](docs/operations.md) for deployment, backup and recovery.
