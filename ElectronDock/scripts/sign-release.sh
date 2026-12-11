#!/bin/bash
# CalendarDock: sign a draft release and publish it, so kiosks will install it.
#
# Usage:
#   scripts/sign-release.sh [tag] [--yes]
#
# CI never publishes on its own. Every push to main builds a .deb and leaves
# it on a DRAFT release, because the repo has immutable releases: once a
# release is published no asset can be added to it, so the signature has to
# go on while it is still a draft. This script is the publish step:
#
#   1. Pick the draft (with no tag, the newest draft that has a .deb).
#   2. Download the .deb, print the tag, the commit the tag will be created
#      on, the size and the SHA-256, and ask you to confirm.
#   3. Sign it with your private key, verify the signature, and upload it to
#      the draft as <deb>.sig, which is what the kiosk helper verifies against
#      /etc/calendardock/update-keyring.gpg.
#   4. Check that the draft now lists both assets, then publish it. Publishing
#      creates the tag on the commit CI built from.
#
# Re-running is safe. If an earlier run was interrupted after the upload, the
# draft already has a .sig: it is downloaded and verified against the .deb,
# and if it verifies it is published as is rather than signed again. A .sig
# that does not verify (or cannot be downloaded) is replaced by a fresh
# signature (uploaded with --clobber). A published release that has no
# signature cannot be fixed any more; it needs a new build.
#
# What this does and does not give you:
#   - It proves that you, holding the private key, approved these exact bytes,
#     so a kiosk will not install a package from anyone else.
#   - It does NOT prove the CI build was clean or that the artifact matches the
#     source at that commit. That is why the hash, size and commit are printed
#     before signing: compare them against the CI run for the tag before saying
#     yes. Signing a bad artifact signs it just as well as a good one.
#   - Kiosks without a keyring install nothing at all, signed or not, until
#     the keyring is installed (see KIOSK_SETUP.md, "Signed updates").
#
# Requirements: gh (authenticated, with push access to the repo, which is what
# lets it see drafts) and gpg. Set CALENDARDOCK_SIGNING_KEY to a key id or
# fingerprint to select a key other than your gpg default. This script holds
# no secrets; the private key never leaves your machine.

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

for tool in gh gpg sha256sum; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "ERROR: $tool is required but not on PATH." >&2
    exit 1
  fi
done

# The tag is spliced into jq programs below, so only plain tag characters.
if [ -n "$TAG" ] && ! [[ "$TAG" =~ ^v[0-9]+(\.[0-9]+)*(-[0-9A-Za-z.]+)?$ ]]; then
  echo "ERROR: '$TAG' does not look like a release tag (for example v1.0.0-build.42)." >&2
  exit 1
fi

# Build number of a release, from its tag. Releases without one are ignored.
BUILD_NUM='(.tag_name | capture("-build\\.(?<n>[0-9]+)$").n | tonumber)'
HAS_BUILD='select(.tag_name | test("-build\\.[0-9]+$"))'
HAS_DEB='select(any(.assets[]; .name | endswith(".deb")))'
HAS_SIG='any(.assets[]; .name | endswith(".sig"))'

# Authenticated, so drafts are included.
RELEASES_URL="repos/$REPO/releases?per_page=100"

if [ -z "$TAG" ]; then
  echo "Looking for the newest draft release with a .deb..."
  TAG=$(gh api "$RELEASES_URL" --jq "[ .[] | select(.draft == true) | $HAS_BUILD | $HAS_DEB ]
                                     | sort_by($BUILD_NUM) | last | .tag_name // empty")
  if [ -z "$TAG" ]; then
    echo "Nothing to sign: there is no draft release with a .deb."
    UNSIGNED=$(gh api "$RELEASES_URL" --jq "[ .[] | select(.draft == false) | $HAS_BUILD | $HAS_DEB ]
                                            | sort_by($BUILD_NUM) | last
                                            | select(($HAS_SIG) | not) | .tag_name // empty")
    if [ -n "$UNSIGNED" ]; then
      echo "Note: the newest published release, $UNSIGNED, has no signature. Published releases"
      echo "are immutable, so it cannot be signed any more; push a new build and sign that draft."
    fi
    exit 0
  fi
fi

# Find the release by tag name. A draft has no git tag yet, so this matches
# the tag name the draft will get when it is published.
MATCHES=$(gh api "$RELEASES_URL" --jq "[ .[] | select(.tag_name == \"$TAG\") ] | length")
if [ "$MATCHES" = "0" ]; then
  echo "ERROR: no release or draft named $TAG among the newest 100 releases." >&2
  exit 1
fi
if [ "$MATCHES" != "1" ]; then
  echo "ERROR: $MATCHES releases are named $TAG. Delete the extra drafts on GitHub, then re-run." >&2
  exit 1
fi
REL_ID=$(gh api "$RELEASES_URL" --jq ".[] | select(.tag_name == \"$TAG\") | .id")

# Fresh view of one release, by id (works for drafts and published alike).
release_field() {
  gh api "repos/$REPO/releases/$REL_ID" --jq "$1"
}

IS_DRAFT=$(release_field '.draft')
DEB_ID="" DEB_NAME="" DEB_SIZE="" DEB_DIGEST=""
IFS=$'\t' read -r DEB_ID DEB_NAME DEB_SIZE DEB_DIGEST < <(
  release_field '[ .assets[] | select(.name | endswith(".deb")) ] | first
                 | [ .id, .name, .size, (.digest // "-") ] | @tsv') || true
if [ -z "${DEB_ID:-}" ] || [ "$DEB_ID" = "null" ]; then
  echo "ERROR: no .deb asset found on release $TAG." >&2
  exit 1
fi
if ! [[ "$DEB_NAME" =~ ^[A-Za-z0-9._+-]+\.deb$ ]]; then
  echo "ERROR: unexpected .deb asset name on $TAG: $DEB_NAME" >&2
  exit 1
fi
SIG_NAME="$DEB_NAME.sig"
SIG_ID=$(release_field ".assets[] | select(.name == \"$SIG_NAME\") | .id")

if [ "$IS_DRAFT" != "true" ]; then
  if [ -n "$SIG_ID" ]; then
    echo "$TAG is already signed and published. Nothing to do."
    exit 0
  fi
  echo "ERROR: $TAG is already published without a signature, so it cannot be signed:" >&2
  echo "published releases are immutable and no asset can be added to them." >&2
  echo "Push a new build (or start the workflow by hand) and sign that draft." >&2
  exit 1
fi

# For a draft there is no tag yet: the commit is the release's target, which
# is where publishing will create the tag. CI sets it to the exact commit it
# built from; a branch name would tag whatever the branch points at later.
COMMIT=$(release_field '.target_commitish')
if ! [[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]]; then
  echo "ERROR: the draft's target is '$COMMIT', not a commit SHA. Publishing it would tag" >&2
  echo "whatever that points at by then. Delete this draft and build again." >&2
  exit 1
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
DEB="$WORK/$DEB_NAME"

# Download by asset id through the API: works for drafts (which have no public
# download URL) as long as gh is authenticated with push access.
echo "Downloading $DEB_NAME from the $TAG draft..."
gh api -H "Accept: application/octet-stream" "repos/$REPO/releases/assets/$DEB_ID" > "$DEB"

ACTUAL_SIZE=$(wc -c < "$DEB" | tr -d ' ')
SHA256=$(sha256sum "$DEB" | awk '{ print $1 }')
if [ "$ACTUAL_SIZE" != "$DEB_SIZE" ]; then
  echo "ERROR: downloaded $ACTUAL_SIZE bytes, GitHub lists $DEB_SIZE. Not signing." >&2
  exit 1
fi
if [ "$DEB_DIGEST" != "-" ] && [ "$DEB_DIGEST" != "sha256:$SHA256" ]; then
  echo "ERROR: SHA-256 $SHA256 does not match GitHub's digest $DEB_DIGEST. Not signing." >&2
  exit 1
fi

# An earlier interrupted run may have uploaded a signature already.
ALREADY_SIGNED=0
if [ -n "$SIG_ID" ]; then
  echo "The draft already has $SIG_NAME from an earlier run; checking it..."
  if gh api -H "Accept: application/octet-stream" "repos/$REPO/releases/assets/$SIG_ID" > "$DEB.sig" \
      && gpg --verify "$DEB.sig" "$DEB"; then
    ALREADY_SIGNED=1
    echo "It verifies against this .deb, so it will be published as is."
  else
    echo "It does not verify against this .deb; it will be replaced with a fresh signature."
    rm -f "$DEB.sig"
  fi
fi

echo ""
echo "  Release: $TAG (draft)"
echo "  Commit:  $COMMIT (draft target; publishing creates the tag here)"
echo "  File:    $DEB_NAME"
echo "  Size:    $ACTUAL_SIZE bytes"
echo "  SHA-256: $SHA256"
echo ""
echo "Compare the hash and commit against the CI run for this tag before signing."

if [ "$ASSUME_YES" -ne 1 ]; then
  if [ "$ALREADY_SIGNED" -eq 1 ]; then
    printf 'Publish this signed package? [y/N] '
  else
    printf 'Sign and publish this package? [y/N] '
  fi
  read -r REPLY
  case "$REPLY" in
    y|Y|yes|YES) ;;
    *)
      echo "Aborted; nothing was signed, uploaded or published."
      exit 1
      ;;
  esac
fi

if [ "$ALREADY_SIGNED" -ne 1 ]; then
  echo "Signing..."
  if [ -n "${CALENDARDOCK_SIGNING_KEY:-}" ]; then
    gpg --detach-sign --local-user "$CALENDARDOCK_SIGNING_KEY" --output "$DEB.sig" "$DEB"
  else
    gpg --detach-sign --output "$DEB.sig" "$DEB"
  fi

  echo "Verifying the signature we just made..."
  gpg --verify "$DEB.sig" "$DEB"

  echo "Uploading $SIG_NAME to the $TAG draft..."
  if ! gh release upload "$TAG" "$DEB.sig" --repo "$REPO" --clobber; then
    echo "ERROR: uploading the signature failed. $TAG is still an unpublished draft and" >&2
    echo "may or may not have $SIG_NAME on it; no kiosk can see it. Re-running this" >&2
    echo "script is safe." >&2
    exit 1
  fi
fi

# Re-check from GitHub, not from what we think we did.
SIG_SIZE=$(wc -c < "$DEB.sig" | tr -d ' ')
CHECK=$(release_field "[ .draft,
  any(.assets[]; .name == \"$DEB_NAME\" and .size == $DEB_SIZE and .state == \"uploaded\"),
  any(.assets[]; .name == \"$SIG_NAME\" and .size == $SIG_SIZE and .state == \"uploaded\")
] | @tsv")
if [ "$CHECK" != "$(printf 'true\ttrue\ttrue')" ]; then
  echo "ERROR: after the upload the release does not look right (draft, .deb, .sig: $CHECK)." >&2
  echo "Nothing was published. Check the draft on GitHub; re-running this script is safe." >&2
  exit 1
fi

# Mark it latest only when no published build is newer (a deliberately
# re-signed older draft should not take that label away).
NEWEST_PUBLISHED=$(gh api "$RELEASES_URL" --jq "[ .[] | select(.draft == false) | $HAS_BUILD | $BUILD_NUM ] | max // 0")
THIS_BUILD=$(release_field "$BUILD_NUM // 0")
MAKE_LATEST=false
if [ "$THIS_BUILD" -gt "$NEWEST_PUBLISHED" ]; then
  MAKE_LATEST=true
fi

echo "Publishing $TAG..."
if ! gh api -X PATCH "repos/$REPO/releases/$REL_ID" \
    -F draft=false -f make_latest="$MAKE_LATEST" --silent; then
  echo "ERROR: publishing failed. $TAG is still a draft carrying a verified $SIG_NAME;" >&2
  echo "no kiosk can see it yet. Re-running this script is safe: it will check that" >&2
  echo "signature and publish without signing again." >&2
  exit 1
fi

if [ "$(release_field '.draft')" != "false" ]; then
  echo "ERROR: GitHub accepted the publish request but $TAG still shows as a draft." >&2
  echo "Check it on GitHub; re-running this script is safe." >&2
  exit 1
fi

TAG_COMMIT=$(gh api "repos/$REPO/git/ref/tags/$TAG" --jq '.object.sha' 2>/dev/null || echo 'unknown')
if [ "$TAG_COMMIT" != "$COMMIT" ]; then
  echo "WARNING: tag $TAG points at $TAG_COMMIT, expected $COMMIT. Check it on GitHub." >&2
fi

echo "Done. $TAG is published and signed: $(release_field '.html_url')"
echo "Kiosks with an update keyring will accept it. A kiosk without one installs no updates until its keyring is installed."
