#!/bin/sh
# Boot the reference Image on our emulator with the Node runner (issue #32).
# Runs INSIDE the toolchain container; use `make node-boot`. Arguments go to
# emulator/node-runner.js (for example --trace=N or --until-trap=2).
#
# ref-boot.sh fetches, verifies and unzips build/ref/Image (REF_NO_BOOT skips
# its gcc build and boot). ref-dts.sh runs only when build/dts/ref.dtb is
# missing, because it also rewrites the committed docs/notes/ref-machine.dts.
set -eu
cd "$(dirname "$0")/.."
REF_NO_BOOT=1 tools/ref-boot.sh
[ -f build/dts/ref.dtb ] || tools/ref-dts.sh
exec node emulator/node-runner.js "$@"
