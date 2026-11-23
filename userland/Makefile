# Builds every userland/*.c into ../build/userland: <name>.flt, the bFLT for the
# guest (flatcc.sh leaves <name>.flt.gdb, its debug ELF, next to it), and
# <name>.elf, a static ELF for qemu-riscv32 tests. Both come from
# tools/flatcc.sh, so they share one flag list. Run from the repo root with
# `make userland`, or `make -C userland` inside the container.

# -Os is required, not a preference: sys.h's vfork is only safe for the child
# because at -Os it is a frameless leaf (see the note above vfork in sys.h).
CFLAGS = -Os -Wall -Wextra

OUT := ../build/userland
PROGS := $(basename $(wildcard *.c))
FLT := $(PROGS:%=$(OUT)/%.flt)
ELF := $(PROGS:%=$(OUT)/%.elf)

.PHONY: all

# The size lines print on every run, not only when something was rebuilt.
all: $(FLT) $(ELF)
	@for f in $(FLT); do echo "$${f##*/}: $$(wc -c < $$f)"; done

# Run with sh, so a checkout without the exec bit still builds.
$(OUT)/%.flt: %.c sys.h ../tools/flatcc.sh | $(OUT)
	sh ../tools/flatcc.sh $(CFLAGS) -o $@ $<

$(OUT)/%.elf: %.c sys.h ../tools/flatcc.sh | $(OUT)
	FLATCC_ELF=1 sh ../tools/flatcc.sh $(CFLAGS) -o $@ $<

# Only sh includes tok.h, so only sh's outputs depend on it.
$(OUT)/sh.flt $(OUT)/sh.elf: tok.h

$(OUT):
	mkdir -p $@
