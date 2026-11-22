# kernel/

Everything needed to rebuild our kernel from the pinned mainline release. Kernel source is never committed: it is downloaded and verified on every build.

- `VERSION`: the pinned release (version, URL, SHA-256).
- `fetch.sh`: downloads the tarball into the git-ignored `.cache/` and refuses a wrong checksum.
- `config.fragment`: the options we set on top of `make tinyconfig`, one why-comment each.
- `patches/`: our kernel patches, if any (the directory does not exist until the first one).
- `build.sh`: fetch, patch, configure and build, in the toolchain container.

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
6. copies the outputs and prints the build-time line.

Outputs, in the git-ignored `build/kernel/`:

- `Image`: the kernel;
- `config`: the final `.config`;
- `build-time.txt`: the last line `build.sh` prints, `kernel build: <S>s (<M> min) on <N> cores, Image <B> B, <date>`.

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
- `# CONFIG_X is not set` holds if no line starts with `CONFIG_X=`;
- other comment lines and blank lines are ignored.

## Tests

`test-fetch.sh` tests `fetch.sh`. `test-build.sh` tests `build.sh` with fakes only (a fake tarball, stub `make` and `wget`, the real GNU `patch`), so it takes seconds and needs no network. `KERNEL_REAL_BUILD=1` adds a real cold and warm build, which needs the network or a cached tarball, about 1.5 GB of space and minutes:

    docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh kernel/test-build.sh
    docker run --rm -v "$PWD":/work -w /work linuxhtml-tools env KERNEL_REAL_BUILD=1 sh kernel/test-build.sh
