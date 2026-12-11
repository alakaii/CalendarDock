# CalendarDock — Kiosk Setup Instructions

## What you need
- The 32" Ubuntu kiosk (plugged in, keyboard + mouse attached for first-time setup)
- Your dev machine on the same network

---

## Step 1 — First boot: Ubuntu initial setup

1. Boot the kiosk. If Ubuntu isn't installed yet, install **Ubuntu 22.04 LTS Desktop**.
2. During setup, create a user called **`kiosk`** (or whatever you prefer — update `setup-kiosk.sh` if different).
3. Set it to **auto-login** (Settings → Users → Automatic Login).
4. Connect to your WiFi / ethernet.
5. Note the IP address: open Terminal and run:
   ```bash
   hostname -I
   ```
   Write it down — you'll need it for `deploy.sh`.

---

## Step 2 — Generate an SSH key on your dev machine (if you don't have one)

In WSL or Git Bash on your Windows machine:
```bash
ssh-keygen -t ed25519 -C "calendardock-deploy"
# Press Enter for all prompts (no passphrase needed for deploy key)
```

Your public key is now at `~/.ssh/id_ed25519.pub`. Print it:
```bash
cat ~/.ssh/id_ed25519.pub
```
Copy the output — you'll paste it on the kiosk in Step 4.

---

## Step 3 — Install CalendarDock on the kiosk

On your **dev machine**, build the installer:
```bash
cd ElectronDock
npm run package
```
This produces `dist/CalendarDock-1.0.0.deb` (or similar).

Copy it to a USB drive or transfer it to the kiosk via the network.

On the **kiosk**, open Terminal:
```bash
sudo dpkg -i ~/Downloads/CalendarDock-1.0.0.deb
# (adjust path to wherever you put the .deb)
```

---

## Step 4 — Run the kiosk setup script

On the **kiosk**, in Terminal:
```bash
sudo bash /opt/CalendarDock/resources/setup-kiosk.sh
```

When prompted to paste your public key, paste the output from Step 2 and press **Enter then Ctrl+D**.

The script will:
- Install `ffmpeg`
- Set up SSH with key-only access
- Disable the screensaver
- Set CalendarDock to start on boot
- Disable automatic OS updates

At the end it prints your kiosk IP — confirm it matches what you noted in Step 1.

---

## Step 5 — Update `deploy.sh` on your dev machine

Open `ElectronDock/deploy.sh` and set your kiosk's IP:
```bash
KIOSK_HOST="192.168.1.XXX"   # ← replace with your kiosk IP
```

Test the SSH connection:
```bash
ssh -i ~/.ssh/id_ed25519 deploy@192.168.1.XXX
# Should connect, run the update script (finding no .deb), and exit cleanly
```

---

## Step 6 — Start the app

On the kiosk:
```bash
sudo systemctl start calendardock
```

CalendarDock will now start automatically on every boot.

---

## Pushing updates (from now on)

From your **dev machine** — this is all you ever need to run:
```bash
cd ElectronDock
bash deploy.sh
```

This will:
1. Build the app (`npm run package`)
2. SCP the `.deb` to the kiosk
3. SSH in, install it, and restart the service automatically

The kiosk doesn't need a keyboard/mouse or monitor interaction for any future update.

---

## Useful commands (run from dev machine via SSH)

```bash
# View live app logs
ssh <kiosk-user>@<kiosk> "journalctl -u calendardock -f"

# Restart the app (asks for the sudo password)
ssh -t <kiosk-user>@<kiosk> "sudo systemctl restart calendardock"

# Check app status
ssh <kiosk-user>@<kiosk> "systemctl status calendardock"
```

More, including finding a kiosk whose address changed, restarting without sudo, editing a setting from the terminal, and rolling back to an earlier build: [`KIOSK_SSH.md`](KIOSK_SSH.md).

---

## Cameras and Docker

The Wyze bridge runs as a Docker container, but the app does not talk to the
Docker daemon itself. Provisioning installs a root-owned helper at
`/usr/local/bin/calendardock-wyze-bridge`, and the kiosk user is granted
NOPASSWD sudo for exactly five fixed forms of it: `status`, `bindings-ok`,
`start /var/lib/calendardock/spool/bridge.env`, `stop` and `remove`. The
container name, image, ports and flags are constants inside the helper, and
the credentials file the app hands it is re-read by root and accepted only if
every line sets one of `WYZE_EMAIL`, `WYZE_PASSWORD`, `API_ID` or `API_KEY`.

The same sudoers file lets the kiosk user run
`calendardock-self-update /var/lib/calendardock/spool/update.deb` and
`calendardock-display-power on|off`. The spool directory
`/var/lib/calendardock/spool` belongs to the kiosk user (mode 0700) and is
created by the bootstrap. Every argument in the rules is spelled out in full,
with no wildcards.

> **Kiosks upgraded to Ubuntu 25.10 or later must re-run the bootstrap.**
> Those releases ship sudo-rs as `sudo`, and sudo-rs rejects wildcards in
> command arguments ("wildcards are not allowed in command arguments"). Older
> bootstraps wrote rules with `/tmp/*.deb` and `/tmp/*.env`, so after the
> upgrade both rule lines are dropped and updates, display power and the Wyze
> helper all stop working until the bootstrap writes the new rules.

Anyone in the `docker` group can ask the daemon to start a container with the
host filesystem mounted, which is the same thing as being root on the kiosk.
The kiosk user therefore does not need to be in that group, and should not be.

### Migrating a kiosk that was set up earlier

1. Re-run the bootstrap command from the README (`curl … kiosk-bootstrap.sh`,
   then `sudo bash /tmp/cd-setup.sh`). It installs the helper, adds the
   sudoers entries, and then drops the kiosk user from the `docker` group.
2. Reboot, so the group change takes effect for the logged-in session.
3. Confirm the group is gone: `id <kiosk-user>` should no longer list
   `docker`.
4. Confirm the sudo rules are in place: `sudo -l -U <kiosk-user>` should list
   the five `calendardock-wyze-bridge` entries.
5. Open **Settings → Cameras** and check that the bridge still reports as
   running.

Until step 1 is done, a kiosk keeps working exactly as before: the app notices
that `sudo -n /usr/local/bin/calendardock-wyze-bridge status` does not succeed
and falls back to running `docker` directly.

To check the bridge by hand:

```bash
sudo calendardock-wyze-bridge status     # running | stopped | not-found | docker-unavailable
sudo calendardock-wyze-bridge stop
```

---

## Auto-login guard

A gdm3 package upgrade can replace `/etc/gdm3/custom.conf` with the stock file,
which has the auto-login lines commented out, and the kiosk then sits at the
login screen after the next reboot. The bootstrap installs
`/usr/local/sbin/calendardock-ensure-autologin` and a oneshot unit,
`calendardock-autologin-guard.service`, that runs it before the display
manager on every boot. It puts `AutomaticLoginEnable=true` and
`AutomaticLogin=<kiosk-user>` back under `[daemon]` when they are missing or
wrong, and leaves the file alone (mtime included) when they are already right.
Before its first change it keeps a copy of the original at
`/etc/gdm3/custom.conf.calendardock-bak`, and every change it makes is logged
(`journalctl -t calendardock-autologin`).

To leave GDM's auto-login settings to you, run the bootstrap with
`CALENDARDOCK_NO_AUTOLOGIN=1` (for example
`sudo CALENDARDOCK_NO_AUTOLOGIN=1 bash /tmp/cd-setup.sh`). Updates never
install the guard on a kiosk that does not already have it.

The app's service also waits (up to 120 seconds per attempt) for the desktop
session's Wayland socket before starting Electron, so a kiosk stuck at the
login screen shows a failed `ExecStartPre` in `systemctl status calendardock`
instead of an Electron crash every few seconds.

---

## Host firewall (optional)

The bootstrap script leaves the host firewall alone unless you run it with
`CALENDARDOCK_ENABLE_FIREWALL=1`, in which case it installs `ufw`, sets the
defaults to deny incoming and allow outgoing, allows SSH, and enables it (SSH
is allowed first so an in-flight session is never cut off). It is off by
default because a kiosk normally sits behind a home router and enabling a
firewall remotely is an easy way to lock yourself out. The app's own listeners
are bound to `127.0.0.1`, so they are not reachable from the LAN with or
without it. Note that ports published by Docker containers bypass ufw's INPUT
rules entirely, which is why the bridge's ports are published on `127.0.0.1`
rather than left to a firewall to protect.

---

## Signed updates

### What is verified, and where

The kiosk installs updates through the root helper `/usr/local/bin/calendardock-self-update`.
Before it runs `dpkg -i`, the helper copies the downloaded package into a private
root-owned directory and checks a detached OpenPGP signature over that copy with
`gpgv`, using the keyring at the path below. The app downloads the package to
`/var/lib/calendardock/spool/update.deb` (kiosks that have not re-run the
bootstrap still use a private directory under `/tmp`, which the helper also
accepts as a legacy fallback). The keyring:

```
/etc/calendardock/update-keyring.gpg      # root:root, mode 0644, dir 0755
```

`gpgv` ships with every Debian/Ubuntu base system (apt depends on it), so nothing
extra has to be installed. Verification happens as root against a file the kiosk
user cannot write, which is the point: the app only downloads bytes, the helper
decides whether to trust them. The helper also checks that the package is named
`calendardock` and refuses to move to an older version than the one installed.

**A kiosk without a keyring installs no updates.** The helper refuses every
package (exit code 7, "no update keyring installed") and the app does not offer
any: **Settings → Updates** shows that the keyring is missing instead. Nothing
else stops working, and installing the keyring (below) turns updates back on
straight away; there is nothing to reinstall. There is deliberately no switch to
skip the check, because the helper runs as root on behalf of the kiosk user and
a switch that user could flip would undo it.

Older builds installed unverified (with a warning) when the keyring was missing.
The build that introduces the requirement is itself installed by the helper
already on the kiosk, so a kiosk without a keyring still takes that one build
and then refuses the next. Check each kiosk before it gets there:

```bash
ssh <kiosk-user>@<kiosk> 'ls -l /etc/calendardock/update-keyring.gpg'
```

### One time: create the key on your own machine

```bash
gpg --quick-generate-key "CalendarDock updates" ed25519 sign never
# or, with an expiry you intend to renew:
gpg --quick-generate-key "CalendarDock updates" ed25519 sign 2y

gpg --list-keys "CalendarDock updates"          # note the fingerprint
gpg --export <fingerprint> > update-keyring.gpg # binary public keyring
```

`update-keyring.gpg` is public and safe to copy around. The **private key must
never go on GitHub or on a kiosk**: it stays on your machine. Back it up offline
(`gpg --export-secret-keys <fingerprint>` onto an encrypted USB stick or a
password manager) together with the revocation certificate gpg generated in
`~/.gnupg/openpgp-revocs.d/`. If you lose it, the kiosks need a new keyring
pushed to them by hand (see Recovery below).

### Install the keyring on each kiosk

```bash
scp update-keyring.gpg <kiosk-user>@<kiosk>:/tmp/
ssh <kiosk-user>@<kiosk> \
  'sudo install -D -m 0644 /tmp/update-keyring.gpg /etc/calendardock/update-keyring.gpg && rm /tmp/update-keyring.gpg'
```

`kiosk-bootstrap.sh` and `setup-kiosk.sh` also install it for you: put
`update-keyring.gpg` next to the script, or run the script with
`CALENDARDOCK_UPDATE_KEYRING=/path/to/update-keyring.gpg`. Since the bootstrap
is normally piped from `curl` into `sudo bash`, the environment variable (or the
`sudo install` line above) is the usual route.

The keyring is what lets a kiosk update at all: with it, the kiosk installs
builds signed by a key in it and nothing else; without it, no build. A
bootstrap run without a keyring still sets the kiosk up and starts the app, and
warns that updates stay off until the keyring is installed.

> **Signing is the publish step.** A push to `main` only builds a **draft**
> release; no kiosk can see a draft. Nothing reaches any kiosk until you run
> `scripts/sign-release.sh` (below), which signs the draft and publishes it.
> This is because the repo has GitHub's immutable releases turned on: once a
> release is published, no asset (such as the signature) can be added to it,
> so the signature has to go on while it is still a draft.

### Sign and publish each build

After CI has built a draft, on your own machine:

```bash
cd ElectronDock
bash scripts/sign-release.sh            # newest draft
bash scripts/sign-release.sh v1.0.0-build.42
```

It downloads the `.deb` from the draft, prints its SHA-256, size and the commit
the tag will be created on, so you can compare them against the CI run, asks for
confirmation, signs with your key, uploads `<deb-name>.deb.sig` to the draft,
checks that both files are there and then publishes the release (which creates
the tag). Set `CALENDARDOCK_SIGNING_KEY` if you have more than one key.

If the upload or the publish fails, the release stays a draft and the script
says so; just run it again. A draft that already carries a signature from an
interrupted run is checked against the `.deb` and published without signing
again.

Each new CI build deletes older drafts nobody signed, so there is normally only
one draft waiting: the newest build. A release that was published without a
signature (builds from before this flow) can no longer be signed; push a new
build instead.

### What happens to unsigned releases

The app will not offer a release that has no signature asset. With the draft
flow above that only applies to old builds that
were published unsigned: **Settings → Updates** then shows something like
"Build 43 is published but not signed yet." and the daily auto-check does
nothing, so the kiosk never loops on an install that would be refused. If an
older build is signed and still newer than what's running, that one is offered
instead. Such a release cannot be signed after the fact; sign and publish a new
build and the kiosk picks it up on the next check.

### Key rotation

A keyring can hold more than one key, and `gpgv` accepts a signature from any of
them. To roll over without downtime:

```bash
gpg --quick-generate-key "CalendarDock updates 2" ed25519 sign never
gpg --export <old-fingerprint> <new-fingerprint> > update-keyring.gpg
```

Push that combined keyring to every kiosk, start signing with the new key, and
once every kiosk has taken an update signed by the new key, export and push a
keyring containing only the new key.

### Recovery if the key is lost

The keyring is just a file. Generate a new key, export it, and replace
`/etc/calendardock/update-keyring.gpg` over SSH with the `sudo install` line
above, then push a new build and sign and publish it with the new key (a
release that is already published cannot be re-signed). Removing the keyring
does not fall back to unverified updates: it turns updates off. To get a build
onto a kiosk without a usable keyring, install the `.deb` directly at the kiosk
or over SSH with `sudo dpkg -i` (see `KIOSK_SSH.md`), then install the new
keyring.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| App doesn't start on boot | `sudo systemctl enable calendardock` on kiosk |
| Screen goes blank | Re-run the screensaver disable section of `setup-kiosk.sh` |
| Touch not working | Verify `DISPLAY=:0` is set in the systemd service |
| deploy.sh can't connect | Check kiosk IP hasn't changed (set a static IP in router) |
| Camera streams fail | `sudo apt install ffmpeg` on kiosk |
