#!/bin/sh
# Make the reference boot inputs, build/ref/Image and build/dts/ref.dtb
# (issue #33). Runs INSIDE the toolchain container; use `make ref-image`.
#
# REF_NO_BOOT makes ref-boot.sh stop after verifying the zip and unzipping
# Image, so this needs no gcc and never builds or runs mini-rv32ima. ref-dts.sh
# runs only when the DTB is missing, because it also rewrites the committed
# docs/notes/ref-machine.dts.
set -eu
cd "$(dirname "$0")/.."
REF_NO_BOOT=1 tools/ref-boot.sh
[ -f build/dts/ref.dtb ] || tools/ref-dts.sh
