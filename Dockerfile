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

# --- Buildroot cross-toolchain -----------------------------------------------
# A cross-compiler runs on this machine but emits code for a different one
# (here 32-bit RISC-V without an MMU). This is the slowest layer and rarely
# changes, so it sits first: editing the lines below it keeps it cached.
#
# Part 1: what Buildroot itself needs on the host (its manual, "System
# requirements"). Kept separate so a failed build does not redo the install.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bc \
      build-essential \
      bzip2 \
      ca-certificates \
      cpio \
      file \
      patch \
      perl \
      python3 \
      rsync \
      unzip \
      wget \
      xz-utils \
 && rm -rf /var/lib/apt/lists/*

# Part 2: build only the toolchain (`make toolchain`) from a pinned Buildroot
# release, install it to /opt/riscv32-nommu, then delete the sources and build
# tree in the same layer so they never reach the final image. elf2flt has no
# --version flag, so the layer also records the versions Buildroot chose in
# /opt/riscv32-nommu/VERSIONS for tools/versions.sh to print.
# BR2_I_KNOW_WHAT_I_AM_DOING allows building as root, which is fine in a
# throwaway container.
ARG BUILDROOT_VERSION=2026.02.3
ARG BUILDROOT_SHA256=65528a544f1e07c2f5ec487beca483bd380a6af8351a45f3649a19a0e8b63de2
COPY tools/buildroot-toolchain.defconfig /tmp/toolchain.defconfig
RUN set -eux; \
    export BR2_I_KNOW_WHAT_I_AM_DOING=y; \
    cd /tmp; \
    wget -nv "https://buildroot.org/downloads/buildroot-${BUILDROOT_VERSION}.tar.gz"; \
    echo "${BUILDROOT_SHA256}  buildroot-${BUILDROOT_VERSION}.tar.gz" | sha256sum -c -; \
    tar -xzf "buildroot-${BUILDROOT_VERSION}.tar.gz"; \
    cd "buildroot-${BUILDROOT_VERSION}"; \
    make O=/tmp/br-out BR2_DEFCONFIG=/tmp/toolchain.defconfig defconfig; \
    make O=/tmp/br-out toolchain -j"$(nproc)"; \
    hdr=/opt/riscv32-nommu/riscv32-buildroot-linux-uclibc/sysroot/usr/include/linux/version.h; \
    code="$(sed -n 's/^#define LINUX_VERSION_CODE //p' "$hdr")"; \
    { echo "buildroot ${BUILDROOT_VERSION}"; \
      echo "elf2flt $(sed -n 's/^ELF2FLT_VERSION = //p' package/elf2flt/elf2flt.mk)"; \
      echo "uclibc-ng $(sed -n 's/^UCLIBC_VERSION = //p' package/uclibc/uclibc.mk)"; \
      echo "linux-headers $((code >> 16)).$(((code >> 8) & 255)).$((code & 255))"; \
    } > /opt/riscv32-nommu/VERSIONS; \
    cd /; \
    rm -rf /tmp/buildroot-* /tmp/br-out /tmp/toolchain.defconfig
ENV PATH="/opt/riscv32-nommu/bin:${PATH}"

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
#   qemu-user         qemu-riscv32 runs one RV32 Linux program on the host's
#                     kernel, so tests/sys.test.mjs can check userland/sys.h
#                     without booting a machine.
#   ca-certificates   so later layers can download over HTTPS.
#   flex, bison       build Kconfig's parser: `make tinyconfig` fails without
#                     them. (bc, which kbuild also runs, is in the Buildroot
#                     layer above.) Here, not there, so editing this list keeps
#                     the 30-minute Buildroot layer cached.
#   libssl-dev        OpenSSL headers for the kernel's host tools (module and
#                     certificate signing), in case a kernel option needs them.
#   libelf-dev        libelf headers for host tools that read ELF objects
#                     (objtool, resolve_btfids), likewise.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bison \
      build-essential \
      ca-certificates \
      cpio \
      device-tree-compiler \
      flex \
      libelf-dev \
      libssl-dev \
      qemu-system-misc \
      qemu-user \
      xz-utils \
 && rm -rf /var/lib/apt/lists/*

# --- Node.js ---------------------------------------------------------------
# Debian's own nodejs is 20.x (end of life), so we take the official tarball.
# Pinned by version and SHA-256: the build fails loudly if the download is not
# the exact file we reviewed. Node publishes one tarball per CPU, so there is
# one checksum per architecture (BuildKit sets TARGETARCH to amd64 or arm64).
ARG TARGETARCH
ARG NODE_VERSION=24.22.3
ARG NODE_SHA256_AMD64=4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb
ARG NODE_SHA256_ARM64=6e51a2ada00f0011cc266f65d98922b403d7ad88f809ca2aa615a5fe1ce6e86c
RUN case "$TARGETARCH" in \
      amd64) node_arch=x64;   node_sha=$NODE_SHA256_AMD64 ;; \
      arm64) node_arch=arm64; node_sha=$NODE_SHA256_ARM64 ;; \
      *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac \
 && apt-get update && apt-get install -y --no-install-recommends curl \
 && curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${node_arch}.tar.xz" \
 && echo "${node_sha}  node-v${NODE_VERSION}-linux-${node_arch}.tar.xz" | sha256sum -c - \
 && tar -xJf "node-v${NODE_VERSION}-linux-${node_arch}.tar.xz" -C /usr/local --strip-components=1 \
 && rm "node-v${NODE_VERSION}-linux-${node_arch}.tar.xz" \
 && apt-get purge -y curl && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/*

# --- terser ----------------------------------------------------------------
# The minifier tools/pack.js runs to build linux.html. It is an npm package, so
# it is pinned twice: package.json names one exact version, and the committed
# package-lock.json fixes the version and integrity hash of every dependency
# too. `npm ci` installs exactly the lockfile and fails if a download does not
# match its hash, so the registry cannot change the shipped bytes under us.
# It installs into /opt/terser, outside /work: the repo is mounted over /work
# at run time, which would hide anything installed there. Last layer, so a
# version bump rebuilds only this.
COPY tools/terser/package.json tools/terser/package-lock.json /opt/terser/
RUN cd /opt/terser && npm ci --ignore-scripts && npm cache clean --force
ENV PATH="/opt/terser/node_modules/.bin:${PATH}"
