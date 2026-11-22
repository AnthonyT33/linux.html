#!/bin/sh
# Probe: does kernel release VERSION build an RV32 no-MMU Image? (issue #9)
# Runs INSIDE the toolchain container, one or more versions per call:
#
#   docker volume create lhtml-k
#   docker run --rm -v lhtml-k:/k -v "$PWD":/work -w /work linuxhtml-tools \
#       tools/kernel-probe.sh 6.18.64 6.12.118
#
# For each version it leaves, in /k/VERSION/: Image, config, build.log and
# RESULT ("ok" or "FAIL: <last error>"). The source tree is deleted afterwards
# to save disk. The recipe is the one proven in tools/flat-test/smoke.sh:
# nommu_virt_defconfig is 64-bit, so we add the Buildroot no-MMU fragment and
# switch the architecture choice to 32-bit.
#
# Trust note: the tarball is checked against kernel.org's own sha256sums.asc
# fetched at the same time. That catches a corrupt download, not a hostile
# mirror; the pinned release gets a hard-coded hash in kernel/VERSION instead.
set -u

K="${KDIR:-/k}"
export ARCH=riscv CROSS_COMPILE=riscv32-buildroot-linux-uclibc-

if ! command -v flex >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends flex bison bc libssl-dev libelf-dev wget
fi

probe() {
  ver="$1"
  dir="$K/$ver"
  base="https://cdn.kernel.org/pub/linux/kernel/v${ver%%.*}.x"
  mkdir -p "$dir" && cd "$dir" || return 1
  rm -f RESULT Image
  (
    set -e
    [ -f "linux-$ver.tar.xz" ] || wget -nv "$base/linux-$ver.tar.xz"
    wget -nv -O sha256sums.asc "$base/sha256sums.asc"
    grep " linux-$ver.tar.xz\$" sha256sums.asc | sha256sum -c -
    rm -rf src && mkdir src && tar -xf "linux-$ver.tar.xz" -C src --strip-components=1
    cd src
    make nommu_virt_defconfig
    cat > ../frag.config <<'CFG'
CONFIG_BLK_DEV_INITRD=y
# CONFIG_MMU is not set
CONFIG_SOC_VIRT=y
CONFIG_NONPORTABLE=y
CONFIG_ARCH_RV32I=y
CONFIG_BINFMT_FLAT=y
CONFIG_SERIAL_8250=y
CONFIG_SERIAL_8250_CONSOLE=y
CONFIG_SERIAL_OF_PLATFORM=y
CONFIG_PRINTK_TIME=y
CFG
    scripts/kconfig/merge_config.sh -m .config ../frag.config
    scripts/config -d ARCH_RV64I -d CMODEL_MEDLOW -d CMODEL_MEDANY -d EFI -d EFI_STUB
    make olddefconfig
    # The result must really be 32-bit and no-MMU, or "builds" means nothing.
    grep -q '^CONFIG_32BIT=y' .config || { echo "error: config is not 32-bit"; exit 1; }
    grep -q '^# CONFIG_MMU is not set' .config ||
      { echo "error: CONFIG_MMU stayed on (RV32 selects MMU in this release)"; exit 1; }
    cp .config ../config
    make -j"$(nproc)" Image
    cp arch/riscv/boot/Image ../Image
  ) > build.log 2>&1
  rc=$?
  if [ $rc -eq 0 ]; then
    echo ok > RESULT
  else
    echo "FAIL: $(grep -E 'error|Error|\*\*\*' build.log | tail -1)" > RESULT
  fi
  rm -rf src
  echo "$ver: $(cat RESULT) ($(stat -c %s Image 2>/dev/null || echo no-image) bytes)"
}

for v in "$@"; do probe "$v"; done
