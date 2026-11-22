# 0032 Mandatory boot test in `make test` and CI (#33)

## Summary
Today the headless boot test (AC-B1 of 0031, `tests/node-boot.test.mjs`) is skipped whenever `build/ref/Image` or `build/dts/ref.dtb` is missing. Nothing in `make test` or CI fetches them, so in practice it never runs there. This slice makes it run:
- A new `make ref-image` target, run by a new 3-line `tools/ref-image.sh`, fetches and verifies the reference files, unzips `Image` and extracts the DTB when it is missing. It needs no gcc and no mini-rv32ima binary. `make test` gains it as a second prerequisite after `riscv-tests`. `tools/node-boot.sh` calls the same script, so the "make the reference inputs exist" logic lives in one place.
- B1 switches to the `needsBuild` convention from `riscv-tests.test.mjs`: with the files missing it **fails** inside the container and **skips** on a host. Its hint changes to `make ref-image`.
- CI restores `build/ref` with `actions/cache`, keyed on `tools/ref/SHA256SUMS`. `ci-workflow.test.mjs` gains a rule R (ref cache), and rule O covers every cache step.

The time budget comes from the measured boot: 6.7 s to the shell prompt (65 M steps, 9.7 M steps/s, `docs/notes/m3.md`). The CI part can only be checked after a push (AC-X5, AC-X6). The slice ships 0 B.

## Assumptions & Open Questions
These are recommended defaults. The owner may object to any of them.
1. **Base not checked by the architect.** This spec was written from the worktree's files as they are. `docs/notes/m3.md` holds the #34 measurement and the `mask` fix, which matches tip `ba111c5`. The orchestrator confirms the base before red.
2. **The CI cache covers `build/ref` only, not `build/dts` [default].** `ref.dtb` is derived locally in under a second by `ref-dts.sh` (node + dtc) from the verified `default64mbdtc.h`. In CI it is rebuilt on every run, and its side effect (rewriting the committed `docs/notes/ref-machine.dts` with identical bytes) is harmless there because CI commits nothing.
3. **A restored cache is untrusted, so the trust rule is "re-derive every run" [default].**
   - `ref-boot.sh` already runs `sha256sum -c` over all four cached files on every run, and deletes any that fail.
   - Under `REF_NO_BOOT` it also re-runs `unzip -o` on every run, so a cached `Image` is always overwritten from the verified zip. This slice makes that a tested requirement (AC-P1), not an incidental detail: skipping the unzip "because Image exists" would let a poisoned cache boot a different kernel.
   - A tampered zip fails the verify step, so `make ref-image` fails and `make` stops before `node --test`.
4. **"No mini-rv32ima" means no build and no run of it.** `REF_NO_BOOT` still downloads and verifies the three small mini-rv32ima source files, because they are in `SHA256SUMS` and `default64mbdtc.h` is the DTB's source. It never compiles or runs them. No new override (for example verifying only the zip) is added.
5. **`ref-image` uses `$(RUN)`, not `$(RUN_IT)`.** CI has no TTY, and `docker run -it` fails there (proc-20261121-makefile-container-wrapper).
6. **Prerequisite order.** `test: riscv-tests ref-image`. The two are independent. Under `make -j` they may run in parallel, which is fine. The tests require only that both finish before `node --test`.
7. **The `needsBuild` convention is copied, not shared [default].** B1 uses the same predicate as `riscv-tests.test.mjs` (`process.env.LHTML_IN_CONTAINER === '1'`). In the container it registers a test that fails with the message, and on a host a test with `{ skip: message }`. There are only two call sites, so no shared helper module is created.
   - The message names each missing path and `make ref-image`.
   - Inside the container, `node --test` run by hand in `make shell` without `make ref-image` first now fails B1. That is intended, as it already is for riscv-tests.
8. **No path override in B1 [default].** The AC-N1 rows exercise the missing-file branch on a copy of the test file in a temp tree (`$T/tests/node-boot.test.mjs` with `$T/emulator` linked to the repo's `emulator/`), so B1 needs no new environment variable. If the test-writer finds that unworkable, two test-only overrides (`BOOT_IMAGE`, `BOOT_DTB`) are the fallback. Use them, not `REF_*` names, which `tools/ref/PINS` already uses.
9. **Time budget [ASSUMPTION, checked by AC-X5].**
   - Local: 6.7 s to the prompt. B1 runs to the prompt after `echo`, slightly more.
   - A hosted ubuntu-24.04 runner (2 vCPU on a private repo, sharing the CPU with the riscv-tests files under `node --test`'s file parallelism) is estimated at 10 to 30 s.
   - A cold `build/ref` fetch is a few MB from GitHub, a few seconds.
   - B1's own guard (2*10^9 steps, about 200 to 400 s) and its 10-minute timeout stay unchanged. Both fit inside the job's `timeout-minutes: 180`, which also stays unchanged.
   - **Threshold:** if B1's CI wall time is over 120 s, the orchestrator opens a follow-up. It does not raise timeouts in this slice.
   - Push and pull_request both trigger, so a push to an open PR pays the boot twice (proc-20260829-github-actions-minutes-private-repo-dual-trigger). This is accepted, as in 0021.
10. **Cache save only on success.** `actions/cache` saves in its post step only when the job passes. A red first run therefore re-fetches next time. Same as the riscv-tests cache.
11. **Shell tests stay manual** (0021 OQ11). `makefile-test.sh` and `ref-pins-test.sh` are run by hand in the container, and CI runs only `make test`. AC-T2 needs the network or a cached zip, as the existing `make test` row already does for riscv-tests.
12. **Stale-DTB edge case, out of scope.** On a developer machine, an existing `build/dts/ref.dtb` is kept even if a pin change alters `default64mbdtc.h`. The fix (`make clean`) is documented, not automated. CI never hits this, because `build/dts` is not cached.

## Data Model Delta
No persistent data, no pin registry or baselined units (PROJECT.md), no multi-row action, no audit trail.

| File | Change | Owner |
| --- | --- | --- |
| `tools/ref-image.sh` (new, executable in the index) | `REF_NO_BOOT=1 tools/ref-boot.sh`, then `tools/ref-dts.sh` only if `build/dts/ref.dtb` is missing. Header: runs in the container, no gcc, no boot, why the DTB step is conditional | implementer |
| `tools/node-boot.sh` | its two fetch lines become `tools/ref-image.sh`, then the unchanged `exec node ...` | implementer |
| `Makefile` | `ref-image: ## ...` with `@$(RUN) tools/ref-image.sh`. `test: riscv-tests ref-image`. `.PHONY` updated. The comment above `test` says three container runs | implementer |
| `.github/workflows/test.yml` | a second `actions/cache` step, `path: build/ref`, `key: ref-${{ hashFiles('tools/ref/SHA256SUMS') }}`, after checkout and before the test step. The header comment explains it (OQ2, OQ3, OQ9) | implementer |
| `tests/node-boot.test.mjs` | needsBuild convention (OQ7), hint `make ref-image`, header comment updated. Boot logic, guard, timeout and diagnostics unchanged | test-writer |
| `tests/ci-workflow.test.mjs` | rule R, rule O over every cache step, a `refcache` step in `GOOD`, rows R1 to R4 and O3, O2 updated to the new ORDER | test-writer |
| `tests/makefile-test.sh` | AC-T1, AC-T2 rows | test-writer |
| `tests/ref-pins-test.sh` | AC-P1, AC-N1 rows. The header widens to "the reference tooling" | test-writer |
| `tests/README.md`, `tools/README.md` | node-boot line (required in the container, `make ref-image`), ref-pins-test line, `ref-image.sh` line | test-writer, implementer |
| `docs/notes/m3.md` | the CI cold and warm numbers and B1's CI wall time (AC-X5, AC-X6) | orchestrator |

**Unchanged:** `tools/ref-boot.sh` (REF_NO_BOOT already exits right after the unzip and hash line), `tools/ref-dts.sh`, `tools/ref/*`, `Dockerfile`, `.dockerignore`, `emulator/`, every other test.

**Checker rule R (added to `check`)** passes when the job has an `actions/cache@` step whose `with.path` (or one of its lines) is `build/ref` or `build/ref/`, and whose `with.key` contains both `hashFiles(` and `tools/ref/SHA256SUMS`. Path and key must be on the **same** step. A single step carrying both caches (two path lines, both manifests in the key) also passes K and R. That is allowed, but two steps are the default, so that a change to one manifest does not evict the other cache.

**Rule O change:** "the cache step" becomes "every `actions/cache@` step". Each must come after checkout and before the test step. The other pairs are unchanged.

**Trust.** The restored `build/ref` and the network are untrusted. `Image` is always derived from the SHA-256-verified zip during that same run (OQ3). The DTB is always derived from the verified header in CI, and is a trusted local build output on a developer machine. CI's token stays read-only, and nothing is committed (rules W and G unchanged).

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Makefile (`makefile-test.sh`)**
- **AC-T1 host wrapper (3 rows).**
  - (a) `help` lists `ref-image`.
  - (b) On the host (stub docker), `make ref-image` logs one run containing `linuxhtml-tools tools/ref-image.sh`, and that line does not contain `-it`.
  - (c) On the host, `make test` logs a `tools/ref-image.sh` line and a `tools/riscv-tests.sh` line, both before the `node --test` line. This extends the existing order row.
- **AC-T2 in-container prerequisite, without gcc (1 row group, in place of the existing "make test passes" row).**
  - GIVEN `build/ref/Image`, `build/ref/mini-rv32ima` and `build/dts` removed (the zip and sources may stay cached), a copy of `docs/notes/ref-machine.dts` saved, and `PATH` starting with a dir whose `gcc` exits 1.
  - WHEN `LHTML_IN_CONTAINER=1 make test` runs, THEN:
    - it exits 0 with `fail 0` and not `tests 0` (the existing checks);
    - the output contains B1's diagnostic `steps to login:`;
    - `build/ref/Image` and `build/dts/ref.dtb` exist;
    - `docs/notes/ref-machine.dts` is byte-identical to the saved copy (`cmp`).

**Reference tooling (`ref-pins-test.sh`, offline: stand-in cache, stub `wget`)**
- **AC-P1 REF_NO_BOOT re-derives Image and needs no gcc (1 row group).**
  - GIVEN a stand-in cache in which `$REF_IMAGE_ZIP` is a real zip holding one file `Image` with stand-in bytes S (the image has `python3` and `unzip`), `$T/sums` matching all four files, and `PATH` starting with a `gcc` that logs and exits 1.
  - WHEN `REF_NO_BOOT=1 REF_DIR=... REF_SUMS=... tools/ref-boot.sh` runs, THEN it exits 0, `Image` holds S and the gcc log is empty.
  - THEN, after `Image` is overwritten with other bytes and the same command runs again, it exits 0 and `Image` holds S again.
  - THEN, after the zip has a byte appended, the run exits non-zero and the output names `$REF_IMAGE_ZIP`.
- **AC-N1 B1 missing-file convention (1 row group, 6 runs).** A copy of `tests/node-boot.test.mjs` runs under `node --test` in a temp tree (OQ8). It runs once per case, with `LHTML_IN_CONTAINER=1` and with it unset (`env -u`):

  | Case | Container | Host |
  | --- | --- | --- |
  | (a) neither file | rc != 0; output has `make ref-image` and `Image` | rc 0; `skipped [1-9]`; `make ref-image` |
  | (b) stand-in `build/ref/Image` only | rc != 0; `make ref-image` and `ref.dtb` | rc 0; `skipped [1-9]` |
  | (c) stand-in `build/dts/ref.dtb` only | rc != 0; `make ref-image` and `Image` | rc 0; `skipped [1-9]` |

**CI checker (`ci-workflow.test.mjs`, offline)**
- **AC-K1 `GOOD` and the real workflow (existing 2 tests, updated).** `GOOD` gains a `refcache` step (`path: build/ref`, `key: ref-${{ hashFiles('tools/ref/SHA256SUMS') }}`). ORDER becomes checkout, cache, refcache, buildx, build, test, with `refcache` after the riscv-tests cache so that K2's first-`key:` edit still hits the riscv-tests step. `check(GOOD)` and `check(real test.yml)` both return `[]`. The second is red until the workflow has the step (AC-W1).
- **AC-K2 rule rows (5 new rows plus O2 updated).** Each row is `GOOD` with one edit, and `check` deep-equals exactly `[id[0]]`, except R4:
  - R1: refcache `path: build/ref` becomes `path: build`.
  - R2: refcache key's manifest becomes `tools/riscv-tests/SHA256SUMS`, still inside `hashFiles(...)`.
  - R3: refcache key becomes the literal `ref-tools/ref/SHA256SUMS`, with no `hashFiles`.
  - R4: the two cache steps' `key:` values are swapped. It expects exactly `['K', 'R']`, the one row allowed two ids.
  - O3: `workflow(['checkout', 'cache', 'buildx', 'build', 'test', 'refcache'])`.
  - O2 becomes `workflow(['cache', 'checkout', 'refcache', 'buildx', 'build', 'test'])`. Every existing row still gives exactly its own id.

**Workflow**
- **AC-W1 (`test.yml`, checked by AC-K1's real-workflow test).**
  - A step named for the reference image uses the same pinned `actions/cache` SHA as the riscv-tests step, with the path and key above. It sits after checkout and before the test step.
  - The test step is unchanged, so `make test` fetches on a miss and verifies and re-extracts on a hit.

**Boot test**
- **AC-B1 (unchanged boot, changed missing branch).** With both files present, B1 behaves exactly as in 0031. With either missing it follows OQ7, which N1 verifies. It reports the same `t.diagnostic` line, which T2 and X5 grep for `steps to login:`.

**Gates and docs**
- **AC-G (orchestrator).**
  - In the container, from a tree with no `build/ref` and no `build/dts`, `make test` passes: fail 0; B1 runs, not skipped; skipped exactly the 6 rv32mi exclusions.
  - `sh tests/makefile-test.sh` and `sh tests/ref-pins-test.sh` print `all ok` in the container.
  - On the host, `node --test tests/ci-workflow.test.mjs tests/node-boot.test.mjs` passes, with B1 skipped if the files are absent.
  - `make node-boot` still boots interactively (smoke check).
- **AC-Doc (reviewer).**
  - `ref-image.sh` and `node-boot.sh` headers state the no-gcc and conditional-DTB reasons.
  - `test.yml`'s header names the second cache, why it is untrusted and how it is re-verified (OQ3), and the OQ9 budget.
  - `ref-boot.sh` is untouched.
  - B1's boot body, guard, timeout and diagnostic are unchanged.
  - The README lines are updated.
  - `ref-image.sh` is executable in the git index (the #32 review finding, `docs/notes/m3.md`).

**Post-push manual ACs** (open until a push to the session branch runs CI). A 2 to 4 s failure with `runner_id 0` is an account quota problem, not this workflow (proc-20260922-github-actions-runner-id-zero-no-logs-signals-account-quota-not-code).
- **AC-X5 cold.** The first run misses the `build/ref` cache, fetches, and goes green. B1 is reported as passed, not skipped, and its `steps to login:` diagnostic appears in the log. The orchestrator records B1's CI wall time and the job time in `docs/notes/m3.md`, and applies the OQ9 threshold.
- **AC-X6 warm.** A second push with `tools/ref/SHA256SUMS` unchanged shows an exact cache hit for `build/ref`, no `wget` line for the reference files, the `verified:` line, and green. Warm time recorded. This also closes 0021's AC-X2 if it is still open.

**Must-redden.** Each kill below was traced against its own case (proc-20260902-must-redden-clause-needs-verified-mutant-attribution). "Not" names a case the mutant survives.

| Mutant | Killed by |
| --- | --- |
| `test` lacks the `ref-image` prerequisite | T1 (c) (no ref-image line); T2 (B1 fails: no `fail 0`, no `steps to login:`) |
| `ref-image` recipe uses `$(RUN_IT)` | T1 (b) (`-it` on its line) |
| `ref-image.sh` calls `ref-boot.sh` without `REF_NO_BOOT` | T2 (the gcc stub exits 1, so the run fails). Not P1, which calls `ref-boot.sh` directly |
| `ref-image.sh` uses `REF_FETCH_ONLY` (no unzip) | T2 (`Image` absent, B1 fails) |
| `ref-image.sh` skips `ref-dts.sh` | T2 (`ref.dtb` absent) |
| `ref-image.sh` runs `ref-dts.sh` even when the DTB exists | none: the output is identical. Reviewer (AC-Doc) |
| `REF_NO_BOOT` skips the unzip when `Image` exists | P1 second run (holds the overwritten bytes) |
| `REF_NO_BOOT` exit moved after the gcc line | P1 first run (exit 1, gcc logged); T2 |
| B1 always skips when files are missing | N1 (a), (b), (c) container (rc 0) |
| B1 always fails when files are missing | N1 (a), (b), (c) host (rc != 0) |
| B1 checks only `Image` | N1 (b): the host runs the boot and hits ENOENT (rc != 0); in the container, ENOENT text lacks `make ref-image`. Not (a), (c) |
| B1 checks only `ref.dtb` | N1 (c), host and container, as above. Not (a), (b) |
| hint still says `make node-boot` | N1 (a), both rows |
| rule R missing | R1, R2, R3 (each gives `[]`); R4 (gives `['K']`) |
| R checks `hashFiles(` but not the manifest | R2. Not R3 (no `hashFiles`, so it fails anyway) |
| R checks the manifest but not `hashFiles(` | R3. Not R2 |
| R matches a path that is a prefix of, or contains, `build/ref` | R1 (`build`) |
| R takes path and key from different steps | R4 (gives `['K']`). Not R1, R2. R3 only if the mutant also takes `hashFiles(` from any step |
| O checks only the first cache step | O3 (refcache after test) |
| real workflow lacks the ref cache, keys it on another file, or puts it before checkout or after the test step | AC-K1 real-workflow test (names R or O) |

Planned tests:
- `ci-workflow.test.mjs`: 0 new test functions (C1 and C2 updated) and 5 new table rows (R1 to R4, O3), each its own `test()`.
- `node-boot.test.mjs`: still 1 test.
- Shell rows: T1 3, T2 1 group, P1 1 group, N1 1 group (6 runs).

None of these is a pin needing a shared manifest:
- The checker rows assert on workflow structure, because the workflow's behaviour is only observable on GitHub (0021's justification; AC-X5 and AC-X6 are the behaviour tests).
- The Makefile rows observe the docker command lines the wrapper actually runs.

## Out of Scope
- Caching `build/dts`. Auto-refreshing a stale local DTB (OQ12). A shared `needsBuild` helper module.
- Changing B1's boot logic, guard, timeout or step chunk. A step-count bound or stage markers (#34 follow-ups). Speeding up the emulator.
- Running the shell tests in CI, `concurrency` or cancel-in-progress, narrowing triggers.
- Verifying only the zip under `REF_NO_BOOT` (skipping the mini-rv32ima sources). Changing `ref-boot.sh` or `ref-dts.sh`.

Non-functional: CI keeps a read-only token, no secrets and no commits. The restored cache is never trusted (OQ3). Offline tests need neither network nor make. AC-T2 and AC-G may use the network, as `make test` already does.

## Review tier
`standard`: it changes CI's trust boundary (a second restored cache) and makes a network-fetched kernel image a mandatory gate of `make test`.

## Size impact
0 B shipped, 0% of the 12,288 B emulator budget: every change is build, CI or test code. Nothing to cut. If the CI budget (OQ9) is blown, first lower B1's guard and timeout, or move the boot to its own job. Do not add emulator speed code in this slice.

## Size tricks
None.
