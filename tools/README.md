# tools/

Build tooling that ships with the repo: `flatcc.sh` (the only way to build flat binaries), `versions.sh` (prints every toolchain version), `kernel-probe.sh` (does a release build as RV32 no-MMU?), `buildroot-toolchain.defconfig`, and `flat-test/` (boots a flat init on a real no-MMU kernel). The packer and size report arrive later.

`qemu-build.sh` and `buildroot-qemu.defconfig` build the reference RV32 no-MMU kernel and BusyBox initramfs with Buildroot (`make qemu-image`); `qemu-boot.mjs` boots it in QEMU and checks the shell and kernel version (`make qemu-boot`).
