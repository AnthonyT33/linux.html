#!/bin/sh
# Tests for kernel/fetch.sh. No network: the script skips the download when the
# tarball is already in the cache directory, so we plant files there.
#
#   docker run --rm -v "$PWD":/work -w /work linuxhtml-tools kernel/test-fetch.sh
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
fails=0

ok()   { echo "PASS $1"; }
bad()  { echo "FAIL $1"; fails=$((fails + 1)); }

# A stand-in "kernel": any file named like the real tarball will do.
mkdir -p "$T/cache"
printf 'pretend kernel source\n' > "$T/cache/linux-9.9.9.tar.xz"
good="$(sha256sum "$T/cache/linux-9.9.9.tar.xz" | cut -d' ' -f1)"

mkver() {  # mkver FILE SHA
  printf 'KERNEL_VERSION=9.9.9\nKERNEL_URL=http://invalid.test/linux-9.9.9.tar.xz\nKERNEL_SHA256=%s\n' "$2" > "$1"
}

run() {  # run VERSIONFILE
  KERNEL_VERSION_FILE="$1" KERNEL_CACHE="$T/cache" "$HERE/fetch.sh" > "$T/out" 2>&1
}

# 1. Correct checksum: succeeds and prints the tarball path.
mkver "$T/v.good" "$good"
if run "$T/v.good" && grep -q 'linux-9.9.9.tar.xz' "$T/out"; then ok "accepts a matching checksum"
else bad "accepts a matching checksum"; fi

# 2. Wrong checksum: must fail, and must say so.
mkver "$T/v.wrong" "0000000000000000000000000000000000000000000000000000000000000000"
if run "$T/v.wrong"; then bad "rejects a wrong checksum (it succeeded)"
else grep -qi 'checksum' "$T/out" && ok "rejects a wrong checksum" || bad "rejects a wrong checksum (no message)"; fi

# 3. A tarball that changed after the pin (corrupt cache): must fail, not trust the file.
printf 'tampered\n' >> "$T/cache/linux-9.9.9.tar.xz"
if run "$T/v.good"; then bad "rejects a tampered tarball (it succeeded)"; else ok "rejects a tampered tarball"; fi

# 4. A malformed VERSION file (no hash): must fail rather than skip the check.
printf 'KERNEL_VERSION=9.9.9\nKERNEL_URL=http://invalid.test/linux-9.9.9.tar.xz\n' > "$T/v.nohash"
if run "$T/v.nohash"; then bad "rejects a VERSION file with no SHA-256"; else ok "rejects a VERSION file with no SHA-256"; fi

# 5. The real kernel/VERSION is well formed: exact version, https URL, 64-hex hash.
. "$HERE/VERSION"
case "$KERNEL_VERSION" in [0-9]*.[0-9]*.[0-9]*) ok "VERSION has an exact release";; *) bad "VERSION has an exact release";; esac
case "$KERNEL_URL" in https://*"linux-$KERNEL_VERSION.tar.xz") ok "VERSION URL matches the release";; *) bad "VERSION URL matches the release";; esac
echo "$KERNEL_SHA256" | grep -Eq '^[0-9a-f]{64}$' && ok "VERSION has a 64-hex SHA-256" || bad "VERSION has a 64-hex SHA-256"

rm -rf "$T"
[ "$fails" -eq 0 ] && echo "all ok" || { echo "$fails failed"; exit 1; }
