# 0051 Pipes and redirection (#56, Milestone 6)

## Summary
The shell learns `a | b | c`, `> file`, `>> file` and `< file`. All file-descriptor work happens **in the parent shell, before vfork**. The parent moves the right ends onto its own fds 0 and 1 with `dup3`, then forks. The vfork child is unchanged: `execve`, else `exit(127)`, with no `dup3` and no `close`.

Because fds are swapped in the parent, a builtin needs no special case. In a pipeline or with a redirection, it just runs in the parent with fds 0 and 1 already set. So `echo x > /tmp/f` and `echo hi | cat` work with no `/bin/echo` and no re-exec.
- At start-up the shell saves its fds 0 and 1 once, as close-on-exec copies on fixed fds 10 and 11.
- Before each stage it puts fd 1 back.
- When a pipeline ends, it puts fd 0 back, then reaps every child.

The tokeniser (`tok.h`) gains three unquoted operators:
- `|` ends a stage, as `;` ends a command.
- `<`, `>` and `>>` take the next word as their target.

Its interface changes so it can report the separator and the redirections (OQ2). `sys.h` gains five `O_*` constants. No program is added and nothing new is packed.

Fd leaks are tested under `qemu-riscv32`. There, the shell's external commands are host binaries, so the host's `ls /proc/self/fd` (the child's fds) and `ls /proc/$PPID/fd` (the shell's own fds) observe them. That costs 0 shipped bytes. The guest has no `/proc` (PROC_FS is off), so on the guest a leaked pipe end shows up as a pipeline that never ends.

Learning goal: a pipe is a kernel buffer with two fds. A reader sees end of file only when *every* write-end fd in every process is closed. That is why the parent must close its copies, and why close-on-exec matters. Redirection is "open, then `dup3` onto 0 or 1". Read first:
- `man 2 pipe2`, `man 2 dup3`, `man 7 pipe` ("I/O on pipes and FIFOs": EOF, SIGPIPE, capacity), `man 2 open` (O_CLOEXEC);
- POSIX Shell Command Language 2.7 (redirection) and 2.9.2 (pipelines);
- the kernel's `fs/pipe.c` (`pipe_read`, `pipe_write`) and `fs/file.c` (`do_dup2`).

Facts from the repo (read, not inferred):
- `sys.h` already has `pipe2` (59), `dup3` (24) and `close` (57), all checked by sysnr. It has no `O_*` constant: cat and ls pass a literal 0.
- `sh.c` (1,452 B shipped) runs builtins in the parent. The child is `execve(path, av, envp); exit(127)`. The parent reaps with `waitid(P_ALL, …)` and reports `si[5]`: 127 prints `<name>: not found`, other non-zero values print `[exit N]`.
- `tok(char *s, char **av)` overwrites the separator with a NUL when no quote was removed. So the caller cannot read the separator after the call, and `tok` itself must report it.
- No existing tokeniser row (T1 to T22) and no shell script line (0049 AC4 and AC5) has an unquoted `|`, `<` or `>`. AC4 line 8's `|` is inside single quotes and must stay literal.
- kernel-boot `SESSION` has C1 to C14. The page's `key()` sends any single-character key as itself, so `|`, `<` and `>` need no change in `web/`.
- The console holds about 200 lines at C14 (two copies of the boot log, plus dmesg's 53 lines), well under term's 1,000.
- init reaps with `waitid(P_ALL)`. waitid only ever sees the caller's own children, so the shell's reaping and init's cannot take each other's pids.

Over 25 KB? Slightly: three qemu scripts, each traced against its mutants.

## Assumptions & Open Questions
Each item is a decision with its default already applied. The owner may object to any of them. None blocks the slice.

1. **Builtins: run in the parent with the fds swapped [decision, smallest correct].**
   - Alternatives rejected:
     - `/bin/echo` as a tool: about 330 B shipped, and it still leaves `echo x > f` needing parent redirection.
     - Re-execing `/bin/sh -c`: our shell has no `-c` (about 80 B), and it costs one exec per builtin.
     - "Builtins only unpiped": fails the issue's own AC.
   - The cost is about 0 B beyond the redirection code itself.
   - A builtin stage never blocks. Its output (at most about 1 KiB from echo, 256 B from pwd) fits the 64 KiB pipe before the reader starts. While it writes, the parent still holds the read end, so the shell never takes SIGPIPE.
   - Consequence: `cd` and `exit` inside a pipeline act on the shell itself. POSIX 2.9.2 allows any stage to run in the current environment. After `exit` mid-pipeline, init reaps the orphans.
2. **Tokeniser interface (fixed, so the harness and the implementer agree).** `static int tok(char **s, char **av, char **rv)`:
   - It splits the stage starting at `*s` in place, with the 0049 quoting and blank rules unchanged.
   - Outside quotes, `;` and `|` end the stage. `<`, `>` and `>>` (two adjacent unquoted `>`) are operators. Every one of these also ends the current word, so it needs no blanks around it.
   - `av`: the words that are not operator targets, then 0. The 0049 bound (at most `av[0..LINE/2]`) is unchanged.
   - `rv`: the redirections in source order as pairs `(op, target)`, then 0.
     - `op` is a NUL-terminated string equal to `"<"`, `">"` or `">>"`.
     - `target` is the next word after the operator, pointing into the string's storage.
     - If the stage ends first, the target is an empty string inside the storage, never a null pointer.
     - Operators that follow one another with no word between them have unspecified targets, which must still be strings inside the storage.
     - A string of fewer than `LINE` bytes writes at most `rv[0..2*LINE-2]`: 1,023 one-byte operators make 2,046 pointers plus the 0.
   - Returns `'|'` or `';'` for the separator that ended the stage, with `*s` just past it, or 0 at the string's NUL (`*s` is then unspecified).
   - It still never reads or writes past the NUL. It includes nothing and builds warning-free under host and cross gcc.
   - **Superseded:** 0049 OQ1 said `|`, `<` and `>` were ordinary characters.
3. **Only `|`, `<`, `>` and `>>` [issue].** There are no fd numbers, so `2>f` is the word `2` plus `> f`. There is also no `>|`, `<>`, `<<` or `&`. There are no syntax errors:
   - empty stages run nothing (`| cat`, `a||b`, `echo hi |`);
   - a redirection with no command still opens its file (`> f` creates `f`, as POSIX does);
   - a missing target is `""`, which fails to open (OQ4).
4. **A redirection that fails to open [decision].**
   - It prints `<target>: not found` on fd 2, through the existing `nf` helper (0 B of new text). It is not exact for EISDIR or EACCES, the same accepted imprecision as cd (0049 OQ6).
   - Redirections are applied left to right. The first failure stops the stage: its command does not run, there is no `[exit N]`, and earlier redirections stay done (a `>` target stays created, as in POSIX).
   - The shell's fds are restored as after any stage, and the other stages of the pipeline still run.
5. **Status under pipelines [decision].**
   - Only the last stage's status is reported, and only if it is an external command that ran. This is POSIX's `$?` for a pipeline.
   - The 127 trick is unchanged for that stage: `echo hi | nosuch` prints `nosuch: not found`.
   - An earlier stage's failure, including not found (`nosuch | cat`), prints nothing. Reporting every stage in order (`waitid(P_PID)` per recorded pid) costs about 50 B, so it is a deferred candidate.
6. **Waiting [decision].**
   - When a pipeline ends, the shell calls `waitid(P_ALL, 0, si, WEXITED)` until it fails (-ECHILD), and takes the status from the call whose `si[3]` is the last stage's pid.
   - The shell has no background jobs, so every child it has belongs to this pipeline. P_ALL in the shell sees only the shell's children, never init's.
   - Stages are all started before any wait, so they run at the same time. Waiting between stages deadlocks once more than the 64 KiB pipe capacity is in flight.
7. **Saved fds: 10 and 11, made once at start-up with `dup3(0|1, 10|11, O_CLOEXEC)` [decision].**
   - `dup3` needs an explicit target. Adding `dup` or `fcntl(F_DUPFD_CLOEXEC)` costs a wrapper and a sysnr line.
   - 10 and 11 are below RV32's initial 32-entry fd table (no table growth), and far above the 3 to 6 that pipes and redirections ever take.
   - Restoring is `dup3(10|11, 0|1, 0)`.
   - G0a confirms qemu-user itself does not hold 10 or 11.
8. **Close-on-exec only where an fd outlives a vfork [decision].**
   - The saved fds and both pipe ends get `O_CLOEXEC`. The read end is held across the writer's vfork, so a writer that inherited it would never get EPIPE.
   - A redirection's fd is `dup3`'d onto 0 or 1 and closed before any vfork, so it needs no `O_CLOEXEC`. The flag there would be unobservable dead weight (the reviewer flags it).
   - The parent closes the pipe's write end right after the `dup3`. It closes the read end once it has been `dup3`'d to the next stage's fd 0.
9. **Open flags and mode [decision].**
   - `<` is `O_RDONLY` (0).
   - `>` is `O_WRONLY|O_CREAT|O_TRUNC`, and `>>` is `O_WRONLY|O_CREAT|O_APPEND`.
   - Created files get mode 0666, and the kernel applies the umask.
   - Values from `include/uapi/asm-generic/fcntl.h` (RISC-V has no override, confirmed in G0b): O_WRONLY 01, O_CREAT 0100, O_TRUNC 01000, O_APPEND 02000, O_CLOEXEC 02000000.
10. **The fd-leak test tool: host tools under qemu, no probe program [decision; issue AC].**
    - A guest-side probe would have to be packed into `Image`, which ships, or into a second, test-only kernel build, which costs minutes per run and a second archive list. Both are out of proportion.
    - Under `qemu-riscv32` the shell's `/bin/<name>` is the host binary, as with dash in 0049. So:
      - `ls /proc/self/fd` lists exactly what a child inherited;
      - `sh -c 'ls /proc/$PPID/fd'` lists the shell's own table.
    - On the guest, C15, C17 and C19 end only if no stray write end survives in the parent or in a reader.
11. **The boot rows only add C15 to C19 [dispatch].** C1 to C14 are unchanged, including C11's `rm /init` (0050 OQ10's follow-up is not taken: it would rewrite a row).
12. **Not decomposed.** One header, one program, five defines, and tests.

## Data Model Delta
There is no persistent data, access control, audit trail or cross-entity key. Everything runs as uid 0.

**Trust boundary.**
- The typed line is still the only input. Its bounds are 0049 OQ7, plus `rv`'s bound (OQ2).
- Targets go to the kernel as pointers into the line and are never copied, so a long one gets -ENAMETOOLONG.
- No fd number comes from input.

**Atomicity.**
- A pipeline is not atomic, by design (POSIX): each stage and each redirection stands alone, and earlier ones stay done (OQ4).
- A failed `pipe2` (EMFILE) is unhandled: any behaviour except a hang of the parent, as with a vfork failure. It is a deferred-hardening candidate.

**`userland/sys.h` (implementer).** Next to `AT_FDCWD`, add `O_WRONLY`, `O_CREAT`, `O_TRUNC`, `O_APPEND` and `O_CLOEXEC` (OQ9), with a one-line comment naming the asm-generic header. There is no new `__NR_` and no new wrapper.

**`userland/tok.h` (implementer).** The interface is OQ2. The header comment adds the operator rules and the `rv` bound. About +15 lines.

**`userland/sh.c` (implementer).** About +40 lines.
- Start-up does OQ7's two saves.
- Then, per stage:
  1. `tok(&p, av, rv)`;
  2. restore fd 1 from 11;
  3. if the previous stage was piped, `dup3` its read end to 0 and close it;
  4. if this stage ends with `|`, `pipe2(…, O_CLOEXEC)`, `dup3` the write end to 1, close it, and keep the read end;
  5. apply `rv` in order: `openat(AT_FDCWD, target, flags, 0666)`, `dup3` onto `op[0] == '>'`, then `close`. On failure, `nf(target)` and skip the command;
  6. run the builtin, or vfork exactly as today, and remember the pid.
- When a stage does not end with `|`: restore fd 0 from 10, then reap (OQ6) and report (OQ5) with that stage's `av[0]`.
- The header comment gains the pipeline and fd rules (OQ1, OQ6 to OQ8).
- The vfork child's code is unchanged.
- The tests observe only behaviour, so the implementer may order these steps differently if the result is the same and smaller.
- `rv` is `static char *rv[2 * LINE - 1]`.

**No change** to `init.c`, the tools, `initramfs.list`, `userland/Makefile` (the `tok.h` line already exists), `kernel/`, `emulator/`, `web/`, `tools/` or `dts/`.

**Other files**

| File | Change | Owner |
|---|---|---|
| `tests/tok-check.c` | new `tok` signature; an exact `2*LINE-1`-slot `rv` filled with a sentinel before every call; per stage it prints the words, the redirection pairs and the separator; a NULL target, an op that is not one of the three, or a target outside the buffer fails; `*s` must lie inside the buffer whenever tok returns non-zero | test-writer |
| `tests/sh.test.mjs` | AC1 to AC5; `runSh` gains a cwd option | test-writer |
| `tests/kernel-boot.test.mjs` | `SESSION` gains C15 to C19; "fourteen" becomes "nineteen" in the header comment and the test names | test-writer |
| `tests/README.md` | the sh.test entry names pipes, redirection and the host fd probes; the kernel-boot entry, the pipe rows | test-writer |
| `userland/README.md` | `## sh`: pipelines, redirection, builtins in the parent, status (OQ1, OQ3 to OQ8); `## tok.h`: the new interface and operators; the sys.h list gains the `O_*` constants | implementer |
| `README.md` lines 20 and 27 | the M6 row says pipes are done; the shell does `|`, `<`, `>` and `>>` | implementer |
| `docs/notes/m6.md`, `docs/SIZE.md`, `docs/notes/size-candidates.md`, `docs/size-tricks.md` | G0 results; deferred (OQ3 fd numbers and syntax errors, OQ4 exact text, OQ5 per-stage report, the pipe2 failure); the trick "fds swapped in the parent, so builtins need no case" with its bytes | orchestrator |

**Pins.** PROJECT.md names no pin registry, and there is no migration or schema artifact.
- kernel-boot test 1 (the archive list, the 0047 pin) is unchanged, and its `bin/sh` data check now compares against the new `sh.flt`.
- Every new assertion observes behaviour: words, bytes, files, fd listings that a child prints, and terminations.
- The fixed listing `0\n1\n2\n3\n` is what an exec'd host `ls` sees. No guest-visible API can show inherited fds without shipping a probe (OQ10).

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Shared rules.**
- Gating and builds are as in 0049: `gated`, native `cc` for the harness, cross gcc plus `qemu-riscv32` for scripts, and a 10 s limit per run.
- The scripts run `qemu-riscv32 sh.elf` with env exactly `{T:'v'}`, the umask fixed at 022 for the run (restored after), a fresh temp dir W as cwd, and the script as stdin, then closed.
- "Exactly" compares bytes.
- The 0049 tests (AC1 to AC5 there) and `userland.test.mjs` AC6 keep their names. Their expectations are unchanged.

**AC1 the existing rows still hold (sh.test.mjs, edits, 0 new tests).**
- 0049 AC1 still builds the harness warning-free under ASan and UBSan.
- T1 to T22 still yield exactly their 0049 word lists per stage, through the new harness.
- Old scripts A and B still pass unchanged. A's line 8 proves a quoted `|` is literal.

**AC2 operators (sh.test.mjs, 18 tests, one per row).** Each row gives the stages as `words / redirections / separator`, where the separator `-` means the string ended.

| # | Input | Stages |
|---|---|---|
| P1 | `a\|b` | `[a] / [] / \|`, `[b] / [] / -` |
| P2 | `echo hi \| cat` | `[echo,hi] / [] / \|`, `[cat] / [] / -` |
| P3 | `a \| b ; c\|d` | `[a]/[]/\|`, `[b]/[]/;`, `[c]/[]/\|`, `[d]/[]/-` |
| P4 | `"a\|b" 'c\|d'` | `[a\|b, c\|d] / [] / -` |
| P5 | `\|` | `[]/[]/\|`, `[]/[]/-` |
| P6 | `a\|\|b` | `[a]/[]/\|`, `[]/[]/\|`, `[b]/[]/-` |
| P7 | `echo x > /tmp/f` | `[echo,x] / [(>,/tmp/f)] / -` |
| P8 | `cat</tmp/f` | `[cat] / [(<,/tmp/f)] / -` |
| P9 | `echo y >>f` | `[echo,y] / [(>>,f)] / -` |
| P10 | `a>b<c d` | `[a,d] / [(>,b),(<,c)] / -` |
| P11 | `a >> b > c` | `[a] / [(>>,b),(>,c)] / -` |
| P12 | `echo '>' "<" '>>' 'a\|b<c'` | `[echo,>,<,>>,a\|b<c] / [] / -` |
| P13 | `x>'a b'"c"d` | `[x] / [(>,a bcd)] / -` |
| P14 | `echo >` | `[echo] / [(>,"")] / -` |
| P15 | `cat < ;ls` | `[cat]/[(<,"")]/;`, `[ls]/[]/-` |
| P16 | `> f` | `[] / [(>,f)] / -` |
| P17 | `a>f\|b 2>g;c` | `[a]/[(>,f)]/\|`, `[b,2]/[(>,g)]/;`, `[c]/[]/-` |
| P18 | 1,023 × `<` | `[] / 1,023 × (<,"") / -` (fills `rv` exactly) |

**AC3 script C: pipes, redirection, errors and status (sh.test.mjs, 1 test).** The script, one command per line:
```
S1  echo hi | cat
S2  echo a  b|cat|cat
S3  echo b | sh -c 'read x; echo "<$x>"'
S4  echo x > f; cat < f
S5  echo y >> f; cat f
S6  echo z>f;cat<f
S7  echo '|' "<" '>>' 'a>b'
S8  cat < nosuch-56
S9  echo q > nodir/f
S10 echo a > e < nosuch-56; cat < f < nosuch-56; echo b
S11 cat < nosuch-56 | cat
S12 echo >
S13 sh -c 'exit 4' | cat
S14 echo z | sh -c 'exit 4'
S15 echo hi | nosuch
S16 > empty
S17 cat < f > g; cat g
S18 pwd > p
S19 nosuch | echo hi
S20 echo A > g2 | cat; cat g2
S21 echo hi | cat < f
```
(S19 to S21 were added after review: each kills a mutant that passed the first 48 tests. S19: a failed external first stage must not be blamed on a builtin last stage, so `pid` is reset per stage. S20 and S21: a redirection beats the pipe on the same fd. Their stdout adds `hi
A
z
`, their stderr three `# ` prompts, and W also holds `g2` = `A
`; `tests/sh.test.mjs` has the exact strings.)
(The `Sk` labels are not typed.) THEN:
- the status is 0 and the run was not killed by the limit;
- stdout is exactly `hi\na b\n<b>\nx\nx\ny\nz\n| < >> a>b\nb\nz\n`;
- stderr is exactly `# # # # # # # # nosuch-56: not found\n# nodir/f: not found\n# nosuch-56: not found\nnosuch-56: not found\n# nosuch-56: not found\n# : not found\n# # [exit 4]\n# nosuch: not found\n# # # # `;
- W holds exactly `e`, `empty`, `f`, `g` and `p`:
  - `f` and `g` are `z\n`, and `e` and `empty` are empty;
  - `p` is realpath(W) + `\n`;
  - `f`'s mode & 0777 is 0644.

**AC4 script D: no fd leaks (sh.test.mjs, 1 test).** Let L = `0\n1\n2\n3\n`. The script:
```
D1 echo x > f; cat < f | cat > g
D2 sh -c 'ls /proc/$PPID/fd' > p0
D3 ls /proc/self/fd
D4 ls /proc/self/fd | cat
D5 echo x | ls /proc/self/fd | cat
D6 ls /proc/self/fd > h; cat h
D7 echo a > e < nosuch-56; cat < nosuch-56 | cat; echo q > nodir/f
D8 sh -c 'ls /proc/$PPID/fd' > p1
```
THEN:
- the status is 0;
- stdout is exactly L four times: a first stage, a middle stage, a redirected command and a plain one each inherit only 0, 1, 2 and ls's own directory fd;
- stderr is exactly `# # # # # # # nosuch-56: not found\nnosuch-56: not found\nnodir/f: not found\n# # `;
- `g` is `x\n`;
- `p0` is non-empty, lists 0, 1 and 2, and equals `p1` byte for byte. The shell's own table did not grow across pipelines, redirections and failed redirections.

**AC5 script E: concurrency and termination (sh.test.mjs, 1 test).** GIVEN W holds `big`, 200,000 bytes with byte i = (7i+3) & 255. The script:
```
E1 cat big | cat > out
E2 cat big | sh -c 'exit 0'
E3 sh -c 'sleep 0.5; echo late > g' | sh -c 'exit 0'; cat g
E4 echo done
```
THEN:
- the status is 0 and the run was not killed by the limit;
- stdout is exactly `late\ndone\n`;
- `out` equals `big`;
- stderr contains neither `[exit` nor `not found`. It is otherwise not compared, because E2's writer may report EPIPE (G0a).

**The added session rows (AC6 to AC8).** They are appended after C14, which is unchanged. Each is typed whole, then Enter.

| # | Typed | Text from the prompt to the next prompt, CR removed |
|---|---|---|
| C15 | `echo hi \| cat` | `echo hi \| cat\nhi\n# ` |
| C16 | `echo x > /tmp/f; cat < /tmp/f` | `echo x > /tmp/f; cat < /tmp/f\nx\n# ` |
| C17 | `echo y >> /tmp/f; cat /tmp/f \| cat \| cat` | `echo y >> /tmp/f; cat /tmp/f \| cat \| cat\nx\ny\n# ` |
| C18 | `ls /dev > /tmp/l; cat /tmp/l` | `ls /dev > /tmp/l; cat /tmp/l\nconsole\n# ` |
| C19 | `cat < /tmp/nosuch \| cat` | `cat < /tmp/nosuch \| cat\n/tmp/nosuch: not found\n# ` |

**AC6 Node boot (kernel-boot test 3, rows added).** C1 to C13 and C15 to C19 equal their texts exactly. C14 keeps its DM check. The checks after the session (markers, FORBIDDEN, no stub, `m.stopped` 0) still hold. The steps per new row go out as diagnostics.

**AC7 page boot (kernel-boot test 4, rows added).** C15 to C19 are pressed through `onkeydown` with every key prevented, and the text equals T0 + the row's text. FORBIDDEN and the F8 checks are unchanged.

**AC8 same text (kernel-boot test 5, unchanged code).** It is now taken at C19's prompt.

**AC9 docs.** Every Other files row is done (reviewer D1).

**Planned tests:**
- `sh.test.mjs`: +21 (AC2 18, AC3 1, AC4 1, AC5 1), and the 26 from 0049 unchanged in expectation;
- `kernel-boot.test.mjs`: still 5 (tests 3 and 4 gain rows);
- all other suites unchanged.

**Must-redden: tokeniser** (each traced through the named row with the mutant applied; shared `proc-20260902-must-redden-clause-needs-verified-mutant-attribution`). The T rows compare words only, so separator mutants survive them.

| Mutant | Killed by | Survives |
|---|---|---|
| `\|` ordinary | P1, P2, P3, P5, P6, P17 | T1 to T22, P4, P7 to P16 |
| `\|` splits inside quotes | P4, P12 | P1 to P3 |
| `\|` reported as `;` | P1, P2, P3, P5, P6, P17 (separator) | P4, T rows |
| `;` reported as `\|` | P3, P15, P17 | T rows (words only) |
| `>` ordinary | P7, P9, P10, P11, P13, P14, P16, P17 | P8, P18 |
| `<` ordinary | P8, P10, P15, P18 | P7, P9, P11 |
| `>>` read as two `>` | P9, P11 (an extra pair) | P7, P10 |
| operators active inside quotes | P12, P13 | P7 |
| target also kept in `av` | P7 to P11, P13 to P17 | P18 (no words), P1 to P6 |
| target not taken (the next word goes to `av`, target `""`) | P7 to P11, P13, P16, P17 | P14, P15, P18 |
| an operator does not end the word before it | P8 (`cat</tmp/f`), P10, P17 (`a>f`) | P7, P9, P11, P16 |
| a target word not ended by `\|`, `;` or an operator | P10 (`b<c`), P17 (`f\|b`, `g;c`) | P7, P13 |
| redirections reordered (`<` first) | P10 | P11 |
| only the last `>` kept | P11 | P10 |
| empty target as NULL | P14, P15, P18 (the harness fails on NULL) | P7 |
| `rv` not 0-terminated | every P row (sentinel) | T rows, if the harness checks rv only in P |
| `rv` written one slot past | P18 (ASan, exact slots) | P1 to P17 |
| `*s` left at the `\|` | P1, P2, P3, P5, P6, P17 (the harness's call cap) | P4, P7 |
| `2>` read as an fd redirect | P17 (`[b,2]`) | the rest |

**Must-redden: shell**

| Mutant | Killed by | Survives |
|---|---|---|
| `\|` treated as `;` in sh | S1 (cat reads the script from stdin) | P rows |
| builtins write to the saved stdout, ignoring the pipe | S3 (`<>`); C16 (the file stays empty) | S1, C15 (same text) |
| a builtin stage skipped when piped | S1, S3; C15 | - |
| write end not closed in the parent | S1 (cat never sees EOF: limit); C15 (guard) | AC2 |
| fd 1 not restored at each stage start | S1 (cat's fd 1 is the pipe it reads: limit) | AC2 |
| fd 0 not restored after a pipeline | S4 (the next line comes from `f`: early EOF, so stdout is cut) | S1 |
| fd 0 restored after reaping, not before | E2 (the parent holds the read end, so cat blocks: limit) | AC3 |
| `pipe2` without O_CLOEXEC | D4 (an extra fd), E2 (the writer holds a read end: limit) | AC3 |
| saved fds without O_CLOEXEC | D3 to D6 (two extra fds) | AC3, AC5 |
| read end not closed after its `dup3` | D (`p1` ≠ `p0`); E2 (limit) | AC3 |
| redirection fd not closed | D6 (ls inherits it), D (`p1` ≠ `p0`) | AC3 |
| O_TRUNC missing | S6 (`z\ny\n`) | S4 |
| `>>` truncates, or no O_APPEND | S5 (`y\n`) | S4, S6 |
| O_CREAT missing | S4 (`f: not found`) | - |
| mode not 0666 | AC3's 0644 check | stdout |
| `<` onto fd 1, or `>` onto fd 0 | S4, S8 | - |
| a failed redirection still runs the command | S8 (cat eats the script), S9 (`q`), S12 (an empty line) | S11 |
| a failure stops the whole pipeline or line | S10 (no `b`), S11 | S8, S9 |
| fds not restored after a failed redirection | S10 (the second part leaves fd 0 on `f`, so the next line reads `z`: `z: not found`) | S9 |
| the first stage's status reported | S13 (`[exit 4]`) | S14 |
| no status for pipelines | S14, S15 | S13 |
| not found names the first stage | S15 (`echo: not found`) | S8 |
| a wait between stages | E1 (200,000 B > the 64 KiB pipe: limit) | AC3 |
| only the last pid waited for, or a single waitid | E3 (`late` missing) | AC3 |
| quoted operators acted on | S7 (a file `a>b`, or a missing word; W's listing) | S1 |
| the child does `dup3` or `close`, or stores after vfork | reviewer R1 (qemu forks, so no script sees it) | all scripts |

**Reviewer checks.**
- **R1.** vfork safety, as in 0049 R1: in `objdump -d` of `sh.flt.gdb`, from the `clone` ecall to the child's `execve` and `exit` ecalls there is no store and no other ecall. All `pipe2`, `openat`, `dup3` and `close` calls are in the parent.
- **R2.** `O_CLOEXEC` appears exactly on the two saves and on `pipe2`, never on a redirection's `openat` (OQ8).
- **R3.** No automatic array with an initialiser and no struct copy (memcpy, 0049 R2). `rv` is static, with `2*LINE-1` slots.
- **R4.** `tok.h` still includes nothing and has no asm. sh.c splits only through `tok`.
- **R5.** The reap is the P_ALL loop of OQ6. Status comes only from the last stage's pid, through the existing 127 and `[exit N]` code: one copy of it.
- **R6.** Error text only through `nf`. No new strings except the three operator strings.
- **D1.** Every Other files row is done.
- **D2.** No code diff in `init.c`, the tools, `initramfs.list`, `Makefile`, `kernel/`, `emulator/`, `web/` or `tools/`.

**Orchestrator gates.**
- **G0 (scratch, before red).**
  - **a.** In the container, under `qemu-riscv32` with today's `sh.elf`, record:
    - `ls /proc/self/fd` is exactly L;
    - `sh -c 'ls -l /proc/$PPID/fd'` shows qemu's own fds, and 10 and 11 are free;
    - whether E2's `cat` prints an EPIPE message;
    - `sleep 0.5` exists.
    - If L differs, or 10 or 11 is taken, stop and re-dispatch the architect.
  - **b.** In the 6.18.64 source:
    - the five `O_*` values, with no `arch/riscv` override;
    - the pipe capacity (`PIPE_DEF_BUFFERS` × `PAGE_SIZE` = 64 KiB);
    - `NR_OPEN_DEFAULT` = `BITS_PER_LONG` (32);
    - ramfs honours O_APPEND and O_TRUNC.
- **G1.** In the container: `make test` (fail 0) and `sh tests/makefile-test.sh`.
- **G2.** `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` (5 pass), and `KERNEL_REAL_BUILD=1 sh kernel/test-build.sh` (listing unchanged).
  - Record each new row's steps, and the console lines at C19, which must stay under 1,000.
  - If a row's text differs, stop and re-dispatch the architect.
- **G3.** `make size` exits 0. Record sh.flt, the user-program total against 61,440 B, and the page in `docs/SIZE.md`.
- **G4.** In a browser pane boot, type `ls /bin | cat`, `echo x > /tmp/f; cat < /tmp/f` and `echo y >> /tmp/f; cat /tmp/f`, and see sensible output.

## Out of Scope
- Here-documents (`<<`), background jobs (`&`), fd-numbered redirections (`2>`, `>&`), `>|`, `<>`, subshells, syntax errors and per-errno messages (OQ3, OQ4: deferred candidates).
- Per-stage status or not-found reports (OQ5). Handling a failed `pipe2` or `vfork`.
- Any `/bin/echo` or `/proc`, or a test-only program or archive (OQ1, OQ10).
- Changes to C1 to C14, `init.c`, the tools, the kernel config or the emulator.

## Review tier
`standard`: it changes the shipped shell's process and fd handling, the shared `sys.h` and the tokeniser's interface, and it extends the milestone's boot tests.

## Size impact
- **User programs (61,440 B budget):**
  - `sh.flt` grows from 1,452 B by about +250 to +400 B:
    - tok about +70 (three operators, `>>`, the target flag, the `rv` stores, the separator return);
    - saves and restores about +40;
    - the pipe set-up and two closes about +50;
    - the redirection loop with its flag choice and error path about +80;
    - the reap loop and the status by pid about +20;
    - the tok call site about +10.
  - No new strings (OQ4).
  - Shipped userland goes from 3,836 to about 4.1 to 4.3 KB, 7% of the budget.
- **`linux.html`: about +150 to +350 B.** The archive may cross a 512 B block, and raw Image grows by 0 or one 4 KiB page. The margin today is 62,580 B. G3 measures it.
- **Emulator (12,288 B budget): 0 B (0%).**
- **Cut first if tight:**
  - `>>` (about 16 B);
  - then the empty-target guarantee (a NULL target, then guarded in sh: about 0 to 4 B, a wash);
  - the stage-start restore and both closes are required for correctness.
- **Tooling (not shipped):** sh.test about +130 lines, tok-check about +25, kernel-boot about +8.

Memory used:
- `proc-20261121-elf2flt-riscv-relocs` (flat builds through flatcc.sh at `-Os`; vfork's frameless leaf, hence R1);
- `proc-20261121-size-first-dev-loop` (Size impact; OQ1's 0 B builtin design over `/bin/echo`; OQ8's no-dead-flag rule);
- `proc-20261121-implementer-docker-hook-and-size-measure` (the orchestrator runs the container suite and the G0 qemu facts);
- shared `proc-20260902-must-redden-clause-needs-verified-mutant-attribution` (both tables were traced. Examples: "builtins ignore the pipe" survives S1 and C15 because the text is the same, and only S3 and C16 kill it; "no fd 1 restore at the end of a command" was dropped as equivalent, because the next stage's restore hides it).
