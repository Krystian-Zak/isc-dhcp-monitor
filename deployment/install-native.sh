#!/bin/sh
set -eu

prefix=/opt/dhcp-monitor
unit=/etc/systemd/system/dhcp-monitor.service
release=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)

fail() { printf '%s\n' "$*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || fail "Run release staging or activation with sudo."

case "${1:-}" in
  stage)
    [ "$#" -eq 1 ] || fail "Usage: sh deployment/install-native.sh stage"
    [ -x /usr/bin/node ] || fail "Install a supported Node 24 LTS runtime at /usr/bin/node."
    /usr/bin/node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major === 24 && minor >= 24 ? 0 : 1)' ||
      fail "Node 24.24+ within the Node 24 LTS line is required."
    version=$(/usr/bin/node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version' "$release/package.json")
    printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$' || fail "Invalid release version."
    id dhcp-monitor >/dev/null 2>&1 || fail "Create the dedicated dhcp-monitor service account first."
    [ ! -L "$prefix" ] && [ ! -L "$prefix/releases" ] || fail "Review installation directory symlinks."
    install -d -o root -g root -m 0755 "$prefix" "$prefix/releases"
    [ ! -L "$prefix/releases/$version" ] || fail "Release path must not be a symlink."
    if [ ! -f "$prefix/releases/$version/.complete" ]; then
      [ ! -e "$prefix/releases/$version" ] || fail "Release path already exists. Review the partial directory."
      staged=$(mktemp -d "$prefix/releases/.staged.XXXXXX")
      chmod 0755 "$staged"
      for directory in src public public/locales scripts deployment; do
        install -d -o root -g root -m 0755 "$staged/$directory"
      done
      install -o root -g root -m 0644 "$release/package.json" "$release/LICENSE" "$release/THIRD_PARTY_NOTICES.md" "$staged/"
      for file in "$release"/src/*.js; do install -o root -g root -m 0644 "$file" "$staged/src/"; done
      for file in "$release"/public/*.js "$release"/public/*.html "$release"/public/*.css "$release"/public/*.svg; do
        install -o root -g root -m 0644 "$file" "$staged/public/"
      done
      for file in "$release"/public/locales/*.json; do install -o root -g root -m 0644 "$file" "$staged/public/locales/"; done
      install -o root -g root -m 0644 "$release/scripts/healthcheck.js" "$staged/scripts/"
      install -o root -g root -m 0644 "$release/deployment/dhcp-monitor.service" "$staged/deployment/"
      install -o root -g root -m 0644 "$release/deployment/journal-export.sh" "$staged/deployment/"
      : > "$staged/.complete"
      mv -T -- "$staged" "$prefix/releases/$version"
    fi
    printf 'Release %s staged at %s/releases/%s\n' "$version" "$prefix" "$version"
    ;;
  activate)
    [ "$#" -eq 2 ] || fail "Usage: sh deployment/install-native.sh activate VERSION"
    version=$2
    printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$' || fail "Invalid release version."
    [ -f "$prefix/releases/$version/.complete" ] || fail "Stage this release first."
    [ ! -e "$prefix/current" ] || [ -L "$prefix/current" ] || fail "Current path is not a symlink."
    [ ! -L "$unit" ] || fail "Review the existing systemd unit symlink."
    if [ -e "$unit" ]; then
      [ -f "$unit" ] && cmp -s "$unit" "$prefix/releases/$version/deployment/dhcp-monitor.service" ||
        fail "Existing unit differs. Review and apply unit changes manually."
    else
      install -o root -g root -m 0644 "$prefix/releases/$version/deployment/dhcp-monitor.service" "$unit"
    fi
    switch=$(mktemp -d "$prefix/.switch.XXXXXX")
    ln -s "$prefix/releases/$version" "$switch/current"
    mv -Tf -- "$switch/current" "$prefix/current"
    rmdir "$switch"
    printf 'Release %s selected. Run systemctl daemon-reload before starting the monitor.\n' "$version"
    ;;
  *) fail "Usage: sh deployment/install-native.sh stage | activate VERSION" ;;
esac
