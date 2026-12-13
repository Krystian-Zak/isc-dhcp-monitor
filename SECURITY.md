# Security policy

## Deployment boundary

DHCP Monitor reads files selected by the local operator. The application opens DHCP inputs read-only and writes its own database under a separate, owner-only state directory. The web service runs unprivileged. The Docker and systemd examples apply additional filesystem and process restrictions. Give the service access only to the required input paths. Keep optional journal permissions on a separate exporter identity.

Use a fully patched Node.js 24 LTS runtime, with 24.24.0 as the minimum for this release. Update the container base and the host runtime when supported security patches ship. Review the OS image and runtime advisories independently of npm audit. [Node.js release information](https://nodejs.org/en/about/previous-releases)

The container uses a pinned Debian 13 Distroless runtime and a pinned official Node.js binary. The build normalizes only bundled application assets. Apply the documented owner, group and mode requirements separately to mounted configuration, TLS keys and state. Run preflight as the service UID/GID. Its permission messages identify the resource role or release-relative asset without printing operator-supplied paths. [Container security review](docs/container-security.md)

## Authentication and HTTP

- Production starts locked until a local administrator is created with the CLI. No credentials are distributed.
- Passwords use salted scrypt with `N=65536`, `r=8` and `p=2`. The 14-character minimum and 512-byte maximum bound input. Hidden CLI prompts avoid arguments, environment variables and logs. [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- Sessions use random opaque tokens with digests stored in SQLite. They expire after eight hours. Login issues a fresh session. Logout, password changes and local password reset revoke sessions. Cookies are HttpOnly and SameSite=Strict, with Secure and the __Host- prefix over HTTPS.
- Mutations require an exact Origin and a CSRF token. Login uses a signed, short-lived, cookie-bound challenge. Failed and concurrent attempts are bounded using per-client and global in-memory limits. These limits are scoped to a single monitor process and reset on process restart.
- The default listener accepts loopback HTTP. Other production listeners require direct TLS or HTTPS termination at an explicitly trusted proxy. Use TLS on a trusted network and restrict access to intended administrators.
- Proxy mode checks the immediate peer by exact IP address, requires an unambiguous HTTPS scheme, and resolves a bounded client address chain from the last trusted hop. The backend liveness exception is a direct loopback GET with an allowed Host and carries no DHCP or account data. See the [reverse proxy guide](docs/reverse-proxy.md).
- The server uses an exact Host allowlist, fixed asset routes, a restrictive CSP, response-type controls and request size and time limits. DHCP data and exports require authentication. `/healthz` reports process liveness only. [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)

## Private data

IP addresses, MAC addresses, hostnames, raw messages, notes and state backups can identify devices or infrastructure. Keep them private. Prefer the redacted diagnostic report to troubleshoot software issues and review its contents before sharing. Only publicly share synthetic captures.

The optional configuration exporter projects the supported inventory fields into a separate file. Use it to keep ISC OMAPI and TSIG keys and unrelated configuration files outside the monitor's mount namespace. [Restricted configuration export](docs/install.md#export-a-restricted-configuration-for-the-monitor)

The monitor sends no telemetry and uses no external fonts or data lookups. The demo is isolated, synthetic, local and in memory. Data deletion and database backups follow the [operations guide](docs/operations.md).

## Report a vulnerability

Use **Security → Advisories → Report a vulnerability** on GitHub, or contact a maintainer through an established private channel. Include the affected version, a reproducible synthetic case, impact and environment details. Keep live logs, credentials and identifying DHCP records out of reports.
