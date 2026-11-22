#!/bin/sh
# Boot the reference Image on our emulator with the Node runner (issue #32).
# Runs INSIDE the toolchain container; use `make node-boot`. Arguments go to
# emulator/node-runner.js (for example --trace=N or --until-trap=2).
#
# ref-image.sh makes build/ref/Image and build/dts/ref.dtb without gcc (it never
# builds mini-rv32ima), and runs ref-dts.sh only when the DTB is missing,
# because that also rewrites the committed docs/notes/ref-machine.dts.
set -eu
cd "$(dirname "$0")/.."
tools/ref-image.sh
exec node emulator/node-runner.js "$@"
