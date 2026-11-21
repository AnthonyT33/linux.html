#!/bin/sh
# Build the reference kernel + initramfs with Buildroot (issue #12). Runs INSIDE
# the toolchain container; use `make qemu-image`, which adds the lhtml-br volume
# where the Buildroot tree and its output live (about 5 GB, kept out of the repo).
#
# The kernel is the one pinned in kernel/VERSION: kernel/fetch.sh downloads and
# verifies it, and Buildroot is pointed at that file. The Buildroot release and
# hash come from the Dockerfile, so there is one pin for each.
# Outputs: /br/out/images/Image and rootfs.cpio, and /br/build-time.txt.
set -eu
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
BR="${BR_DIR:-/br}"

ver="$(sed -n 's/^ARG BUILDROOT_VERSION=//p' Dockerfile | tr -d '\r')"
sha="$(sed -n 's/^ARG BUILDROOT_SHA256=//p' Dockerfile | tr -d '\r')"
kernel_tar="$(kernel/fetch.sh | tail -1)"

mkdir -p "$BR"
cd "$BR"
[ -f "buildroot-$ver.tar.gz" ] || wget -nv "https://buildroot.org/downloads/buildroot-$ver.tar.gz"
echo "$sha  buildroot-$ver.tar.gz" | sha256sum -c -
[ -d buildroot ] || { mkdir buildroot && tar -xzf "buildroot-$ver.tar.gz" -C buildroot --strip-components=1; }

{ cat "$ROOT/tools/buildroot-qemu.defconfig"
  echo "BR2_LINUX_KERNEL_CUSTOM_TARBALL_LOCATION=\"file://$kernel_tar\""
} > defconfig

# Allow building as root; this is a throwaway container.
export BR2_I_KNOW_WHAT_I_AM_DOING=y
start="$(date +%s)"
make -C buildroot O="$BR/out" BR2_DEFCONFIG="$BR/defconfig" defconfig
make -C buildroot O="$BR/out" -j"$(nproc)"
secs=$(( $(date +%s) - start ))
echo "Buildroot build: ${secs}s ($((secs / 60)) min) on $(nproc) cores, $(date -u +%F)" | tee "$BR/build-time.txt"
ls -l "$BR/out/images"
