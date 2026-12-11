# Managing the kiosk over SSH

A cheat sheet for looking after a CalendarDock kiosk from another computer on the same network. Replace the placeholders with your own values:

| Placeholder | Meaning |
|---|---|
| `<kiosk-user>` | the account the kiosk logs in as |
| `<kiosk>` | the kiosk's IP address, or `<kiosk-hostname>.local` |
| `<kiosk-hostname>` | the kiosk's hostname (run `hostname` on it) |
| `<N>` | a build number, for example `61` |

Never type a password into a command line. When a command needs `sudo`, it asks for the password itself, and nothing ends up in your shell history. Commands without `sudo` work with plain key-based login.

## Connecting

```bash
# Log in (uses your default SSH key, for example ~/.ssh/id_ed25519)
ssh <kiosk-user>@<kiosk>

# Name a specific key
ssh -i ~/.ssh/id_ed25519 <kiosk-user>@<kiosk>

# Copy your public key to the kiosk once, so later logins need no password
ssh-copy-id <kiosk-user>@<kiosk>

# Run one command and come straight back
ssh <kiosk-user>@<kiosk> 'systemctl is-active calendardock'
```

**Connection timed out?** The router has probably given the kiosk a new address. Ubuntu announces itself on the local network, so the hostname keeps working when the IP changes:

```bash
ping <kiosk-hostname>.local
ssh <kiosk-user>@<kiosk-hostname>.local
```

To stop the address moving, reserve it for the kiosk in your router's DHCP settings. After an address change SSH may warn about the host key on first connect; that is expected once, for the same machine at a new address.

## Is the app running?

```bash
# Service state
systemctl status calendardock

# Installed version
dpkg-query -W -f='${Version}\n' calendardock

# Live log (Ctrl+C to stop)
journalctl -u calendardock -f

# Live log without Chromium's GPU chatter (noisy on Wayland while the camera is on)
journalctl -u calendardock -f -o cat | grep --line-buffered -vE 'gbm_pixmap|gpu_channel|shared_image'

# The Activity Log the app shows in Settings, as it is stored on disk
tail -n 40 ~/.config/calendardock/eventlog.jsonl

# What happened during the last self-update restart
journalctl -t calendardock-self-restart --since today
```

## Restarting the app

```bash
# With sudo (asks for the password)
sudo systemctl restart calendardock

# Without sudo: end the app's main process; systemd starts it again about
# five seconds later (the unit restarts on failure)
kill -KILL "$(systemctl show -p MainPID --value calendardock)"
```

The app reads its settings when it starts, so a restart is also how an edit to the settings file takes effect.

## Changing a setting from the terminal

Everything below is also available in the kiosk's own Settings screen, which is the easier and safer way. The terminal route helps when the screen is dark or unreachable.

Settings live in `~/.config/calendardock/settings.json`. That file also holds account credentials, so keep it private: do not paste it anywhere or copy it off the kiosk.

```bash
cd ~/.config/calendardock

# Read one value (times are 24-hour HH:MM)
jq '{deepSleepStart, deepSleepEnd}' settings.json

# Change the deep-sleep window: back up, edit, keep the file owner-only
cp -p settings.json settings.json.bak
jq --tab '.deepSleepStart = "19:30" | .deepSleepEnd = "06:00"' settings.json > settings.json.tmp \
  && chmod 600 settings.json.tmp && mv settings.json.tmp settings.json

# Then restart the app (see above)
```

Put the backup back with `cp -p settings.json.bak settings.json`, then restart.

## Updating, and going back to an earlier build

The app updates itself from Settings, Updates. To install a specific build by hand, for example to roll back:

```bash
# Download build <N> from the project's GitHub releases onto the kiosk
curl -fsSL -o ~/calendardock-build-<N>.deb \
  "$(curl -fsS https://api.github.com/repos/alakaii/CalendarDock/releases/tags/v1.0.0-build.<N> \
     | grep -o 'https://github.com/[^"]*\.deb' | head -1)"

# Check what is inside before installing
dpkg-deb -f ~/calendardock-build-<N>.deb Package Version

# Install it and restart (asks for the sudo password)
sudo dpkg -i ~/calendardock-build-<N>.deb
sudo systemctl restart calendardock
```

Keeping a copy of the currently installed build on the kiosk before an update means a rollback needs no network. The in-app updater never moves to an older build; a manual `dpkg -i` like the one above does.

## Cameras

```bash
# Wyze bridge container and its published ports (they should all be on 127.0.0.1)
docker ps -a --filter name=wyze-bridge
docker port wyze-bridge

# On kiosks set up with the current bootstrap script, the bridge is managed
# through a root helper instead of docker group access
sudo calendardock-wyze-bridge status

# What the app is listening on (everything should be on 127.0.0.1)
ss -tln | grep -E ':(54321|54322|8554|8888)\b'
```

## Screen and hardware

```bash
# Turn the panel off or on (this is what the app does for deep sleep)
sudo calendardock-display-power off
sudo calendardock-display-power on

# Free disk space
df -h /

# How long since the last reboot
uptime
```

## Copying files

```bash
# From your computer to the kiosk
scp ./some-file.deb <kiosk-user>@<kiosk>:~/

# From the kiosk to your computer (for example the activity log, to review it)
scp <kiosk-user>@<kiosk>:~/.config/calendardock/eventlog.jsonl ./
```

## Troubleshooting

**`wildcards are not allowed in command arguments`** (from `sudo`, or in the journal when an update, display power or the Wyze bridge fails): the kiosk is on Ubuntu 25.10 or later, whose `sudo` is sudo-rs, and its sudoers rules still date from an older bootstrap that used `/tmp/*` patterns. sudo-rs throws those lines out. Re-run the bootstrap command from the README; it creates `/var/lib/calendardock/spool` and writes rules that name every path in full. Check the result with `sudo -l -U <kiosk-user>`.

**The dock sits at the login screen after a reboot**: GDM auto-login is off, usually because a gdm3 upgrade replaced `/etc/gdm3/custom.conf` with the stock file. Check that `[daemon]` has active `AutomaticLoginEnable=true` and `AutomaticLogin=<kiosk-user>` lines (`grep -n Automatic /etc/gdm3/custom.conf`), that the guard is enabled and ran (`systemctl status calendardock-autologin-guard`), and what it changed (`journalctl -t calendardock-autologin`). Kiosks bootstrapped before the guard existed do not have it; re-run the bootstrap to add it. Until someone is logged in, `calendardock.service` waits for the Wayland socket and then fails its `ExecStartPre`, which is expected.

**Update refused: "no detached signature" or "signature does not verify"**: the kiosk has an update keyring (`/etc/calendardock/update-keyring.gpg`) and the release was published without a signature, or was signed with a key that is not in that keyring. A published release cannot be signed afterwards (releases are immutable), so push a new build and, on your own machine, run `bash scripts/sign-release.sh` from `ElectronDock`: it signs the new draft and publishes it. Then check again on the kiosk. For a wrong key, put the signing key into the kiosk's keyring (or sign the next build with a key that is in it). See **Signed updates** in [`KIOSK_SETUP.md`](KIOSK_SETUP.md).

**Update refused: "no update keyring is installed"** (the helper exits with code 7, and Settings, Updates says updates are off): the kiosk has no `/etc/calendardock/update-keyring.gpg`, so it has nothing to check a package against and installs none. Copy your public keyring over and install it; updates work again straight away:

```bash
scp update-keyring.gpg <kiosk-user>@<kiosk>:/tmp/
ssh -t <kiosk-user>@<kiosk> \
  'sudo install -D -m 0644 /tmp/update-keyring.gpg /etc/calendardock/update-keyring.gpg && rm /tmp/update-keyring.gpg'
```

## See also

- [`KIOSK_SETUP.md`](KIOSK_SETUP.md): first-time setup, signed updates, cameras and Docker, the optional firewall
- [`../../README.md`](../../README.md): features, credentials file, and how self-update works
