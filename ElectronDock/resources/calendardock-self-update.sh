#!/bin/bash
# CalendarDock — kiosk self-update
# Invoked from the running app via:
#   sudo /usr/local/bin/calendardock-self-update <path-to-deb>
#
# The kiosk user is granted NOPASSWD sudo for this helper with exactly one
# argument, /var/lib/calendardock/spool/update.deb (see kiosk-bootstrap.sh).
# The rule has no wildcard because sudo-rs (the sudo on Ubuntu 25.10 and
# later) rejects wildcards in command arguments.
#
# The app downloads the package and its detached signature (at
# <path-to-deb>.sig) to that spool path, which lives
# in a directory owned by the kiosk user. Kiosks that have not re-run the
# bootstrap still download into a private directory under /tmp, so a
# /tmp path is accepted too. This script runs as root, so it never trusts
# those files in place:
# it copies them into a root-owned working directory and does every check
# and the install against that copy.
#
# Exit codes:
#   1  missing or unusable .deb path
#   2  .deb path is neither the spool path nor under /tmp
#   3  signature required but missing
#   4  signature did not verify
#   5  wrong package name, or a downgrade
#   6  package larger than the accepted cap
#   7  no update keyring installed

set -uo pipefail

DEB="${1:-}"

# Trust anchor. Root-owned, mode 0644, in a root-owned 0755 directory, so the
# kiosk user cannot add a key of its own. A package is installed only when its
# detached signature verifies against a key in this file. When the file is
# absent or empty there is nothing to verify against, so nothing is installed
# (exit 7). There is deliberately no switch to skip the check: this script runs
# as root on behalf of the kiosk user, and a switch that user could flip would
# undo it.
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

# Accept only the fixed spool path, or (legacy, for kiosks whose sudoers rule
# still allows it) a path under /tmp. Refuse anything else.
case "$DEB" in
  /var/lib/calendardock/spool/update.deb) ;;
  /tmp/*) ;;
  *)
    echo "ERROR: refusing to install .deb that is not /var/lib/calendardock/spool/update.deb or under /tmp: $DEB" >&2
    exit 2
    ;;
esac

# ── Prepare and verify (skipped on the post-install re-exec, see below) ───────
# When this script re-executes into a newer copy of itself, the package has
# already been installed by the first run. The second run only finishes the
# restart phase, so it must not verify or install again.
if [ "${CALENDARDOCK_HELPER_REEXEC:-}" != "1" ]; then

  # No keyring, no install: without a trust anchor no package can be verified,
  # whatever it is, so say so before touching anything.
  if [ ! -f "$KEYRING" ] || [ ! -s "$KEYRING" ]; then
    echo "ERROR: no update keyring is installed at $KEYRING, so this update" >&2
    echo "       cannot be verified and will not be installed. Install the keyring" >&2
    echo "       as described in the 'Signed updates' section of" >&2
    echo "       ElectronDock/resources/KIOSK_SETUP.md in the project repository." >&2
    exit 7
  fi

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

  echo "Verifying package signature..."
  verify_deb_signature "$KEYRING" "$WORK/update.deb" "$WORK/update.deb.sig" "$WORK/gnupg"
  VERIFY_RC=$?
  if [ "$VERIFY_RC" -ne 0 ]; then
    exit "$VERIFY_RC"
  fi
  echo "Signature OK."

  # Package identity and downgrade guard. A good signature says who built the
  # package, not that it is this app or newer than what is installed.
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

# And the Wyze bridge helper, the same way. The app calls this with sudo to
# start, stop and inspect the bridge container, so that the kiosk user does
# not need direct access to the Docker daemon socket. The matching sudoers
# entries are written once by kiosk-bootstrap.sh; this per-update helper
# never touches /etc/sudoers.d, for the reason given above.
SHIPPED_WYZEHELPER="/opt/CalendarDock/resources/calendardock-wyze-bridge.sh"
WYZEHELPER_PATH="/usr/local/bin/calendardock-wyze-bridge"
if [ -f "$SHIPPED_WYZEHELPER" ] && ! cmp -s "$SHIPPED_WYZEHELPER" "$WYZEHELPER_PATH" 2>/dev/null; then
  echo "Installing Wyze bridge helper → $WYZEHELPER_PATH"
  cp "$SHIPPED_WYZEHELPER" "$WYZEHELPER_PATH"
  chmod 755 "$WYZEHELPER_PATH"
  chown root:root "$WYZEHELPER_PATH"
fi

# And the GDM auto-login guard, but only where kiosk-bootstrap.sh already
# installed it. A kiosk that opted out (CALENDARDOCK_NO_AUTOLOGIN=1) or that
# has not re-run the bootstrap since the guard was added has no installed
# copy, and an update must not switch the guard on for it.
SHIPPED_AUTOLOGIN="/opt/CalendarDock/resources/calendardock-ensure-autologin.sh"
AUTOLOGIN_PATH="/usr/local/sbin/calendardock-ensure-autologin"
if [ -f "$SHIPPED_AUTOLOGIN" ] && [ -f "$AUTOLOGIN_PATH" ] \
   && ! cmp -s "$SHIPPED_AUTOLOGIN" "$AUTOLOGIN_PATH" 2>/dev/null; then
  echo "Installing auto-login guard → $AUTOLOGIN_PATH"
  cp "$SHIPPED_AUTOLOGIN" "$AUTOLOGIN_PATH"
  chmod 755 "$AUTOLOGIN_PATH"
  chown root:root "$AUTOLOGIN_PATH"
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
