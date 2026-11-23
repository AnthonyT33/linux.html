# 0050 Tools: ls, cat, mkdir, rm, dmesg (#55, Milestone 6)

## Summary
Five small programs, one `.c` each on `sys.h`, built by the existing `userland/Makefile` wildcard and packed as `/bin/cat`, `/bin/dmesg`, `/bin/ls`, `/bin/mkdir` and `/bin/rm`:
- `cat [file...]`: copies each file to fd 1 in order, or fd 0 when there is no operand;
- `ls [dir...]`: one name per line, in the kernel's order, skipping names that start with `.`; no operand means `.`;
- `mkdir dir...` (mode 0777, the kernel applies the umask) and `rm file...` (files only, no `-r`);
- `dmesg`: `syslog(SYSLOG_ACTION_READ_ALL = 3)` of the whole ring into a 128 KiB static buffer, written raw to fd 1.

A failed operand prints `<operand>: failed` on fd 2 (`dmesg: failed` for dmesg), the tool goes on with the next operand, and it exits 1; otherwise 0. `sys.h` gains one helper, `fail`. `ps` is out: `CONFIG_PROC_FS` is off (recorded, OQ9).

Tests: `tests/tools.test.mjs` (new, default suite) runs cat, ls, mkdir and rm under `qemu-riscv32` in temp dirs, and dmesg's refused path. The opt-in boot tests (`kernel-boot.test.mjs`) append six commands to the typed session; they add rows and rewrite none. `userland.test.mjs` adds a 60 KiB budget check.

Learning goal: files and directories as the kernel exposes them. A path call (`openat`, `mkdirat`, `unlinkat`), a byte stream through `read` and `write`, a directory read as packed records (`getdents64`), and the kernel's log as a ring buffer read with `syslog`. Read first: `man 2 getdents64`, `man 2 unlinkat`, `man 2 mkdirat`, `man 2 syslog`, and in the kernel `fs/readdir.c` (`filldir64`), `fs/libfs.c` (`dcache_readdir`) and `kernel/printk/printk.c` (`syslog_print_all`, `record_print_text`).

Facts read from the repo (not inferred):
- `build/kernel/config` has `CONFIG_PRINTK=y`, `CONFIG_LOG_BUF_SHIFT=17` (a 128 KiB ring), `# CONFIG_PRINTK_TIME is not set`, `# CONFIG_SECURITY_DMESG_RESTRICT is not set`, `# CONFIG_MULTIUSER is not set` (everything is uid 0), `# CONFIG_PROC_FS is not set`, and no `TMPFS`, so the root is ramfs.
- `/tmp` is a plain directory of that root (`initramfs.list`); nothing mounts on it.
- `web/loop.js` line 72 turns Ctrl+letter into the letter's code & 31, so Ctrl-D reaches the guest as byte 4 through the page's keydown handler.
- `kernel-boot.test.mjs` types `SESSION` rows `[cmd, want]`. Node pushes `cmd + '\r'`, the page presses `[...cmd, 'Enter']`, and each row compares the text up to the next `# ` exactly. The boot log is printed twice (the earlycon copy, then the console replay).
- `userland.test.mjs`'s `programs()` requires hello, init and sh, and AC3 (GOT walk) and AC6 (size lines) already cover every `userland/*.c`.
- 0045 verified live that `syslog(10,0,0)` under `qemu-riscv32` in this container returns -1 (EPERM: Docker's seccomp refuses `syslog` without CAP_SYSLOG).
- Shipped today: `init.flt` 368 B and `sh.flt` 1,452 B (docs/SIZE.md). The cap margin is 63,232 B.

Facts from kernel source, confirmed in G0c:
- `syslog_print_all` writes each record as `<N>text\n`, where N is facility×8 + level, with the prefix on every line of a multi-line record (`record_print_text(…, syslog=true, …)`). There is no timestamp, because PRINTK_TIME is off. When `len` is too short it returns the newest records that fit.
- n_tty does not echo the EOF character.
- `read` of a directory gives -EISDIR (`generic_read_dir`). `unlinkat(…, 0)` of a directory gives -EISDIR (`may_delete`). `getdents64` on a regular file gives -ENOTDIR.
- `dcache_readdir` emits `.` and `..` first.

Over 25 KB? Slightly. Five programs plus two boot tests, with every check run per tool.

## Assumptions & Open Questions
Each item is a decision with a recommended default already applied. The owner may object to any of them. None blocks the slice.

1. **The error format is `<operand>: failed\n` on fd 2, and the exit status is 1 [decision].** It uses the shell's "subject: problem" style (`nosuch: not found`). There is one fixed text and no errno names. Per-errno text or the tool's name as a prefix (useful once #56 brings pipes) costs about 10 to 40 B per tool, so it is a deferred candidate.
   - The helper goes in `sys.h` as `static inline int fail(const char *s)`. It writes `s` then `": failed\n"` to fd 2 and returns 1. Every tool then prints the same text from one source.
2. **Keep going after a failed operand [decision; POSIX].** The status is 1 if any operand failed, never a count. The rows are independent by design (`rm a b` removes `a` even when `b` fails), so there is no atomicity across operands.
3. **No operands [decision].** `cat` reads fd 0, `ls` lists `.`, and `dmesg` ignores operands. `mkdir` and `rm` do nothing and exit 0 (POSIX prints a usage error; about 20 B each, deferred).
4. **`ls` [decision].**
   - Names come in getdents order, unsorted. Tests compare them as a set, or use single-entry directories.
   - A name that starts with `.` is skipped (`.`, `..` and dotfiles, as `ls` without `-a`). That costs about 8 B. Printing `.` and `..` would cost 0 B but show them in every listing.
   - Several operands are listed one after another, with no `dir:` headers.
   - A non-directory operand fails (`a.b: failed`), because `getdents64` gives -ENOTDIR; real ls would print its name (deferred).
   - Opening with `O_RDONLY` (0) is enough, so no `O_DIRECTORY` constant is added.
5. **`cat` [decision].** There is no `-`-means-stdin rule. A read error (a directory) counts as a failure of that operand, and the bytes already written stay written. Write errors and short writes are ignored.
6. **Buffers are static, so they cost bss, not file bytes [decision].**
   - `cat`'s buffer is at most 4,096 B, and `ls`'s is 512 to 4,096 B, aligned to 8. A getdents record can be 280 B, and the bound keeps the multi-read tests meaningful.
   - `dmesg` uses `1 << 17` B, which is 2^`CONFIG_LOG_BUF_SHIFT`, with a comment tying the two together. If the ring is full, the `<N>` prefixes can push the output past 128 KiB. The kernel then returns the newest records that fit, which is acceptable.
   - On no-MMU the loader allocates text + data + bss + stack in one block, so a dmesg run holds about 140 KiB of the 64 MiB RAM.
7. **No `close` [decision, size trick].** The shell passes at most 511 operands (0049 OQ7), which is below the 1,024-fd limit, and exit closes everything.
8. **`dmesg` output is raw, as `dmesg -r` prints it [decision; the owner may object].** Every line starts with `<N>`. Stripping the prefixes costs about 40 B and is a deferred candidate. The action is READ_ALL: it does not destroy the log, so dmesg can run twice. READ (2) consumes the log and READ_CLEAR (4) clears it.
9. **No `ps` [issue].** It needs `/proc`, and PROC_FS is off. The orchestrator records this in `docs/notes/size-candidates.md`, next to the init `/proc` mount line.
10. **The boot test removes `/init` to prove `rm` works on our kernel [decision].** With no redirection until #56, the only regular files in the guest are `/init`, `/bin/*` and the console node. Init already runs from its RAM copy and never execs `/init` again, so unlinking it is harmless. After #56 the row can switch to a file the session creates.
11. **The boot test checks `cat` through console input (`cat`, `hi`, Ctrl-D) [decision].** No text file exists in the guest. This is also the first test of a program other than the shell reading the tty.
12. **The tools are packed in alphabetical order, right after `/bin/sh` [decision].** That is `bin/cat`, `bin/dmesg`, `bin/ls`, `bin/mkdir`, `bin/rm`, each 0755 0 0.
13. **Not decomposed.** Five programs of about 15 to 30 lines each, one helper, five list lines, and tests. A multi-call binary (one file, argv[0] dispatch, links in the archive) would save about 800 B raw, but the issue fixes one `.c` per tool. The orchestrator logs it as an M7 candidate.

## Data Model Delta
There is no persistent data, access control, audit trail or cross-entity key. Everything runs as uid 0.

**Trust boundary.**
- The operands are the only input. They go to the kernel as path pointers, and no tool copies an operand into a fixed buffer (reviewer R2), so a long operand gets -ENAMETOOLONG from the kernel and never overruns ours.
- File and log bytes are copied as counted bytes (`write(fd, buf, n)`), never through `put` or a NUL scan.
- dmesg writes exactly the count `syslog` returned.

**`userland/sys.h` (implementer).** Add `fail` (OQ1) after `put`, with a one-line comment. There is no new syscall number and no new constant.

**New programs (implementer).** Each is `userland/<n>.c`: `#include "sys.h"`, `main(argc, argv)`, and a header comment that says what it does and why (OQ1 to OQ8).

| Tool | Per operand (from `argv[1]`) | No operand | Failure |
|---|---|---|---|
| cat | `openat(AT_FDCWD, op, 0, 0)`, then `read` and `write(1, …, n)` until `read` returns 0 | the same loop on fd 0 | open < 0, or read < 0 |
| ls | `openat(AT_FDCWD, op, 0, 0)`, then `getdents64` until 0, walking records by `d_reclen` (u16 at 16) with the name at 19; each name not starting with `.` is written with `\n` | operand `.` | open < 0, or getdents < 0 |
| mkdir | `mkdirat(AT_FDCWD, op, 0777)` | nothing, exit 0 | < 0 |
| rm | `unlinkat(AT_FDCWD, op, 0)` | nothing, exit 0 | < 0 |
| dmesg | operands ignored: `n = syslog(3, buf, 1 << 17)`, then `write(1, buf, n)` | same | n < 0 gives `fail("dmesg")` |

On failure the tool calls `fail(op)` and goes on. The status is 1 if any operand failed, else 0.

**`userland/initramfs.list` (implementer).** Five lines after `file /bin/sh …`, in OQ12's order: `file /bin/<n> /work/build/userland/<n>.flt 0755 0 0`. The header comment's `/bin` sentence gains "and the tools".

**No change** to `userland/Makefile` (its wildcard and `sys.h` prerequisite cover the new files), `sh.c`, `init.c`, `tok.h`, `kernel/`, `emulator/`, `web/`, `tools/` or `dts/`.

**Other files**

| File | Change | Owner |
|---|---|---|
| `tests/tools.test.mjs` (new) | AC1 to AC7 | test-writer |
| `tests/userland.test.mjs` | `programs()` also requires cat, dmesg, ls, mkdir and rm (AC8); the budget test (AC9) | test-writer |
| `tests/kernel-boot.test.mjs` | test 1 (AC10), tests 3 and 4 gain rows C9 to C14 (AC12, AC13); the header comment and test names stop saying "eight" | test-writer |
| `kernel/test-build.sh` | R1's listing and `need` lines (AC11) | test-writer |
| `tests/README.md` | `tools.test.mjs` entry with its docker command; kernel-boot entry mentions the tool rows | test-writer |
| `userland/README.md` | `## Tools` section (behaviour per tool, the error format, OQ3 to OQ8); `fail` in the helper list; the initramfs.list paragraph names the tools | implementer |
| `kernel/README.md` | the list-contents lines name the five tools | implementer |
| `README.md` lines 20 and 27 | the M6 row says tools are done and pipes are still to do; our shell runs `ls`, `cat`, `mkdir`, `rm` and `dmesg` | implementer |
| `docs/SIZE.md` | a #55 table: each shipped `.flt` (init, sh, cat, dmesg, ls, mkdir, rm) in bytes, their total and its share of 61,440 B, plus the page size (G3) | orchestrator |
| `docs/notes/m6.md`, `docs/notes/size-candidates.md`, `docs/size-tricks.md` | G0 results; deferred items (OQ1, OQ3, OQ4, OQ5, OQ8, OQ9, the multi-call binary); the no-close trick (OQ7) | orchestrator |

**Pins.** PROJECT.md names no pin registry, and there is no migration or schema artifact. Three assertions are pins or near-pins:
- AC10's archive entry list is the existing 0047 pin, extended. No guest program could see modes or the raw entry order without code the tools must not carry.
- AC7's strace check reads the `syslog` arguments (action READ_ALL, length ≥ 131,072). That is a behaviour observation at the syscall boundary, like 0045 AC8c. On a boot whose log is about 5 KB, a small buffer and the READ and READ_CLEAR actions all print the same text the first time, so behaviour on the guest cannot see the difference.
- AC9 is a threshold (≤ 61,440 B), the issue's own criterion. It is not an exact size.

No test asserts an exact size, a hash or a step count.

## Acceptance Criteria (GIVEN/WHEN/THEN)
**Shared rules for `tools.test.mjs`.**
- Gating is sh.test.mjs's `gated` rule: no cross gcc or `qemu-riscv32` fails when `LHTML_IN_CONTAINER=1` (hint `make image`) and is skipped on a host.
- Each tool is built once: `FLATCC_ELF=1 sh tools/flatcc.sh -Os -Wall -Wextra -o <tmp>/<n>.elf userland/<n>.c`.
- Each run is `qemu-riscv32 <n>.elf ARGS…` with cwd a fresh temp dir, a 10 s limit and buffer output. stdin is empty unless a case says otherwise.
- "Exactly" compares bytes.

**AC1 build (1 test).** WHEN each of the five is built THEN each exits 0 with empty stderr.

**AC2 cat (3 tests).** Fixtures: `a` = `one\n`; `b` = 10,000 bytes with byte i = (7i+3) & 255 (byte 219 is 0); `d` is a directory.
- **K1.** WHEN `cat a b` runs with stdin `zzz` THEN stdout is exactly a+b, stderr is empty and the status is 0.
- **K2.** WHEN `cat` runs with stdin = b's bytes THEN stdout is exactly b and the status is 0. WHEN it runs with empty stdin THEN stdout is empty and the status is 0.
- **K3.** WHEN `cat a missing d a` runs THEN stdout is exactly `one\none\n`, stderr is exactly `missing: failed\nd: failed\n` and the status is 1.

**AC3 ls (2 tests).** stdout is split at `\n`, the last element must be empty, and that element is dropped.
- **L1.** GIVEN a cwd holding files `a.b`, `.hidden`, a 250-character name (`l` + 249 `q`), 300 files named `n` + a 3-digit index + 36 `z`, and directory `sub` WHEN `ls` runs THEN:
  - the lines, sorted, equal the sorted list of `a.b`, `sub`, the long name and the 300 names, each once;
  - stderr is empty and the status is 0.
- **L2.** GIVEN `sub` (holds `x`), `sub2` (holds `y`), an empty dir `empty` and a file `a.b` WHEN `ls sub missing a.b empty sub2` runs THEN stdout is exactly `x\ny\n`, stderr is exactly `missing: failed\na.b: failed\n`, and the status is 1.

**AC4 mkdir (2 tests).** The test fixes the umask at 002 for the run and restores it afterwards.
- **M1.** WHEN `mkdir d1 d2` runs THEN stdout and stderr are empty, the status is 0, and `d1` and `d2` are directories with mode & 0777 equal to 0775.
- **M2.** GIVEN an existing `d1` WHEN `mkdir d1 nope/x d3` runs THEN `d3` is a directory, stderr is exactly `d1: failed\nnope/x: failed\n`, stdout is empty and the status is 1.

**AC5 rm (2 tests).**
- **R1.** GIVEN files `f1` and `f2` WHEN `rm f1 f2` runs THEN both are gone, the output is empty and the status is 0.
- **R2.** GIVEN files `f3` and `f4` and an empty dir `d` WHEN `rm f3 d missing f4` runs THEN `f3` and `f4` are gone, `d` still exists, stderr is exactly `d: failed\nmissing: failed\n`, stdout is empty and the status is 1.

**AC6 no operands (1 test).** GIVEN an empty cwd WHEN `mkdir` runs and then `rm` runs, each with no operand, THEN each exits 0 with empty stdout and stderr, and the cwd is still empty.

**AC7 dmesg under qemu (1 test, two runs).**
- **a.** `qemu-riscv32 -strace dmesg.elf` has a `syslog(` line whose action is READ_ALL (as a name or as 3), whose buffer is non-null and whose length is ≥ 131,072. Its result R is parsed. The test-writer fixes the exact patterns in red from G0b.
- **b.** A plain run, compared against R:
  - if R < 0 (in the container: EPERM, G0b), stdout is empty, stderr is exactly `dmesg: failed\n` and the status is 1;
  - if R ≥ 0 (a host that allows it), stdout has length R, stderr is empty and the status is 0.

**AC8 userland build (userland.test.mjs, edits, 0 new tests).**
- `programs()` also requires `cat`, `dmesg`, `ls`, `mkdir` and `rm`.
- AC3 (GOT walk) and AC6 (size lines with empty stderr) then cover all five flat builds unchanged.

**AC9 budget (userland.test.mjs, +1 test).**
- GIVEN the built tree T, WHEN the test reads `userland/initramfs.list`'s `file` lines whose source is `/work/build/userland/<n>.flt`, THEN:
  - there is at least one such line;
  - each `<n>.flt` exists in T;
  - the sum of their sizes is ≤ 61,440 B (design: user programs 60 KiB).
- Each size and the total go out as diagnostics.

**AC10 archive (kernel-boot test 1, edited, opt-in).**
- The entries are 0048's list, with `bin/cat`, `bin/dmesg`, `bin/ls`, `bin/mkdir` and `bin/rm` (each 100755) inserted after `bin/sh`.
- uid, gid and mtime are 0 throughout.
- Each tool's data is byte-equal to `build/userland/<n>.flt`. A missing `.flt` fails with the hint `make userland`.

**AC11 real build (test-build.sh R1, opt-in `KERNEL_REAL_BUILD=1`).**
- R1 `need`s the five `.flt` files (hint `make userland`).
- Its listing becomes `dev dev/console init bin bin/sh bin/cat bin/dmesg bin/ls bin/mkdir bin/rm proc tmp`.
- R2 is unchanged.

**The added session rows.** They are appended after C8, and C1 to C8 are unchanged. "Typed" is the input sent at once after the prompt. Node pushes the bytes, with Enter as CR and Ctrl-D as 4. The page presses the keys, with Ctrl-D as `{key:'d', ctrlKey:true}`, and every key must be prevented.

| # | Typed | Text from the prompt to the next prompt, CR removed |
|---|---|---|
| C9 | `mkdir /tmp/d` Enter | `mkdir /tmp/d\n# ` |
| C10 | `ls /tmp /dev` Enter | `ls /tmp /dev\nd\nconsole\n# ` |
| C11 | `rm /init` Enter | `rm /init\n# ` |
| C12 | `rm /init /tmp/d` Enter | `rm /init /tmp/d\n/init: failed\n/tmp/d: failed\n[exit 1]\n# ` |
| C13 | `cat` Enter `hi` Enter Ctrl-D | `cat\nhi\nhi\n# ` |
| C14 | `dmesg` Enter | `dmesg\n` + B + `# `, where B passes check DM |

**Check DM.** B is non-empty and ends in `\n`, and every line of B matches `^<[0-9]+>`. The first line matches `^<[0-9]+>Linux version ${V}` (fallback in G0a). The 0047 markers 1 to 7 occur in B in order (`assertInOrder`).

**AC12 Node boot (kernel-boot test 3, rows added).**
- WHEN C1 to C14 are typed, each after the previous prompt, THEN C1 to C13 each equal their text exactly, and C14 starts with `dmesg\n`, ends with `\n# ` and its B passes DM.
- The existing checks after the session still hold: markers in order, no FORBIDDEN, no stub text, and `m.stopped` 0.
- Steps for C14 go out as a diagnostic.

**AC13 page boot (kernel-boot test 4, rows added).**
- WHEN C9 to C14 are pressed through `onkeydown` after C8 THEN for C9 to C13 the text equals T0 + the row's text.
- For C14 the text starts with T0, and the rest passes AC12's C14 rule.
- FORBIDDEN and the F8 checks are unchanged.

**AC14 same text (kernel-boot test 5, unchanged code).** The page text equals `term()` of the Node bytes, both taken at C14's prompt.

**AC15 docs.** Every row of the Other files table is done (reviewer D1). That includes the per-binary table in `docs/SIZE.md`, the issue's criterion.

**Planned tests:**
- `tools.test.mjs`: 12 (AC1 1, AC2 3, AC3 2, AC4 2, AC5 2, AC6 1, AC7 1);
- `userland.test.mjs`: +1 (AC9);
- `kernel-boot.test.mjs`: still 5 (1, 3 and 4 edited);
- `test-build.sh`: R1 edited.

**Must-redden** (each traced through the named case with the mutant applied; shared `proc-20260902-must-redden-clause-needs-verified-mutant-attribution`):

| Mutant | Killed by | Survives |
|---|---|---|
| cat: one `read` per file | K1 (b is cut at ≤ 4,096), K2 | K3, C13 |
| cat: writes with `put` (stops at NUL) | K1 and K2 (b is cut at byte 219) | K3, C13 |
| cat: reads stdin also when there are operands | K1 (`zzz` appears) | K2, K3 |
| cat: no stdin mode | K2; C13 (cat exits at once, so the text is `cat\nhi\n# `, and the shell then reads `hi`) | K1, K3 |
| cat: starts at argv[0] | K1 (the ELF's bytes come first), K3 | K2 |
| cat: read error ignored | K3 (no `d: failed`) | K1, K2 |
| any tool: stops at the first failure | K3 (no second `one`), L2 (no `y`), M2 (no `d3`), R2 (`f4` left); C12 (no `/tmp/d` line) | the success cases |
| any tool: status 0 after a failure, or the failure count | K3, L2, M2, R2 (two failures each: 0 or 2, not 1); C12 (`[exit 2]` or none) | K1, L1, M1, R1 |
| `fail` text or fd changed (`not found`, or fd 1) | K3, L2, M2, R2 (exact stderr); C12 | K1, L1, M1, R1 |
| ls: one `getdents64` call | L1 (about 64 of the 304 records fit in 4 KiB) | L2, C10 |
| ls: no dot skip | L1 (`.`, `..`, `.hidden`); C10 | L2 |
| ls: skips only `.` and `..` | L1 (`.hidden`) | L2, C10 |
| ls: skips names containing `.` | L1 (`a.b` missing) | L2, C10 |
| ls: `d_reclen` read as u8 | L1 (the long name's record is 272 B, read as 16) | L2, C10 |
| ls: name at byte 18 | L1 and L2 (a d_type byte before every name); C10 | - |
| ls: writes the name's NUL too | L1, L2 (a NUL in each line) | - |
| ls: default operand not `.` | L1 (lists another dir) | L2 |
| ls: operands ignored, or only the first | L2 (cwd names, or no `y`); C10 (no `console`) | L1 |
| ls: getdents error ignored | L2 (no `a.b: failed`) | L1 |
| mkdir: mode 0755 or 0 | M1 (0755 or 0 against 0775 at umask 002) | M2, C9 |
| mkdir: starts at argv[0] | M1 (mkdir of the existing ELF path fails: stderr not empty, status 1); AC6 | - |
| rm: starts at argv[0] | the first rm run unlinks rm.elf itself, so the next rm run (R2, then AC6) fails to start under qemu | R1 (runs first) |
| rm: `AT_REMOVEDIR` | R1 (`f1: failed`), R2 (`d` removed); C11 | AC6 |
| rm: also removes directories | R2 (`d` gone, no `d: failed`); C12 | R1 |
| dmesg: action 2 or 4 | AC7a | C14 (the first read prints the same) |
| dmesg: buffer < 131,072 | AC7a; C14's first line only if the log is bigger than the buffer | AC7b |
| dmesg: error ignored | AC7b R<0 branch (status 0, no message) | C14 |
| dmesg: writes `sizeof buf`, not n | AC7b R≥0 branch only; C14 (NUL bytes fail DM's line rule) | AC7b R<0 branch |
| list: a tool missing or mode 0644 | AC10; C9 to C14 (`<n>: not found`) | tools.test |
| tool has a warning | AC1; AC8 (userland AC6 stderr) | the rest |
| a tool over budget | AC9 | the rest |

**Reviewer checks.**
- **R1.** Each tool is one `.c` on `sys.h`, with no asm, no stores after `vfork` (there is none), and no automatic array with an initialiser (memcpy, 0049 R2).
- **R2.** No operand is copied into a buffer. Counted writes only for file and log bytes. The buffer bounds are as in OQ6, and `ls`'s buffer is 8-aligned.
- **R3.** `fail` is `static inline` in `sys.h`, and all five tools use it. There is no new `__NR_` line and no `O_*` constant.
- **R4.** There is no `close`, no `-` handling and no usage text (OQ3, OQ5, OQ7). Comments give the reasons.
- **D1.** Every Other files row is done.
- **D2.** No code diff under `emulator/`, `web/`, `kernel/` (except `README.md`), `tools/`, or in `sh.c`, `init.c`, `tok.h` or `userland/Makefile`.

**Orchestrator gates.**
- **G0 (scratch, before red).**
  - **a.** Build the tools, `make kernel`, and boot in Node. Type C9 to C14 by hand and record:
    - the exact texts, including that Ctrl-D is not echoed;
    - whether dmesg's first line is the `Linux version` record (if not, DM's first-line rule becomes "some line");
    - that the log has no `# ` substring (the waits stop on `# `);
    - dmesg's bytes and lines, and the steps for C14;
    - the total console lines at C14's prompt, which must stay under term's 1,000, or the page test's `startsWith(T0)` breaks.
    - If the page boot's C14 nears `GUARD_CALLBACKS`, the test-writer may raise that constant.
    - If any row's text differs, stop and re-dispatch the architect.
  - **b.** Run `qemu-riscv32 -strace dmesg.elf` in the container and record the `syslog(` line's format and its result (EPERM is expected).
  - **c.** In the 6.18.64 source, confirm the kernel facts in Summary: the syslog format and truncation, no EOF echo, the three errnos, and the dots from `dcache_readdir`.
- **G1.** In the container: `make test` (fail 0) and `sh tests/makefile-test.sh`.
- **G2.** Opt-in runs: `KERNEL_REAL_BUILD=1 sh kernel/test-build.sh`, and `KERNEL_BOOT=1 node --test tests/kernel-boot.test.mjs` (5 pass).
- **G3.** `make size` exits 0. Write the per-binary table in `docs/SIZE.md` (AC15) and check it against AC9's diagnostics.
- **G4.** In a browser pane boot, type `ls /bin`, `mkdir /tmp/x`, `ls /tmp` and `dmesg`, and see sensible output.

## Out of Scope
- BusyBox, `ps` (OQ9), and pipes and redirection (#56).
- Options of any kind: `-a`, `-l`, `-p`, `-r`, `-f`, `-n`. Sorting, `-` for stdin, usage messages, errno texts, and stripping dmesg's prefixes (OQ1, OQ3 to OQ5, OQ8: deferred candidates).
- Any change to `sh.c`, `init.c`, the kernel config or the emulator. The multi-call binary (OQ13).

## Review tier
`standard`: it adds five shipped programs and a shared `sys.h` helper, changes the guest filesystem, and extends the milestone's boot tests.

## Size impact
- **User programs (61,440 B budget):**
  - estimates: cat about 380 to 450 B, ls 420 to 500, mkdir 340 to 380, rm 340 to 380, dmesg 320 to 360;
  - each is hello's 304 B layout (header, `_start`, GOT) plus its loop and `fail` (about 40 B);
  - the five total about 1.8 to 2.1 KB;
  - with init (368) and sh (1,452), shipped userland is about 3.6 to 3.9 KB, or 6% of the budget;
  - dmesg's 128 KiB is bss, which costs RAM and 0 file bytes.
- **`linux.html`: about +1.3 to +2.0 KB.**
  - The archive grows by about 2.5 KB raw (5 headers plus data, padded), and raw `Image` grows by 0, 4 or 8 KiB.
  - The five files share `_start` and the `fail` text, so gzip finds repeats across them.
  - G3 measures it. The margin today is 63,232 B.
- **Emulator (12,288 B budget): 0 B (0%).**
- **Cut first if tight:**
  - the multi-call binary (about -800 B raw, OQ13);
  - then the `ls` dot skip (about 8 B);
  - then `fail`'s text shortened to `: ?\n` (about 6 B per tool).
  - OQ7 already saves the `close` calls.
- **Tooling (not shipped):** `tools.test.mjs` about 170 lines; kernel-boot about +40 lines; userland.test about +20.

Memory used:
- `proc-20261121-elf2flt-riscv-relocs` (flat builds only through flatcc.sh, `-ffreestanding`, hence R1);
- `proc-20261121-size-first-dev-loop` (Size impact; OQ3, OQ7, OQ8 as the compact forms);
- `proc-20261121-implementer-docker-hook-and-size-measure` (the orchestrator runs the container suite and G0);
- shared `proc-20260902-must-redden-clause-needs-verified-mutant-attribution` (the table: for example, the reclen-as-u8 mutant only dies on L1's 272-byte record, and actions 2 and 4 only in AC7a).
