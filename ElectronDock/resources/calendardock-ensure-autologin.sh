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
