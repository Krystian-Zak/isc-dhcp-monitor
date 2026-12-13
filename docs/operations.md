# Operations, upgrades and recovery

## Back up the monitor

Keep a private copy of the active monitor JSON configuration and any operator-provisioned TLS material. Record the app version and container image digest or native archive checksum. The backup command takes a consistent SQLite snapshot, including accounts, session state, events, cursors and notes. Run it as the monitor identity, use a new filename and store copies on a protected backup volume.

~~~sh
sudo -u dhcp-monitor /usr/bin/node /opt/dhcp-monitor/current/src/cli.js \
  backup --config /etc/dhcp-monitor/config.json \
  --output /var/lib/dhcp-monitor/monitor-backup.sqlite3
~~~

Use the same backup command in the Compose container.

~~~sh
docker compose run --rm --no-deps monitor backup --config /etc/dhcp-monitor/config.json \
  --output /var/lib/dhcp-monitor/monitor-backup.sqlite3
~~~

Back up only monitor-owned state and configuration for this procedure. Treat backups and event exports as private. Restoring a backup can restore unexpired sessions captured in it. Run the local password reset after a restore to invalidate those sessions where appropriate.

## Compose upgrade and rollback

1. Keep the prior image, configuration and a verified state backup. Check the changelog and test the new version against a **copy** of the state using an unused port, distinct project name and hostname where possible.
2. Keep the existing Compose project name and absolute host mount paths when switching between release directories. Change `DHCP_MONITOR_VERSION` to the new release and build from its verified tree. For a trusted registry image, pin the release tag or image digest and pull that version. Verify the app version before recreating the service.
3. Recreate only the monitor. When it starts, SQLite applies any supported migration in a transaction.

   ~~~sh
   docker compose config --quiet
   docker compose build --pull monitor
   docker compose run --rm --no-deps monitor --version
   docker compose up -d --no-deps --force-recreate monitor
   docker compose ps
   ~~~

4. Verify health from a trusted TLS client. Sign in, compare recent events and inspect diagnostics. Verify one key view and a test annotation before moving any upstream to the new instance.
5. To roll back, stop the new monitor. Revert the version tag and config and restore the matching pre-upgrade state if the schema changed or compatibility is uncertain. Start the prior version and restore any previous upstream. Keep the failed deployment's state for private troubleshooting.

### Switch an existing Compose deployment to GHCR

1. Use the existing Compose project, environment file and overrides. Record the current image and create a private [state backup](#back-up-the-monitor). Keep the locally built image available for rollback.
2. Set `DHCP_MONITOR_IMAGE=ghcr.io/krystian-zak/isc-dhcp-monitor` and `DHCP_MONITOR_VERSION=1.0.0` in the existing Compose environment file. Keep the project name, source IDs, volume mounts, service UID/GID and HTTPS listener settings. Apply your existing `-p`, `-f` and `--env-file` options consistently to the commands below.

   ~~~sh
   docker compose config --images
   docker compose pull monitor
   docker compose run --rm --no-deps monitor --version
   docker compose run --rm --no-deps monitor doctor --config /etc/dhcp-monitor/config.json
   docker compose up -d --no-deps --force-recreate --no-build --pull never --wait monitor
   docker compose ps monitor
   ~~~

3. Sign in at the existing HTTPS address with the existing account. Check history, failover and a saved device note. To roll back, restore the original image name and tag in the Compose environment file and run the same `up` command. The service uses the current database in both cases.

## Native upgrade and rollback

1. Stage the new archive with `sudo sh deployment/install-native.sh stage`. The previous release remains selected under `/opt/dhcp-monitor/current` until activation.
2. Verify backup integrity, availability of the prior archive and preflight with the new release. For parallel validation, use independent service config, loopback port and state. Review systemd unit changes manually if the installer reports a conflict.
3. Stop only `dhcp-monitor.service`. Activate the new version with `sudo sh deployment/install-native.sh activate VERSION`. Run `sudo systemctl daemon-reload` and then start the monitor service. Verify health, login and source status.
4. To roll back, stop the monitor, select the previous version with the same activation command, and restore the matching configuration and database where needed. Start the previous service. Revert a reverse proxy upstream only if you changed it.

### Restore SQLite state

Stop the monitor and any other command using its database. Move the current `monitor.sqlite3` and any matching `-wal`, `-shm` or `-journal` files into a separate private recovery directory. Install the verified backup as `monitor.sqlite3` with mode 0600 under the dedicated monitor UID/GID and leave no older sidecar next to it. Restore the matching monitor configuration, run `doctor`, then start the compatible monitor release. Keep this recovery directory private.

## Reset the administrator password

Use the local terminal of an authorized operator. Reset immediately revokes all authenticated sessions and leaves the username in place. The command prompts twice with hidden input. Use `init-admin` only before the account exists.

~~~sh
sudo -u dhcp-monitor /usr/bin/node /opt/dhcp-monitor/current/src/cli.js \
  reset-password --config /etc/dhcp-monitor/config.json

docker compose run --rm --no-deps monitor reset-password --config /etc/dhcp-monitor/config.json
~~~

## Retention and deletion

Event rows expire by age and total count. Capacity samples expire by age. Device notes are retained until cleared on their device profiles or by a local observation purge. Deletion frees database pages for reuse and leaves prior backups, filesystem snapshots and DHCP source logs under their own retention policies.

To clear all monitor events, capacity samples and device notes, stop the monitor and run `delete-observations --config FILE` with the same service identity. Confirm by typing `DELETE` at the prompt. The command keeps account credentials and source cursors. The next valid records are collected after startup. Older journal entries with known timestamps are excluded by the recorded purge boundary.

## Uninstall

- **Compose:** `docker compose down` removes the service and its project network. The host bind directories, state, config and images remain available for recovery.
- **Native:** Stop and disable `dhcp-monitor.service` and, if installed, `dhcp-monitor-journal.timer` and its exporter service. Remove the reviewed monitor unit files from `/etc/systemd/system` and run `systemctl daemon-reload`. Remove the monitor version directories under `/opt/dhcp-monitor` only after confirming the installation paths and backups. Retain the monitor config, state and exporter output directories by default. Purge these separately only when you have reviewed the exact paths and no rollback is required.

## Troubleshooting

| What you see | Check |
| --- | --- |
| Setup screen or locked account | Point the CLI at the same config and state directory as the service. Run `init-admin` or `reset-password` as the account that owns the state. |
| Port already in use | Run `doctor --probe-port` before launch. Pick another port and update browser Host allowlists, Compose publication and proxy settings together. |
| HTTP 403, 404 or 502 through a proxy | Verify external Host, exact upstream peer address, forwarded scheme, origin, root path, TLS and listener liveness. Check for any inherited forwarding headers. |
| Readable by shell but unavailable in monitor | Test the actual service UID/GID, directory traversal, systemd `ProtectHome` and container paths. Verify after rotation. |
| `EACCES` during startup or preflight | Run `doctor` using the service's configured UID/GID. Its resource labels identify the web asset, locale directory, TLS file, state or DHCP input without printing private paths. Keep the state directory and database owner-only. |
| Empty or delayed history | Confirm source format, exporter unit filter, collector status, known timestamps, retention and current date range. An empty view and an unavailable source have different statuses. |
| Unexpected counts | Look for overlap, unreadable includes, unavailable leases, unsupported range syntax, expired timestamps or intentional duplicate reservations. Compare explicit pool overrides if needed. |
| Container certificate fails validation | Verify both the hostname or IP SAN used by the browser and the local CA trust chain. The internal health check uses a local socket and does not validate client trust. |
