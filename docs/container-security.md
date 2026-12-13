# Container security and image contents

DHCP Monitor 1.0.0 combines the pinned official Node.js binary with a signed, digest-pinned Debian 13 Distroless C/C++ base. A separate build stage copies the bundled application files into root-owned directories with mode `0755` and sets their regular file mode to `0644`. The runtime contains the application, Node.js and its notices, plus the base image's system libraries, certificates and data files. [Distroless image contents and signature verification](https://github.com/GoogleContainerTools/distroless) · [Official Node.js images](https://github.com/nodejs/docker-node)

Node.js 24.24.0 uses bundled SQLite 3.54.1 on Linux amd64 and arm64. The runtime has zero npm dependencies. [Node.js SQLite sources](https://github.com/nodejs/node/tree/v24.24.0/deps/sqlite)

The monitor runs unprivileged. The supplied Compose configuration enforces a read-only root filesystem, drops Linux capabilities, sets `no-new-privileges` and mounts DHCP inputs read-only. Restrict mounted configuration, TLS keys and state separately. The archive and build set modes only on bundled files. Use `doctor` as the service UID/GID and `docker compose logs monitor` to diagnose deployment problems. [Installation and permissions](install.md)

The release image scan found 14 Debian packages per architecture and zero critical or high advisories. It found eight medium, nine low and three unknown-severity advisories. This is a point-in-time scan of identified image packages. The host runtime and reverse proxy have their own security advisories. [Release verification](verification.md) · [Trivy vulnerability detection](https://trivy.dev/docs/latest/guide/scanner/vulnerability/)
