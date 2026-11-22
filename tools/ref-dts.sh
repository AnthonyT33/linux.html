#!/bin/sh
# Extract the reference machine's device tree and decompile it (issue #11).
# Runs INSIDE the toolchain container.
#
# mini-rv32ima embeds its device tree as a C byte array (default64mbdtc.h). We
# pull the bytes out into build/dts/ref.dtb (the binary a kernel reads) and let
# `dtc` turn it back into readable source, docs/notes/ref-machine.dts.
set -eu
cd "$(dirname "$0")/.."

[ -f build/ref/default64mbdtc.h ] || REF_FETCH_ONLY=1 tools/ref-boot.sh
mkdir -p build/dts
# The DTB header stores its own length (bytes 4-7, big-endian); keep exactly that many.
node -e '
const fs = require("node:fs");
const src = fs.readFileSync("build/ref/default64mbdtc.h", "utf8");
const bytes = Buffer.from(src.match(/0x[0-9a-fA-F]{2}/g).map((h) => parseInt(h, 16)));
if (bytes.readUInt32BE(0) !== 0xd00dfeed) throw new Error("not a DTB: bad magic");
fs.writeFileSync("build/dts/ref.dtb", bytes.subarray(0, bytes.readUInt32BE(4)));
'
dtc -I dtb -O dts build/dts/ref.dtb > docs/notes/ref-machine.dts
echo "ref-dts: wrote build/dts/ref.dtb ($(wc -c < build/dts/ref.dtb) bytes) and docs/notes/ref-machine.dts"
