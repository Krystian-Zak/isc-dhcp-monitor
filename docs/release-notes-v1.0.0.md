# DHCP Monitor 1.0.0

The first public release of DHCP Monitor brings existing ISC DHCPv4 deployments a local, read-only view of leases, address pools, failover and event history. It runs offline as an unprivileged user and is available under the MIT license.

- Monitor multiple sources, subnets and shared networks. Inspect pool capacity, lease states, static reservations and recorded failover peer transitions.
- Search DHCP history, filter by message type or client, export events and review a device's observations, aliases and local notes. Import a bounded journal backfill with deduplication.
- Deploy with Docker Compose or a native Linux service. The archive and image enforce application file modes, and `doctor` checks access under the service identity. Use direct TLS or a trusted Nginx Proxy Manager, Nginx, Caddy or Traefik reverse proxy. An optional host-side inventory export keeps keys out of monitor mounts.
- Explore the synthetic demo with light and dark themes and English, Polish and German locale packs.

Download `dhcp-monitor-1.0.0.tar.gz` and its SHA-256 file from the release assets, then follow the [installation guide](https://github.com/Krystian-Zak/isc-dhcp-monitor/blob/v1.0.0/docs/install.md). The public Linux amd64 and arm64 image is `ghcr.io/krystian-zak/isc-dhcp-monitor:1.0.0`.

See the [operations guide](https://github.com/Krystian-Zak/isc-dhcp-monitor/blob/v1.0.0/docs/operations.md) for backups and recovery, or follow the [registry migration guide](https://github.com/Krystian-Zak/isc-dhcp-monitor/blob/v1.0.0/docs/operations.md#switch-an-existing-compose-deployment-to-ghcr) to switch a locally built Compose deployment to GHCR using its current database.

This release targets existing ISC DHCP 4.4 IPv4 installations. Use the documentation to interpret source freshness and coverage for your deployment.
