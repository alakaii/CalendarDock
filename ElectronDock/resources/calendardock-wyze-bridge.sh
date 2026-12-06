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
