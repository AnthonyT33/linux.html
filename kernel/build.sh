#!/bin/sh
# Fetch, patch, configure and build the pinned kernel. Runs in the container:
#
#   make kernel
#
# The tree and objects live in $KERNEL_BUILD (default /kbuild, the lhtml-kernel
# volume), not in the repo: Docker Desktop's Windows mount is case-insensitive
# and the tarball has names that differ only in case. Only Image, the final
# .config, the initramfs archive and the build-time line land in build/kernel/.
# Overrides, used by kernel/test-build.sh: KERNEL_BUILD, and KERNEL_VERSION_FILE
# and KERNEL_CACHE, which fetch.sh reads.
set -eu
start=$(date +%s)
# Patches apply in byte order of their names, whatever the caller's locale.
export LC_ALL=C
# One fixed build time, whatever the caller sets: gen_init_cpio stamps every
# initramfs entry with it, so two builds give the same archive bytes.
export KBUILD_BUILD_TIMESTAMP=@0
# The banner's "#N" otherwise counts every relink in the volume, so a rebuilt
# archive (a new hello.flt) would change Image although its bytes did not.
export KBUILD_BUILD_VERSION=1

HERE="$(cd "$(dirname "$0")" && pwd)"
. "${KERNEL_VERSION_FILE:-$HERE/VERSION}"
KB="${KERNEL_BUILD:-/kbuild}"
OUT="$HERE/../build/kernel"

# A failed run must not leave an earlier run's Image for `make KERNEL=` to pack.
rm -f "$OUT/Image" "$OUT/config" "$OUT/build-time.txt" "$OUT/initramfs.cpio"

tarball="$(sh "$HERE/fetch.sh")"
tarball="$(printf '%s\n' "$tarball" | tail -n 1)"

set -- "$HERE"/patches/*.patch
[ -e "$1" ] || set --

# The stamp names the exact inputs of src: the tarball and every patch, by
# name and content. If it matches, src and out are reused as they are.
stamp="$KERNEL_SHA256"
for p; do stamp="$stamp
${p##*/} $(sha256sum < "$p" | cut -c1-64)"; done

if [ "$(cat "$KB/stamp" 2>/dev/null)" != "$stamp" ]; then
  # out was built from the old src, so it goes too. The stamp goes first, so a
  # run that dies half way never leaves a stamped, half-patched tree.
  rm -rf "$KB/stamp" "$KB/src" "$KB/out"
  mkdir -p "$KB/src"
  tar -xJf "$tarball" -C "$KB/src" --strip-components=1
  for p; do
    # -F0: no fuzz, so a version bump cannot put a change in the wrong place.
    # -N -f: never prompt and never un-apply a patch that looks reversed.
    # patch accepts an empty file, but here it is a forgotten placeholder.
    [ -s "$p" ] && patch -d "$KB/src" -p1 -F0 -N -f --no-backup-if-mismatch -i "$p" \
      || { echo "build.sh: patch ${p##*/} failed" >&2; exit 1; }
  done
  echo "$stamp" > "$KB/stamp"
fi

k() { make -C "$KB/src" O="$KB/out" ARCH=riscv CROSS_COMPILE=riscv32-buildroot-linux-uclibc- "$@"; }

# The config is regenerated every run: it takes seconds, and kbuild recompiles
# only what a changed option touches.
k tinyconfig
# merge_config.sh writes its temp file into the cwd; keep it out of src.
cd "$KB/out"
"$KB/src/scripts/kconfig/merge_config.sh" -m -O "$KB/out" "$KB/out/.config" "$HERE/config.fragment"
k olddefconfig
# Safeguard: real kconfig strips CRs and writes .config fresh, so this is a no-op
# there, but a .config that kconfig did not write (a stub, a future tool) may carry
# a CRLF fragment's CRs; drop them so the check below and build/kernel/config see
# plain LF lines.
tr -d '\r' < .config > .config.nocr && mv .config.nocr .config

# olddefconfig silently drops an option whose dependencies are unmet, so check
# that every fragment line held. A not-set symbol may also be absent. Any line
# that is not blank, a "# " comment or one of the two option forms is an error:
# merge_config.sh would quietly ignore it, so a typo (an indent, a missing space,
# a trailing space after "is not set") would otherwise never be checked.
# `|| [ -n "$l" ]` also checks a last line that has no newline; the CR strip
# lets a CRLF fragment mean what its LF form means.
cr=$(printf '\r')
while IFS= read -r l || [ -n "$l" ]; do
  l=${l%"$cr"}
  s=
  case $l in
    "# CONFIG_"*" is not set") s=${l#\# }; s=${s%" is not set"} ;;
    "# CONFIG_"*) ;;
    ""|"#"|"# "*) continue ;;
    CONFIG_*=*) s=${l%%=*} ;;
  esac
  case ${s#CONFIG_} in ""|*[!A-Za-z0-9_]*)
    echo "build.sh: config.fragment: $l is not a CONFIG_ line" >&2; exit 1 ;;
  esac
  case $l in
    "#"*) ! grep -q "^$s=" .config ;;
    *) grep -qxF -- "$l" .config ;;
  esac || { echo "build.sh: config.fragment: $l not in final .config" >&2; exit 1; }
done < "$HERE/config.fragment"

k -j"$(nproc)" Image

mkdir -p "$OUT"
cp arch/riscv/boot/Image "$OUT/Image"
cp .config "$OUT/config"
# The archive kbuild packed, kept so tests can read the guest's files, and its
# listing so a build log shows what the guest gets.
cp usr/initramfs_data.cpio "$OUT/initramfs.cpio"
cpio -tv < "$OUT/initramfs.cpio"
s=$(( $(date +%s) - start ))
echo "kernel build: ${s}s ($((s / 60)) min) on $(nproc) cores, Image $(wc -c < "$OUT/Image") B, $(date -u +%F)" \
  | tee "$OUT/build-time.txt"
