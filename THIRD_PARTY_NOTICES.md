# Third-party components

The source and native archive ship without third-party npm runtime packages. Node.js uses the MIT license and includes third-party notices. Its bundled SQLite is in the public domain. The multi-stage build copies the binary and Node.js notices from the official Node.js image into the Debian 13 Distroless C/C++ base. Debian packages retain their upstream licensing. Distroless build recipes use Apache-2.0. [Node.js license and notices](https://github.com/nodejs/node/blob/main/LICENSE) · [SQLite copyright](https://sqlite.org/copyright.html) · [Distroless license](https://github.com/GoogleContainerTools/distroless/blob/main/LICENSE) · [Debian licensing](https://www.debian.org/legal/licenses/)

Playwright Core 1.66.0 is a development-only Apache-2.0 dependency. Its package files and any browser binaries are excluded from application archives and images. [Playwright license](https://github.com/microsoft/playwright/blob/main/LICENSE)

Release automation uses GitHub's Checkout and Setup Node actions (MIT). Their tooling runs on the build runner. [Checkout](https://github.com/actions/checkout/blob/main/LICENSE) · [Setup Node](https://github.com/actions/setup-node/blob/main/LICENSE)

The demonstration uses synthetic sample records and original interface artwork. No vendor lookup database, external font, stock photography or ISC artwork is redistributed. Administrators may supply a local vendor mapping with terms suitable for their own use.
