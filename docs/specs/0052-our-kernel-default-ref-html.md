# 0052 Our kernel and shell in the page by default (#57, Milestone 6)

## Summary
Most of #57 is already true on `m6`. This slice states how each existing part is verified, and adds one new thing.

Already true (verify only, no new code):
- `make` packs our kernel and tree by default. Makefile: `KERNEL ?= build/kernel/Image`, `DTB ?= build/dts/machine.dtb`, and `all` runs `node tools/pack.js $(KERNEL) $(DTB) linux.html`.
- Our initramfs is inside our Image. There is no separate initramfs input to default.
- `tests/kernel-boot.test.mjs` boots those same two files in Node and in the packed page, and types C15 to C19 (pipes and redirections) at our shell.
- The page from disk is a manual check by the owner.

New:
- A `make ref-html` target. It packs the reference pair (`build/ref/Image`, `build/dts/ref.dtb`) into a separate `linux-ref.html`, so `linux.html` stays ours.
- 10 new rows in `tests/makefile-test.sh`.
- `make clean` also deletes `linux-ref.html`, and `.gitignore` lists it.
- The README "Building it" section and three other docs describe the target.

Nothing in `linux.html` changes.

Learning goal (short):
- A Makefile target is a name, its prerequisites and a recipe.
- A phony prerequisite (`ref-image`) is remade on every run. That is why `.PHONY` on `ref-html` cannot be seen from outside (AC8).
- See the GNU make manual, "Phony Targets" and "Types of Prerequisites".

Facts read from the repo (not inferred):
- `tools/ref-image.sh` makes both reference inputs. Line 12 runs `tools/ref-dts.sh` only if `build/dts/ref.dtb` is missing.
- The `dtb` target only compiles `dts/machine.dts`, which the reference page never reads.
- `tools/pack.js` takes `IMAGE DTB OUT` as positional arguments and has no defaults. It writes OUT once, at the end, so a failed pack leaves OUT unchanged. It exits 0 above the cap; only `make size` enforces the cap.
- `make help` uses awk on `^[a-z-]+:.*## `, so `ref-html` matches.
- `OUTPUTS := build linux.html` is everything `make clean` deletes. `.gitignore` lists `linux.html`.
- The toolchain image installs no `git` (the Dockerfile has no git line). So `.gitignore` cannot be checked from `makefile-test.sh`.
- The default `make test` boot tests (`node-boot`, `pack-boot`, `loop-boot`) use the reference by design: `make test` never builds a kernel. The row "host test: does not run kernel/build.sh" covers that.

## Assumptions & Open Questions
Each item is a decision with its default already applied. None blocks the slice.

1. **`ref-html` depends on `ref-image` only, not on `dtb` as well [ASSUMPTION; differs from the dispatch text].**
   - `ref-image` makes both inputs.
   - `dtb` compiles `machine.dts`, which this page never uses, so it would be one more container run for nothing.
   - If the owner wants `dtb` too, that is one extra word in the Makefile. The AC5 rows say nothing about `dtc` either way, so they pass under both answers.
2. **The output is `linux-ref.html` in the repo root, next to `linux.html` [dispatch default].** It is git-ignored and deleted by `make clean`, the same as `linux.html`.
3. **The issue's "boot test" means `tests/kernel-boot.test.mjs` [ASSUMPTION].**
   - It is the only boot test of our kernel. It is opt-in (`KERNEL_BOOT=1`), because each boot takes about 30 s and `make test` never builds a kernel.
   - The reference boot tests in plain `make test` stay on the reference. Switching them would make `make test` need `make kernel`. Out of scope.
4. **The recipe names the reference paths itself [decision].**
   - It does not reuse `$(KERNEL)`/`$(DTB)`, so `make ref-html` always packs the reference pair.
   - What `make ref-html KERNEL=…` does is not part of the contract and is not tested. A target-specific variable would also be acceptable if it is no longer.
5. **No `ref-size` target, and `ref-html` does not check the cap [decision].** The reference page is over the cap (the existing row "make size prints a negative cap margin for the reference image"). `ref-html` must succeed anyway, like `all`.
6. **"From disk" (AC3) needs the owner's own run [ASSUMPTION].**
   - The #56 check on record (`docs/notes/m6.md`) was on localhost, in the built-in browser.
   - The issue says "from disk", and the README says no person has yet run the page from disk.
   - One desktop browser is enough for #57. The three-browser matrix stays with `docs/notes/m4-browser-checks.md`.
   - If the owner accepts the localhost check, AC3 is closed by the record as it stands.
7. **Stale README lines are fixed in this slice [ASSUMPTION; small, and in the issue's subject].**
   - The "Today" bullet "Our kernel has no `init`, so it panics … A shell needs Milestone 6".
   - The "Speed" bullet's "to reach the no-init panic".
   - Both contradict "our kernel and shell by default". Nothing else in the README is rewritten.
8. **Milestone 6 stop.** This issue meets M6's "done when" ("you can type commands at our shell on our kernel"). After it, the orchestrator stops for the owner's milestone review (design.md, Milestones).

## Data Model Delta
No data model, schema, migration or shipped code. The changed artifacts:

| File | Change | Owner |
|---|---|---|
| `Makefile` | New target `ref-html` with a `## ` help line that names `linux-ref.html`; prerequisite `ref-image`; recipe `$(RUN)` + `node tools/pack.js build/ref/Image build/dts/ref.dtb linux-ref.html`, not `-it`. `ref-html` added to `.PHONY`. `linux-ref.html` added to `OUTPUTS`. Comments updated: the header (lines 13 to 17) points to `make ref-html`, and the `OUTPUTS` comment says "all three". | implementer |
| `.gitignore` | Add `linux-ref.html` under the build-outputs comment. | implementer |
| `tests/makefile-test.sh` | 10 new rows (AC4 to AC7). The help `for` list gains `ref-html`. No existing row changes. | test-writer |
| `README.md`, `tools/README.md`, `tests/README.md` | AC9. | implementer |
| `docs/notes/m6.md` | G-step results, the AC3 record and the milestone notes. | orchestrator |

- **Pin registry:** no baselined unit, migration or manifest changes.
- **Trust boundary:** no caller-supplied value. The recipe uses only repo-relative literal paths, which also meets the "an override must be under the repo" rule for the host mount.
- **Pair invariant (cross-entity):**
  - The Image and the DTB must come from the same machine: the reference Image with `ref.dtb`, our Image with `machine.dtb`.
  - A mixed pair packs fine and then boots wrong or silently.
  - `ref-html` must pack exactly the reference pair. AC5 and AC6 reject a mixed pair (mutant M3).
- **Atomicity:** one pack run writes one file. pack.js already writes OUT once, at the end. Nothing new is needed.
- **Pattern reuse:**
  - The recipe matches `all`: `@$(RUN) node tools/pack.js IMAGE DTB OUT`.
  - The help line uses the `## ` convention (local memory `proc-20261121-makefile-container-wrapper`: every toolchain recipe goes through `$(RUN)`, and a `## ` description makes `make help` list it).
  - The new host rows copy the existing pattern: `rm -f docker.log; onhost T; log=…; case …`.

## Acceptance Criteria (GIVEN/WHEN/THEN)
Test counts are new rows in `tests/makefile-test.sh`.

**AC1 Defaults are ours (verify; 0 new).** GIVEN `m6` with `make kernel` and `make userland` done, WHEN the existing checks run, THEN they pass. The checks:
- In makefile-test.sh:
  - "host make: dtc on dts/machine.dts, then pack.js on build/kernel/Image and build/dts/machine.dtb";
  - "host make: runs neither tools/ref-image.sh nor kernel/build.sh";
  - "help: the all line names make kernel";
  - "make size with the defaults packs build/kernel/Image and build/dts/machine.dtb", with its exit-0 partner. These two must print PASS, not SKIP: build the kernel first.
- In kernel-boot.test.mjs (`KERNEL_BOOT=1`):
  - test 1, "the initramfs archive holds exactly dev, …";
  - test 2, "the whole initramfs archive is stored uncompressed inside the kernel Image". This is the proof that the default Image carries our initramfs.

**AC2 Typed commands with a pipe at our shell in Node (verify; 0 new).** GIVEN the same inputs, WHEN `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` runs, THEN all 5 tests pass. That includes test 3 ("the Node runner boots our kernel and tree to our shell and runs nineteen typed commands …") and its `SESSION` rows:
- C15 `echo hi | cat`
- C16 `echo x > /tmp/f; cat < /tmp/f`
- C17 `echo y >> /tmp/f; cat /tmp/f | cat | cat`
- C18 `ls /dev > /tmp/l; cat /tmp/l`
- C19 `cat < /tmp/nosuch | cat`

Tests 4 (page, keydown) and 5 (same text as Node) also pass.

**AC3 The same in the page from disk (owner check; 0 automated).** GIVEN `linux.html` from a plain `make`, WHEN the owner opens it from disk (`file://`) in one desktop browser named in the README and types `echo hi | cat`, then `ls /dev > /tmp/l; cat /tmp/l`, at the `# ` prompt, THEN the page prints `hi`, then `console`, each followed by a new `# `. The orchestrator records the browser and version, the page bytes and the result in `docs/notes/m6.md`. Zero network is already proven by the 0040 check.

**AC4 help lists ref-html (2).**
- (a) GIVEN the help loop, WHEN `make help` runs, THEN a line matches `^ *ref-html +[A-Za-z]`.
- (b) That line contains `linux-ref.html`.

**AC5 Host wiring (3).** GIVEN the stub docker, WHEN `make ref-html` runs on the host, THEN:
- (a) the log has a `tools/ref-image.sh` run on an earlier line than a run whose arguments contain `linuxhtml-tools node tools/pack.js build/ref/Image build/dts/ref.dtb linux-ref.html`;
- (b) no line contains ` -it `;
- (c) no line contains `kernel/build.sh`, and no line has pack.js writing `linux.html`. For (c), match the fixed string `pack.js` together with an output argument that is exactly `linux.html` at the end of the line, so that `linux-ref.html` is not mistaken for it.

**AC6 In the container (4).**
- GIVEN the reference inputs left by the `make test` block, `$T/first.html` from the `REFIN` build, `rm -f linux-ref.html`, and `linux.html` overwritten with the text `sentinel`,
- WHEN `make ref-html` runs with `LHTML_IN_CONTAINER=1`,
- THEN:
  - (a) it exits 0, although the page is over the cap;
  - (b) `linux-ref.html` exists and is byte-identical to `$T/first.html`;
  - (c) its printed `total: N` equals `wc -c < linux-ref.html`;
  - (d) `linux.html` still holds exactly `sentinel`.
- Place these rows after the reference `make size` rows and before the "defaults are our kernel and tree" block (the clean block later deletes `build/`). Afterwards, restore nothing: later blocks rebuild `linux.html`.

**AC7 clean (1).** GIVEN `: > linux-ref.html`, set up on the existing clean setup line or a new one, WHEN `make clean` runs in the container, THEN `linux-ref.html` no longer exists. A new row; the existing clean rows are unchanged.

**AC8 `.PHONY` and `.gitignore` (0 automated; review and G3).**
- `ref-html` is in `.PHONY` and `linux-ref.html` is in `.gitignore`.
- Neither gets a test:
  - Without `.PHONY`, a file named `ref-html` would still not stop the recipe, because the phony prerequisite `ref-image` is remade on every run. So no behaviour can see the difference.
  - The image has no `git` for `git check-ignore`.
  - A text grep of either file would be a pin that protects nothing observable.
- The reviewer checks both lines. G3 checks the ignore on the host.

**AC9 Docs (0).**
- `README.md` "Building it":
  - The command block gains `make ref-html` with a one-line comment: it packs the reference kernel into `linux-ref.html` and leaves `linux.html` alone.
  - The `make ref-image` + `make KERNEL=… DTB=…` snippet becomes `make ref-html`. One sentence keeps the `KERNEL`/`DTB` override for other inputs.
- `README.md` "How to use it": the reference-kernel sentence names `linux-ref.html`.
- `README.md`: the two stale lines in OQ7 are removed or reworded.
- `tools/README.md` line 17: names `make ref-html` as the way to pack the reference.
- `tests/README.md`, makefile-test paragraph: one sentence for the AC4 to AC7 rows.

**Must redden** (each mutant traced to the row that kills it):

| # | Mutant | Killed by | Survives |
|---|---|---|---|
| M1 | output `linux.html` instead of `linux-ref.html` | AC5a (pack string), AC5c (pack into linux.html), AC6b (file absent after `rm -f`), AC6d (sentinel overwritten) | AC5b, AC6a |
| M2 | recipe uses `$(KERNEL) $(DTB)` (our defaults) | AC5a (`build/kernel/Image` in the string); in the container, AC6a if `build/kernel/Image` is absent, else AC6b (bytes differ) | AC5b, AC6d |
| M3 | mixed pair: `build/ref/Image` with `build/dts/machine.dtb` | AC5a; AC6b (DTB bytes differ, so the page differs) | AC6a, AC6c |
| M4 | no `ref-image` prerequisite | AC5a only (no ref-image line before pack). In the container the inputs already exist, so AC6 passes | AC6 all |
| M5 | prerequisite `all` added (rebuilds linux.html) | AC5c (pack.js into linux.html is logged); in the container, AC6a if `build/kernel/Image` is absent, else AC6d | AC5a, AC5b |
| M6 | `$(RUN_IT)` in place of `$(RUN)` | AC5b | AC5a (still matches), AC6 (empty in the container) |
| M7 | no `$(RUN)` (node on the host) | AC5a (no pack line in the docker log) | AC6 (same in the container) |
| M8 | no `## ` on the target line | AC4a, AC4b | AC5, AC6 |
| M9 | help text without `linux-ref.html` | AC4b | AC4a |
| M10 | recipe adds the cap check from `size` | AC6a (the reference is over the cap) | AC5 (the stub docker succeeds) |
| M11 | `linux-ref.html` not in `OUTPUTS` | AC7 | all others |
| M12 | `ref-html` not in `.PHONY` | none: equivalent mutant (AC8), so review catches it | all |

## Out of Scope
- Moving the default `make test` boot tests to our kernel (OQ3).
- A `ref-size` target, or a cap check for the reference page (OQ5).
- Any change to `tools/pack.js`, the page, the emulator, the kernel or userland.
- Chrome, Firefox and Safari from disk as a matrix (OQ6; m4-browser-checks).
- README rewrites beyond OQ7 and AC9.

## Size impact
- **`linux.html`: 0 B.** Only the Makefile, tests, `.gitignore` and docs change.
- **Emulator (12,288 B budget): 0 B (0%).**
- `linux-ref.html` is not shipped. It is over the cap by design.
- First to cut if needed: AC4b. The help line could drop the file name, though a help line that names its output costs nothing in the shipped file.

## Verification (G-steps, orchestrator)
- G1: `make kernel`, then the full `tests/makefile-test.sh` in the container. Every row passes, including the two default rows as PASS, not SKIP (AC1, AC4 to AC7).
- G2: `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs`: 5 pass (AC1, AC2).
- G3: on the host, after `make ref-html`, `git check-ignore -v linux-ref.html` names `.gitignore`, and `git status --porcelain` lists no `linux-ref.html` (AC8).
- G4: the owner check in AC3. Run `make size` and record the bytes.

## Review tier
`standard`: it changes a build target, `make clean`'s delete list and tests. Not copy-only.
