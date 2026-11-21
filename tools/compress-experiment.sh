#!/bin/sh
# Offline compression experiment (issue #13): how small can a kernel get?
# Runs INSIDE the toolchain container.
#
#   tools/compress-experiment.sh <kernel-file>
#
# Compresses the file with gzip -9, xz -9e, xz -9e with the RISC-V branch filter,
# and zpaq (a context-mixing compressor), checks that every result decompresses
# back to the original, and prints a Markdown table on stdout. Progress and the
# round-trip checks go to stderr.
#
# Columns: size, percent of raw, then three estimates of the size the bytes take
# inside an HTML file:
#   base64      4 chars per 3 bytes
#   1 B/char    one byte per character in a single-byte-charset file, plus one
#               extra byte for each byte that needs a backslash escape in a JS
#               string (NUL, LF, CR, backslash, single quote)
#   UTF-8       the same bytes written as characters in a UTF-8 file: each byte
#               of 0x80 or more takes two bytes
# The last column is the best of three decompression runs. They use the real
# command-line tools in a container, so they are only a rough guide to relative
# speed; a decoder written in JavaScript will be slower.
#
# zpaq is built from a pinned source release (a context-mixing compressor in
# one C++ file, public domain): the URL and SHA-256 below.
set -eu
cd "$(dirname "$0")/.."

ZPAQ_VERSION=7.15
ZPAQ_URL="https://github.com/zpaq/zpaq/archive/refs/tags/$ZPAQ_VERSION.tar.gz"
ZPAQ_SHA256=64280d86cd38ad5ebc1c6415b17eb09ee292078d772176b90e16287687191efe

[ $# -eq 1 ] || { echo "usage: tools/compress-experiment.sh <kernel-file>" >&2; exit 2; }
K="$1"
[ -f "$K" ] || { echo "compress-experiment: $K: no such file" >&2; exit 1; }
case "$K" in /*) ;; *) K="$PWD/$K";; esac

CX="${CX_DIR:-$PWD/build/cx}"
mkdir -p "$CX"

# --- build zpaq once, from the pinned source -----------------------------------
if [ ! -x "$CX/zpaq" ]; then
  [ -f "$CX/zpaq-$ZPAQ_VERSION.tar.gz" ] || wget -nv -O "$CX/zpaq-$ZPAQ_VERSION.tar.gz" "$ZPAQ_URL" >&2
  if ! echo "$ZPAQ_SHA256  $CX/zpaq-$ZPAQ_VERSION.tar.gz" | sha256sum -c - >&2; then
    rm -f "$CX/zpaq-$ZPAQ_VERSION.tar.gz"; echo "compress-experiment: zpaq source failed its checksum, deleted" >&2; exit 1
  fi
  (cd "$CX" && tar -xzf "zpaq-$ZPAQ_VERSION.tar.gz" \
    && g++ -O3 -DNDEBUG -o zpaq "zpaq-$ZPAQ_VERSION/zpaq.cpp" "zpaq-$ZPAQ_VERSION/libzpaq.cpp" -pthread -Dunix) >&2
fi

W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT
cp "$K" "$W/kernel"
N=$(wc -c < "$K")

# Compress to $W/<tag>, decompress to $W/<tag>.out, compare; print nothing.
# $1 tag; $2 compress command (reads $W/kernel, writes $W/$1); $3 decompress command.
run() {
  tag=$1
  echo "compressing: $tag" >&2
  sh -c "$2"
  best=
  for i in 1 2 3; do
    t0=$(date +%s%N)
    sh -c "$3"
    t1=$(date +%s%N)
    ms=$(( (t1 - t0) / 1000000 ))
    if [ -z "$best" ] || [ "$ms" -lt "$best" ]; then best=$ms; fi
  done
  cmp -s "$W/kernel" "$W/$tag.out" || { echo "compress-experiment: $tag did not round-trip" >&2; exit 1; }
  echo "$tag: round-trip ok" >&2
  echo "$best" > "$W/$tag.ms"
}

run gzip  "gzip -9 -n < $W/kernel > $W/gzip"                          "gzip -dc < $W/gzip > $W/gzip.out"
run xz    "xz -9e -c < $W/kernel > $W/xz"                              "xz -dc < $W/xz > $W/xz.out"
run xz+riscv "xz -9e --riscv --lzma2=preset=9e -c < $W/kernel > $W/xz+riscv" "xz -dc < $W/xz+riscv > $W/xz+riscv.out"
run cm    "cd $W && $CX/zpaq add $W/cm.zpaq kernel -method 5 -threads 1 > /dev/null && cp $W/cm.zpaq $W/cm" \
          "rm -rf $W/zout && $CX/zpaq extract $W/cm.zpaq -to $W/zout -threads 1 > /dev/null && cp $W/zout/kernel $W/cm.out"

# --- the table ---------------------------------------------------------------
est() { # $1 file -> "base64 onebyte utf8"
  node -e '
const b = require("fs").readFileSync(process.argv[1]); let hi = 0, esc = 0;
for (const c of b) { if (c >= 128) hi++; if (c === 0 || c === 10 || c === 13 || c === 92 || c === 39) esc++; }
console.log(Math.ceil(b.length / 3) * 4, b.length + esc, b.length + esc + hi);
' "$1"
}
echo "Kernel: $(basename "$K"), $N bytes. xz $(xz --version | head -1 | awk '{print $4}'), gzip $(gzip --version | head -1 | awk '{print $2}'), zpaq $ZPAQ_VERSION (-method 5)."
echo
echo "| Format | Size (B) | % of raw | base64 (B) | 1 B/char (B) | UTF-8 (B) | Decompress (ms) |"
echo "| --- | ---: | ---: | ---: | ---: | ---: | ---: |"
row() { # $1 tag, $2 label, $3 file, $4 ms
  set -- "$1" "$2" "$3" "$4" $(est "$3")
  size=$(wc -c < "$3")
  pct=$(awk -v s="$size" -v n="$N" 'BEGIN { printf "%.1f", 100 * s / n }')
  echo "| $2 | $size | $pct | $5 | $6 | $7 | $4 |"
}
row raw "raw" "$W/kernel" "-"
row gzip "gzip -9" "$W/gzip" "$(cat "$W/gzip.ms")"
row xz "xz -9e" "$W/xz" "$(cat "$W/xz.ms")"
row xz+riscv "xz+riscv -9e" "$W/xz+riscv" "$(cat "$W/xz+riscv.ms")"
row cm "cm (zpaq -m5)" "$W/cm" "$(cat "$W/cm.ms")"
