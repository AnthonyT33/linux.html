#!/bin/sh
# Tests for tools/compress-experiment.sh (issue #13): compress one kernel with
# gzip, xz, xz+riscv and a context-mixing compressor, and print a size table.
# Uses a small generated input so it runs in seconds; sizes are recomputed here
# with the plain tools and compared with the script's table.
#
#   docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh tests/compress-experiment-test.sh
set -u
cd "$(dirname "$0")/.."
T="$(mktemp -d)"
fails=0
ok()  { echo "PASS $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

# A deterministic 300 KB input with some structure (repeats plus noise), so
# every compressor has something to do. Includes NUL, CR, LF, backslash, quote.
node -e '
let x = 12345, out = Buffer.alloc(300000);
const rnd = () => (x = (x * 1103515245 + 12345) & 0x7fffffff) >> 8;
for (let i = 0; i < out.length; i++) out[i] = (i % 64 < 40) ? (i * 7) & 0xff : rnd() & 0xff;
require("fs").writeFileSync(process.argv[1], out);
' "$T/in.bin"
N=$(wc -c < "$T/in.bin")

# Usage errors
tools/compress-experiment.sh > "$T/o" 2>&1; check "no argument fails with usage" '[ $? -ne 0 ] && grep -qi usage "$T/o"'
tools/compress-experiment.sh "$T/missing" > "$T/o" 2>&1; check "missing file fails and names it" '[ $? -ne 0 ] && grep -q "missing" "$T/o"'

tools/compress-experiment.sh "$T/in.bin" > "$T/out" 2>"$T/err"; rc=$?
check "script succeeds on a real file" '[ $rc -eq 0 ]'
[ $rc -eq 0 ] || cat "$T/err"

# Rows look like: | label | size | % | base64 | 1 B/char | UTF-8 | ms |
row() { awk -F'|' -v l="$1" '{ split($2, a, " "); if (a[1] == l) { print; exit } }' "$T/out"; }
col() { row "$1" | awk -F'|' -v c="$2" '{gsub(/[ ,]/, "", $c); print $c}'; }

check "raw row size is the file size"  '[ "$(col raw 3)" = "$N" ]'
check "base64 of raw is 4*ceil(n/3)"   '[ "$(col raw 5)" = "$(( (N + 2) / 3 * 4 ))" ]'
G=$(gzip -9 -n < "$T/in.bin" | wc -c)
check "gzip row equals gzip -9 output" '[ "$(col gzip 3)" = "$G" ]'
X=$(xz -9e -c < "$T/in.bin" | wc -c)
check "xz row equals xz -9e output"    '[ "$(col xz 3)" = "$X" ]'
XR=$(xz -9e --riscv --lzma2=preset=9e -c < "$T/in.bin" | wc -c)
check "xz+riscv row matches xz with the filter chain" '[ "$(col xz+riscv 3)" = "$XR" ]'
check "context-mixing row is present and smaller than raw" '[ -n "$(col cm 3)" ] && [ "$(col cm 3)" -lt "$N" ]'
check "base64 column of gzip is 4*ceil(size/3)" '[ "$(col gzip 5)" = "$(( (G + 2) / 3 * 4 ))" ]'
# 1 byte/char estimate: size plus one for each byte that needs escaping in a JS string.
ESC=$(gzip -9 -n < "$T/in.bin" | node -e '
const b = require("fs").readFileSync(0); let e = 0;
for (const c of b) if (c === 0 || c === 10 || c === 13 || c === 92 || c === 39) e++;
console.log(b.length + e)')
check "1 byte/char estimate adds escapes" '[ "$(col gzip 6)" = "$ESC" ]'
check "decompression time present for every compressed row" 'for r in gzip xz xz+riscv cm; do [ -n "$(col $r 8)" ] || exit 1; done'
check "every format was round-trip verified" '[ "$(grep -c "round-trip ok" "$T/err")" -ge 4 ]'

rm -rf "$T"
[ "$fails" -eq 0 ] && echo "all ok" || { echo "$fails failed"; exit 1; }
