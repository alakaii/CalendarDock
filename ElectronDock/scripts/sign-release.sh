#!/bin/bash
# CalendarDock: sign a published release so kiosks will install it.
#
# Usage:
#   scripts/sign-release.sh [tag] [--yes]
#
# With no tag, the newest release that has a .deb and no signature yet is
# picked. The .deb is downloaded, its SHA-256, size and the tag's commit are
# printed, and after you confirm it is signed with your private key. The
# detached signature is uploaded back to the same release as <deb>.sig, which
# is what the kiosk helper verifies against /etc/calendardock/update-keyring.gpg.
#
# What this does and does not give you:
#   - It proves that you, holding the private key, approved these exact bytes,
#     so a kiosk will not install a package from anyone else.
#   - It does NOT prove the CI build was clean or that the artifact matches the
#     source at that commit. That is why the hash, size and commit are printed
#     before signing: compare them against the CI run for the tag before saying
#     yes. Signing a bad artifact signs it just as well as a good one.
#
# Requirements: gh (authenticated) and gpg. Set CALENDARDOCK_SIGNING_KEY to a
# key id or fingerprint to select a key other than your gpg default. This
# script holds no secrets; the private key never leaves your machine.

set -euo pipefail

REPO="alakaii/CalendarDock"

TAG=""
ASSUME_YES=0
for arg in "$@"; do
  case "$arg" in
    --yes|-y) ASSUME_YES=1 ;;
    -*)
      echo "ERROR: unknown option: $arg" >&2
      exit 1
      ;;
    *) TAG="$arg" ;;
  esac
done

for tool in gh gpg; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "ERROR: $tool is required but not on PATH." >&2
    exit 1
  fi
done

if [ -z "$TAG" ]; then
  echo "Looking for the newest release with a .deb and no signature..."
  TAG=$(gh api "repos/$REPO/releases?per_page=30" \
    --jq '[ .[]
            | select(.draft == false)
            | select([.assets[].name | endswith(".deb")] | any)
            | select(([.assets[].name | endswith(".sig")] | any) | not)
          ] | first | .tag_name // empty')
  if [ -z "$TAG" ]; then
    echo "Nothing to sign: every recent release with a .deb already has a signature." >&2
    exit 0
  fi
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

echo "Downloading the .deb for $TAG..."
gh release download "$TAG" --repo "$REPO" --pattern '*.deb' --dir "$WORK"

DEB=$(find "$WORK" -maxdepth 1 -name '*.deb' | head -1)
if [ -z "$DEB" ]; then
  echo "ERROR: no .deb asset found on release $TAG." >&2
  exit 1
fi

COMMIT=$(gh api "repos/$REPO/git/refs/tags/$TAG" --jq '.object.sha' 2>/dev/null || echo 'unknown')

echo ""
echo "  Release: $TAG"
echo "  Commit:  $COMMIT"
echo "  File:    $(basename "$DEB")"
echo "  Size:    $(stat -c %s "$DEB" 2>/dev/null || stat -f %z "$DEB") bytes"
echo "  SHA-256: $(sha256sum "$DEB" | awk '{ print $1 }')"
echo ""
echo "Compare the hash and commit against the CI run for this tag before signing."

if [ "$ASSUME_YES" -ne 1 ]; then
  printf 'Sign this package? [y/N] '
  read -r REPLY
  case "$REPLY" in
    y|Y|yes|YES) ;;
    *)
      echo "Aborted; nothing was signed or uploaded."
      exit 1
      ;;
  esac
fi

echo "Signing..."
if [ -n "${CALENDARDOCK_SIGNING_KEY:-}" ]; then
  gpg --detach-sign --local-user "$CALENDARDOCK_SIGNING_KEY" --output "$DEB.sig" "$DEB"
else
  gpg --detach-sign --output "$DEB.sig" "$DEB"
fi

echo "Verifying the signature we just made..."
gpg --verify "$DEB.sig" "$DEB"

echo "Uploading $(basename "$DEB").sig to $TAG..."
gh release upload "$TAG" "$DEB.sig" --repo "$REPO"

echo "Done. Kiosks with an update keyring installed will now accept $TAG."
