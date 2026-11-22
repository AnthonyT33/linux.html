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

# DOCKER is the common part of every host-side container run.
# MSYS_NO_PATHCONV stops Git Bash on Windows rewriting /work into a Windows path.
DOCKER := MSYS_NO_PATHCONV=1 docker run --rm -e LHTML_IN_CONTAINER=1 -v "$(CURDIR)":/work -w /work

ifeq ($(LHTML_IN_CONTAINER),1)
RUN    :=
RUN_IT :=
RUN_BR :=
else
RUN    := $(DOCKER) $(IMAGE)
RUN_IT := $(DOCKER) -it $(IMAGE)
# RUN_BR also mounts the volume that holds the Buildroot tree and its output
# (several GB, so not in the repo and not in the image).
RUN_BR := $(DOCKER) -v lhtml-br:/br $(IMAGE)
endif

# Everything `make clean` deletes. Both are git-ignored build outputs.
OUTPUTS := build linux.html

# Not files: without this, a file named `test` or `clean` would make make skip the recipe.
.PHONY: all help shell image test size clean qemu-image qemu-boot ref-boot ref-image riscv-tests node-boot

all: ## Build linux.html (not yet implemented)
	@echo "make: building linux.html is not yet implemented (real build rules arrive in later milestones)" >&2; exit 1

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

riscv-tests: ## Fetch, verify and build the rv32ui, rv32um and rv32ua riscv-tests into build/riscv-tests
	@$(RUN) tools/riscv-tests.sh

# On the host this is three container runs: the riscv-tests build and the
# reference inputs first (the boot test needs them), then node --test.
test: riscv-tests ref-image ## Run the tests (node --test)
	@$(RUN) node --test

size: ## Print per-component sizes, fail above the cap (not yet implemented)
	@echo "make size: not yet implemented (there is no linux.html to measure yet)" >&2; exit 1

clean: ## Delete build outputs
	@$(RUN) rm -rf $(OUTPUTS)
