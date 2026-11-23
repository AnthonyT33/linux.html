# 0049 Shell (#54, Milestone 6)

## Summary
`userland/sh.c` stops being the #53 stub and becomes the real `/bin/sh`, at the same path, and init still respawns it. It loops:
1. prints the prompt `# ` on fd 2;
2. reads one line from fd 0, one byte at a time;
3. splits the line into commands at `;` and each command into words, with spaces and quotes;
4. runs each command. The builtins are `cd`, `pwd`, `echo` and `exit`. Any other name runs as `/bin/<name>` through vfork and execve, the shell reaps it with waitid, and it reports a non-zero exit status as `[exit N]`.

The tokeniser lives in a new header, `userland/tok.h`. It is plain C with no `sys.h` in it, so the host's gcc can compile it natively for its tests (with ASan). `sys.h` gains `getcwd` (17). No file is added to the archive: the tests run `/bin/sh` itself as the external command.

Learning goal: what a shell is. A loop of read, split and run. The run part is `vfork`, `execve` and `waitid`. The kernel's tty does the line editing and echo, not the shell. Read first:
- `man 2 execve`, `man 2 waitid`, `man 2 getcwd`, `man 2 chdir`;
- POSIX "Shell Command Language" 2.2 (quoting) and 2.9.3 (lists);
- `man 3 termios` (ICANON, ECHO, ICRNL, ONLCR) and the kernel's `drivers/tty/n_tty.c`, which echoes and edits the line before `read` returns it.

Facts from the repo (read, not inferred):
- `userland/Makefile` builds every `*.c` as its own program, and `sys.h` defines `_start`. So the tokeniser cannot be a second `.c` file; it has to be a header. The pattern rules list only `%.c sys.h ../tools/flatcc.sh` as prerequisites, so `tok.h` needs an explicit prerequisite line.
- The page's `send()` (`web/loop.js`) queues Enter as CR (13). The Node tests push bytes onto `m.rx` (`node-boot.test.mjs`). The console's default termios (ICRNL, ECHO, ICANON, ONLCR) turns CR into LF, echoes the typed text and writes `\n` as `\r\n`.
- `term.js` keeps 1,000 lines of scrollback.
- The timeline looks for `# ` only after it has recorded `login:` (web/README.md, "Ordered").
- `tests/init.test.mjs` never runs the stub: host dash stands in for `/bin/sh`. It is unchanged. Only `kernel-boot.test.mjs` tests 3, 4 and 5 assert stub output (`stub sh`, `reaped`).
- **qemu-user runs vfork as a plain fork** (linux-user `do_fork` clears CLONE_VM and CLONE_VFORK). So a child store to a global, like the stub's `d`, never reaches the parent under qemu. Exec failure is therefore reported through the exit status (OQ5), not through shared memory. G0c confirms this.
- `-ffreestanding` gcc still emits `memcpy` and `memset` for an automatic array with an initialiser or for a struct copy, and those do not link (`docs/notes/m6.md`, #50). The buffers are static.
- `kill` and `__NR_kill` stay in `sys.h`: `tests/sys-check.c` uses them. A `static inline` wrapper costs nothing.

Over 25 KB? No.

## Assumptions & Open Questions
Each item is a decision with a default already applied. The owner may object to any of them. None of them blocks the slice.

1. **`;` is a separator [decision, recommended by the dispatch].** It is needed for the issue's own example, `cd /tmp; pwd`.
   - Outside quotes it ends a command and needs no blanks around it (`a;b` is two commands).
   - Empty commands (`;;`, a leading `;`, a trailing `;`) do nothing.
   - `&&`, `||`, `|`, `<`, `>` and `&` are ordinary characters. Pipes and redirection are #56.
2. **The prompt is `# ` on fd 2 [decision].**
   - Root, two bytes, and the same text as the reference image and the timeline marker.
   - It goes to fd 2, as dash and bash print PS1, so the qemu test's stdout holds only command output.
   - It is printed before every line read, whether or not fd 0 is a tty. There is no isatty code.
3. **Quoting [decision].**
   - `'…'` and `"…"` both keep everything up to the matching quote literally: blanks, `;`, and the other quote character.
   - Quoted and unquoted parts next to each other join into one word (`a"b c"d` is `ab cd`). `''` and `""` make an empty word.
   - An unterminated quote runs to the end of the line.
   - There are no backslash escapes, no `$` and no globbing: the shell has no variables.
4. **Blanks [decision].** Outside quotes, every byte from 1 to 32 (space, tab, CR, ESC and the other control bytes) separates words. Bytes from 128 to 255 (UTF-8) are ordinary characters, whatever the signedness of `char`: the host's x86 `char` is signed, RV32's is unsigned.
5. **External commands, exec failure and status [decision].**
   - The path is always `/bin/` + the first word. There is no PATH search and no special case for a name that contains `/`. Running a name with `/` as given costs about 10 B and is a deferred candidate.
   - The child calls `execve(path, words, the shell's own envp)`, and if that returns it calls `exit(127)`. That is the vfork contract with no exception (the qemu fact above).
   - The parent reaps the child with `waitid(P_ALL, 0, si, WEXITED)`. It has only one child at a time, as in init's loop. Then, from `si[5]`:
     - 127: it prints `<first word>: not found\n` on fd 2;
     - any other non-zero value: `[exit N]\n` on fd 2, with N in decimal;
     - 0: nothing.
   - Known limits, accepted for size:
     - a program that itself exits 127 is reported as not found, the same convention as POSIX `$?`;
     - a child killed by signal S reports `[exit S]`, because si_status holds the signal number. Telling the two apart, as `[signal S]` or bash's 128+S, costs about 12 B.
   - Builtins never print a status.
6. **Builtins [decision].** They match the exact first word. Extra arguments are ignored.
   - **`cd [dir]`**: chdir(dir), or `/` when there is no argument (the kernel sets HOME to `/`, so there is no getenv code). On failure it prints `<dir>: not found\n` on fd 2, the same helper and text as OQ5. The message is not exact for ENOTDIR or EACCES; a separate text costs about 14 B.
   - **`pwd`**: getcwd into a static buffer of at least 256 bytes, passing its true size, then the path and `\n` on fd 1. If getcwd fails it prints nothing. That cannot happen while paths stay this short, so it is untested.
   - **`echo [args]`**: the arguments joined by single spaces, then `\n`, on fd 1. There is no `-n` and there are no escapes.
   - **`exit [n]`**: exits with the decimal value of n, or 0 when there is no n. A non-digit argument gives an unspecified status. Nothing after it on the line runs.
7. **Line reading and its bounds (the trust boundary) [decision].**
   - `LINE` is 1024. The reader stores bytes into the line buffer until it has stored a `\n` or has stored `LINE-1` = 1023 bytes, whichever comes first. A stored `\n` becomes NUL, and otherwise a NUL goes after the 1023 bytes.
   - So a line of up to 1022 bytes plus its `\n` is read whole. A longer line is cut into 1023-byte pieces, and what is left, with its `\n`, is read as the next line, after another prompt.
   - At end of input, or when `read` returns a negative value, the shell exits 0, and a partial line without `\n` is dropped. On the console that is Ctrl-D, and init then respawns the shell.
   - Every buffer is sized so typed input cannot overrun it:
     - the line has `LINE` bytes;
     - the word vector has `LINE/2+1` pointers: a 1023-byte piece holds at most 512 words, because every word takes at least one byte and words are separated;
     - the exec path buffer has at least `LINE+5` bytes.
8. **The tokeniser's interface [decision; fixed so the test-writer and implementer agree].** `userland/tok.h` defines:
   - `#define LINE 1024`;
   - `static char *tok(char *s, char **av)`.
   - **What `tok` does.** It splits the first command of the NUL-terminated string `s` in place. It removes quotes by moving bytes left and NUL-terminates each word. It fills `av[0..n-1]` with pointers into `s`'s storage and sets `av[n] = 0`.
   - **What it returns.** A pointer just past the `;` that ended the command, or 0 if the command ended at the string's NUL. Calling it again on that pointer until it returns 0 yields every command, empty ones included (`"a;"` gives `[a]` then `[]`).
   - **Its bounds.** It never reads or writes past `s`'s NUL. It writes at most `av[0..LINE/2]` for a string of fewer than `LINE` bytes.
   - `tok.h` includes nothing and uses no libc, no `sys.h` and no asm. It builds without warnings under host gcc and the cross gcc at `-Wall -Wextra`.
9. **No `/bin/hello` [decision].** Running `sh` from the shell covers the external path on the guest: vfork, execve, cwd and envp inherited, `exit 3` reported as `[exit 3]`. It costs 0 B of archive. Packing `hello.flt` would cost about 304 B raw.
10. **The orphan check is deleted knowingly (0048 OQ4).**
    - Without `&` there is no way to make an orphan from the shell. Job control is out of scope.
    - The init mutant "waitid(P_PID)" is still killed, by init.test.mjs's `ARGS_OF_REAP` (P_ALL or 0).
    - The init mutant "respawn after any reaped child" becomes equivalent on our system (only the shell is ever reaped). It is logged for when background jobs arrive.
    - init.c does not change.
11. **The timeline is unchanged [decision; the owner may object].** Our shell prints `# ` but nothing prints `login:`, so under the ordered rule both stages stay `-` on our kernel, and the F8 assertions stay `- login:` and `- # `. Dropping or reordering the `login:` stage is a `web/` change and a byte question for its own issue: removing a marker shrinks the page. web/README.md is updated to say this.
12. **Not decomposed.** One program, one header, two lines of `sys.h`, one Makefile line, and tests.

## Data Model Delta
There is no persistent data, access control, audit trail or multi-row transaction. Everything runs as root on a single-user machine.

**Trust boundary.**
- The typed line is the only untrusted input. Its bound is OQ7, and AC5 tests it with a line longer than the buffer.
- argv and envp for children come from the parsed line and the shell's own envp, which comes from init and the kernel.
- There is no format string and no path sanitising: `/bin/../x` runs `/x`, which is accepted.

**Atomicity.** There is no multi-step flow. One command is one vfork and one reap.

**`userland/sys.h` (implementer).**
- Add `#define __NR_getcwd 17` in numeric order (asm-generic table, which RV32 uses; G2 checks it).
- Add `static inline long getcwd(char *buf, long n)` (`sc2`), with a one-line comment: it returns the length including the NUL, or a negative errno.
- No other change.

**`userland/tok.h` (implementer, new).** As OQ3, OQ4, OQ1 and OQ8. About 35 lines. The header comment covers the quoting rules and why the code is a header (the one-`.c`-per-program rule).

**`userland/sh.c` (implementer, rewritten).**
- `#include "sys.h"`, then `"tok.h"`.
- `main(argc, argv, envp)` loops as in Summary steps 1 to 4. Buffers are static (OQ7). si is `static int si[32]`, as in init.
- The child keeps strictly to sys.h's vfork contract: `execve` then `exit(127)`. It stores nothing.
- The header comment covers the loop, OQ2, OQ5, OQ7, and that the tty does echo and line editing.
- About 70 to 90 lines.

**`userland/Makefile` (implementer).** Add `$(OUT)/sh.flt $(OUT)/sh.elf: tok.h`, with a why-comment (only sh includes it).

**No change** to `userland/init.c`, `hello.c`, `initramfs.list`, `kernel/`, `emulator/`, `web/*.js`, `tools/` or `dts/`.

**Other files**

| File | Change | Owner |
|---|---|---|
| `tests/tok-check.c` (new) | the native harness for AC1 and AC2 | test-writer |
| `tests/sh.test.mjs` (new) | AC1 to AC5 | test-writer |
| `tests/userland.test.mjs` | AC6 (+1 test) | test-writer |
| `tests/kernel-boot.test.mjs` | tests 3, 4 and 5 rewritten (AC7 to AC9); header comment; PAIRS, REAPED and STUB_LINES removed | test-writer |
| `tests/README.md` | `sh.test.mjs` and `tok-check.c` entries; the kernel-boot entry now says it types commands at the shell | test-writer |
| `userland/README.md` | `## sh` replaces `## sh (stub)`; `tok.h`; `getcwd` in the wrapper list; the Makefile's `tok.h` line | implementer |
| `README.md` line 27; `web/README.md` lines 103, 104 and 120 | our kernel boots to our shell's `# `; the timeline stays `-` for `login:` and `# ` (OQ11) | implementer |
| `docs/notes/m6.md`, `docs/SIZE.md`, `docs/notes/size-candidates.md`, `docs/size-tricks.md` | G0 and G3 results; deferred items (OQ5 signal format and slash paths, OQ6 cd text, OQ10, OQ11) | orchestrator |

**Pins.** PROJECT.md names no pin registry, and there is no migration or schema artifact.
- kernel-boot test 1 (the archive listing) is the existing 0047 pin. It is unchanged, and its `bin/sh` data check now compares against the new `sh.flt`.
- Every new assertion is behaviour: words, transcripts, exit codes and rebuilds. None asserts a size, a hash or a step count.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Shared rules.**
- The native tests (AC1 and AC2) need a host `cc` on PATH. The qemu tests (AC3 to AC5) need the cross gcc and `qemu-riscv32`.
- Each fails when `LHTML_IN_CONTAINER=1` (hint `make image`) and is skipped on a host: sys.test.mjs's `gated` rule.

**AC1 `tok.h` builds natively (sh.test.mjs, 1 test).** GIVEN `cc -Wall -Wextra -Werror -fsanitize=address,undefined -fno-sanitize-recover=all -Iuserland -o <tmp>/tok-check tests/tok-check.c` THEN it exits 0 with empty stderr.

**The harness (`tests/tok-check.c`).** For each argv string it:
- copies the string into a malloc of exactly `strlen+1` bytes;
- before every call, fills an av of exactly `LINE/2+1` slots with a non-NULL sentinel;
- calls `tok` until it returns 0, and fails if that takes more than `LINE` calls;
- prints every command's words in a format the test can decode unambiguously (the test-writer picks it).

It runs with `ASAN_OPTIONS=detect_leaks=0`. Any sanitizer report fails the case.

**AC2 the tokeniser (sh.test.mjs, 22 tests, one per row).** GIVEN the input (JS string notation) THEN the command list is exactly:

| # | Input | Commands |
|---|---|---|
| T1 | `"echo ok"` | `[["echo","ok"]]` |
| T2 | `""` | `[[]]` |
| T3 | `"  \t "` | `[[]]` |
| T4 | `" \t a \t b\t"` | `[["a","b"]]` |
| T5 | `"'a  b'"` | `[["a  b"]]` |
| T6 | `'"a  b"'` | `[["a  b"]]` |
| T7 | `"x'a b'y\"c d\"z"` | `[["xa byc dz"]]` |
| T8 | `"'' \"\""` | `[["",""]]` |
| T9 | `"''x"` | `[["x"]]` |
| T10 | `"\"it's\" 'say \"hi\"'"` | `[["it's","say \"hi\""]]` |
| T11 | `"'abc  def"` | `[["abc  def"]]` |
| T12 | `"\"a;b\" 'c;d'"` | `[["a;b","c;d"]]` |
| T13 | `"cd /tmp; pwd"` | `[["cd","/tmp"],["pwd"]]` |
| T14 | `"a;b"` | `[["a"],["b"]]` |
| T15 | `";"` | `[[],[]]` |
| T16 | `"a;"` | `[["a"],[]]` |
| T17 | `";;a"` | `[[],[],["a"]]` |
| T18 | `"a'b'; c"` | `[["ab"],["c"]]` |
| T19 | `"'a\tb'"` | `[["a\tb"]]` |
| T20 | `"a\x01b\x1fc d!e"` | `[["a","b","c","d!e"]]` |
| T21 | `"\xc3\xa9 x"` (UTF-8 é) | `[["é","x"]]` |
| T22 | 512 `a` joined by single spaces (1023 bytes) | one command of 512 `"a"` |

**AC3 sh builds (sh.test.mjs, 1 test).** `FLATCC_ELF=1 sh tools/flatcc.sh -Os -Wall -Wextra -o <tmp>/sh.elf userland/sh.c` exits 0 with empty stderr. userland.test.mjs AC3 and AC6 (unchanged) also cover `sh.flt`'s GOT walk and its warning-free build.

**AC4 the shell under qemu, script A (sh.test.mjs, 1 test).**
- GIVEN `qemu-riscv32 <tmp>/sh.elf`, run with env exactly `{T:'v'}` and a 10 s limit. Its stdin is a pipe holding these 13 lines, each ending in `\n`, and is then closed:
  ```
  echo ok
  echo  a   'b  c' "d'e" ''x
  echo
  cd /tmp; pwd
  pwd;;cd;pwd
  cd /nonexistent-54
  nosuch arg
  sh -c 'echo "$0|$1|$T"' a 'b c'
  sh -c 'exit 3'
  sh -c 'kill -9 $$'
  sh -c 'exit 0'
  exit 5
  echo never
  ```
- THEN the exit code is 5 and the process was not killed by the limit.
- stdout is exactly `ok\na b  c d'e x\n\n/tmp\n/tmp\n/\na|b c|v\n`.
- stderr is exactly `# # # # # # /nonexistent-54: not found\n# nosuch: not found\n# # [exit 3]\n# [exit 9]\n# # `. That is one prompt before each of lines 1 to 12, and each message after the prompt of its own line.
- Under qemu, `/bin/sh` is the host's dash, as in init.test.mjs.

**AC5 the shell under qemu, script B: bounds and end of input (sh.test.mjs, 1 test).**
- GIVEN the same run. stdin holds these four parts, then is closed:
  - `"echo " + "x".repeat(1017) + "\n"` (1022 bytes before the `\n`, the longest line read whole);
  - `"echo " + "y".repeat(1100) + "\n"`;
  - `"echo ok\n"`;
  - `"echo partial"`, with no `\n`.
- THEN the exit code is 0.
- stdout is exactly `"x".repeat(1017) + "\n" + "y".repeat(1018) + "\n" + "ok\n"`.
- stderr is exactly `"# # # " + "y".repeat(82) + ": not found\n# # "`. The prompts are before line 1, before both pieces of line 2, before `echo ok` and before the dropped partial line.

**AC6 `tok.h` rebuilds only sh (userland.test.mjs, +1 test).** GIVEN a built temp tree WHEN `tok.h`'s mtime is set 2 s in the future and make runs again THEN `sh.flt` and `sh.elf` are newer, and `hello.flt` and `init.flt` are not.

**The boot transcript (AC7 to AC9).** The boot tests type each command only after the prompt has appeared, and the Node test pushes onto `m.rx` exactly the bytes the page's `send()` queues (Enter is CR, 13). The 8 commands and what each must print, CR removed:

| # | Typed | Text after the prompt it was typed at |
|---|---|---|
| C1 | `echo ok` | `echo ok\nok\n# ` |
| C2 | `cd /tmp; pwd` | `cd /tmp; pwd\n/tmp\n# ` |
| C3 | `nosuch` | `nosuch\nnosuch: not found\n# ` |
| C4 | `sh` | `sh\n# ` (a nested shell) |
| C5 | `pwd` | `pwd\n/tmp\n# ` (the child inherited the cwd) |
| C6 | `exit 3` | `exit 3\n[exit 3]\n# ` |
| C7 | `exit` | `exit\n# ` (init's new shell) |
| C8 | `pwd` | `pwd\n/\n# ` (a new process, with init's cwd) |

**AC7 Node boot reaches our shell and runs C1 to C8 (kernel-boot test 3, rewritten).**
- GIVEN `machine(Image, machine.dtb)`, run in CHUNK steps with `m.stopped` 0 at every chunk and a total guard of 1e9 steps.
- WHEN the text after the first occurrence of marker 7 ends with `# `, which is the first prompt, THEN for each Ck:
  - the test records the output length, pushes the bytes, and runs until the output since then, CR removed, ends with `# `;
  - that output then equals Ck's text.
- Afterwards:
  - markers 1 to 7 of 0047 are in order;
  - no string of FORBIDDEN appears (0048's N, which includes `Kernel panic`);
  - neither `stub sh` nor `reaped` appears.
- Steps to the first prompt and to C8's prompt go out as diagnostics. The bytes are kept for AC9.

**AC8 page boot runs C1 to C8 through its keydown handler (kernel-boot test 4, rewritten).**
- GIVEN `pack(...)` of our Image and DTB (exit 0), with `loadError` null.
- WHEN it is pumped until the page text ends with `\n# ` (guard 100,000 callbacks). Then for each Ck:
  - the test keeps the text T0, sends every character through `onkeydown` (`Enter` last; every event is prevented, as in pack-boot), and pumps until the text differs from T0 and ends with `\n# `;
  - the text then equals T0 + Ck's text.
- Then:
  - FORBIDDEN holds;
  - `pageText` is kept for AC9;
  - the F8 checks are unchanged: `Linux version` before `init process`, `- login:`, `- # `, a `now` no earlier than init, and the second F8 removes the panel.

**AC9 same text (kernel-boot test 5, rewritten).** AC8's `pageText` equals the text `term()` renders from AC7's bytes, both taken at C8's prompt and compared whole (no cut). Either missing fails, with the existing messages.

**AC10 docs.** Every row of the Other files table is done (reviewer D1).

**Unchanged and still passing:**
- kernel-boot tests 1 and 2;
- `init.test.mjs`;
- `sys.test.mjs` (including the `kill` zombie mode);
- `test-build.sh` R1 and R2.

**Planned tests:**
- `sh.test.mjs`: 26 new (AC1 1, AC2 22, AC3 1, AC4 1, AC5 1);
- `userland.test.mjs`: +1;
- `kernel-boot.test.mjs`: still 5 (3 rewritten).

**Must-redden** (each traced through the named case with the mutant applied; shared `proc-20260902-must-redden-clause-needs-verified-mutant-attribution`):

| Mutant | Killed by | Survives |
|---|---|---|
| tok: quotes kept as ordinary characters | T5 (`'a`, `b'`), and T6 to T12, T18, T19 | T1 to T4, T13 to T17, T20 to T22 |
| tok: only `'` quotes (`"` ordinary) | T6, T7, T8 (`""` is kept), T10, T12 | T5, T9, T11, T18, T19 |
| tok: only `"` quotes (`'` ordinary) | T5, T7, T8, T9, T10, T11, T12, T18, T19 | T6 |
| tok: a quote starts a new word (no joining) | T7, T9 (`""`, `x`), T18 (`a`, `b`) | T5, T6, T8, T10 |
| tok: an empty quote makes no word | T8 (`[[]]`) | T9 (`x` either way) |
| tok: `;` ordinary | T13 to T18 | T12 |
| tok: `;` splits inside quotes | T12 | T13 |
| tok: `;` special only at the start of a word | T13 (`/tmp;`), T14, T16, T18 | T15, T17 |
| tok: empty commands skipped | T15, T16, T17 | T13, T14 |
| tok: returns a pointer at the `;`, not past it | T13, T14, T17, T18 (a lost command, or the harness's call cap) | T15 and T16 can pass when the `;` was overwritten by the NUL |
| tok: `char` compared signed | T21 (on x86, 0xC3 reads as a blank) | all others; the cross build has unsigned `char`, so only the native test sees it |
| tok: blank is space only | T3, T4, T20 | T1, T5 |
| tok: blank is `<= 33` (`!` blank) | T20 (`d`, `e`) | all others |
| tok: the last NUL written one byte past the string | T1 and every case whose last word ends at the string end (ASan, exact-size buffer) | T2, T3, T15, T16 (no word at the end) |
| tok: no `av[n] = 0` | T1 (the sentinel read as a 3rd word), T2 | - |
| tok: also writes `av[n+1]` | T22 (ASan: index 513 of 513 slots) | T1 to T21 (spare slots) |
| tok: drops an unterminated word, or scans past the NUL | T11 (a missing word, or ASan) | others |
| sh: prompt on fd 1 | AC4 stdout | AC7 and AC8 (one console) |
| sh: no prompt | AC4 stderr; AC7 (guard) | - |
| sh: `;` not run past the first command | AC4 line 4 (no `/tmp`); C2 | AC2 (tok itself is fine) |
| sh: `cd` with no argument calls chdir(0) and prints a NULL name | AC4 line 5 (crash: no `/`, exit is not 5) | AC7 |
| sh: cd failure is silent, or names `cd` | AC4 line 6 | AC7 |
| sh: pwd writes the NUL, or no `\n` | AC4 line 4; C2 | - |
| sh: echo joins with no space, or no `\n` | AC4 lines 1 to 3; C1 | - |
| sh: `exit` ignores n | AC4 (exit code 0, not 5); C6 (no `[exit 3]`) | AC5 |
| sh: no `exit` builtin | AC4 (`exit: not found`, then `never` on stdout); C6 | - |
| sh: `/bin/` prefix missing | AC4 line 8 (cwd is `/`: `sh: not found`); C4 (cwd `/tmp`) | AC2 |
| sh: child gets `{name, 0}`, not the words | AC4 line 8 (dash without `-c` reads the rest of stdin) | C4 |
| sh: child gets envp 0 | AC4 line 8 (`a\|b c\|`) | AC7 |
| sh: no waitid (no reap, no status) | AC4 lines 9 and 10; C6 | AC2 |
| sh: status 0 reported | AC4 lines 8 and 11 (`[exit 0]`) | AC7 |
| sh: 127 printed as `[exit 127]` | AC4 line 7; C3 | - |
| sh: not found names the 2nd word | AC4 line 7 (`arg: not found`); C3 (a NULL name: crash, then init's new prompt) | - |
| sh: child stores an exec-failed flag in a global (the stub's trick) | AC4 line 7 (qemu forks, so the flag never reaches the parent); reviewer R1 | C3 (real CLONE_VM) |
| sh: EOF not handled (read 0 loops) | AC5 (endless prompts: the limit) | AC4 (it ends at `exit 5`) |
| sh: partial last line run | AC5 (`partial` on stdout) | AC4 |
| sh: no line cap (overflow) | AC5 (the 1018 `y` piece and the 82-`y` not-found cannot both appear) | AC4 |
| sh: cap at 1024 bytes (off by one) | AC5 (1019 `y`) | AC4 |
| sh: cap at 1022 bytes | AC5 (line 1 loses its `\n` into an extra prompt; 1017 `y`) | AC4 |
| sh: words split by its own code, not `tok` | reviewer R3; AC4 line 2 likely | - |
| sys.h `__NR_getcwd` an unused slot, or swapped arguments | AC4 line 4 (pwd prints nothing); C2 | sysnr catches the number (G2) |
| Makefile: no `tok.h` prerequisite | AC6 | all others |

**Reviewer checks.**
- **R1.** vfork safety, as in 0045 R1: in `objdump -d` of `sh.flt.gdb`, the code from the `clone` ecall to the child's execve and exit ecalls has no store at all (stack or global). execve's arguments are computed before vfork.
- **R2.** No automatic array with an initialiser and no struct copy, so there is no `memcpy` or `memset`. The buffers are static, with the sizes of OQ7.
- **R3.** sh.c splits words only through `tok`. `tok.h` includes nothing and has no asm or libc.
- **R4.** Reaping is `waitid(P_ALL, 0, si, WEXITED)`. Status is reported only after an external command: 127 gives not found, other non-zero values `[exit N]`.
- **R5.** `__NR_getcwd` appears only on its define line, and `getcwd` is `static inline`.
- **D1.** Every Other files row is done.
- **D2.** No code diff under `emulator/`, `web/*.js`, `kernel/`, `userland/init.c` or `initramfs.list`.

**Orchestrator gates.**
- **G0 (scratch, before red).**
  - **a.** Build sh, `make kernel`, and boot in Node.
    - Type `echo ok` (CR) after the first `# `, and confirm the tty echo, ICRNL and the read path on our kernel. This is the first input ever sent to it.
    - Record the steps to the prompt and per command, and the boot's line count, which must stay well under term's 1,000 lines.
    - If no echo or no `ok` appears, stop and re-dispatch the architect.
  - **b.** In the container, `cc -fsanitize=address,undefined` links and runs (libasan from build-essential).
  - **c.** Run AC4's script by hand under qemu-riscv32, and confirm `[exit 9]` for dash's `kill -9 $$` (qemu's siginfo translation) and the vfork-as-fork fact.
- **G1.** In the container: `make test` (fail 0) and `sh tests/makefile-test.sh`.
- **G2.** Two opt-in runs:
  - `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` (5 pass);
  - `SYSNR=1` sys.test with the kernel volume (getcwd 17).
- **G3.** `make size` exits 0. Record it in `docs/SIZE.md`.
- **G4.** In a browser pane boot, type C1 to C3 by hand and see the transcript.

## Out of Scope
- Scripts, `sh -c`, job control, `&`, history, PATH, variables, globbing, backslash escapes and line editing beyond the tty's own.
- Pipes and redirection (#56). Tools beyond the builtins (#55 or later).
- The timeline's `login:` and `# ` stages on our kernel (OQ11), and any `web/` or emulator change.
- Distinguishing signals from exit codes, slash paths, and a separate cd error text (OQ5, OQ6: deferred candidates).
- vfork failure handling (out of memory): no hang, any message. A deferred-hardening candidate.

## Review tier
`standard`: it replaces a shipped program, adds the first input path on our kernel and a shared `sys.h` call, and rewrites the milestone's boot tests.

## Size impact
- **`linux.html`: about +500 to +1,300 B.**
  - `sh.flt` is about 1.1 to 1.4 KB, replacing the stub's 430 B:
    - code about 700 B (tok about 130, loop and read 90, builtins 170, exec, reap and status 140, decimal 40, error helper 30);
    - about 60 B of strings;
    - GOT entries and relocs.
  - The archive may cross one 512 B block. Raw `Image` grows by 0 or one 4 KiB page.
  - After gzip and base64 that is the range above. G3 measures it. The cap margin today is 63,784 B.
- **Emulator (12,288 B budget): 0 B (0%).**
- **User programs (60 KiB budget):** about 1.8 KB in total (init about 0.4 KB, sh about 1.4 KB), 3%.
- **Cut first if tight:**
  - `cd` with no argument going to `/` (about 8 B);
  - double quotes (about 20 B; `'` stays);
  - the not-found message (about 30 B; 127 would then print `[exit 127]`).
  - `;` stays: the issue's example needs it.
- **Tooling (not shipped):** `sh.test.mjs` about 120 lines, `tok-check.c` about 40, and kernel-boot about +60 and -40 lines.

Memory used:
- `proc-20261121-elf2flt-riscv-relocs` (flat builds only through flatcc.sh; `-ffreestanding`, hence R2);
- `proc-20261121-size-first-dev-loop` (Size impact; no PATH, no isatty and no hello in the archive);
- `proc-20261121-implementer-docker-hook-and-size-measure` (the orchestrator runs the container suite and G0);
- shared `proc-20260902-must-redden-clause-needs-verified-mutant-attribution` (the table: the cases on either side of each mutant were traced, for example the exec-flag mutant, which only qemu's fork kills).
