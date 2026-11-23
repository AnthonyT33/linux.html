# Linux.html top-level Makefile.
#
# Two ideas, kept apart:
#   WHAT to build  -> the targets below.
#   WHERE it builds -> the RUN prefix. On the host it is a `docker run` of the
#                      toolchain image with this repo mounted at /work; inside
#                      the container (LHTML_IN_CONTAINER=1) it is empty, so the
#                      very same recipes run directly.
# Write every recipe that needs the toolchain as `$(RUN) <command>`.

IMAGE ?= linuxhtml-tools

# The kernel and device tree that `all` and `size` pack. Since Milestone 5 they
# are our kernel and tree; run `make kernel` first. For the reference, run
# `make ref-html`, which packs it into linux-ref.html. (IMAGE is the Docker
# image's name, hence KERNEL.) On the host, an override must be a path under
# the repo, because only the repo is mounted into the container.
KERNEL ?= build/kernel/Image
DTB    ?= build/dts/machine.dtb

# DOCKER is the common part of every host-side container run.
# MSYS_NO_PATHCONV stops Git Bash on Windows rewriting /work into a Windows path.
DOCKER := MSYS_NO_PATHCONV=1 docker run --rm -e LHTML_IN_CONTAINER=1 -v "$(CURDIR)":/work -w /work

ifeq ($(LHTML_IN_CONTAINER),1)
RUN    :=
RUN_IT :=
RUN_BR :=
RUN_K  :=
else
RUN    := $(DOCKER) $(IMAGE)
RUN_IT := $(DOCKER) -it $(IMAGE)
# RUN_BR also mounts the volume that holds the Buildroot tree and its output
# (several GB, so not in the repo and not in the image).
RUN_BR := $(DOCKER) -v lhtml-br:/br $(IMAGE)
# RUN_K mounts the volume that holds our kernel tree and objects. Not the repo
# mount: on Windows it is case-insensitive, and the kernel has file names that
# differ only in case.
RUN_K  := $(DOCKER) -v lhtml-kernel:/kbuild $(IMAGE)
endif

# Everything `make clean` deletes. All three are git-ignored build outputs.
OUTPUTS := build linux.html linux-ref.html

# Not files: without this, a file named `test` or `clean` (or the kernel/ or userland/ directory) would make make skip the recipe.
.PHONY: all help shell image test size clean qemu-image qemu-boot ref-boot ref-image ref-html riscv-tests node-boot kernel kernel-size dtb userland

# Succeeds at any size (Milestone 4 builds "at any size"); `size` enforces the cap.
# Not `kernel`: that build takes minutes, so it stays a separate step.
all: dtb ## Pack KERNEL (default build/kernel/Image, from make kernel) and DTB into linux.html and print its size report
	@$(RUN) node tools/pack.js $(KERNEL) $(DTB) linux.html

help: ## List the targets
	@awk -F':.*## ' '/^[a-z-]+:.*## /{printf "  %-7s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

shell: ## Open a shell in the toolchain container, repo mounted at /work
	@$(RUN_IT) bash

image: ## Build the toolchain container image (run on the host; about 30 min the first time)
	docker build -t $(IMAGE) .

qemu-image: ## Build the reference RV32 no-MMU kernel + initramfs with Buildroot (about 30+ min)
	@$(RUN_BR) tools/qemu-build.sh

qemu-boot: ## Boot that image in QEMU, log in, check the kernel version (needs qemu-image)
	@$(RUN_BR) tools/qemu-boot.mjs

ref-boot: ## Build mini-rv32ima, boot its prebuilt Linux image to a shell, log the result
	@$(RUN) tools/ref-boot.sh

# Interactive (-it): a human target, not for CI. For flags, run tools/node-boot.sh --trace=... in make shell.
node-boot: ## Fetch the reference Image and boot it on our emulator (emulator/node-runner.js)
	@$(RUN_IT) tools/node-boot.sh

# Not -it: make test runs this, and CI has no TTY.
ref-image: ## Fetch and verify the reference Image and make build/dts/ref.dtb (no gcc, no boot)
	@$(RUN) tools/ref-image.sh

# A separate output, so linux.html stays our kernel. The paths are literal, not
# KERNEL/DTB: the Image and the tree must come from the same machine, and a mixed
# pair packs fine but boots wrong. No cap check: the reference is over the cap.
# Not `dtb`: that compiles machine.dts, which this page never reads.
ref-html: ref-image ## Pack the reference Image and build/dts/ref.dtb into linux-ref.html (linux.html is left alone)
	@$(RUN) node tools/pack.js build/ref/Image build/dts/ref.dtb linux-ref.html

# Not -it, like ref-image. Nothing depends on it: make test never builds a kernel.
# userland first: the initramfs list packs build/userland/init.flt as /init and sh.flt as /bin/sh.
kernel: userland ## Build userland, then fetch, patch, configure and build the pinned kernel (with its initramfs) into build/kernel/Image
	@$(RUN_K) kernel/build.sh

# Reads the tree `kernel` left in the volume. Not a dependency on `kernel`: that
# build takes minutes, and this only measures what is already there.
kernel-size: ## Write build/kernel/breakdown.md: kernel bytes by subsystem, object, symbol and printk string (needs make kernel)
	@$(RUN_K) kernel/breakdown.sh

riscv-tests: ## Fetch, verify and build the rv32ui, rv32um and rv32ua riscv-tests into build/riscv-tests
	@$(RUN) tools/riscv-tests.sh

# -a 64: machine() places the blob at 64 MiB - 192 - length, and a kernel given a
# misaligned tree boots silently. dtc pads it and keeps totalsize equal to the
# file length. mkdir runs in the same container run, so build/ has the same
# owner as every other build output.
dtb: ## Compile dts/machine.dts into build/dts/machine.dtb (dtc, padded to 64 B)
	@$(RUN) sh -c 'mkdir -p build/dts && dtc -a 64 -I dts -O dtb -o build/dts/machine.dtb dts/machine.dts'

userland: ## Build every userland/*.c as a bFLT (and an ELF for qemu-riscv32) into build/userland
	@$(RUN) make -C userland

# On the host this is four container runs: the riscv-tests build, the reference
# inputs and our tree first (the tests need them), then node --test.
test: riscv-tests ref-image dtb ## Run the tests (node --test)
	@$(RUN) node --test

# The report's `total` is the size of linux.html, so checking the file is the
# same as checking `cap margin` >= 0.
# The size cap in bytes. 1 MiB is the project cap; CAP=524288 checks the 512 KiB stretch.
CAP ?= 1048576

size: all ## Build linux.html as `all` does, then fail if it is above CAP bytes (default 1,048,576)
	@$(RUN) sh -c 'test $$(wc -c < linux.html) -le $(CAP) || { echo "make size: linux.html is over the $(CAP) B cap" >&2; exit 1; }'

clean: ## Delete build outputs
	@$(RUN) rm -rf $(OUTPUTS)
