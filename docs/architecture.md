# Architecture decisions

## Scope

Target the ISC DHCP 4.4 DHCPv4 file formats and common dhcpd log messages. Treat configuration, lease and log sources as read-only inputs. Keep each configured source independent. Separate modelled capacity, recorded binding states, elapsed lease times and observed events.

## Decisions

- **Node.js 24 LTS and bundled SQLite.** One runtime provides HTTP, TLS, scrypt, the test runner and SQLite. A small allowlisted router serves one process with zero npm runtime dependencies. The application requires at least Node 24.24.0 for the security fixes in that release and exercises the bundled SQLite interface in CI.
- **Local state, isolated collection.** A persistent worker checks input identity and timestamps on a fixed schedule and keeps one parsed cache per source. It only sends full snapshots when inventory or expiry changes. The web process serves the latest successful snapshot, advances successful-read timestamps on unchanged files, and reports refresh failures independently. SQLite stores event cursors, events, capacity samples, device notes and revocable sessions. Event writes and cursor advancement share a transaction.
- **Intervals for address space.** Normalize and merge IPv4 ranges for source totals. Preserve configured pool boundaries for drill-down. Query lease records and paginate unrecorded space without allocating an object for every address.
- **Private by default.** Production requires local administrator setup, limits listener exposure and verifies trusted proxy addresses. A separate loopback demo uses synthetic data and in-memory state. No production configuration can enable anonymous mode.
- **Static frontend.** Use native browser modules, accessible HTML controls and local CSS. Locale packs load locally with English fallback. The browser needs no analytics, fonts or third-party assets.
- **Two release paths.** Versioned native directories and an explicit systemd switch support side-by-side upgrades. Compose persists state separately from a versioned image and mounts selected inputs read-only. The image copies normalized application files and the official Node.js binary into a Debian 13 Distroless base. Journal collection runs outside the web service.

## Acceptance

Run parser, history, locale and HTTP security tests with synthetic fixtures. Exercise the browser on desktop and a narrow viewport. Verify native and Compose procedures where tooling permits and record remaining deployment checks. Keep release artifacts free of production data. See the [ISC lease format](https://kb.isc.org/docs/isc-dhcp-44-manual-pages-dhcpdleases), [ISC configuration format](https://kb.isc.org/docs/isc-dhcp-44-manual-pages-dhcpdconf) and [Node SQLite documentation](https://nodejs.org/docs/latest-v24.x/api/sqlite.html).
