# tools/

Build tooling that ships with the repo: `flatcc.sh` (the only way to build flat binaries), `versions.sh` (prints every toolchain version), `kernel-probe.sh` (does a release build as RV32 no-MMU?), `buildroot-toolchain.defconfig`, and `flat-test/` (boots a flat init on a real no-MMU kernel). The packer and size report arrive later.

`qemu-build.sh` and `buildroot-qemu.defconfig` build the reference RV32 no-MMU kernel and BusyBox initramfs with Buildroot (`make qemu-image`); `qemu-boot.mjs` boots it in QEMU and checks the shell and kernel version (`make qemu-boot`).

`ref-boot.sh` fetches, verifies (`ref/PINS`, `ref/SHA256SUMS`) and builds the mini-rv32ima reference emulator and its Linux image, then `ref-boot.mjs` boots it under a pseudo-terminal and records commands (`make ref-boot`). `boot-driver.mjs` is the console driver shared by both boot scripts. With `REF_NO_BOOT=1`, `ref-boot.sh` stops after unzipping `build/ref/Image`.

`ref-image.sh` makes the boot test's inputs (`make ref-image`; `make test` runs it first): it runs `REF_NO_BOOT=1 ref-boot.sh` (verify and unzip `build/ref/Image`, no gcc, no boot), then `ref-dts.sh` only if `build/dts/ref.dtb` is missing. `node-boot.sh` boots that Image on our own emulator (`make node-boot`, interactive): it runs `ref-image.sh`, then `exec`s `emulator/node-runner.js` with its arguments.

`riscv-tests.sh` fetches the pinned riscv-tests sources one file at a time (`riscv-tests/PINS`, `riscv-tests/SHA256SUMS`), verifies every file and builds the `rv32ui-p-*`, `rv32um-p-*` and `rv32ua-p-*` ELFs into `build/riscv-tests/` (`make riscv-tests`; `tests/riscv-tests.test.mjs` runs them).

`ref-dts.sh` extracts the reference device tree from the emulator source and decompiles it into `docs/notes/ref-machine.dts` (`dtc`).

`compress-experiment.sh` compresses one kernel with gzip, xz, xz+RISC-V filter and zpaq and prints a size table (issue #13; results in `docs/SIZE.md`).
