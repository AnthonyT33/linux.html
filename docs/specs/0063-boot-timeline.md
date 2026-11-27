# 0063 Boot timeline on our kernel: init by trap, shell prompt unordered (#93)

## Summary
On `linux.html` (versions 2 and 3, `PRINTK=n`) the F8 boot timeline shows `-` for all four stages. Two markers are kernel text that is never printed. Nothing prints `login:`. The ordered rule never looks for `# ` because `Linux version` is never recorded. This slice makes two stages record on our kernel, with no kernel text and no emulator bytes:
1. **Shell prompt: unordered search.** Each text marker is looked for on its own in every output batch until it is found. `# ` is then recorded alone, at the batch that printed our shell's first prompt.
2. **Init running: the first ECALL from U-mode.** The page sets the CPU's existing trap hook `cpu.t` (emulator/cpu.js lines 61 to 67, already shipped). On a trap whose cause is exactly 8 (ECALL from U), the hook records stage 1 (`init process`) with `m.steps`, once, and only while stage 0 (`Linux version`) is unrecorded. On our kernel that trap is `/init`'s first system call.

`linux-ref.html` keeps its four text-recorded stages: stage 0 is recorded long before its init runs, so the hook does nothing there, and the unordered search gives the same counts as the ordered one on a log whose stages first appear in order (K9b checks this). Expected cost is about +35 to +41 B in `linux.html`, under the 60 B threshold (C1). Keep rule K applies.

## Assumptions & Open Questions
Defaults apply to every question. The orchestrator may overturn any of them before red.
1. **OQ1: the issue text [not read].** This role has no shell, so `gh issue view 93` was not run. Scope comes from the dispatch (the three candidates, the cheapest pick, ref unchanged, the ~60 B threshold), `web/README.md` lines 87 to 123, spec 0057 D3 and `size-candidates.md` lines 94 and 108. If #93 asks for more, the orchestrator raises it before red.
2. **OQ2: the candidates, compared [decision].** These are minified-character estimates. Page code ships raw and minified, and the CM coder packs only the payload, so the character count is the cost. C1 measures the chosen design.

   | Candidate | Gives | Est. B | Verdict |
   | --- | --- | ---: | --- |
   | (a) First trap from U-mode, through the existing `cpu.t` hook | init running | +33 (+39 with the stage-0 guard) | **taken**, with the guard |
   | (b) First byte written to the UART (wrap the `out` callback) | nothing new: on our kernel the first byte is the prompt's `#`. `kernel-boot.test.mjs` lines 145 and 183 assert the console is exactly `# ` at the first prompt. On the reference it is the `L` of the banner, so it needs the same guard | about +16 | rejected: no separate init stage |
   | (c) First `# ` with the order relaxed | shell prompt | -4 to +2 | **taken** |

   (a) plus (c) is the cheapest pair that gives both required stages. (b) only duplicates (c).
3. **OQ3: the label stays `init process` [default].** No second name table and no new line, so the 34-line held layout and K9b's label check stay unchanged. The README says that on a kernel with no banner, the line means "init's first system call", not the kernel's line.
4. **OQ4: the guard is a "no banner" test [decision].** "Stage 0 is unrecorded" is how the page tells the two kernels apart, at 6 B. Without the guard, the hook could fire in the same batch as the reference's `Run /init as init process` line, which records that line's stage earlier than today (the hook sees the chunk start, the text sees the batch end). That would change the reference count. A null left by an unmatched search must count as unrecorded (truthiness check, shared memory `proc-20260919-must-redden-clause-needs-target-language-truthiness-check`).
5. **OQ5: cause 8 exactly, not "any trap from U" [decision].** It is a positive trigger. Timer interrupts taken in U-mode have a negative cause, and mcause cannot tell their origin without reading MPP (more bytes). No U-mode code runs before `/init` (kernel threads run in M-mode, `p` is only 0 or 3), so the first cause-8 trap is init's first system call (`vfork`, `userland/init.c` line 28).
6. **OQ6: the hook stays installed [decision].** After it has recorded, every trap still calls it, which is one comparison. Traps are system calls and timer ticks (HZ 100), not instructions. Removing it would cost bytes for no visible gain. No trap is ever made to do anything else.
7. **OQ7: parallel spec 0062 [process].** 0062 changes only the initramfs. If it lands first, M0's figures move. C1 measures this slice's cost as the difference between two builds of the same base, never against 303,220 B as such.
8. **OQ9: path [hook].** The write hook blocks the m5 worktree (as in 0061 OQ5), so this file is in the main checkout's `docs/specs/`. The orchestrator moves it into the session worktree.
9. **A1: precision [ASSUMPTION, documented].** The shell stage is up to one batch late, as today. The init stage reads `m.steps` inside the hook. During a loop batch that is the count at the start of the machine's current 1024-step chunk (`machine.js` adds a chunk's steps after it returns), so it can be up to 1,023 steps early. During an F9 step it is exact. Both are deterministic for a given boot.
10. **A2: per-batch work [ASSUMPTION].** On our kernel, `Linux version` and `login:` are never found, so every batch with output does two searches for the rest of the session, against one search today. On the reference, the searches stop once all four stages are recorded. Nothing runs per instruction.
11. **A3: no new browser floor.** `??=` already ships (`web/term.js` line 63).

## Data Model Delta
There is no persistent data, access control, audit trail or migration. The pin registry is not affected (no pin in this slice).

### D1. Page state (web/template.html, `boot`'s spare parameters)
| Item | Today | After |
| --- | --- | --- |
| `K` | the four markers, also the labels | unchanged |
| `j` (next stage index) | needed by the ordered loop | free to remove; the implementer's choice |
| `m[0]..m[3]` | the counts, set in order | each one set once by its own rule (D2). An unmatched search may leave `null`; render treats `null` and `undefined` as `-` (`??'-'`, unchanged) |
| `m.cpu.t` | unset on the page | the stage-1 hook, installed **before `loop()` is called**, because the first batch runs inside `loop()` |

### D2. Rules
| Stage | Recorded by | Value | When |
| --- | --- | --- | --- |
| 0 `Linux version`, 2 `login:`, 3 `# ` | the loop callback, after `show(b)`, searching the terminal text with `match` (unchanged form) | `m.steps` at the end of the batch | at the first batch with output whose terminal text holds the marker, in any order |
| 1 `init process` | the same text rule, **or** the hook | text: as above. Hook: `m.steps` read inside the hook | the first of the two to fire. The hook fires only for cause 8 and only while `m[0]` is undefined or null |

- Counts are never changed once set, by either rule.
- **Trust boundary.** The guest is the only untrusted input. It decides what it prints and when it traps, but every recorded value is the page's own `m.steps`, never a guest value such as mepc or a register. A guest can fake a stage by printing a marker or by making an ECALL from U-mode. That is the existing known limit (typed echo), now also true for system calls; it is documented and not hardened. T7b's exact counts prove that the value comes from `m.steps`.
- **State values checked.** `cpu.p` is only 0 or 3 (cpu.js line 39). The causes passed to `cpu.t` are 1, 2, 3, 5, 7, 8 and 11, plus the interrupts as negative int32 (cpu.js lines 16 to 19). The trigger is exactly 8.
- **Reuse.** The hook uses the documented `cpu.t(cause, pc)` contract, as `node-runner.js` line 102 does. There is no new emulator API, and `emulator/*` is unchanged.

### D3. Files
| File | Change | Owner |
| --- | --- | --- |
| `web/template.html` | unordered search; the hook; comments say why (D2, OQ4, OQ5, A1) | implementer |
| `web/README.md` "The boot timeline" | marker table (our kernel's column: stage 1 is "first ECALL from U (init's `vfork`)", stage 3 is "our shell's `# `"); "Ordered" becomes "Unordered" with the reasoning and the new `# ` caveat; precision for the hook (A1); "CPU events were declined" rewritten (one event, through the existing hook, no emulator bytes, per trap); the "Our kernel prints no boot messages" and "Known limits" bullets updated; line 59 gains `cpu.t` as a written field | implementer |
| `README.md` line 30 | the timeline shows init and shell on our kernel | implementer |
| `tests/template.test.mjs`, `tests/kernel-boot.test.mjs`, `tests/README.md` | ACs below | test-writer only |
| `docs/SIZE.md` (one change-log row: a cost, so negative bytes saved), `docs/notes/size-candidates.md` (lines 94 and 108: the trap marker is now used, the timeline is no longer dead code on our page), `docs/notes/m7.md` or the current milestone notes (C1 record) | orchestrator, from the implementer's C1 figures | orchestrator |

Before editing, grep for the stale sentences (`stays \`-\``, `four \`-\``, `none of the four markers`) in every current-state doc (shared memory `proc-20260903-figure-correction-must-grep-every-occurrence-not-just-remeasure`).

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Template-test conventions.** These are the existing ones in `tests/template.test.mjs` lines 768 to 770: the fake machine adds 1024 steps per batch before `onBatch(out, k, cpu)`, so a hook call inside batch k sees `m.steps` = 1024k; the boot batch is batch 1. A trap is simulated by calling `cpu.t?.(cause, pc)` from `onBatch`; the optional call is a no-op if the page set no hook. The test-writer extends no page export. `MTIP` below is the int32 cause `-2147483641` (`7 | 1 << 31`). Timeline text is compared exactly, as `TL0`/`tlOf` do today.

**Keep rule K (specs 0060 and 0061).** Keep the change only if all of these hold:
- (a) the cost is at most 60 B in `linux.html` (C1); above that, stop and report to the owner (OQ8 in Size impact);
- (b) `KERNEL_BOOT=1` kernel-boot passes 5 of 5;
- (c) the first prompt is at M0's step count (expected 5,963,776; the change touches no guest-visible state);
- (d) two consecutive full builds give a byte-identical `linux.html`;
- (e) `make test` passes with fail 0.

| AC | GIVEN / WHEN / THEN | Tests |
| --- | --- | --- |
| M0 | **Baseline.** GIVEN the slice's base. WHEN `make` and `make size` run. THEN record `linux.html` bytes, the page-and-unpacker row and the first-prompt steps (expected 303,220 B and 5,963,776 if 0062 has not landed; OQ7). | 0 |
| T3e | **Unordered (T3 edited).** GIVEN batch 2 prints `login: \r\n# \r\n` and batch 3 prints `Linux version 6\r\n`. WHEN F8 after 2 more batches. THEN the timeline is `3072 Linux version`, `- init process`, `2048 login:`, `2048 # `, `3072 now`. The title says "in any order". | 1 edited |
| T6 | **Shell prompt alone, set once (our kernel's shape).** GIVEN batch 2 prints `# ` and batch 3 prints `# ` again. WHEN F8 after batch 3. THEN `- Linux version`, `- init process`, `- login:`, `2048 # `, `3072 now`. | 1 new |
| T7a | **The hook is installed before the first batch.** GIVEN the boot batch (1) calls `cpu.t(8, 0x80000000)`. WHEN F8 after batch 1. THEN stage 1 is `1024 init process` and the other three are `-`. | 1 new |
| T7b | **Init by the first ECALL from U, cause 8 only, set once.** GIVEN batch 2 prints `x` and calls `cpu.t(11, …)` and `cpu.t(MTIP, …)`; batch 3 calls `cpu.t(8, …)`; batch 4 calls `cpu.t(8, …)` and prints `# `. WHEN F8 after batch 4. THEN `- Linux version`, `3072 init process`, `- login:`, `4096 # `, `4096 now`. | 1 new |
| T8 | **Reference rule: no trap stage once the banner is recorded.** GIVEN batch 2 prints `Linux version 6\r\n`; batch 3 calls `cpu.t(8, …)` and prints nothing; batch 4 prints `Run /init as init process\r\n`. WHEN F8 after batch 4. THEN `2048 Linux version`, `4096 init process`, `- login:`, `- # `, `4096 now`. | 1 new |
| T-old | **Existing timeline tests unchanged.** T1, T2, T4 and T5 pass unedited. T5 now also guards the unordered search, because the held labels contain all four markers. The `globalsAfterBoot` check in T1 still passes, since the hook adds no global. | 0 (existing) |
| KP | **Our kernel, packed page (kernel-boot page test edited; the four-`-` assertion at line 206 goes).** GIVEN the page at its first prompt. WHEN F8, read the timeline, then F8 to resume (the console is again exactly `# `), then the eighteen commands, then F8. THEN at both reads: line 1 is `- Linux version`; line 2 matches `^[1-9][0-9]* init process$` with value I; line 3 is `- login:`; line 4 matches `^[1-9][0-9]* # $` with value S; `I < S <= now`; and I and S are equal at both reads. The test title changes to say so. | 1 edited |
| KR | **Reference page unchanged.** `tests/pack-boot.test.mjs` K9b passes unedited: four numeric stages in label order, strictly increasing, shell stage at most now. | 0 (existing) |
| C1 | **Measure and keep or reject.** GIVEN M0. WHEN the implementer builds (1) the search change alone, (2) the final change, and (3) a second full build of (2). THEN the record holds: `linux.html` bytes and the page row for each; the per-part cost ((1) minus M0, (2) minus (1)); the first-prompt steps; and the sha256 of both builds of (2). Apply K. The orchestrator logs the final cost as one SIZE.md row. | 0 |
| E1 | **Existing gates.** `make test` fail 0; `make size` exit 0; `node tools/netcheck.js linux.html` clean; `node-runner.test.mjs` unchanged and passing (it owns `cpu.t` in Node, and the page never shares its machine). | 0 (existing) |

**Must-redden** (each mutant is traced to the case in this table that changes outcome under it)
| Mutant | Killed by | Not killed by |
| --- | --- | --- |
| ordered search kept | T3e (`login:`/`#` `-`), T6 (`#` `-`), KP | T7a, T7b's init line |
| unordered, but recomputed every batch (not set once) | T6 (3072), T1 (all become 5120 after the resume batch) | T3e |
| no hook | T7a, T7b, KP (line 2 `-`) | T3e, T6, T8 |
| hook installed after `loop()` | T7a only (the boot-batch trap is missed) | T7b, T8 |
| hook on any cause | T7b (2048 from cause 11 or MTIP) | T7a, T8 |
| `cause <= 8` or `< 9` | T7b via MTIP (negative) | T7b's cause 11 |
| `cause >= 8` or `cause & 8` | T7b via cause 11 | MTIP |
| hook overwrites (`=` not once) | T7b (4096 from batch 4), KP (I differs between reads) | T7a |
| no stage-0 guard | T8 (3072, not 4096) | T7a, T7b |
| guard treats a null left by the search as recorded | T7b (batch 2's search ran and found nothing, so init would stay `-`); only reachable if the implementation stores null | T7a (no search before the trap) |
| guard on `m[3]` (shell) instead of `m[0]` | T8 | T7b (`m[3]` unset at batch 3) |
| hook writes the wrong index | T7a, T7b exact lines | |
| `\|\|=` in place of `??=` on the search | not a kill target: a count is never 0 (`m.steps` is at least 1024 at any batch end) | |
| search reads the held text | T5 (existing) | |

**Pins.** None. Every new or edited case asserts the rendered timeline, which is behaviour. No source-text, list or count assertion. **Planned tests: 4 new (T6, T7a, T7b, T8) and 2 edited (T3e, KP).** All are red at HEAD except T8, which passes at HEAD (no hook, ordered). T8 is the guard's regression case and goes red only under the "no guard" mutant, which the test-writer applies during red.

## Out of Scope
- New stages, renamed labels, a fifth line, or any change to the held layout (OQ3).
- Any emulator change, including a new hook, a privilege-change event or per-instruction checks.
- Any userland or kernel text printed to feed the timeline (spec 0057 out of scope; #93 asks for "without kernel text").
- Hardening against faked stages: a guest printing a marker, or a U-mode ECALL. This is a known limit and a deferred-hardening candidate.
- A live timeline while running; `make INSPECTOR=0` (#66).
- The initramfs (spec 0062).

## Review tier
`standard`: it changes the page's write path into the machine object (a new `cpu.t` hook) and the reference page's recording rule, under the size rule.

## Size impact
- **`linux.html`:** about +35 to +41 B, all in the page row: the search change -4 to +2 B, the hook +39 B including the 6 B guard. C1 measures the real figures.
- **Emulator:** 0 of 12,288 B (0%). The inspector row (disasm) is unchanged. **Runtime:** first prompt unchanged; one comparison per trap; two searches per output batch on our kernel (A2).
- **OQ8, if C1 measures more than 60 B (owner decides):** (i) keep both stages; (ii) ship (c) alone, shell only, about 0 B, with init `-`; (iii) drop the guard (-6 B), so `linux-ref.html`'s `init process` count may move earlier by up to one batch; (iv) drop the timeline entirely (about 130 B saved, spec 0057 D3). The default recommendation is (i) up to 60 B.
- **Cut first:** the guard (iii), then the hook (ii).

## Results (measured 2026-11-27, implementer)
**Kept.** The cost is +36 B in `linux.html` (303,220 to 303,256 B), all in the page row, within K's 60 B. Code commits on `m8`: `cde7dd2` (search), `8d37b78` (hook), then review round 1's `9a91f12` (show(b) as map's thisArg, -2 B) and `c923a96` (`|` for the hook's first `||`, -1 B).

### C1 record
`make kernel` once in the container, then `make` for each template; the Image and the archive are the same for all of them.

| Build | `linux.html` | page and unpacker | sha256 |
| --- | ---: | ---: | --- |
| M0 (base, `2fcafce`) | 303,220 | 5,316 | `65da42d1c260a9bb...` (spec 0061's) |
| (1) unordered search alone | 303,218 | 5,314 | `fa380f78510b7929...` |
| (2) final: search and hook | 303,259 | 5,355 | `e8962e9c2a7389f1...` |
| (3) second full build of (2) | 303,259 | 5,355 | `e8962e9c2a7389f1...` (identical) |
| (4) review: show(b) as map's thisArg | 303,257 | 5,353 | `7b28eed2e0f07f42...` |
| (5) final: (4) and `\|` in the hook | 303,256 | 5,352 | `e40684cf60e70530...` |
| (6) second full build of (5) | 303,256 | 5,352 | `e40684cf60e70530...` (identical) |

- Per part: the search -2 B ((1) minus M0: the `j=0` slot goes, `K.map` with `??=` replaces the ordered loop); the hook +41 B ((2) minus (1)). Review round 1 took 3 B more: the loop callback passes `show(b)` as `map`'s thisArg, so it loses its braces (-2 B, (4) minus (2)), and the hook's stage-0 test is `c^8|m[0]` (-1 B, (5) minus (4)). Final: search -4 B, hook +40 B. The hook is set inside `loop()`'s first argument, `(m.cpu.t=...,m)`, which is evaluated before `loop()` runs the first batch. A first form kept it in a spare `boot` parameter `j`, which terser wraps in parentheses: 303,261 B (+43 B for the hook), 2 B more, so it was dropped.
- Minified hook: `(l.cpu.t=t=>8^t|l[0]||(l[1]??=l.steps),l)`; minified callback: `t=>I.map((t,r)=>l[r]??=p.textContent.match(t)&&l.steps,show(t))`.
- K(a): +36 B, at most 60. K(d): both builds of (5) give sha256 `e40684cf60e705304dd802e9345165cd6dab368880ccbcfd0bcdbe64afebe912`. `make size` exit 0.
- K(b), K(c): `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` 5 of 5 (KP included), for (2) and again for (5) in the container. First prompt 5,963,776 steps (M0's), last prompt 11,010,048.

### E1 (implementer's part)
- Host: `node --test tests/template.test.mjs tests/pack-boot.test.mjs` 41 tests, 40 pass, 0 fail, 1 skip (pack-boot needs terser, so it skips on a host).
- Container: the same two files, 41 of 41, with pack-boot's reference page test (K9b, KR) passing unedited.
- `node tools/netcheck.js linux.html` exits 0.
- `make test` is the orchestrator's run.
