#!/bin/sh
# Print the version of every tool in the toolchain container, and fail if one
# is missing or cannot do the job it is here for. Run inside the container:
#   docker run --rm -v "$PWD":/work -w /work <image> tools/versions.sh
# (the script is not baked into the image, so the repo is mounted).
#
# Each version is also recorded by hand in docs/notes/m1.md; this script is how
# you check that the notes and the container still agree.

TRIPLE=riscv32-buildroot-linux-uclibc
status=0

# show LABEL COMMAND...  prints "LABEL: <first line of output>" or marks it missing.
show() {
    label=$1; shift
    # A pipeline's status is that of its last command, so test for the tool
    # first; otherwise a "not found" error would be printed as a version.
    if command -v "$1" >/dev/null 2>&1 && out=$("$@" 2>&1 | head -n 1) && [ -n "$out" ]; then
        printf '%-16s %s\n' "$label:" "$out"
    else
        printf '%-16s MISSING (%s)\n' "$label:" "$*"
        status=1
    fi
}

show host-gcc   gcc --version
show make       make --version
show cpio       cpio --version
show xz         xz --version
show dtc        dtc --version
show qemu-rv32  qemu-system-riscv32 --version
show qemu-user  qemu-riscv32 --version
show node       node --version
show terser     terser --version
show flex       flex --version
show bison      bison --version
show bc         bc --version
show cross-gcc  "$TRIPLE-gcc" --version
show cross-ld   "$TRIPLE-ld" --version

# elf2flt has no --version flag: the layer records what Buildroot chose.
if [ -f /opt/riscv32-nommu/VERSIONS ]; then
    while read -r name version; do
        printf '%-16s %s\n' "$name:" "$version"
    done < /opt/riscv32-nommu/VERSIONS
else
    echo "VERSIONS file missing from /opt/riscv32-nommu"; status=1
fi
command -v "$TRIPLE-elf2flt" >/dev/null || { echo "elf2flt: MISSING"; status=1; }

# Capability checks: a tool can exist yet lack the feature we need.
# xz lists its filters under --long-help, not --help.
if xz --long-help | grep -q -- '--riscv'; then
    echo "xz --riscv:      listed in --long-help"
else
    echo "xz --riscv:      MISSING (xz 5.6 or later is needed)"; status=1
fi
# Match the exact "-march=" line; plain sed also caught "-march=help".
march=$("$TRIPLE-gcc" -Q --help=target 2>/dev/null | awk '$1 == "-march=" { print $2 }')
echo "cross -march:    $march"
case $march in rv32imac*) ;; *) echo "cross -march:    expected rv32imac..., wrong ISA"; status=1 ;; esac
# libssl-dev and libelf-dev have no binary to run: check their headers.
for h in openssl/ssl.h gelf.h; do
    if [ -f "/usr/include/$h" ]; then
        printf '%-16s present\n' "$h:"
    else
        printf '%-16s MISSING\n' "$h:"; status=1
    fi
done

exit $status
