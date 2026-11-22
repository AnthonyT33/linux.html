# tools/

Build tooling that ships with the repo: `flatcc.sh` (the only way to build flat binaries), `versions.sh` (prints every toolchain version), `kernel-probe.sh` (does a release build as RV32 no-MMU?), `buildroot-toolchain.defconfig`, and `flat-test/` (boots a flat init on a real no-MMU kernel).

`pack.js` is the stage-1 packer (#38): `node tools/pack.js IMAGE DTB OUT` writes `OUT`, the single page. It reads its sources relative to itself (`../emulator`, `../web`), so a copied tree packs its own copy, and LF and CRLF checkouts give the same bytes.
- Code: the shipped emulator modules, the inspector's `emulator/disasm.js`, `web/term.js`, `web/loop.js`, the template's script and `web/unpack.js`, inlined into one classic script (rules in `web/README.md`), checked to compile, then minified with terser (top-level mangling, three compress passes, `ascii_only`).
- Payload: the DTB bytes followed by the image bytes, gzipped once by GNU `gzip -9n` (a child process; Node bundles Chromium's zlib fork, about 1.7% larger at level 9 on the reference payload, and `-n` with gzip's fixed OS byte makes the output host-independent), base64 without padding, placed in the unpacker's string literal. The only layout field is the split point, the DTB length, written into the unpacker as a number: `machine()` places both parts in RAM itself.
- `OUT` is the template with its script's content replaced, written once at the end: a build that fails (a source that does not compile as one script, a terser or gzip error, a missing input) exits non-zero with a message and leaves `OUT` as it was.
- The report, one `label: N` line each: `image` and `dtb` (input bytes), `gzip`, `base64` (as in the file), `code` (script bytes without the payload), `emulator` (the seven emulator modules minified alone the same way: the 12 KiB budget row), `inspector` (`disasm.js` minified alone the same way: the 16 KiB inspector budget row; the page's panel glue and run controls stay in the template's script, so they count in neither), `html` (file bytes outside the script), `total`, `cap margin` (1,048,576 − total) and `1e6 margin` (1,000,000 − total).

`make` builds `linux.html` from `KERNEL` and `DTB` (defaults `build/ref/Image` and `build/dts/ref.dtb`, made by `make ref-image` first) and succeeds at any size. `make size` does the same and then fails while `linux.html` is above the 1,048,576-byte cap, so it fails until Milestone 7. On the host, a `KERNEL` or `DTB` override must be a path under the repo, as only the repo is mounted into the container.

`terser/` pins the minifier: `package.json` names one exact terser version and the committed `package-lock.json` fixes every dependency's version and integrity hash. The Dockerfile's last layer runs `npm ci` of it into `/opt/terser` (outside `/work`, which the repo mount would hide) and puts its `.bin` on PATH. To bump it: change the version, run `npm install --package-lock-only` in `tools/terser`, rebuild the image.

`qemu-build.sh` and `buildroot-qemu.defconfig` build the reference RV32 no-MMU kernel and BusyBox initramfs with Buildroot (`make qemu-image`); `qemu-boot.mjs` boots it in QEMU and checks the shell and kernel version (`make qemu-boot`).

`ref-boot.sh` fetches, verifies (`ref/PINS`, `ref/SHA256SUMS`) and builds the mini-rv32ima reference emulator and its Linux image, then `ref-boot.mjs` boots it under a pseudo-terminal and records commands (`make ref-boot`). `boot-driver.mjs` is the console driver shared by both boot scripts. With `REF_NO_BOOT=1`, `ref-boot.sh` stops after unzipping `build/ref/Image`.

`ref-image.sh` makes the boot test's inputs (`make ref-image`; `make test` runs it first): it runs `REF_NO_BOOT=1 ref-boot.sh` (verify and unzip `build/ref/Image`, no gcc, no boot), then `ref-dts.sh` only if `build/dts/ref.dtb` is missing. `node-boot.sh` boots that Image on our own emulator (`make node-boot`, interactive): it runs `ref-image.sh`, then `exec`s `emulator/node-runner.js` with its arguments.

`riscv-tests.sh` fetches the pinned riscv-tests sources one file at a time (`riscv-tests/PINS`, `riscv-tests/SHA256SUMS`), verifies every file and builds the `rv32ui-p-*`, `rv32um-p-*` and `rv32ua-p-*` ELFs into `build/riscv-tests/` (`make riscv-tests`; `tests/riscv-tests.test.mjs` runs them).

`ref-dts.sh` extracts the reference device tree from the emulator source and decompiles it into `docs/notes/ref-machine.dts` (`dtc`).

`compress-experiment.sh` compresses one kernel with gzip, xz, xz+RISC-V filter and zpaq and prints a size table (issue #13; results in `docs/SIZE.md`).
