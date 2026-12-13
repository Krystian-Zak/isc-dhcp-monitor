# DHCP Monitor

<img src="docs/images/logo.svg" alt="DHCP Monitor logo" width="96" height="96">

DHCP Monitor is a self-hosted, read-only **ISC DHCPv4 monitoring dashboard** for Linux. It brings lease inventory, subnet and IP pool utilization, failover status, DHCP event history and device profiles into one local web interface.

Run it with Docker Compose or a native systemd service. Production mode requires a local administrator account. The application stores its own data in SQLite and reads DHCP inputs through read-only file descriptors. It runs offline as an unprivileged user.

**[Version 1.0.0](CHANGELOG.md)** · **[MIT License](LICENSE)** · **[Docker Compose quick start](#quick-start-with-docker-compose)** · **[Backup and recovery](docs/operations.md)**

![DHCP Monitor dashboard showing synthetic ISC DHCPv4 leases, IP pool utilization, recent events and failover status](docs/images/dashboard.png)

## What you can monitor

| Area | Features |
| --- | --- |
| Network overview | Dynamic capacity, recorded active bindings, free and backup states, static reservations and source freshness |
| Networks and pools | Multiple sources, shared networks, IPv4 subnets, overlapping ranges, address states, capacity trends and warning thresholds |
| Lease inventory | Numeric IP sorting, search, pagination, a view for unrecorded addresses, duplicate reservations, address copying and optional local vendor mapping |
| Event history | Incremental file and journal JSON ingestion, structured filters, charts, client breakdown, raw message inspection and CSV or JSON exports |
| Device profiles | MAC-scoped lease and event timeline with first and last observations, aliases, tags and local notes |
| Failover | Configured roles and addresses with local and partner states as recorded in the lease database |
| Diagnostics | Last successful read, file modification, parser findings, import status, local storage and a redacted diagnostic report |
| Interface | English by default, Polish and German locale packs, light and dark themes, keyboard search and responsive layout |

![DHCP Monitor event history with an interactive timeline, DHCP message counts and event filters](docs/images/event-history.png)

<details>
<summary>Pool trends and device profiles</summary>

![DHCP Monitor pool trends with gaps for unavailable samples](docs/images/networks.png)
![DHCP Monitor device profile with an alias and recorded network data](docs/images/device-profile.png)
![DHCP Monitor profile for a static reservation without recorded DHCP events](docs/images/reservation-profile.png)

</details>

<details>
<summary>Mobile layout</summary>

![DHCP Monitor dashboard on a narrow phone viewport](docs/images/mobile.png)

</details>

Screenshots use synthetic documentation-range addresses from the demo.

## Try the demo

Install a current patched Node.js 24 LTS runtime and start the demo from the project directory.

```sh
node src/cli.js demo
```

Open [http://127.0.0.1:3005](http://127.0.0.1:3005). The demo binds to loopback, uses in-memory state and presents synthetic DHCP sources. Windows, Linux and macOS can run the demo. Try `--port 3305` if port 3005 is already in use.

## Quick start with Docker Compose

Download the archive and checksum from the repository's **Releases** tab. Verify and extract them on a Linux host with Docker Engine and Docker Compose.

```sh
sha256sum -c dhcp-monitor-1.0.0.tar.gz.sha256
mkdir dhcp-monitor-1.0.0
tar -xzf dhcp-monitor-1.0.0.tar.gz -C dhcp-monitor-1.0.0
cd dhcp-monitor-1.0.0
cp deployment/compose.env.example .env
```

Set the input and state paths and service UID/GID in `.env`. Use a private, owner-only state directory and read-only input directories. Copy `deployment/config.compose.example.json` to `config.json` in the mounted monitor config directory. Set the ISC source paths and supply a trusted certificate and key for `localhost` as described in the [Compose installation guide](docs/install.md#docker-compose). The default Compose listener publishes HTTPS on host loopback only.

```sh
docker compose config --quiet
docker compose build --pull monitor
docker compose run --rm --no-deps monitor doctor --config /etc/dhcp-monitor/config.json
docker compose run --rm --no-deps monitor init-admin --config /etc/dhcp-monitor/config.json
docker compose up -d --wait monitor
```

Open [https://localhost:3005](https://localhost:3005) after trusting the issuing CA, then sign in with the administrator account you just initialized. For a registry-based installation, use `ghcr.io/krystian-zak/isc-dhcp-monitor:1.0.0` with [Docker Compose](docs/install.md#use-a-versioned-ghcr-image). An existing installation can [switch to GHCR](docs/operations.md#switch-an-existing-compose-deployment-to-ghcr) using its current database. For remote access, see the [reverse proxy guide](docs/reverse-proxy.md).

## Installation and operations

| Method | Start here |
| --- | --- |
| Docker Compose | Configure read-only inputs, local HTTPS and the administrator account. [Compose installation](docs/install.md#docker-compose) |
| Reverse proxy | Put the monitor on a private Docker backend with Nginx Proxy Manager, Nginx, Caddy or Traefik. [Proxy guide and Compose example](docs/reverse-proxy.md) |
| Native systemd | Stage a versioned archive, prepare a service account, run preflight and activate the monitor on an unused port. [Native installation](docs/install.md#native-linux-with-systemd) |
| Existing deployment | Back up monitor state and configuration, validate the new version and keep the previous version available for rollback. [Upgrade and recovery](docs/operations.md) |

The [configuration guide](docs/configuration.md) covers sources, pool overrides, history adapters and TLS. The [security policy](SECURITY.md) covers credentials, session behavior, access boundaries and vulnerability reporting.

## Compatibility and interpretation

ISC DHCP is end-of-life. Deployment targets existing ISC DHCP 4.4 IPv4 installations and the supported declaration and log formats in the configuration guide. Kea and DHCPv6 are outside this release's scope. [ISC end-of-life notice](https://www.isc.org/blogs/isc-dhcp-eol/)

An active binding is a record from the lease database. Use event timestamps and source freshness to interpret it. Free and backup represent distinct allocation states, and a slot without a lease record has unknown availability. Capacity trends count recorded active leases. Event charts count captured messages and are subject to input coverage and retention.

## Development

```sh
npm ci --ignore-scripts
npm run check
npm test
npx --no-install playwright-core install chromium
npm run test:browser
npm run release:archive
```

Playwright is used only for development. The runtime has zero npm dependencies. See [Contributing](CONTRIBUTING.md), [translations](docs/translations.md), [architecture](docs/architecture.md) and [verification](docs/verification.md).
