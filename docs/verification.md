# DHCP Monitor 1.0.0 verification

Checks used synthetic DHCP inputs, temporary TLS certificates and isolated monitor state.

| Check | Coverage |
| --- | --- |
| Automated tests | 27 tests passed on Windows and Linux with Node.js 24.24.0. They cover parsing, lease rotation, journal import, authentication, sessions, CSRF, trusted proxy checks, TLS, backups and private-path redaction. |
| Browser | Desktop and mobile tests covered authentication, filtering, charts, notes, exports, themes and the English, Polish and German locale packs. |
| Docker Compose | Building from an archive extracted with `umask 077` passed preflight, HTTPS, health checks and restart under a non-root identity. The test verified that DHCP inputs were read-only and the state directory and TLS key stayed private. |
| Reverse proxy | HTTPS login, Origin and CSRF checks, liveness and session revocation passed with Caddy and Nginx Proxy Manager forwarding rules. |
| Native installation | On Debian 13 with systemd, staging, preflight, non-root startup, password reset and backup passed. Scoped import from `journalctl` deduplicated repeated events. The restricted ISC configuration export omitted the synthetic key. |
| Container architectures | Linux amd64 and arm64 were built and started. Both reported Node.js 24.24.0 with bundled SQLite 3.54.1. The arm64 startup test ran under emulation. |
| Distribution | Archive contents, permissions, SHA-256 and publication scope were checked. Gitleaks reported zero matches. |

The image contains 14 Debian packages per architecture. The Trivy scan recorded zero critical and high advisories, eight medium, nine low and three unknown-severity advisories on each architecture. Compressed image layers total about 55 MiB. [Container security](container-security.md)
