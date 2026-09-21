#!/bin/bash
# CalendarDock — minimal kiosk bootstrap (run as root via sudo)
#
# Does the bare minimum to get the kiosk running with the in-app
# updater. Skips the deploy-user / SSH-hardening pieces from the
# original setup-kiosk.sh — those are obsolete now that the kiosk
# pulls its own updates from GitHub Releases.
#
# Usage:
#   sudo bash kiosk-bootstrap.sh

set -euo pipefail

if [ "$EUID" -ne 0 ]; then
  echo "ERROR: must run as root (sudo bash $0)" >&2
  exit 1
fi

APP_PATH="/opt/CalendarDock/calendardock"
GH_REPO="alakaii/CalendarDock"

# App runs as the autologin user — defaults to the lowest-UID human user (>=1000)
# Override with KIOSK_USER=<name> if you want a different account.
KIOSK_USER="${KIOSK_USER:-$(getent passwd | awk -F: '$3 >= 1000 && $3 < 65534 { print $1; exit }')}"
if [ -z "$KIOSK_USER" ]; then
  echo "ERROR: could not detect a kiosk user. Set KIOSK_USER=<name> and re-run." >&2
  exit 1
fi
KIOSK_UID=$(id -u "$KIOSK_USER")

echo "==> Installing system dependencies..."
apt-get update -qq
apt-get install -y --no-install-recommends ffmpeg curl ca-certificates jq

echo "==> Using kiosk user: $KIOSK_USER (uid $KIOSK_UID)"

# ── Docker access for the Wyze bridge ─────────────────────────────────────────
# The Wyze Bridge runs in a Docker container the app launches via the docker
# CLI. The CLI talks to /var/run/docker.sock which is owned by root:docker, so
# the kiosk user has to be in the `docker` group to issue any commands. We
# only add to a group that already exists — installing Docker itself is left
# to the operator, since not every kiosk needs Wyze.
if getent group docker >/dev/null && ! id -nG "$KIOSK_USER" | grep -qw docker; then
  echo "==> Adding $KIOSK_USER to docker group (Wyze bridge access)..."
  usermod -aG docker "$KIOSK_USER"
fi

# ── Disable screensaver / DPMS for kiosk user ─────────────────────────────────
echo "==> Disabling screensaver / DPMS for $KIOSK_USER..."
sudo -u "$KIOSK_USER" mkdir -p "/home/$KIOSK_USER/.config/autostart"
cat > "/home/$KIOSK_USER/.config/autostart/disable-screensaver.desktop" << 'EOF'
[Desktop Entry]
Type=Application
Name=Disable Screensaver
Exec=bash -c 'xset s off && xset -dpms && xset s noblank'
Hidden=false
NoDisplay=false
X-GNOME-Autostart-enabled=true
EOF
chown -R "$KIOSK_USER:$KIOSK_USER" "/home/$KIOSK_USER/.config"

# ── Self-update helper ────────────────────────────────────────────────────────
echo "==> Installing self-update helper..."
cat > /usr/local/bin/calendardock-self-update << 'HELPER'
#!/bin/bash
# CalendarDock — kiosk self-update
# Invoked from the running app via:
#   sudo /usr/local/bin/calendardock-self-update <path-to-deb>
#
# The kiosk user is granted NOPASSWD sudo for this exact path
# (see setup-kiosk.sh).
#
# The app downloads the package (and, when the release carries one, a
# detached signature at <path-to-deb>.sig) into a private directory under
# /tmp. This script runs as root, so it never trusts those files in place:
# it copies them into a root-owned working directory and does every check
# and the install against that copy.
#
# Exit codes:
#   1  missing or unusable .deb path
#   2  .deb path outside /tmp
#   3  signature required but missing
#   4  signature did not verify
#   5  wrong package name, or a downgrade
#   6  package larger than the accepted cap

set -uo pipefail

DEB="${1:-}"

# Trust anchor. Root-owned, mode 0644, in a root-owned 0755 directory, so the
# kiosk user cannot add a key of its own. When this file is absent the kiosk
# has not been given a key yet and updates install unverified (with a warning)
# so that existing kiosks keep working.
KEYRING="/etc/calendardock/update-keyring.gpg"

# electron-builder derives the Debian package name from the "name" field in
# ElectronDock/package.json. No linux.packageName / deb.packageName override
# is set, so it is this.
PACKAGE_NAME="calendardock"

# Our .deb is around 100 MB. Anything far past that is not one of ours.
MAX_DEB_BYTES=$((600 * 1024 * 1024))

WORK=""
cleanup_work() {
  if [ -n "$WORK" ] && [ -d "$WORK" ]; then
    rm -rf "$WORK"
  fi
}
trap cleanup_work EXIT

# Verify a detached OpenPGP signature over a package.
#   verify_deb_signature <keyring> <deb> <sig> <gnupghome>
# Returns 0 when the signature is good, 3 when there is no signature to
# check, 4 when verification fails for any reason.
#
# gpgv is part of the Debian/Ubuntu base system (apt depends on it), so this
# needs nothing installed on the kiosk. gpgv treats a --keyring argument with
# no slash in it as relative to its home directory, so the caller always
# passes an absolute path. GNUPGHOME points at a fresh empty directory so no
# user configuration, keyring or trustdb is consulted.
verify_deb_signature() {
  keyring="$1"
  deb="$2"
  sig="$3"
  gnupghome="$4"

  if [ ! -s "$sig" ]; then
    echo "ERROR: this release has no detached signature; refusing to install." >&2
    return 3
  fi
  if [ ! -s "$keyring" ]; then
    echo "ERROR: keyring $keyring is missing or empty." >&2
    return 4
  fi

  mkdir -p "$gnupghome" || return 4
  chmod 700 "$gnupghome" || return 4

  if GNUPGHOME="$gnupghome" gpgv --keyring "$keyring" "$sig" "$deb"; then
    return 0
  fi

  echo "ERROR: signature does not verify against $keyring; refusing to install." >&2
  return 4
}

if [ -z "$DEB" ]; then
  echo "ERROR: missing or invalid .deb path: '$DEB'" >&2
  exit 1
fi

# Refuse anything outside /tmp — the app always downloads to /tmp.
case "$DEB" in
  /tmp/*) ;;
  *)
    echo "ERROR: refusing to install .deb outside /tmp: $DEB" >&2
    exit 2
    ;;
esac

# ── Prepare and verify (skipped on the post-install re-exec, see below) ───────
# When this script re-executes into a newer copy of itself, the package has
# already been installed by the first run. The second run only finishes the
# restart phase, so it must not verify or install again.
if [ "${CALENDARDOCK_HELPER_REEXEC:-}" != "1" ]; then

  if [ ! -f "$DEB" ]; then
    echo "ERROR: missing or invalid .deb path: '$DEB'" >&2
    exit 1
  fi

  DEB_SIZE=$(stat -c %s "$DEB" 2>/dev/null || echo 0)
  if [ "$DEB_SIZE" -le 0 ] || [ "$DEB_SIZE" -gt "$MAX_DEB_BYTES" ]; then
    echo "ERROR: package size $DEB_SIZE is empty or over the ${MAX_DEB_BYTES}-byte cap." >&2
    exit 6
  fi

  # Private root-owned working directory. /var/tmp is on disk, so a package
  # of around 100 MB does not compete with RAM the way it would on the /run
  # tmpfs of a small kiosk PC; /run is the fallback if /var/tmp is unusable.
  WORK=$(mktemp -d /var/tmp/calendardock-update.XXXXXX 2>/dev/null) \
    || WORK=$(mktemp -d /run/calendardock-update.XXXXXX)
  if [ -z "$WORK" ] || [ ! -d "$WORK" ]; then
    echo "ERROR: could not create a working directory." >&2
    exit 1
  fi
  chmod 700 "$WORK"

  # Copy the bytes once into the root-owned directory. The source path and
  # its parent belong to the kiosk user, so it may be a symlink or may be
  # replaced between two reads. `[ -f ]` above follows symlinks, which is
  # fine here: nothing downstream reads the source again, and the copy is
  # what gets verified and installed. From this point on only $WORK is used.
  if ! cat "$DEB" > "$WORK/update.deb"; then
    echo "ERROR: could not read package at $DEB" >&2
    exit 1
  fi
  if [ -f "$DEB.sig" ]; then
    cat "$DEB.sig" > "$WORK/update.deb.sig" 2>/dev/null || true
  fi

  if [ -f "$KEYRING" ]; then
    echo "Verifying package signature..."
    verify_deb_signature "$KEYRING" "$WORK/update.deb" "$WORK/update.deb.sig" "$WORK/gnupg"
    VERIFY_RC=$?
    if [ "$VERIFY_RC" -ne 0 ]; then
      exit "$VERIFY_RC"
    fi
    echo "Signature OK."
  else
    echo "WARNING: $KEYRING is not present, so this update is being installed" >&2
    echo "         without verifying who built it. To turn verification on, install" >&2
    echo "         an update keyring: see the 'Signed updates' section of" >&2
    echo "         /opt/CalendarDock/resources/KIOSK_SETUP.md" >&2
  fi

  # Package identity and downgrade guard. Cheap, and useful even with no
  # keyring installed, so it always runs.
  PKG_FIELDS=$(dpkg-deb -f "$WORK/update.deb" Package Version 2>/dev/null)
  NEW_PKG=$(echo "$PKG_FIELDS" | awk -F': ' '/^Package:/ { print $2 }')
  NEW_VER=$(echo "$PKG_FIELDS" | awk -F': ' '/^Version:/ { print $2 }')
  if [ "$NEW_PKG" != "$PACKAGE_NAME" ]; then
    echo "ERROR: package is '$NEW_PKG', expected '$PACKAGE_NAME'." >&2
    exit 5
  fi
  INSTALLED_VER=$(dpkg-query -W -f='${Version}' "$PACKAGE_NAME" 2>/dev/null || true)
  if [ -n "$INSTALLED_VER" ] && [ -n "$NEW_VER" ] \
     && dpkg --compare-versions "$NEW_VER" lt "$INSTALLED_VER"; then
    echo "ERROR: refusing to move from $INSTALLED_VER back to $NEW_VER." >&2
    exit 5
  fi

  echo "Installing $DEB ($NEW_PKG $NEW_VER)..."
  dpkg -i "$WORK/update.deb"
fi

# Re-assert chrome-sandbox SUID after every install — package post-install
# isn't reliable on Ubuntu and Electron crashes without it.
if [ -f /opt/CalendarDock/chrome-sandbox ]; then
  chown root:root /opt/CalendarDock/chrome-sandbox
  chmod 4755     /opt/CalendarDock/chrome-sandbox
fi

# ── Self-propagate improvements to this helper script ────────────────────────
# /usr/local/bin/calendardock-self-update lives outside the deb's file list,
# so an updated helper inside the freshly-installed package never reaches its
# install location on its own. Re-exec into the shipped copy when it differs
# from what's running, so future fixes to the restart logic propagate the
# moment a new build lands. The re-exec'd run skips verify + install (the
# package is already on disk) and only finishes the restart phase.
SHIPPED_HELPER="/opt/CalendarDock/resources/calendardock-self-update.sh"
SELF_PATH="/usr/local/bin/calendardock-self-update"
if [ "${CALENDARDOCK_HELPER_REEXEC:-}" != "1" ] && [ -f "$SHIPPED_HELPER" ] \
   && ! cmp -s "$SHIPPED_HELPER" "$SELF_PATH" 2>/dev/null; then
  echo "Helper script changed — copying $SHIPPED_HELPER → $SELF_PATH"
  cp "$SHIPPED_HELPER" "$SELF_PATH"
  chmod 755         "$SELF_PATH"
  chown root:root   "$SELF_PATH"
  echo "Re-executing into updated helper for the restart phase..."
  # exec replaces this process, so the EXIT trap never fires: drop the
  # working directory here instead of leaking it.
  cleanup_work
  WORK=""
  CALENDARDOCK_HELPER_REEXEC=1 exec "$SELF_PATH" "$DEB"
fi

# Also deploy the Wayland display-power helper alongside the self-update
# binary. The app calls this with sudo to drive /sys/class/backlight/ when
# the kiosk should sleep — xset dpms doesn't work on Wayland.
#
# We deliberately do NOT touch /etc/sudoers.d/ from this per-update helper.
# A bad rewrite here would break NOPASSWD for ALL future updates and is
# only fixable with manual sudo. The sudoers rule is set up once by
# kiosk-bootstrap.sh and left alone after that. Existing kiosks that
# bootstrapped before display-power existed need a one-time manual sudoers
# update (or a fresh kiosk-bootstrap run) — see release notes.
SHIPPED_DPHELPER="/opt/CalendarDock/resources/calendardock-display-power.sh"
DPHELPER_PATH="/usr/local/bin/calendardock-display-power"
if [ -f "$SHIPPED_DPHELPER" ] && ! cmp -s "$SHIPPED_DPHELPER" "$DPHELPER_PATH" 2>/dev/null; then
  echo "Installing display-power helper → $DPHELPER_PATH"
  cp "$SHIPPED_DPHELPER" "$DPHELPER_PATH"
  chmod 755 "$DPHELPER_PATH"
  chown root:root "$DPHELPER_PATH"
fi

echo "Cleaning up..."
rm -f "$DEB" "$DEB.sig"

# We can't `systemctl stop calendardock` directly from this script: the app
# spawned us (via sudo), so we live inside calendardock's cgroup. Stopping
# the unit sends SIGTERM to that whole cgroup — including this script —
# which kills us before we can start the service back up.
#
# Workaround: hand the stop/start dance to a transient systemd unit.
# --no-block returns immediately so this helper exits cleanly and the IPC
# call back in the app resolves; the transient unit lives in its own
# scope, so the subsequent `systemctl stop` doesn't take it out.
echo "Scheduling restart via systemd-run..."
systemd-run \
  --collect \
  --no-block \
  --unit=calendardock-self-restart.service \
  --description='Stop, kill orphans, then start calendardock after self-update' \
  /bin/bash -c '
    # Tag everything we log so journalctl -t calendardock-self-restart shows
    # the full timeline for post-mortems if a restart silently fails.
    log() { logger -t calendardock-self-restart "$*"; echo "$*"; }

    # Brief grace so the helper exits and the app IPC promise resolves first.
    sleep 1

    # KillMode=control-group (the systemd default) sends SIGTERM to the whole
    # unit cgroup, then SIGKILL after TimeoutStopSec — so children die too.
    log "Stopping calendardock unit"
    systemctl stop calendardock || log "stop returned non-zero (already stopped?)"

    # Belt: catch any Electron orphan that escaped the cgroup (re-parented to
    # PID 1 before SIGTERM caught up). Anchor with ^ so the regex only matches
    # processes whose command line *starts* with the calendardock binary path
    # — NOT this bash script (whose full command line contains the literal
    # string `/opt/CalendarDock/calendardock` as a pkill argument and would
    # otherwise have its own pkill SIGKILL its own parent shell).
    pkill -9 -f ^/opt/CalendarDock/calendardock 2>/dev/null || true

    # Wait for the listening ports to actually be free. The previous fixed
    # `sleep 1` was a guess; on Wayland kiosks Electron'\''s utility
    # subprocesses sometimes release sockets a beat after the main process
    # has exited, and the new instance hits EADDRINUSE.
    log "Waiting for ports 54321/54322 to drain"
    for i in $(seq 1 40); do
      if ! ss -tln 2>/dev/null | grep -qE ":(54321|54322)[[:space:]]"; then
        log "Ports clear after ${i} polls (~$((i * 250))ms)"
        break
      fi
      sleep 0.25
      [ "$i" = 40 ] && log "WARN ports still bound after 10s; starting anyway"
    done

    log "Starting calendardock unit"
    if systemctl start calendardock; then
      log "First start succeeded"
    else
      log "First start failed; retrying once after 2s"
      sleep 2
      if systemctl start calendardock; then
        log "Retry start succeeded"
      else
        log "ERROR Both start attempts failed; relying on RestartSec=5"
      fi
    fi
  '

echo "Done — restart scheduled (logs: journalctl -t calendardock-self-restart)."
HELPER
chmod 755 /usr/local/bin/calendardock-self-update
chown root:root /usr/local/bin/calendardock-self-update

# ── Update signing keyring ────────────────────────────────────────────────────
# The helper verifies each package against /etc/calendardock/update-keyring.gpg
# when that file exists. This bootstrap is usually run as
# `curl ... | sudo bash`, so there is no script directory to look next to:
# point CALENDARDOCK_UPDATE_KEYRING at an exported public keyring to install it
# here, or install it separately afterwards with
#   sudo install -D -m 0644 update-keyring.gpg /etc/calendardock/update-keyring.gpg
echo "==> Configuring update keyring..."
install -d -o root -g root -m 0755 /etc/calendardock
KEYRING_SRC=""
if [ -n "${CALENDARDOCK_UPDATE_KEYRING:-}" ] && [ -r "${CALENDARDOCK_UPDATE_KEYRING}" ]; then
  KEYRING_SRC="${CALENDARDOCK_UPDATE_KEYRING}"
elif [ -r "$(dirname "$0")/update-keyring.gpg" ]; then
  KEYRING_SRC="$(dirname "$0")/update-keyring.gpg"
fi
if [ -n "$KEYRING_SRC" ]; then
  install -o root -g root -m 0644 "$KEYRING_SRC" /etc/calendardock/update-keyring.gpg
  echo "    Installed update keyring from $KEYRING_SRC"
  echo "    Updates will only install if signed by a key in that keyring."
elif [ -f /etc/calendardock/update-keyring.gpg ]; then
  echo "    Existing keyring kept at /etc/calendardock/update-keyring.gpg"
else
  echo "    No update keyring installed: updates will install unverified."
  echo "    See the 'Signed updates' section of KIOSK_SETUP.md to enable verification."
fi

# ── Sudoers rule: kiosk user can run ONLY the helpers, no password ────────────
SUDOERS_KIOSK="/etc/sudoers.d/calendardock-kiosk-update"
cat > "$SUDOERS_KIOSK" << EOF
$KIOSK_USER ALL=(root) NOPASSWD: /usr/local/bin/calendardock-self-update /tmp/*.deb, /usr/local/bin/calendardock-display-power on, /usr/local/bin/calendardock-display-power off
EOF
chmod 440 "$SUDOERS_KIOSK"

# ── Systemd service ───────────────────────────────────────────────────────────
echo "==> Installing systemd service..."
cat > /etc/systemd/system/calendardock.service << EOF
[Unit]
Description=CalendarDock Kiosk
After=graphical.target network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$KIOSK_USER
Environment=XDG_RUNTIME_DIR=/run/user/$KIOSK_UID
Environment=WAYLAND_DISPLAY=wayland-0
Environment=DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$KIOSK_UID/bus
Environment=HOME=/home/$KIOSK_USER
WorkingDirectory=/home/$KIOSK_USER
# gnome-libsecret (NOT basic): with basic, Electron safeStorage reports
# encryption unavailable unless the app opts into plaintext, so OAuth tokens
# never decrypt under systemd. Requires the login keyring to auto-unlock
# (blank keyring password) since GDM autologin can't unlock it.
ExecStart=$APP_PATH --ozone-platform=wayland --enable-features=UseOzonePlatform --password-store=gnome-libsecret
Restart=on-failure
RestartSec=5

[Install]
WantedBy=graphical.target
EOF
systemctl daemon-reload
systemctl enable calendardock.service

# ── Disable unattended-upgrades (no surprise reboots) ─────────────────────────
echo "==> Disabling unattended-upgrades..."
systemctl disable --now unattended-upgrades 2>/dev/null || true

# ── Download + install latest .deb from GitHub Releases ───────────────────────
# Use /releases (not /releases/latest) so pre-release tags are included.
echo "==> Fetching latest CalendarDock release..."
RELEASES_JSON=$(curl -fsSL "https://api.github.com/repos/$GH_REPO/releases?per_page=10")
DEB_URL=$(echo "$RELEASES_JSON" | jq -r '[.[] | select(.draft==false) | .assets[] | select(.name | endswith(".deb"))][0].browser_download_url')
TAG=$(echo "$RELEASES_JSON" | jq -r '[.[] | select(.draft==false and (.assets | map(.name | endswith(".deb")) | any))][0].tag_name')

if [ -z "$DEB_URL" ] || [ "$DEB_URL" = "null" ]; then
  echo "ERROR: no .deb asset found in latest release" >&2
  exit 1
fi

echo "    Latest: $TAG"
echo "    URL:    $DEB_URL"
echo "==> Downloading..."
curl -fsSL -o /tmp/calendardock-bootstrap.deb "$DEB_URL"

echo "==> Installing..."
dpkg -i /tmp/calendardock-bootstrap.deb || apt-get install -f -y
rm -f /tmp/calendardock-bootstrap.deb

# Electron's chrome-sandbox needs SUID root or the app crashes with
# "FATAL:setuid_sandbox_host.cc". electron-builder usually sets this in
# its post-install script, but it doesn't always stick on Ubuntu — fix it
# defensively here.
if [ -f /opt/CalendarDock/chrome-sandbox ]; then
  chown root:root /opt/CalendarDock/chrome-sandbox
  chmod 4755     /opt/CalendarDock/chrome-sandbox
fi

# ── Verify install path ───────────────────────────────────────────────────────
if [ ! -x "$APP_PATH" ]; then
  echo "WARNING: expected $APP_PATH not found. Searching..."
  ACTUAL=$(find /opt -maxdepth 3 -type f -name calendardock -executable 2>/dev/null | head -1)
  if [ -n "$ACTUAL" ] && [ "$ACTUAL" != "$APP_PATH" ]; then
    echo "    Found at: $ACTUAL — patching service ExecStart"
    sed -i "s|^ExecStart=.*|ExecStart=$ACTUAL|" /etc/systemd/system/calendardock.service
    systemctl daemon-reload
  fi
fi

# ── Start the service ─────────────────────────────────────────────────────────
echo "==> Starting CalendarDock..."
systemctl restart calendardock
sleep 2
systemctl --no-pager --lines=10 status calendardock || true

echo ""
echo "╔══════════════════════════════════════════════════════╗"
echo "║  CalendarDock bootstrap complete!                    ║"
echo "╠══════════════════════════════════════════════════════╣"
echo "║  Installed: $TAG"
echo "║  Logs:      journalctl -u calendardock -f            ║"
echo "║  Restart:   sudo systemctl restart calendardock      ║"
echo "╠══════════════════════════════════════════════════════╣"
echo "║  Future updates: Settings → Updates → Check Now      ║"
echo "╚══════════════════════════════════════════════════════╝"
