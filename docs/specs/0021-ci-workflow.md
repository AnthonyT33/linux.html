# 0021 CI: run the test suite on every push (#21)

## Summary
This slice adds one GitHub Actions workflow, `.github/workflows/test.yml`. On every `push` and `pull_request` it does four things:
- builds the `linuxhtml-tools` image from the Dockerfile with the buildx GitHub Actions layer cache;
- restores and saves `build/riscv-tests` with `actions/cache`;
- runs `make test` inside that image, so any failing test fails the run;
- commits nothing.

GitHub is the only place the workflow's behaviour can be seen, and pushing is not authorised. So the offline proof is a structural checker, `tests/ci-workflow.test.mjs`. It reads the YAML with a small subset reader and needs neither `make` nor network, so it runs on the Windows host and inside `make test`. The ACs about runs on GitHub are post-push manual checks (AC-X*). They stay open until the owner authorises a push.

## Assumptions & Open Questions
Defaults applied; the owner may object to any of them.
1. **Push and pull_request both stay, with no filters (the issue's wording).** The cost is two runs per push to an open PR, on a private repo with metered minutes (shared memory `proc-20260829-github-actions-minutes-private-repo-dual-trigger`). The owner could keep only `pull_request` plus a push filter for `main` later. `concurrency` with cancel-in-progress is out of scope.
2. **Layer cache: buildx `type=gha`, not `actions/cache` on a tarball.** It caches per layer, so the Buildroot layer survives edits to later lines (the Dockerfile's own ordering rationale). The gha exporter needs a buildx builder, because the default `docker` driver cannot export it, and `load: true` puts the image in the runner's daemon for `docker run`. `mode` is left to the implementer, since the Dockerfile has one stage.
3. **Build context is `.`, set explicitly.** Without it, `docker/build-push-action` uses a Git URL context and fetches the repo again with the token. With it, the action uses the checked-out tree and `.dockerignore`.
4. **Test step: `docker run --rm -e LHTML_IN_CONTAINER=1 -v "$PWD":/work -w /work linuxhtml-tools make test`.** This is the documented in-container form (local memory `proc-20261121-makefile-container-wrapper`, `tests/README.md`), and it does not depend on the runner's own `make`. A plain host `make test` would also go through `$(RUN)`, and the checker accepts either form. `LHTML_IN_CONTAINER=1` makes `riscv-tests.test.mjs` fail closed if the ELFs are missing (0020 Open Question 5), so CI cannot pass by skipping.
5. **riscv-tests cache key:** a fixed prefix plus `hashFiles('tools/riscv-tests/SHA256SUMS')`. The manifest changes whenever a pin changes. A restored cache is untrusted: `tools/riscv-tests.sh` always runs `sha256sum -c` before it builds (0020), so a stale or poisoned cache cannot pass. The ELFs are rebuilt on every run in any case.
6. **The cache step runs after checkout.** `actions/checkout` cleans the workspace, which would delete a `build/` restored before it.
7. **Pinning:** every `uses:` is pinned to a 40-hex commit SHA, with a trailing `# vX.Y.Z` comment. The checker also accepts an exact `vX.Y.Z` tag, as the issue allows. `runs-on: ubuntu-24.04` (amd64, which the Dockerfile supports), not a `-latest` label. The implementer picks the current release of each action and reports, for each one, the tag-to-commit resolution (`gh api repos/<o>/<r>/git/ref/tags/<tag>`, dereferencing annotated tags) for the reviewer.
8. **Least privilege:** top-level `permissions: contents: read`, and checkout with `persist-credentials: false`, because the workspace, `.git/config` included, is mounted into the container. The workflow token therefore cannot push, which backs up "nothing built is committed".
9. **`timeout-minutes: 180` on the job.** [ASSUMPTION] A cold Buildroot toolchain build fits on a hosted runner. A timeout during a cold build would save no layer cache and fail forever, so AC-X1 records the cold time, and the timeout is raised if needed. Disk space is also [ASSUMPTION] enough.
10. **The YAML subset is a constraint on the workflow file.** The reader handles:
    - block mappings and block sequences, including `- key: v` items;
    - flow sequences of scalars;
    - plain, single-quoted and double-quoted scalars;
    - `|` literal blocks;
    - full-line and trailing ` #` comments;
    - CRLF line endings.

    All scalars are strings, and an empty value is `null`. A value starting with `&`, `*`, `{` or `>` throws. The workflow's header comment says so.
11. **Shell tests stay manual** (0020 Open Question 12). CI runs only `make test`. **No badge** (Open Question 12).
12. **"Status visible on default branch"** means the check shows on `main`'s head commit in the GitHub UI after a merge. A README badge is not part of it, because a private repo's badge does not render publicly.

## Data Model Delta
Artifacts:
- **Added (implementer):** `.github/workflows/test.yml`.
- **Added (test-writer):** `tests/ci-workflow.test.mjs`. It holds the reader, the checker and the `GOOD` fixture, and is found by `node --test`'s default pattern, so `make test` and CI run it too.
- **Changed (test-writer):** `tests/README.md`, one line.
- **Unchanged:** `Makefile`, `Dockerfile`, `.gitignore` (already ignores `build/` and `linux.html`), `emulator/`, and every existing test. PROJECT.md has no pin registry or baselined units.
- **Outputs:** the image and both caches live in GitHub's cache service and never in the repo.

**Checker** (test-only): `check(doc, text)` returns the sorted list of failed rule ids, and `[]` when everything passes. "Test step" means the step whose `run` contains `make test` as a command: before it is the start of the text, whitespace, `;` or `&`; after it is the end of the text, whitespace, `;` or `&`. "Job" means the job that holds the test step. Missing steps are reported only by the rule that owns them; O compares only steps that were found.

| Id | Passes when |
| --- | --- |
| T | `on` (a string, sequence or mapping) includes `push` and `pull_request`. `on.push` is null or has none of `branches`, `branches-ignore`, `tags`, `tags-ignore`, `paths`, `paths-ignore`. There is no `pull_request_target` or `workflow_run`. |
| B | The job has a `docker/setup-buildx-action@` step and a `docker/build-push-action@` step whose `with` has `context` = `.`, `load` = `true`, `tags` containing `linuxhtml-tools`, `push` absent or not `true`, and `cache-from` and `cache-to` both containing `type=gha`. |
| K | The job has an `actions/cache@` step whose `with.path` (or one of its lines) is `build/riscv-tests` or `build/riscv-tests/`, and whose `with.key` contains `hashFiles(` and `tools/riscv-tests/SHA256SUMS`. |
| M | The test step exists. Its `run` contains neither `\|\|` nor `set +e`. No `continue-on-error` key appears anywhere. |
| O | In the job: checkout comes before buildx, buildx before build-push, and build-push before the test step. Checkout also comes before the cache step, and the cache step before the test step. |
| P | Every `uses` matches `^[\w.-]+/[\w./-]+@([0-9a-f]{40}\|v\d+\.\d+\.\d+)$`. Every `runs-on` is a string that does not end in `-latest`. |
| S | The raw text matches neither `secrets.` nor `secrets[`. |
| W | The top-level `permissions` deep-equals `{contents: "read"}`, and the `actions/checkout@` step has `with.persist-credentials` = `false`. |
| G | No `run` contains `git commit` or `git push`. |
| L | The job's `timeout-minutes` matches `^\d+$`. |

## Acceptance Criteria (GIVEN/WHEN/THEN)
All AC-Y and AC-C tests are in `tests/ci-workflow.test.mjs`, which runs offline under `node --test`.
- **AC-Y1 reader (1 test).** GIVEN a fixture that covers every construct in Open Question 10, with CRLF in one row, a `# v1.2.3` comment after a value, a quoted `'#'` that is kept, and `[push, pull_request]`, WHEN it is parsed, THEN the result deep-equals the expected object. A row containing `&a` throws.
- **AC-C1 GOOD passes (1 test).** `check` on the in-test `GOOD` fixture returns `[]`.
- **AC-C2 the real workflow passes (1 test).** `check` on `.github/workflows/test.yml` returns `[]`. A failing result names its rule ids. This is the red test until the file exists.
- **AC-C3 each rule bites alone (1 table test, 22 rows).** Each row is `GOOD` with one edit, and `check` deep-equals exactly `[id]`:
  - T1 `on: [push]`; T2 `push: {branches: [main]}`, in block form; T3 adds `pull_request_target:`;
  - B1 drops `cache-to`; B2 drops `load`; B3 drops `context`; B4 drops the setup-buildx step; B5 `tags: foo`;
  - K1 `path: build`; K2 `key: rvt`;
  - M1 `make test || true`; M2 the test step has `continue-on-error: true`; M3 `make tests`;
  - O1 the test step moved before build-push; O2 the cache step moved before checkout;
  - P1 `actions/checkout@v4`; P2 `actions/cache@main`; P3 `runs-on: ubuntu-latest`;
  - S1 the test step gets `env: {X: ${{ secrets.X }}}`, in block form;
  - W1 `contents: write`; W2 drops `persist-credentials`;
  - G1 a final step `run: git commit -am x && git push`;
  - L1 drops `timeout-minutes`.
- **AC-G1 gate (orchestrator, 0 new tests).**
  - `node --test tests/ci-workflow.test.mjs` passes on the Windows host with no network.
  - The full container `make test` reports `fail 0` and `skipped 0`.
  - The diff touches only the three artifacts above.
  - The implementer's report lists the action tag-to-SHA resolutions (Open Question 7).
- **AC-D1 (reviewer-checked).**
  - The workflow header comment says why each step exists (Open Questions 2 to 9) and names the YAML subset.
  - `tests/README.md` gets one line for `ci-workflow.test.mjs`.

**Post-push manual ACs.** They cannot be verified until the owner authorises a push, and stay open until then. A run that fails in 2 to 4 s with `runner_id 0` and no logs is an account quota problem, not this workflow (shared memory `proc-20260922-github-actions-runner-id-zero-no-logs-signals-account-quota-not-code`).
- **AC-X1 cold run.** The first push's run builds the image, runs `make test`, and goes green. Its time is recorded and compared with the 180 min timeout.
- **AC-X2 warm run, time recorded.** A second push with the Dockerfile and SHA256SUMS unchanged shows cached layers in the build step and an exact `actions/cache` hit for `build/riscv-tests`, and goes green. The warm time goes in the milestone notes.
- **AC-X3 a failing test fails the run.** On a throwaway branch, a commit breaking one assertion turns the run red at the test step. The branch is then deleted. The owner may skip this check; AC-C3 M1 and M2 cover it structurally.
- **AC-X4 status visible on the default branch.** After a merge to `main`, `main`'s head commit shows this workflow's check as passed.

**Must-redden mutants** (checker mutants are killed by the C3 row named; workflow mutants by C2)

| Mutant | Killed by |
| --- | --- |
| T does not require `pull_request` / ignores push filters / allows `pull_request_target` | T1 / T2 / T3 |
| B skips cache-to / load / context / buildx presence / tags | B1 / B2 / B3 / B4 / B5 |
| K matches the path by prefix / does not check the key | K1 / K2 |
| M allows `\|\|` / ignores `continue-on-error` / matches `make test` as a substring | M1 / M2 / M3 |
| O not checked / only build-to-test order checked | O1 / O2 |
| P accepts any `@ref` / accepts major-only tags / ignores `runs-on` | P2 / P1 / P3 |
| S, W, G or L rule missing | S1; W1 and W2; G1; L1 |
| O or B reports a step another rule owns as missing | B4 (O must not add to `[B]`), M3 (O must not add to `[M]`) |
| Reader drops a trailing comment inside quotes, or keeps CRLF | Y1 |
| The workflow is missing any one rule's property (implementer mutant) | C2, which names the rule |

Planned tests: 4 (Y1 1, C1 1, C2 1, C3 1 with 22 rows). Post-push: 4 manual checks.

Justified pins: every C test asserts on source structure. The workflow's behaviour can only be observed by running it on GitHub, which no offline test can reach and which the owner has not authorised. The structural checker is the only offline signal, and AC-X1 to X4 are the behaviour tests. The checks live in one test file, and PROJECT.md has no shared manifest.

## Out of Scope
- Milestone 7 kernel and boot jobs, `make size` in CI, and shell tests in CI.
- Badges, `concurrency` and cancel-in-progress, matrix builds, arm64 runners.
- Publishing the image to a registry, release workflows, artifacts, and Dependabot for actions.
- Any `Makefile`, `Dockerfile` or `emulator/` change.

Non-functional: no secrets, a read-only token, and nothing committed or pushed by CI. Offline tests need neither network nor `make`.

## Size impact
None: 0 B shipped, 0% of the 12,288 B emulator budget. Every new file is CI or test code, and none of it ships. Nothing to cut.

## Size tricks
None (no shipped code).

## Review tier
`standard`: it adds a CI trust boundary (token permissions, pinned third-party actions, a restored cache that is untrusted) and the gate that enforces `make test`.
