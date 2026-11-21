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

ifeq ($(LHTML_IN_CONTAINER),1)
RUN    :=
RUN_IT :=
else
# MSYS_NO_PATHCONV stops Git Bash on Windows rewriting /work into a Windows path.
RUN    := MSYS_NO_PATHCONV=1 docker run --rm -e LHTML_IN_CONTAINER=1 -v "$(CURDIR)":/work -w /work $(IMAGE)
RUN_IT := MSYS_NO_PATHCONV=1 docker run --rm -it -e LHTML_IN_CONTAINER=1 -v "$(CURDIR)":/work -w /work $(IMAGE)
endif

# Everything `make clean` deletes. Both are git-ignored build outputs.
OUTPUTS := build linux.html

# Not files: without this, a file named `test` or `clean` would make make skip the recipe.
.PHONY: all help shell image test size clean

all: ## Build linux.html (not yet implemented)
	@echo "make: building linux.html is not yet implemented (real build rules arrive in later milestones)" >&2; exit 1

help: ## List the targets
	@awk -F':.*## ' '/^[a-z-]+:.*## /{printf "  %-7s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

shell: ## Open a shell in the toolchain container, repo mounted at /work
	@$(RUN_IT) bash

image: ## Build the toolchain container image (run on the host; about 30 min the first time)
	docker build -t $(IMAGE) .

test: ## Run the tests (node --test)
	@$(RUN) node --test

size: ## Print per-component sizes, fail above the cap (not yet implemented)
	@echo "make size: not yet implemented (there is no linux.html to measure yet)" >&2; exit 1

clean: ## Delete build outputs
	@$(RUN) rm -rf $(OUTPUTS)
