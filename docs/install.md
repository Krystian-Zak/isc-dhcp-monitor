# Install DHCP Monitor

Use an existing Linux ISC DHCPv4 installation or an isolated directory with synthetic fixtures. Install a supported, patched Node.js 24 LTS runtime (24.24.0 or later within 24.x) for native use, or Docker Engine with Docker Compose on Linux for container use. Install from a trusted source tree or a verified release archive. A native install requires no npm packages and runs offline after the runtime and archive are available. A fresh container build downloads the pinned Node.js and Debian 13 Distroless images. The built monitor operates offline.

## Preflight

1. Identify the ISC DHCP version, IPv4 service and paths on the host. Read service metadata with `systemctl show -p LoadState -p ActiveState -p FragmentPath isc-dhcp-server.service`. Consult the local unit and its `-cf` and `-lf` options privately if distribution defaults differ. Check includes, reservation sources, configured failover peers and history availability.
2. Select a dedicated monitor account, a separate local state directory, and an unused unprivileged listener port. Reserve room for the database, WAL and at least one backup. Verify node version and time synchronization on the host. Use a separate port, state directory and hostname when comparing two dashboards.
3. Give the service account read access only to the required input files and traversal access to their directories. Prefer a dedicated reader group already scoped to DHCP data or a sanitized snapshot produced by a separate host task. Use persistent source directories for the native unit, which gives the service its own `/tmp`. Verify permissions again after lease rewrite and log rotation. Keep the web account out of privileged, journal and broad syslog groups.
4. Choose loopback access, direct TLS or a trusted HTTPS proxy. Verify the hostname, certificate chain and trust policy from a client. Keep deployment-specific paths, configuration, keys and databases outside a public checkout.
5. Run `doctor` as the actual service identity before starting the monitor. It checks access to the shipped web and locale files, the collector and healthcheck script as well as state, TLS and DHCP inputs. Add `--probe-port` when the production listener is stopped. Review syntax warnings and compare the reported pool count with your configuration.

Release archives record directory mode `0755`, regular file mode `0644` and executable shell script mode `0755`. With a restrictive `umask`, GNU tar may still remove group and other access during extraction. The native installer and Docker build set the required modes on their installed copies. Use `tar --no-same-owner --same-permissions -xzf` if another account needs to read the extracted source tree directly.

## Native Linux with systemd

These commands use GNU coreutils and systemd. The unit expects `/usr/bin/node`. Supply a root-owned systemd drop-in for a different runtime or state path. For example, a custom writable state path requires an explicit `ReadWritePaths` entry and ownership by the dedicated account.

1. Verify and extract the archive to a clean staging directory, or use the verified source tree. With a release archive and its checksum in the same directory:

   ~~~sh
   sha256sum -c dhcp-monitor-1.0.0.tar.gz.sha256
   mkdir dhcp-monitor-1.0.0
   tar -xzf dhcp-monitor-1.0.0.tar.gz -C dhcp-monitor-1.0.0
   cd dhcp-monitor-1.0.0
   ~~~

2. Create the dedicated account if absent. Inspect it before reuse if the name already exists. Provision the config and state once. Keep config owned by root with service-group read permission.

   ~~~sh
   getent passwd dhcp-monitor >/dev/null ||
     sudo useradd --system --user-group --home-dir /var/lib/dhcp-monitor \
       --shell /usr/sbin/nologin dhcp-monitor
   sudo install -d -o root -g dhcp-monitor -m 0750 /etc/dhcp-monitor
   sudo install -d -o dhcp-monitor -g dhcp-monitor -m 0700 /var/lib/dhcp-monitor
   sudo test -e /etc/dhcp-monitor/config.json ||
     sudo install -o root -g dhcp-monitor -m 0640 config.example.json /etc/dhcp-monitor/config.json
   sudoedit /etc/dhcp-monitor/config.json
   ~~~

3. Stage the version and run preflight as the service account. Initialize the first administrator interactively and verify the hidden password prompt.

   ~~~sh
   sudo sh deployment/install-native.sh stage
   sudo -u dhcp-monitor /usr/bin/node /opt/dhcp-monitor/releases/1.0.0/src/cli.js \
     doctor --config /etc/dhcp-monitor/config.json --probe-port
   sudo -u dhcp-monitor /usr/bin/node /opt/dhcp-monitor/releases/1.0.0/src/cli.js \
     init-admin --config /etc/dhcp-monitor/config.json
   ~~~

4. Activate and start the monitor service. The staging script leaves service activation and restarts to the operator.

   ~~~sh
   sudo sh deployment/install-native.sh activate 1.0.0
   sudo systemctl daemon-reload
   sudo systemctl enable --now dhcp-monitor.service
   curl -fsS http://127.0.0.1:3005/healthz
   ~~~

5. Open `http://127.0.0.1:3005` from the host, or use a local SSH tunnel for the loopback listener. Sign in, verify every source, compare representative counts and peer states, check history freshness, sign out and verify that private endpoints require a session. Check service autostart after an approved reboot. Review [recovery and upgrade](operations.md) before changing any reverse proxy upstream.

You can also run the verified files under another Linux service manager as a dedicated account with `node src/cli.js serve --config /etc/dhcp-monitor/config.json`. Apply equivalent filesystem, memory, process and privilege limits.

## Docker Compose

The supplied service publishes only to the host loopback interface. Its HTTPS listener binds inside the container. Use a CA-issued or locally trusted certificate with names that match the host-side URL, such as a local CA certificate for `localhost`. Provide the full chain and a separate, readable private key.

The production image runs the Node.js CLI directly. Use `docker compose run --rm --no-deps monitor doctor --config /etc/dhcp-monitor/config.json` for preflight and `docker compose logs monitor` for startup logs. For filesystem and identity checks, use `docker compose exec -T monitor node` with the required arguments. Shell and package management tools are kept in the host or a separate diagnostic environment. [Container security and image contents](container-security.md)

1. On a Linux Docker host, copy `deployment/compose.env.example` to `.env` and set the mount paths and numeric UID/GID. The host state directory must be owned by this exact **non-root** UID and accessible only to its owner. Keep the application config and TLS key readable by this identity, with the key restricted to its owner or dedicated group. Filesystem ownership in rootless Docker may require mapping the IDs through its configured user namespace.
2. Create the chosen mount directories. The default names are under `deployment.local/` and excluded from Git. Mount the directories containing the lease and log files so replacements remain visible. Point them to narrow input directories or approved snapshots. Keep the history mount directory empty if history is disabled.
3. Copy `deployment/config.compose.example.json` into the mounted monitor config directory as `config.json`. Adapt input paths, the allowlist and certificate paths. Use container paths in the JSON file. If you change the host port, update `listen.allowedHosts` to include it and keep the internal container port at 3005. Absolute ISC include paths require mounts at matching absolute paths inside the container or a separate verified snapshot with relative includes.
4. Render and review the Compose config, build the local image and initialize the administrator. The preflight port probe here checks the listener **inside** the one-off container, so also check the host publication port.

   ~~~sh
   docker compose config --quiet
   docker compose build --pull monitor
   docker compose run --rm --no-deps monitor doctor --config /etc/dhcp-monitor/config.json
   docker compose run --rm --no-deps monitor init-admin --config /etc/dhcp-monitor/config.json
   docker compose up -d monitor
   docker compose ps
   ~~~

5. Verify HTTPS with the local CA or system trust store. Check sign-in, diagnostics, history and a refresh after rotating a synthetic input. Verify the published listener from the host and confirm that the container cannot write to DHCP inputs.

   ~~~sh
   curl --cacert local-ca.pem -fsS https://localhost:3005/healthz
   ~~~

Images are tagged by application version. A fresh source release can be built with the same mounts using the [Compose upgrade procedure](operations.md#compose-upgrade-and-rollback). The image includes no DHCP data or administrator credentials.

### Use a versioned GHCR image

Set `DHCP_MONITOR_IMAGE=ghcr.io/krystian-zak/isc-dhcp-monitor` and `DHCP_MONITOR_VERSION=1.0.0` in `.env`. The public image supports Linux amd64 and arm64. Keep the same mount and listener configuration when [switching an existing deployment](operations.md#switch-an-existing-compose-deployment-to-ghcr).

~~~sh
docker compose config --quiet
docker compose pull monitor
docker compose run --rm --no-deps monitor --version
docker compose run --rm --no-deps monitor doctor --config /etc/dhcp-monitor/config.json
docker compose run --rm --no-deps monitor init-admin --config /etc/dhcp-monitor/config.json
docker compose up -d --no-build --pull never --wait monitor
~~~

Run `init-admin` for a fresh state directory. Keep the existing account when [upgrading](operations.md#upgrade-an-existing-011-deployment-to-100). Use the same Compose files and environment for every command.

## Export a restricted configuration for the monitor

A read-only mount prevents writes but leaves every readable file on the mount visible to the container. ISC configuration directories can hold OMAPI keys, TSIG secrets and unrelated includes. Use a dedicated host-side inventory export when those files share an input directory.

1. Use a host-side monitor config with the intended source ID, original configuration path and scoped `includeRoots`. Run `node src/cli.js export-config --config /etc/dhcp-monitor/export-source.json --source local` as a separate account with access to the original files. The export only writes its inventory to stdout. It contains IPv4 pool ranges, peer attributes and reservation records, which themselves remain private.
2. Redirect stdout to a new temporary file in a dedicated export directory. Set owner and group so the monitor can read it (for example 0640). Publish it with an atomic rename within that directory after a successful exit. Review warnings before switching. Never redirect the export into the original ISC configuration. Regenerate after ISC configuration changes.
3. Mount only that export directory read-only at `/inputs/config` and set `sources[].config` to the exported filename. Keep the existing source ID, leases, history, explicit pool overrides and state mount. Run `doctor` and compare the reported pool and reservation coverage. The monitor inventory is only suitable for the monitor's parser.

For deployments with an existing TLS proxy, see [the shared-network Compose example and Nginx Proxy Manager setup](reverse-proxy.md).

## Journal history on the host

A DHCP-specific readable syslog file is the simplest history source. For systems with journal-only logging, the optional host exporter runs under a separate account. Grant journal access to this exporter only. The monitor consumes its bounded, atomically replaced JSON snapshot. Review membership in `systemd-journal` because it grants the exporter access beyond one unit even though its command selects one unit.

After native staging, create a system account named `dhcp-monitor-export` with primary group `dhcp-monitor` and a disabled shell. For a container-only install, install `deployment/journal-export.sh` as root-owned code in a fixed host path and point the exporter unit at it.

~~~sh
sudo install -d -o dhcp-monitor-export -g dhcp-monitor -m 0750 /var/lib/dhcp-monitor-export
sudo install -o root -g root -m 0644 deployment/dhcp-monitor-journal.service \
  /etc/systemd/system/dhcp-monitor-journal.service
sudo install -o root -g root -m 0644 deployment/dhcp-monitor-journal.timer \
  /etc/systemd/system/dhcp-monitor-journal.timer
sudoedit /etc/dhcp-monitor/journal.conf
~~~

Set `DHCP_MONITOR_JOURNAL_UNIT=isc-dhcp-server.service` in the environment file, replacing the example with the verified DHCP unit. Make the file root-owned and private. Set the same unit in `sources[].unit` and use `journal-json` with path `/var/lib/dhcp-monitor-export/journal.ndjson` for native, or the corresponding read-only mount path for Compose. Ensure the container running identity can read the group-restricted snapshot without broadening access to the host journal.

~~~sh
sudo systemctl daemon-reload
sudo systemctl start dhcp-monitor-journal.service
sudo systemctl enable --now dhcp-monitor-journal.timer
~~~

Look for a fresh snapshot in diagnostics. The exporter covers the latest 1,200 entries within two hours. Size the collection window for local traffic and verify coverage during bursts. See the [journalctl manual](https://www.freedesktop.org/software/systemd/man/latest/journalctl.html).

### Optional one-time journal backfill

After defining a `journal-json` source with an exact `unit`, an operator with scoped journal access can export a bounded private file before or after first startup. Keep it separate from the live export. For example, choose an appropriate window within the monitor's retention policy.

~~~sh
umask 077
journalctl --quiet --no-pager -u isc-dhcp-server.service --since '7 days ago' -n 10000 \
  -o json --output-fields=MESSAGE,_HOSTNAME,_SYSTEMD_UNIT > journal-backfill.ndjson
~~~

Make the file readable only by the importer under the configured monitor identity. For Compose, place it in the dedicated read-only history mount.

~~~sh
docker compose run --rm --no-deps monitor import-journal \
  --config /etc/dhcp-monitor/config.json --source local \
  --input /inputs/history/journal-backfill.ndjson
~~~

Use the same CLI arguments under the native monitor user for a systemd deployment. The importer accepts files up to 16 MiB and 10,000 lines. It validates the exact unit, timestamp and journal cursor and deduplicates entries against previous imports and live collection without moving the live cursor. The existing retention window, event limit and observation-deletion boundary apply. If the file exceeds the bound, reduce the journal date window or line count. Keep the import private and remove it from the input directory when it is no longer needed.
