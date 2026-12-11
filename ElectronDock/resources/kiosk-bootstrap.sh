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
#
# Environment switches (all optional):
#   KIOSK_USER=<name>                  account the app runs as (default: lowest-UID human user)
#   CALENDARDOCK_UPDATE_KEYRING=<path> install this public keyring for signed updates
#   CALENDARDOCK_ENABLE_FIREWALL=1     set up ufw (deny incoming, allow SSH)
#   CALENDARDOCK_NO_AUTOLOGIN=1        do not install the GDM auto-login guard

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
HELPER
chmod 755 /usr/local/bin/calendardock-self-update
chown root:root /usr/local/bin/calendardock-self-update

# ── Wyze bridge helper ────────────────────────────────────────────────────────
# The bridge runs in a Docker container. Talking to the Docker daemon socket
# is equivalent to root on the host, so the kiosk user is not given that
# access: it drives the container through this root-owned helper instead,
# with one NOPASSWD sudoers entry per fixed subcommand (below).
#
# Prefer the copy shipped in the installed package when there is one; on a
# first bootstrap the package is not on disk yet, so fall back to the copy
# embedded here. calendardock-self-update refreshes it after every update.
echo "==> Installing Wyze bridge helper..."
WYZE_HELPER_PATH="/usr/local/bin/calendardock-wyze-bridge"
SHIPPED_WYZE_HELPER="/opt/CalendarDock/resources/calendardock-wyze-bridge.sh"
if [ -f "$SHIPPED_WYZE_HELPER" ]; then
  cp "$SHIPPED_WYZE_HELPER" "$WYZE_HELPER_PATH"
else
  cat > "$WYZE_HELPER_PATH" << 'WYZEHELPER'
#!/bin/bash
# CalendarDock kiosk helper for the Wyze bridge container.
#
# Invoked from the running app (which is non-root) via:
#   sudo /usr/local/bin/calendardock-wyze-bridge status
#   sudo /usr/local/bin/calendardock-wyze-bridge bindings-ok
#   sudo /usr/local/bin/calendardock-wyze-bridge start /var/lib/calendardock/spool/bridge.env
#   sudo /usr/local/bin/calendardock-wyze-bridge stop
#   sudo /usr/local/bin/calendardock-wyze-bridge remove
#
# The kiosk user is granted NOPASSWD sudo for exactly those five forms
# (see /etc/sudoers.d/calendardock-kiosk-update). The rule names the env
# file path in full, with no wildcard, because sudo-rs (the sudo on Ubuntu
# 25.10 and later) rejects wildcards in command arguments. `start` also
# still accepts the older /tmp/<dir>/bridge.env form, for kiosks on classic
# sudo that have not re-run the bootstrap. Talking to the Docker
# daemon socket is equivalent to full control of the host, so the kiosk
# user is not in the `docker` group; it drives the container through this
# script instead, which accepts one fixed word per operation and builds
# every docker command line from the constants below.
#
# The container name, image, ports and flags are constants here. No
# argument from the caller is ever placed in a docker flag position; the
# only value the caller supplies is the path of an env file, and that file
# is validated key by key before root hands it to docker.
#
# Exit codes:
#   1  usage: missing or unknown subcommand
#   2  env file path not accepted
#   3  env file rejected (too large, or an unexpected line)
#   4  docker is unavailable
#   5  a docker command failed

set -uo pipefail

CONTAINER="wyze-bridge"
IMAGE="mrlt8/wyze-bridge:latest"

# The bridge is reachable from this machine only; nothing on the LAN should
# be able to pull the camera streams off a kiosk.
PORT_BINDINGS=("-p" "127.0.0.1:8554:8554" "-p" "127.0.0.1:8888:8888")

# The env file is four short KEY=VALUE lines. Anything near this cap is not
# one of ours.
MAX_ENV_BYTES=$((64 * 1024))

# The bridge image reads a long list of environment variables. Only these
# four are credentials the app owns, so only these four are accepted: the
# caller must not be able to reconfigure the container through its env file.
ENV_KEYS="WYZE_EMAIL WYZE_PASSWORD API_ID API_KEY"

DOCKER=""
if [ -x /usr/bin/docker ]; then
  DOCKER="/usr/bin/docker"
else
  DOCKER="$(command -v docker 2>/dev/null || true)"
fi

WORK=""
cleanup_work() {
  if [ -n "$WORK" ] && [ -d "$WORK" ]; then
    rm -rf "$WORK"
  fi
}
trap cleanup_work EXIT

usage() {
  echo "Usage: $(basename "$0") status|bindings-ok|start /var/lib/calendardock/spool/bridge.env|stop|remove" >&2
}

# ── Container state ──────────────────────────────────────────────────────────
# Prints exactly one of: running | stopped | not-found | docker-unavailable
bridge_status() {
  if [ -z "$DOCKER" ]; then
    echo "docker-unavailable"
    return 0
  fi
  out=$("$DOCKER" inspect "--format={{.State.Running}}" "$CONTAINER" 2>&1)
  if [ $? -eq 0 ]; then
    if [ "$(echo "$out" | tr -d '[:space:]')" = "true" ]; then
      echo "running"
    else
      echo "stopped"
    fi
    return 0
  fi
  # Docker changed the capitalisation of this message in v29, so compare in
  # lower case. Missing it would read as docker-unavailable.
  case "$(printf '%s' "$out" | tr '[:upper:]' '[:lower:]')" in
    *"no such object"*|*"no such container"*) echo "not-found" ;;
    *) echo "docker-unavailable" ;;
  esac
  return 0
}

# ── Published port bindings ──────────────────────────────────────────────────
# Reads `ip=<HostIp>` lines on stdin and returns 0 only when every one of
# them is 127.0.0.1. No lines at all means the container publishes nothing,
# which is treated as fine: nothing is exposed, so there is nothing to
# recreate the container for.
#
# The `ip=` prefix keeps an empty HostIp visible as its own line (an empty
# HostIp means "every address", so it has to fail rather than vanish).
hostips_all_loopback() {
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    [ -z "$line" ] && continue
    if [ "$line" != "ip=127.0.0.1" ]; then
      return 1
    fi
  done
  return 0
}

# Returns 0 when the existing container publishes every port on 127.0.0.1
# only. When the bindings cannot be read or the template prints nothing
# usable it also returns 0, so unexpected docker output never causes a
# working container to be torn down.
bindings_ok() {
  if [ -z "$DOCKER" ]; then
    return 0
  fi
  out=$("$DOCKER" inspect --format \
    '{{range $p, $conf := .HostConfig.PortBindings}}{{range $conf}}ip={{.HostIp}}{{"\n"}}{{end}}{{end}}' \
    "$CONTAINER" 2>/dev/null) || return 0
  printf '%s\n' "$out" | hostips_all_loopback
}

# ── Env file validation ──────────────────────────────────────────────────────
# validate_env_file <src> <dest>
#
# The env file is written by the unprivileged app, so root re-reads it here
# rather than trusting it: the whole file is rejected unless every non-blank
# line is KEY=VALUE with KEY in the allowlist above. Values are copied
# through byte for byte (they may contain `=` or spaces), and a trailing CR
# is stripped so a file that somehow arrives with CRLF endings does not put
# a stray CR at the end of a password. Nothing from the file is ever echoed.
validate_env_file() {
  src="$1"
  dest="$2"

  size=$(stat -c %s "$src" 2>/dev/null)
  if [ -z "$size" ]; then
    echo "ERROR: cannot read env file" >&2
    return 1
  fi
  if [ "$size" -gt "$MAX_ENV_BYTES" ]; then
    echo "ERROR: env file is larger than the ${MAX_ENV_BYTES}-byte cap." >&2
    return 1
  fi

  : > "$dest" || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    [ -z "$line" ] && continue
    case "$line" in
      *=*) ;;
      *)
        echo "ERROR: env file has a line that is not KEY=VALUE." >&2
        return 1
        ;;
    esac
    key="${line%%=*}"
    ok=0
    for allowed in $ENV_KEYS; do
      if [ "$key" = "$allowed" ]; then ok=1; break; fi
    done
    if [ "$ok" -ne 1 ]; then
      echo "ERROR: env file sets an unexpected key." >&2
      return 1
    fi
    printf '%s\n' "$line" >> "$dest"
  done < <(head -c "$MAX_ENV_BYTES" "$src")
  return 0
}

# ── Subcommands ──────────────────────────────────────────────────────────────
CMD="${1:-}"

case "$CMD" in
  status)
    [ $# -eq 1 ] || { usage; exit 1; }
    bridge_status
    exit 0
    ;;

  bindings-ok)
    [ $# -eq 1 ] || { usage; exit 1; }
    if bindings_ok; then exit 0; else exit 1; fi
    ;;

  stop)
    [ $# -eq 1 ] || { usage; exit 1; }
    [ -n "$DOCKER" ] || exit 4
    "$DOCKER" stop "$CONTAINER" >/dev/null 2>&1 || exit 5
    exit 0
    ;;

  remove)
    [ $# -eq 1 ] || { usage; exit 1; }
    [ -n "$DOCKER" ] || exit 4
    "$DOCKER" rm -f "$CONTAINER" >/dev/null 2>&1 || exit 5
    exit 0
    ;;

  start)
    [ $# -eq 2 ] || { usage; exit 1; }
    ENVFILE="$2"
    case "$ENVFILE" in
      *..*)
        echo "ERROR: env file path may not contain '..'" >&2
        exit 2
        ;;
    esac
    case "$ENVFILE" in
      /var/lib/calendardock/spool/bridge.env) ;;
      /tmp/*.env) ;;
      *)
        echo "ERROR: env file must be /var/lib/calendardock/spool/bridge.env (or legacy /tmp/*.env)" >&2
        exit 2
        ;;
    esac
    if [ ! -f "$ENVFILE" ]; then
      echo "ERROR: env file not found" >&2
      exit 2
    fi
    [ -n "$DOCKER" ] || exit 4
    ;;

  *)
    usage
    exit 1
    ;;
esac

# From here on: start.
STATUS="$(bridge_status)"
if [ "$STATUS" = "docker-unavailable" ]; then
  exit 4
fi
if [ "$STATUS" = "running" ]; then
  exit 0
fi

if [ "$STATUS" = "stopped" ] && bindings_ok; then
  "$DOCKER" start "$CONTAINER" >/dev/null 2>&1 || exit 5
  exit 0
fi

# Private root-owned copy of the credentials. The app's file lives in a
# directory the kiosk user owns and could be swapped between two reads, so
# root reads it exactly once, into here, and docker only ever sees this copy.
WORK=$(mktemp -d /run/calendardock-wyze.XXXXXX 2>/dev/null) \
  || WORK=$(mktemp -d /var/tmp/calendardock-wyze.XXXXXX)
if [ -z "$WORK" ] || [ ! -d "$WORK" ]; then
  echo "ERROR: could not create a working directory." >&2
  exit 3
fi
chmod 700 "$WORK"

ENV_COPY="$WORK/bridge.env"
if ! validate_env_file "$ENVFILE" "$ENV_COPY"; then
  exit 3
fi
chmod 600 "$ENV_COPY"

# Either there is no container, or the one that exists publishes a port on
# something other than 127.0.0.1 and has to be replaced. The credentials were
# validated above first, so a rejected env file never costs a working bridge.
if [ "$STATUS" != "not-found" ]; then
  "$DOCKER" rm -f "$CONTAINER" >/dev/null 2>&1 || true
fi

"$DOCKER" run -d --restart unless-stopped \
  "${PORT_BINDINGS[@]}" \
  --env-file "$ENV_COPY" \
  --name "$CONTAINER" "$IMAGE" >/dev/null 2>&1 || exit 5

exit 0
WYZEHELPER
fi
chmod 755 "$WYZE_HELPER_PATH"
chown root:root "$WYZE_HELPER_PATH"

# ── GDM auto-login guard ──────────────────────────────────────────────────────
# A gdm3 package upgrade can replace /etc/gdm3/custom.conf with the stock file,
# which has auto-login commented out, and the kiosk then sits at the login
# screen with no Wayland session for the app. A oneshot unit runs this guard
# before the display manager on every boot and puts the two lines back.
# Opt out with CALENDARDOCK_NO_AUTOLOGIN=1.
#
# Embedded here because the bootstrap is usually piped from curl and has no
# sibling files to read; the sync after the package install below refreshes
# it from the shipped copy, and calendardock-self-update keeps it current.
AUTOLOGIN_PATH="/usr/local/sbin/calendardock-ensure-autologin"
if [ "${CALENDARDOCK_NO_AUTOLOGIN:-}" != "1" ]; then
  echo "==> Installing GDM auto-login guard..."
  install -d -o root -g root -m 0755 /usr/local/sbin
  cat > "$AUTOLOGIN_PATH" << 'AUTOLOGIN'
#!/bin/bash
# CalendarDock kiosk guard: keep GDM auto-login pointed at the kiosk user.
#
# Usage:
#   calendardock-ensure-autologin <user> [conf-path]
#
# conf-path defaults to /etc/gdm3/custom.conf. The second argument exists so
# the script can be tested against a sample file.
#
# Installed to /usr/local/sbin/calendardock-ensure-autologin by
# kiosk-bootstrap.sh and run once per boot, before the display manager, by
# calendardock-autologin-guard.service. A gdm3 package upgrade can replace
# custom.conf with the stock file, which has the auto-login lines commented
# out; the kiosk then sits at the login screen and the app never gets a
# Wayland session. This puts the two lines back.
#
# Only the active AutomaticLoginEnable= and AutomaticLogin= lines inside
# [daemon] are touched. Commented example lines, every other key (TimedLogin*
# included) and every other section are left exactly as they are. When the
# file is already correct nothing is written, so its mtime does not change.
# Before the first change a copy of the original is kept at
# <conf-path>.calendardock-bak (never overwritten after that).
#
# Exit codes:
#   0  file already correct, fixed, or no gdm3 config present
#   1  usage: missing or invalid user name
#   2  could not write the new file

set -uo pipefail

KIOSK_USER="${1:-}"
CONF="${2:-/etc/gdm3/custom.conf}"

# Matched in bash rather than with grep, which tests each line on its own and
# would pass a name with an embedded newline.
if ! [[ "$KIOSK_USER" =~ ^[a-z_][a-z0-9_-]*$ ]]; then
  echo "Usage: $(basename "$0") <user> [conf-path]  (user must be a plain account name)" >&2
  exit 1
fi

if [ ! -f "$CONF" ]; then
  echo "Note: $CONF not found (no gdm3?); nothing to do."
  exit 0
fi

# Print the last active value of each key inside [daemon], one per line as
# "enable=<value>" and "login=<value>". GLib key files use the last value when
# a key repeats, so that is the one that counts.
current=$(awk '
  { sub(/\r$/, "") }
  /^[[:space:]]*\[/ {
    in_daemon = ($0 ~ /^[[:space:]]*\[daemon\][[:space:]]*$/)
    next
  }
  in_daemon && /^[[:space:]]*AutomaticLoginEnable[[:space:]]*=/ {
    v = $0; sub(/^[^=]*=[[:space:]]*/, "", v); sub(/[[:space:]]+$/, "", v)
    enable = v; next
  }
  in_daemon && /^[[:space:]]*AutomaticLogin[[:space:]]*=/ {
    v = $0; sub(/^[^=]*=[[:space:]]*/, "", v); sub(/[[:space:]]+$/, "", v)
    login = v; next
  }
  END { print "enable=" enable; print "login=" login }
' "$CONF")

cur_enable=$(printf '%s\n' "$current" | sed -n 's/^enable=//p' | tr '[:upper:]' '[:lower:]')
cur_login=$(printf '%s\n' "$current" | sed -n 's/^login=//p')

if [ "$cur_enable" = "true" ] && [ "$cur_login" = "$KIOSK_USER" ]; then
  exit 0
fi

CONF_DIR=$(dirname "$CONF")
TMP=$(mktemp "$CONF_DIR/.calendardock-autologin.XXXXXX") || {
  echo "ERROR: could not create a temp file in $CONF_DIR" >&2
  exit 2
}
trap 'rm -f "$TMP"' EXIT

# Drop the active auto-login lines from [daemon], then put the two keys back
# directly under the first [daemon] header. With no [daemon] section at all,
# append one.
if ! awk -v user="$KIOSK_USER" '
  {
    line = $0
    sub(/\r$/, "", line)
    if (line ~ /^[[:space:]]*\[/) {
      in_daemon = (line ~ /^[[:space:]]*\[daemon\][[:space:]]*$/)
      print
      if (in_daemon && !inserted) {
        print "AutomaticLoginEnable=true"
        print "AutomaticLogin=" user
        inserted = 1
      }
      next
    }
    if (in_daemon && (line ~ /^[[:space:]]*AutomaticLoginEnable[[:space:]]*=/ || line ~ /^[[:space:]]*AutomaticLogin[[:space:]]*=/)) {
      next
    }
    print
  }
  END {
    if (!inserted) {
      print ""
      print "[daemon]"
      print "AutomaticLoginEnable=true"
      print "AutomaticLogin=" user
    }
  }
' "$CONF" > "$TMP"; then
  echo "ERROR: could not build the new $CONF" >&2
  exit 2
fi

if [ ! -e "$CONF.calendardock-bak" ]; then
  cp -p "$CONF" "$CONF.calendardock-bak" || {
    echo "ERROR: could not back up $CONF" >&2
    exit 2
  }
fi

chmod 0644 "$TMP"
if [ "$(id -u)" -eq 0 ]; then
  chown root:root "$TMP"
fi
if ! mv -f "$TMP" "$CONF"; then
  echo "ERROR: could not replace $CONF" >&2
  exit 2
fi
trap - EXIT

msg="restored GDM auto-login for $KIOSK_USER in $CONF (was enable='${cur_enable}' user='${cur_login}')"
echo "$msg"
logger -t calendardock-autologin "$msg" 2>/dev/null || true
exit 0
AUTOLOGIN
  chmod 755 "$AUTOLOGIN_PATH"
  chown root:root "$AUTOLOGIN_PATH"

  cat > /etc/systemd/system/calendardock-autologin-guard.service << EOF
[Unit]
Description=CalendarDock: keep GDM auto-login enabled for the kiosk user
Before=display-manager.service
ConditionPathExists=/etc/gdm3/custom.conf

[Service]
Type=oneshot
ExecStart=$AUTOLOGIN_PATH $KIOSK_USER

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable calendardock-autologin-guard.service
  "$AUTOLOGIN_PATH" "$KIOSK_USER" || echo "    WARNING: auto-login guard reported a problem (see above)." >&2
else
  echo "==> Skipping GDM auto-login guard (CALENDARDOCK_NO_AUTOLOGIN=1)."
fi

# ── Update signing keyring ────────────────────────────────────────────────────
# The helper installs an update only when its signature verifies against
# /etc/calendardock/update-keyring.gpg, and refuses every update while that
# file is missing. This bootstrap is usually run as
# `curl ... | sudo bash`, so there is no script directory to look next to:
# point CALENDARDOCK_UPDATE_KEYRING at an exported public keyring to install it
# here, or install it separately afterwards with
#   sudo install -D -m 0644 update-keyring.gpg /etc/calendardock/update-keyring.gpg
# A missing keyring does not stop the bootstrap: the kiosk still gets set up
# and runs, it just cannot update itself until the keyring is there.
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
  echo "    WARNING: no update keyring installed. This kiosk will refuse every" >&2
  echo "    update until one is. Install it with:" >&2
  echo "      sudo install -D -m 0644 update-keyring.gpg /etc/calendardock/update-keyring.gpg" >&2
  echo "    See the 'Signed updates' section of KIOSK_SETUP.md." >&2
fi

# ── Helper spool directory ────────────────────────────────────────────────────
# The app writes the files it hands to the root helpers (update.deb and its
# .sig, bridge.env) to fixed names here, so the sudoers rule below can name
# each argument in full. The parent is root-owned; the spool itself belongs
# to the kiosk user and nobody else can read it.
echo "==> Creating helper spool directory..."
install -d -o root -g root -m 0755 /var/lib/calendardock
install -d -o "$KIOSK_USER" -g "$KIOSK_USER" -m 0700 /var/lib/calendardock/spool

# ── Sudoers rule: kiosk user can run ONLY the helpers, no password ────────────
# Written to a temp file in the same directory and validated with `visudo -cf`
# before it is moved into place, so a typo can never leave the operator
# without sudo. The temp name starts with a dot, and sudo ignores files in
# /etc/sudoers.d whose names contain a dot, so it is inert while it exists.
#
# No wildcards in the arguments: sudo-rs (the sudo on Ubuntu 25.10 and later,
# including 26.04) rejects them and drops the whole line, which would leave
# every helper failing under `sudo -n`.
echo "==> Installing sudoers rule..."
SUDOERS_KIOSK="/etc/sudoers.d/calendardock-kiosk-update"
SUDOERS_TMP="$(mktemp /etc/sudoers.d/.calendardock-kiosk-update.XXXXXX)"
cat > "$SUDOERS_TMP" << EOF
$KIOSK_USER ALL=(root) NOPASSWD: /usr/local/bin/calendardock-self-update /var/lib/calendardock/spool/update.deb, /usr/local/bin/calendardock-display-power on, /usr/local/bin/calendardock-display-power off
$KIOSK_USER ALL=(root) NOPASSWD: /usr/local/bin/calendardock-wyze-bridge status, /usr/local/bin/calendardock-wyze-bridge bindings-ok, /usr/local/bin/calendardock-wyze-bridge start /var/lib/calendardock/spool/bridge.env, /usr/local/bin/calendardock-wyze-bridge stop, /usr/local/bin/calendardock-wyze-bridge remove
EOF
chmod 440 "$SUDOERS_TMP"
if visudo -cf "$SUDOERS_TMP" >/dev/null; then
  mv "$SUDOERS_TMP" "$SUDOERS_KIOSK"
  chmod 440 "$SUDOERS_KIOSK"
  chown root:root "$SUDOERS_KIOSK"
else
  rm -f "$SUDOERS_TMP"
  echo "ERROR: generated sudoers file did not validate; left $SUDOERS_KIOSK alone." >&2
  exit 1
fi

# ── Docker group ──────────────────────────────────────────────────────────────
# Members of the `docker` group can ask the daemon to run a container with the
# host filesystem mounted, which is the same thing as being root. Now that the
# helper and its sudoers entries are in place the kiosk user no longer needs
# that group for the Wyze bridge, so take it back out if an earlier bootstrap
# put it there.
if getent group docker >/dev/null && id -nG "$KIOSK_USER" | grep -qw docker; then
  echo "==> Removing $KIOSK_USER from the docker group..."
  if gpasswd -d "$KIOSK_USER" docker >/dev/null; then
    echo "    The bridge is driven through /usr/local/bin/calendardock-wyze-bridge now."
    echo "    Log out and back in (or reboot) for the group change to take effect."
  else
    echo "    WARNING: could not remove $KIOSK_USER from the docker group." >&2
  fi
fi

# ── Host firewall (opt in) ────────────────────────────────────────────────────
# Off by default: a kiosk usually sits behind a home router, and turning a
# firewall on over SSH is a good way to lock yourself out. Run the bootstrap
# with CALENDARDOCK_ENABLE_FIREWALL=1 to set one up. SSH is allowed before
# the firewall is enabled, so an in-flight session survives.
if [ "${CALENDARDOCK_ENABLE_FIREWALL:-}" = "1" ]; then
  echo "==> Configuring host firewall (ufw)..."
  apt-get install -y --no-install-recommends ufw
  ufw default deny incoming
  ufw default allow outgoing
  if ufw app info OpenSSH >/dev/null 2>&1; then
    ufw allow OpenSSH
  else
    ufw allow 22/tcp
  fi
  ufw --force enable
  ufw status verbose || true
fi

# ── Systemd service ───────────────────────────────────────────────────────────
echo "==> Installing systemd service..."
cat > /etc/systemd/system/calendardock.service << EOF
[Unit]
Description=CalendarDock Kiosk
After=graphical.target network-online.target
Wants=network-online.target

[Service]
# No ProtectSystem / NoNewPrivileges / ProtectHome here on purpose: the app's
# sudo helpers (self-update, which runs dpkg, plus display-power and the Wyze
# bridge helper) execute inside this unit's namespace and those directives
# would block them.
Type=simple
User=$KIOSK_USER
Environment=XDG_RUNTIME_DIR=/run/user/$KIOSK_UID
Environment=WAYLAND_DISPLAY=wayland-0
Environment=DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$KIOSK_UID/bus
Environment=HOME=/home/$KIOSK_USER
WorkingDirectory=/home/$KIOSK_USER
# Until the kiosk user's desktop session is up there is no Wayland socket, and
# Electron started without one segfaults and restarts every few seconds. Wait
# up to 120 s for the socket and fail (systemd retries) rather than start blind.
TimeoutStartSec=150
ExecStartPre=/bin/sh -c 'i=0; while [ ! -S "\$XDG_RUNTIME_DIR/\$WAYLAND_DISPLAY" ]; do i=\$\$((i+1)); [ "\$\$i" -ge 60 ] && exit 1; sleep 2; done'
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

# ── Sync helpers from the installed package ──────────────────────────────────
# The helpers were installed above, before the package, so on a re-run they
# came from the previous build (or from the copies embedded in this script).
# Now that the new package is on disk, install its shipped copies wherever
# they differ, the same way calendardock-self-update does after each update.
echo "==> Syncing helpers from the installed package..."
sync_helper() {
  src="$1"
  dest="$2"
  if [ -f "$src" ] && ! cmp -s "$src" "$dest" 2>/dev/null; then
    cp "$src" "$dest"
    chmod 755 "$dest"
    chown root:root "$dest"
    echo "    Installed $src → $dest"
  fi
}
sync_helper /opt/CalendarDock/resources/calendardock-self-update.sh   /usr/local/bin/calendardock-self-update
sync_helper /opt/CalendarDock/resources/calendardock-display-power.sh /usr/local/bin/calendardock-display-power
sync_helper /opt/CalendarDock/resources/calendardock-wyze-bridge.sh   /usr/local/bin/calendardock-wyze-bridge
if [ "${CALENDARDOCK_NO_AUTOLOGIN:-}" != "1" ]; then
  sync_helper /opt/CalendarDock/resources/calendardock-ensure-autologin.sh "$AUTOLOGIN_PATH"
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

# The keyring warning above scrolled past long ago; repeat it where it is seen.
if [ ! -s /etc/calendardock/update-keyring.gpg ]; then
  echo "" >&2
  echo "NOTE: no update keyring is installed, so this kiosk will not install" >&2
  echo "      updates yet. Install one with:" >&2
  echo "        sudo install -D -m 0644 update-keyring.gpg /etc/calendardock/update-keyring.gpg" >&2
  echo "      (see the 'Signed updates' section of KIOSK_SETUP.md)." >&2
fi
