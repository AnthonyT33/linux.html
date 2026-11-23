# kernel/

Everything needed to rebuild our kernel from the pinned mainline release. Kernel source is never committed: the tarball is downloaded once into the cache and re-verified on every build.

- `VERSION`: the pinned release (version, URL, SHA-256).
- `fetch.sh`: downloads the tarball into the git-ignored `.cache/` and refuses a wrong checksum.
- `config.fragment`: the options we set on top of `make tinyconfig`, one why-comment each.
- `patches/`: our kernel patches, if any (the directory does not exist until the first one).
- `build.sh`: fetch, patch, configure and build, in the toolchain container.
- `breakdown.sh`: where the built kernel's bytes go (below, "Size breakdown").

## Building

    make kernel

On a Windows host without `make` (Git Bash; `MSYS_NO_PATHCONV=1` stops it rewriting `/work`):

    MSYS_NO_PATHCONV=1 docker run --rm -e LHTML_IN_CONTAINER=1 -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools make kernel

One run of `build.sh`:

1. deletes the previous outputs, so a failed run never leaves an old `Image` behind;
2. runs `fetch.sh`, which re-verifies the tarball even when it is cached;
3. extracts the tarball and applies the patches, only if the stamp (below) has changed;
4. runs `make tinyconfig`, merges `config.fragment` with `merge_config.sh -m`, runs `make olddefconfig`, and checks the fragment held;
5. builds `Image` out of tree with the Buildroot cross-compiler (`ARCH=riscv`, `CROSS_COMPILE=riscv32-buildroot-linux-uclibc-`);
6. copies the outputs, prints the initramfs listing, then the build-time line.

Outputs, in the git-ignored `build/kernel/`:

- `Image`: the kernel;
- `config`: the final `.config`;
- `initramfs.cpio`: the root filesystem archive packed into `Image` (below);
- `build-time.txt`: the last line `build.sh` prints, `kernel build: <S>s (<M> min) on <N> cores, Image <B> B, <date>`.

## Initramfs

The initramfs is the root filesystem the kernel unpacks into RAM before it runs `/init` as process 1. It is built into `Image`:

- The list is `userland/initramfs.list`, in `gen_init_cpio`'s format: `/dev`, `/dev/console`, `/init` (`build/userland/init.flt`), `/bin`, `/bin/sh` (`build/userland/sh.flt`), the tools `/bin/cat`, `/bin/ls`, `/bin/mkdir` and `/bin/rm` (each `build/userland/<name>.flt`), and the empty `/proc` and `/tmp`. It lives with the userland because it changes when a program is added.
- `CONFIG_INITRAMFS_SOURCE` names it by its container path, `/work/userland/initramfs.list`, and the list names `/work/build/userland/init.flt`, `sh.flt` and the tools' `.flt` files. kbuild runs `gen_initramfs.sh` in its objtree in the volume, so a relative path would not find the repo; every container run mounts the repo at `/work`.
- `CONFIG_INITRAMFS_COMPRESSION_NONE`: the archive is stored raw, because the page compresses everything once. With `RD_GZIP` on, the choice would otherwise be GZIP. So the kernel needs no initramfs decompressor, and all seven `RD_*` options are off (#61).
- `/dev/console` is a static node (c 5 1) in the archive, because there is no devtmpfs: without it the kernel cannot open a console for `/init`, and `/init` has no output.
- `build.sh` exports `KBUILD_BUILD_TIMESTAMP=@0` and `KBUILD_BUILD_VERSION=1`, whatever the caller sets. kbuild hands the time to `gen_init_cpio`, so every entry has mtime 0 and two builds give the same archive bytes. The kernel does not apply those mtimes when it unpacks (`INITRAMFS_PRESERVE_MTIME` is off, #61), so files in the guest carry their creation time; the archive bytes do not depend on that option. The fixed build number stops a relink (after a new `init.flt`) from changing the banner's `#N`. The banner then ends `#1 @0`.
- `make kernel` runs `make userland` first. Running `build.sh` directly without `build/userland/init.flt`, `sh.flt` or a tool's `.flt` fails in `gen_init_cpio`, with no `Image`.
- After `make Image`, `build.sh` copies kbuild's `usr/initramfs_data.cpio` to `build/kernel/initramfs.cpio` and prints its `cpio -tv` listing, one line per entry, before the build-time line.

## Where it builds: the `lhtml-kernel` volume

The source tree and the objects live in the Docker volume `lhtml-kernel`, mounted at `/kbuild` (`KERNEL_BUILD` overrides it), not in the repo:

- Docker Desktop's Windows mount is case-insensitive, and the kernel has file names that differ only in case (`xt_CONNMARK.h` and `xt_connmark.h`). Extracting onto `/work` would silently overwrite one with the other.
- The mount is also slow for about 90,000 small files.

Inside the volume, `src` is the extracted, patched tree (kbuild never writes into it), `out` is the `O=` build dir, and `stamp` names what `src` was made from.

`make clean` does not touch the volume. To force a cold build, run `docker volume rm lhtml-kernel`. Running `kernel/build.sh` inside `make shell`, which has no volume, builds into the container's own filesystem, which is lost when the shell exits.

## The stamp rule

The stamp is the tarball's SHA-256 followed by the name and SHA-256 of each patch. If it matches, `src` and `out` are reused and kbuild recompiles only what changed. Otherwise `stamp`, `src` and `out` are all deleted, the tarball is extracted, every patch is applied, and the stamp is written last. So a version bump or any patch change (added, removed, renamed or edited) rebuilds from scratch, and a run that dies half way never leaves a stamped tree.

A `config.fragment` edit does not wipe anything: the config is regenerated on every run, so the next build recompiles only what the changed options touch.

The stamped tree is trusted as it is, like any kbuild `O=` cache. Only the tarball is re-verified on every run.

## Patches

- Named `NNNN-topic.patch`, in git format, applied with `-p1` in byte order of their names. Other files in `patches/` (a README) are ignored.
- Each must apply exactly: an offset is fine, fuzz is not, because a fuzzy apply after a version bump can put a change in the wrong place without a warning.
- A run stops with `build.sh: patch <name> failed` on a hunk that does not apply, a file the tree lacks, a zero-byte patch, or a patch that is already applied (for example one a version bump made upstream). Patching never prompts and never assumes a patch is reversed.

## The fragment check

`olddefconfig` silently drops an option whose dependencies are unmet, so after it `build.sh` checks every fragment line against the final `.config` and stops before `make Image` with `build.sh: config.fragment: <line> not in final .config`:

- `CONFIG_X=v` must appear as that whole line;
- `# CONFIG_X is not set`, exactly, holds if no line starts with `CONFIG_X=`;
- blank lines, a lone `#` and `# ` comments are ignored, but a comment must not start with `# CONFIG_` unless it is the exact not-set form;
- any other line (an indented option, `FOO=y`, `#CONFIG_X is not set`, a not-set line with a trailing space) stops the run with `build.sh: config.fragment: <line> is not a CONFIG_ line`, because `merge_config.sh` would ignore it and the typo would never be checked.

Every option line in `config.fragment` has its own why-comment directly above it (`test-build.sh` B12 checks this). A comment that starts with `Guard:` marks a line the fragment cannot set, because another option selects the symbol or turns it off; it is there so the check fails if that stops holding. `PHYS_RAM_BASE_FIXED` with `PHYS_RAM_BASE=0x80000000` links the kernel where our machine's RAM starts (`RAM_BASE` in `emulator/memory.js`); without it a no-MMU kernel is relocatable and linked at 0. `RISCV_ISA_FALLBACK` lets 6.18 read our tree's older `riscv,isa = "rv32ima"`: without it the kernel parses only `riscv,isa-base` and `riscv,isa-extensions` and boots with an empty ISA list. Our kernel prints no messages (`PRINTK=n`, #81), so this shows only in version 1's boot log (tag `v1-410k`): without the option its `riscv: base ISA extensions` and `riscv: ELF capabilities` lines print an empty list, and with it the log adds `Falling back to deprecated "riscv,isa"` and both lines read `aim`. The option is still needed, because ISA detection does not depend on printk. The old property costs no DTB bytes, against about 70 for the new pair, and the Image is the same raw size (20 B smaller gzipped).

The last line is checked even without a trailing newline. A CRLF fragment means the same as its LF form: one trailing CR is stripped from each line before the check, CRs are stripped from the final `.config`, and messages never include a CR.

## Size breakdown

    make kernel-size

On a Windows host without `make`:

    MSYS_NO_PATHCONV=1 docker run --rm -e LHTML_IN_CONTAINER=1 -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools make kernel-size

`breakdown.sh` reads the tree the last `make kernel` left in the volume and builds nothing, so run `make kernel` first. It reads `out/vmlinux`, `out/vmlinux.a`, each `lib.a` under `out/` and `out/arch/riscv/boot/Image`, and writes nothing there or in the cwd. A missing input stops it with a message naming the path and `make kernel`, and leaves no document. It writes `build/kernel/breakdown.md` and prints the same bytes. The document has four tables, each sorted by size, largest first, with ties in name order:

- **Subsystems**: one row per directory, cut to its first two components (`init`, `kernel/time`, `drivers/tty`, `arch/riscv`), with its number of objects and their Text, Data, Bss and Image bytes; then `linker and padding`, then `total`.
- **Objects (top 30)**: the 30 largest objects by Image bytes.
- **Symbols (top 30)**: the 30 largest symbols in `vmlinux` (`nm --size-sort`) of the types that take Image bytes (`T t D d R r G g W V`; bss is left out).
- **Strings**: two rows, `printk with level` and `all strings`, with their count, raw bytes, share of the Image, and gzip marginal.

Every `%` is against the Image file's bytes, except `% of gzip`.

**How objects are sized, and the error.** The objects are every member of `vmlinux.a` (built-in objects are linked whole), plus each `lib.a` member that defines a global name `vmlinux` also defines. On 6.18 that second pass adds nothing: kbuild puts every `lib.a` into `vmlinux.a` (`KBUILD_VMLINUX_OBJS` in the top `Makefile`), so all 57 `lib.a` members are linked whole and then garbage-collected like any other object, and the 43 the pass finds are already in `vmlinux.a`. The pass is kept for trees that link `lib.a` as a library, where a member is linked only when something uses it. A file in both archives counts once. Their sizes are Berkeley `size` of each object before linking: Text is code and read-only data, Data is other sections with contents, Bss is sections without contents, and Image = Text + Data, because bss is not in the Image. `linker and padding` = the Image's bytes minus the objects' Image bytes, so the column adds up to the Image exactly. That row holds alignment gaps, data the linker makes, objects linked outside `vmlinux.a` (`init/version-timestamp.o`), and, with a minus sign, input the linker throws away. Our config has `LD_DEAD_CODE_DATA_ELIMINATION=y`, so the linker drops every function and data item nothing uses (`--gc-sections`). RISC-V linker relaxation also shrinks code after the objects are built: the linker rewrites a call's `auipc`+`jalr` pair into one `jal` when the target is near enough (it is on, because `--no-relax` is only passed with `DYNAMIC_FTRACE`). On our tree the two make the row large and negative (about a quarter of the Image). The object and subsystem figures are therefore an upper bound on what each object ships. The Symbols table and the Strings rows are read after linking, so they are exact. On a tree that links `lib.a` as a library, a member whose global names are all defined elsewhere as well would be missed.

**How strings are counted, and the error.** The Image is split at every NUL. A record is a run of non-NUL bytes that ends at a NUL, so a run at the end of the file with no NUL is not one. The linker merges identical strings, so each one counts once, as it ships.

- `printk with level` is a lower bound: records that start with KERN_SOH (0x01) and a level `0` to `7` or `c`, then only TAB, LF or 0x20 to 0x7e. It misses `printk` without a level, `dev_*` formats, panic and BUG texts, other string arguments, and a format the linker tail-merged into another string.
- `all strings` is an upper bound: those, plus every record of 8 or more bytes made only of TAB, LF or 0x20 to 0x7e. It also counts strings that are not printk (sysfs names, option strings, the programs' strings in the initramfs) and the rare printable run in code or data.

Raw adds one byte per record for its NUL. The gzip marginal is gzip(Image) minus gzip(the Image with those records and their NULs cut out), both `gzip -9n`: the same marginal method as `make size`'s table.

## Tests

`test-fetch.sh` tests `fetch.sh`. `test-build.sh` tests `build.sh` with fakes only (a fake tarball, stub `make` and `wget`, the real GNU `patch`), so it takes seconds and needs no network. `KERNEL_REAL_BUILD=1` adds a real cold and warm build, which needs the network or a cached tarball, about 1.5 GB of space and minutes:

    docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh kernel/test-build.sh
    docker run --rm -v "$PWD":/work -w /work linuxhtml-tools env KERNEL_REAL_BUILD=1 sh kernel/test-build.sh

`test-breakdown.sh` tests `breakdown.sh` on a small fixture tree of real RV32 objects it builds itself, so it needs no kernel build. `KERNEL_REAL_BUILD=1` also runs the script on the real volume, after `make kernel` (details in `tests/README.md`):

    docker run --rm -e LHTML_IN_CONTAINER=1 -v "$PWD":/work -w /work linuxhtml-tools sh kernel/test-breakdown.sh
    docker run --rm -e KERNEL_REAL_BUILD=1 -e LHTML_IN_CONTAINER=1 -v lhtml-kernel:/kbuild -v "$PWD":/work -w /work linuxhtml-tools sh kernel/test-breakdown.sh
