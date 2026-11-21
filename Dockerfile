# Linux.html toolchain container.
#
# Everything needed to build and test the project lives in this image, so the
# host needs nothing but Docker. Each tool is pinned: the same Dockerfile must
# give the same tools next year as it does today.
#
# Layers are ordered slowest-and-most-stable first, so that editing a later
# line does not throw away an earlier, expensive one.

# Debian 13 "trixie", pinned by content digest. A tag like `stable-slim` is a
# moving label; the digest names exactly one image, whichever registry serves it.
FROM debian:stable-slim@sha256:fbfb4059d2127120aa05b6e6064523d2102552f0cf0026ddf0701c12f1f8f3e0

# --- Apt snapshot ------------------------------------------------------------
# The digest above fixes the base image, but `apt-get install` would still fetch
# whatever Debian's mirror holds on build day. Pointing apt at snapshot.debian.org
# at one timestamp (the date this base image was built) fixes every package too.
# Check-Valid-Until is off because a snapshot's signed Release file expires, while
# the packages themselves are still verified against Debian's signing keys.
RUN printf '%s\n' \
      'Types: deb' \
      'URIs: http://snapshot.debian.org/archive/debian/20261104T212339Z/' \
      'Suites: trixie trixie-updates' \
      'Components: main' \
      'Signed-By: /usr/share/keyrings/debian-archive-keyring.pgp' \
      '' \
      'Types: deb' \
      'URIs: http://snapshot.debian.org/archive/debian-security/20261104T212339Z/' \
      'Suites: trixie-security' \
      'Components: main' \
      'Signed-By: /usr/share/keyrings/debian-archive-keyring.pgp' \
      > /etc/apt/sources.list.d/debian.sources \
 && echo 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/10snapshot

# --- Distro tools ----------------------------------------------------------
# One RUN, one layer: install, then delete apt's package lists so they do not
# stay in the image.
#
#   build-essential   host gcc + make. "Host" means it builds for this machine
#                     (the tools that run during the build), not for RISC-V.
#   cpio, xz-utils    pack the initramfs and compress the kernel. Debian's xz is
#                     5.8, new enough for the --riscv branch filter (needs 5.6+).
#   device-tree-compiler   dtc, turns our .dts hardware description into a .dtb.
#   qemu-system-misc  Debian ships qemu-system-riscv32 inside this package.
#   ca-certificates   so later layers can download over HTTPS.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      build-essential \
      ca-certificates \
      cpio \
      device-tree-compiler \
      qemu-system-misc \
      xz-utils \
 && rm -rf /var/lib/apt/lists/*
