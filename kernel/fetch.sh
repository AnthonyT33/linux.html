#!/bin/sh
# Fetch the pinned kernel tarball and verify its SHA-256. Fails if the hash is
# missing or does not match; a bad file is deleted so it cannot be reused.
#
#   docker run --rm -v "$PWD":/work -w /work linuxhtml-tools kernel/fetch.sh
#
# Prints the path of the verified tarball on success. The tarball lives in
# kernel/.cache/ (git-ignored): we never commit kernel source.
# Overrides, used by kernel/test-fetch.sh: KERNEL_VERSION_FILE, KERNEL_CACHE.
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
. "${KERNEL_VERSION_FILE:-$HERE/VERSION}"
CACHE="${KERNEL_CACHE:-$HERE/.cache}"

# Refuse to run without a hash: an empty one would make "verify" meaningless.
: "${KERNEL_VERSION:?VERSION must set KERNEL_VERSION}"
: "${KERNEL_URL:?VERSION must set KERNEL_URL}"
: "${KERNEL_SHA256:?VERSION must set KERNEL_SHA256}"

tarball="$CACHE/linux-$KERNEL_VERSION.tar.xz"
mkdir -p "$CACHE"
[ -f "$tarball" ] || wget -nv -O "$tarball" "$KERNEL_URL"

# Always check, even for a cached file: the cache may have been altered.
if ! echo "$KERNEL_SHA256  $tarball" | sha256sum -c - >/dev/null 2>&1; then
  actual="$(sha256sum "$tarball" | cut -d' ' -f1)"
  rm -f "$tarball"
  echo "fetch.sh: checksum mismatch for linux-$KERNEL_VERSION.tar.xz" >&2
  echo "  expected $KERNEL_SHA256" >&2
  echo "  got      $actual (file removed)" >&2
  exit 1
fi
echo "$tarball"
