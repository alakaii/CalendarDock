#!/bin/bash
# CalendarDock — Ubuntu kiosk setup script
# Run once as root on the kiosk after installing the .deb package
# Usage: sudo bash setup-kiosk.sh
#
# What this does:
#   1. Installs ffmpeg + openssh-server
#   2. Configures SSH for key-based access (deploy user)
#   3. Disables X11 screensaver / DPMS
#   4. Installs + enables the CalendarDock systemd service
#   5. Disables unattended-upgrades (no surprise reboots)

set -e

KIOSK_USER="kiosk"
DEPLOY_USER="deploy"
APP_PATH="/opt/CalendarDock/calendardock"

# ── 1. Dependencies ────────────────────────────────────────────────────────────
echo "==> Installing dependencies..."
apt-get update -qq
apt-get install -y ffmpeg openssh-server

# ── 2. SSH setup ───────────────────────────────────────────────────────────────
echo "==> Configuring SSH..."

# Create a dedicated deploy user with no login shell (deploy-only, no interactive access)
if ! id "$DEPLOY_USER" &>/dev/null; then
  useradd --system --no-create-home --shell /usr/sbin/nologin "$DEPLOY_USER"
  echo "    Created user: $DEPLOY_USER"
fi

# Authorized keys directory for deploy user
DEPLOY_SSH_DIR="/etc/ssh/authorized_keys.d/$DEPLOY_USER"
mkdir -p "$DEPLOY_SSH_DIR"
chmod 700 "$DEPLOY_SSH_DIR"

# Prompt for the dev machine's public key
echo ""
echo "  Paste your dev machine's public key (~/.ssh/id_ed25519.pub or id_rsa.pub),"
echo "  then press Enter followed by Ctrl+D:"
cat > "$DEPLOY_SSH_DIR/authorized_keys"
chmod 600 "$DEPLOY_SSH_DIR/authorized_keys"
chown "$DEPLOY_USER:$DEPLOY_USER" "$DEPLOY_SSH_DIR" "$DEPLOY_SSH_DIR/authorized_keys" 2>/dev/null || true
echo "    Public key saved."

# Harden sshd: key-only auth, no root login, deploy user can only run the update script
SSHD_CONF="/etc/ssh/sshd_config.d/calendardock.conf"
cat > "$SSHD_CONF" << 'EOF'
# CalendarDock kiosk SSH hardening
PermitRootLogin no
PasswordAuthentication no
PubkeyAuthentication yes
AuthorizedKeysFile /etc/ssh/authorized_keys.d/%u/authorized_keys

# Restrict the deploy user to only running the update script
Match User deploy
    ForceCommand /usr/local/bin/calendardock-update
    AllowTcpForwarding no
    X11Forwarding no
EOF

# The command the deploy user is forced to run (SCP + install + restart)
cat > /usr/local/bin/calendardock-update << 'SCRIPT'
#!/bin/bash
# Called automatically when deploy user SSH's in.
# Expects a .deb to have been SCP'd to /tmp/calendardock-update.deb first.
DEB="/tmp/calendardock-update.deb"
if [ ! -f "$DEB" ]; then
  echo "ERROR: No update package found at $DEB"
  exit 1
fi
echo "Installing CalendarDock update..."
dpkg -i "$DEB"
rm -f "$DEB"
echo "Restarting CalendarDock service..."
systemctl restart calendardock
echo "Done! CalendarDock updated and restarted."
SCRIPT
chmod +x /usr/local/bin/calendardock-update

# Allow deploy user to run dpkg and systemctl without password
SUDOERS_FILE="/etc/sudoers.d/calendardock-deploy"
cat > "$SUDOERS_FILE" << 'EOF'
deploy ALL=(root) NOPASSWD: /usr/bin/dpkg -i /tmp/calendardock-update.deb
deploy ALL=(root) NOPASSWD: /bin/systemctl restart calendardock
deploy ALL=(root) NOPASSWD: /bin/rm -f /tmp/calendardock-update.deb
EOF
chmod 440 "$SUDOERS_FILE"

# Enable and start SSH
systemctl enable --now ssh
echo "    SSH ready. Port 22."

# ── 2b. In-app self-update (kiosk user → sudo helper) ──────────────────────────
echo "==> Installing in-app self-update helper..."

# Helper script the running app calls via sudo to install a downloaded .deb
cp "$(dirname "$0")/calendardock-self-update.sh" /usr/local/bin/calendardock-self-update
chmod 755 /usr/local/bin/calendardock-self-update
chown root:root /usr/local/bin/calendardock-self-update

# Wyze bridge helper. The bridge runs in a Docker container, and talking to
# the Docker daemon socket is equivalent to root on the host, so the kiosk
# user drives the container through this root-owned helper instead of being
# put in the `docker` group.
if [ -f "$(dirname "$0")/calendardock-wyze-bridge.sh" ]; then
  cp "$(dirname "$0")/calendardock-wyze-bridge.sh" /usr/local/bin/calendardock-wyze-bridge
  chmod 755 /usr/local/bin/calendardock-wyze-bridge
  chown root:root /usr/local/bin/calendardock-wyze-bridge
  echo "    Wyze bridge helper installed."
fi

# Spool directory for the files the app hands to the helpers (update.deb and
# its .sig, bridge.env). Fixed names in a fixed place let the sudoers rule
# below name each argument in full.
install -d -o root -g root -m 0755 /var/lib/calendardock
install -d -o "$KIOSK_USER" -g "$KIOSK_USER" -m 0700 /var/lib/calendardock/spool

# Sudoers rule: kiosk user may run ONLY these helpers as root, no password.
# Each argument is spelled out in full: sudo-rs (the sudo on Ubuntu 25.10 and
# later) rejects wildcards in command arguments and drops the whole line. The
# bridge helper accepts one fixed word per operation.
#
# Written to a temp file in the same directory and validated with `visudo -cf`
# before being moved into place, so a typo can never leave the operator
# without sudo. The temp name starts with a dot, and sudo ignores files in
# /etc/sudoers.d whose names contain a dot, so it is inert while it exists.
SUDOERS_KIOSK="/etc/sudoers.d/calendardock-kiosk-update"
SUDOERS_TMP="$(mktemp /etc/sudoers.d/.calendardock-kiosk-update.XXXXXX)"
cat > "$SUDOERS_TMP" << EOF
$KIOSK_USER ALL=(root) NOPASSWD: /usr/local/bin/calendardock-self-update /var/lib/calendardock/spool/update.deb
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
echo "    Self-update helper installed."

# Update signing keyring. The helper installs an update only when its signature
# verifies against /etc/calendardock/update-keyring.gpg, and refuses every
# update while that file is missing. Drop an exported public keyring next to
# this script, or point CALENDARDOCK_UPDATE_KEYRING at one. It can also be
# installed later with:
#   sudo install -D -m 0644 update-keyring.gpg /etc/calendardock/update-keyring.gpg
# A missing keyring does not stop this setup: the kiosk still runs, it just
# cannot update itself in the app until the keyring is there.
install -d -o root -g root -m 0755 /etc/calendardock
KEYRING_SRC=""
if [ -n "${CALENDARDOCK_UPDATE_KEYRING:-}" ] && [ -r "${CALENDARDOCK_UPDATE_KEYRING}" ]; then
  KEYRING_SRC="${CALENDARDOCK_UPDATE_KEYRING}"
elif [ -r "$(dirname "$0")/update-keyring.gpg" ]; then
  KEYRING_SRC="$(dirname "$0")/update-keyring.gpg"
fi
if [ -n "$KEYRING_SRC" ]; then
  install -o root -g root -m 0644 "$KEYRING_SRC" /etc/calendardock/update-keyring.gpg
  echo "    Update keyring installed from $KEYRING_SRC — updates must be signed."
elif [ -f /etc/calendardock/update-keyring.gpg ]; then
  echo "    Existing update keyring kept."
else
  echo "    WARNING: no update keyring installed. This kiosk will refuse every" >&2
  echo "    in-app update until one is. Install it with:" >&2
  echo "      sudo install -D -m 0644 update-keyring.gpg /etc/calendardock/update-keyring.gpg" >&2
  echo "    See the 'Signed updates' section of KIOSK_SETUP.md." >&2
fi

# ── 3. Screensaver / DPMS ──────────────────────────────────────────────────────
echo "==> Disabling screensaver / display power management..."
sudo -u "$KIOSK_USER" bash -c "
  mkdir -p /home/$KIOSK_USER/.config/autostart
  cat > /home/$KIOSK_USER/.config/autostart/disable-screensaver.desktop << 'EOF'
[Desktop Entry]
Type=Application
Name=Disable Screensaver
Exec=bash -c 'xset s off && xset -dpms && xset s noblank'
Hidden=false
NoDisplay=false
X-GNOME-Autostart-enabled=true
EOF
"

# ── 4. Systemd service ─────────────────────────────────────────────────────────
echo "==> Installing CalendarDock systemd service..."
cp "$(dirname "$0")/calendardock.service" /etc/systemd/system/
sed -i "s|ExecStart=.*|ExecStart=$APP_PATH|" /etc/systemd/system/calendardock.service
systemctl daemon-reload
systemctl enable calendardock.service

# ── 5. No surprise reboots ─────────────────────────────────────────────────────
echo "==> Disabling unattended-upgrades..."
systemctl disable --now unattended-upgrades 2>/dev/null || true

# ── Done ───────────────────────────────────────────────────────────────────────
KIOSK_IP=$(hostname -I | awk '{print $1}')
echo ""
echo "╔══════════════════════════════════════════════════════╗"
echo "║  CalendarDock kiosk setup complete!                  ║"
echo "╠══════════════════════════════════════════════════════╣"
echo "║  Kiosk IP:    $KIOSK_IP"
echo "║  Start app:   sudo systemctl start calendardock      ║"
echo "║  View logs:   journalctl -u calendardock -f          ║"
echo "╠══════════════════════════════════════════════════════╣"
echo "║  From your dev machine, to deploy an update:         ║"
echo "║    bash deploy.sh                                    ║"
echo "╚══════════════════════════════════════════════════════╝"
