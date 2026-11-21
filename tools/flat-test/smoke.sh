#!/bin/sh
# Smoke test for the flat-binary recipe: build tools/flatcc.sh's output, run it
# as /init on a real no-MMU RISC-V Linux kernel under QEMU, and check the output.
# Runs INSIDE the toolchain container:
#
#   docker volume create lhtml-k      # keeps the kernel build between runs
#   docker run --rm -v lhtml-k:/k -v "$PWD":/work -w /work linuxhtml-tools \
#       tools/flat-test/smoke.sh
#
# The kernel here is a throwaway "does a flat binary load" kernel (mainline
# 6.18.7, nommu_virt_defconfig plus the fragment from Buildroot's
# qemu_riscv32_nommu_virt_defconfig). It is NOT the project kernel (milestone 5).
# It needs flex, bison, bc, libssl-dev and libelf-dev, which the image does not
# have yet; this script installs them with apt when it has to build the kernel.
set -eu

K="${KDIR:-/k}"
KVER=6.18.7
KSHA=b726a4d15cf9ae06219b56d87820776e34d89fbc137e55fb54a9b9c3015b8f1e
HERE="$(cd "$(dirname "$0")" && pwd)"
export ARCH=riscv CROSS_COMPILE=riscv32-buildroot-linux-uclibc-

if [ ! -f "$K/Image" ]; then
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends flex bison bc libssl-dev libelf-dev wget
  cd "$K"
  [ -f "linux-$KVER.tar.xz" ] || wget -nv "https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-$KVER.tar.xz"
  echo "$KSHA  linux-$KVER.tar.xz" | sha256sum -c -
  [ -d "linux-$KVER" ] || tar xf "linux-$KVER.tar.xz"
  cd "linux-$KVER"
  make nommu_virt_defconfig
  # Same options Buildroot's linux-nommu.config adds, minus networking/disk.
  cat > "$K/frag.config" <<'CFG'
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
  scripts/kconfig/merge_config.sh -m .config "$K/frag.config"
  # nommu_virt_defconfig is 64-bit; switch it to 32-bit.
  scripts/config -d ARCH_RV64I -d CMODEL_MEDLOW -d CMODEL_MEDANY -d EFI -d EFI_STUB
  make olddefconfig
  make -j"$(nproc)" Image
  cp arch/riscv/boot/Image "$K/Image"
fi

work="$(mktemp -d)"
"$HERE/../flatcc.sh" -Os -o "$work/init.flt" "$HERE/init.c"

# The initramfs: /init is our flat binary; /dev/console lets it print.
mkdir "$work/root" "$work/root/dev"
mknod "$work/root/dev/console" c 5 1
cp "$work/init.flt" "$work/root/init"
( cd "$work/root" && find . | cpio -o -H newc --quiet ) > "$work/rootfs.cpio"

timeout 60 qemu-system-riscv32 -M virt -bios none -cpu rv32,mmu=off -m 64M \
  -nographic -no-reboot -kernel "$K/Image" -initrd "$work/rootfs.cpio" \
  -append "console=ttyS0 panic=-1" 2>&1 | tr -d '\r' > "$work/out.txt" || true

cat "$work/out.txt"
if grep -q '^FAIL' "$work/out.txt" || ! grep -q '^INIT-DONE' "$work/out.txt"; then
  echo "flat smoke test: FAILED" >&2
  exit 1
fi
echo "flat smoke test: ok ($(grep -c '^PASS' "$work/out.txt") checks passed)"
