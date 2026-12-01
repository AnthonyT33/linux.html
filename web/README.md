# web/

The page side of `linux.html`: the HTML template, the terminal and the run loop, the decoder, later the inspector. Everything here ends up inside the single output file.

- `term.js`: the terminal text model. `term()` returns `write(bytes)`; each call feeds UART bytes (a Uint8Array or an Array) and returns the screen as an array of line strings. It handles printable text, CR, LF, BS, TAB, a 1,000-line scrollback, `ESC[H` and `ESC[J`, and swallows every other escape (colours are out of scope). The header has the byte table and why. **`term.js` must stay free of imports, DOM and Node APIs**, so the same file runs in the page and under `node --test` (`tests/term.test.mjs`, `tests/template.test.mjs` P4).
- `loop.js`: the run loop and the keyboard map. `loop(m, o, show, now, later, cancel)` runs the machine in batches of up to 20 ms, yields with `later`, sleeps while the guest waits in WFI, and returns `send(text)`; `key(e)` turns a KeyboardEvent into the bytes a serial terminal sends, or a falsy value for keys the browser keeps (Meta, Ctrl+V, Ctrl with a key below `@` such as Ctrl+- and Ctrl+0, unmapped keys). The header has the batch rules and the time model. **`loop.js` stays free of imports, DOM and Node APIs** (`tests/loop.test.mjs` L7): the host passes its clock and timers in, so Node drives it with fakes.
- `template.html`: the page. Inline CSS, one `<pre>` holding the static message `Unpacking...` (shown while the payload decodes; the first `show()` replaces it) and one inline classic script. No external resources and no HTML or CSS comments, because they would ship; explanations go here or in a JS comment inside the script. The template and the built page must contain no `tools/netcheck.js` finding (external URLs, network APIs, workers, external `src`/`href`, CSS `url()`); `pack.js` enforces it before writing the output. Prose in a comment may use the plain words `src` or `import`, but not the constructs. Surprises, all by design: an indented `//TODO` comment with no space after the slashes (read as a protocol-relative URL), `URL.createObjectURL(...)` or `new URL(...)` (read as CSS `url(`, case-insensitive), and any string or name `fetch` or `Worker` in shipped code (comments in modules are stripped by terser, so only the code counts).
- `cm.js`: the decoder (#77), two exports. `uncm(d, n, f)` decodes the context-mixing (CM) stream d into a Uint8Array of n bytes and, when f is set, undoes our RISC-V filter. `model(n, io)` is the CM model itself, which `tools/cm-encode.js` imports, so the encoder runs the very same code. Both are generators (#95): they stop every 65,536 bytes so the page can repaint, and a caller that wants the result at once drains them (`next()` until `done`, then `value`). A missing input byte reads as 0, so a cut or corrupt stream still ends after n bytes. The model uses only arithmetic that ECMAScript defines exactly (no `Math.exp`, `log`, `pow`, `**`, clock or random), so every engine decodes the same bytes. About 2.8 KB minified (budget 3,100 B, test S1 of the cm tests). The decode takes about 8 s per MB in Node and about 42 MB of memory. No imports, DOM or Node APIs, so Node tests it directly.
- `unpack.js`: the unpacker, under 340 B minified (test S2). The payload is the byte 0x01, then the CM stream one byte per character, in a JS block comment (#65). At load it only sets one 99 ms timer, so the static message can paint first. The decode then runs as a chain of timers, one 65,536-byte slice each, 20 ms apart, and each slice but the last appends a `.` to the message (#95). The first callback reads the comment back through its function's source text (`Function.prototype.toString`, exact since ES2019), undoes the `*` escapes, maps each character back to its byte with the reverse table T for NUL and 0x80 to 0x9F, decodes the bytes with `uncm` slice by slice, and the last slice calls `boot(image, dtb)` once, with the result split at the DTB length. It uses no `atob`, `Response`, `Blob` or `DecompressionStream`, so any current browser runs it (the exact floor is for the browser matrix, #43). `PAYLOAD`, `SPLIT`, `LENGTH` and `FILTER` in it are placeholders that `tools/pack.js` fills in after minification: the arrow function `_=>/*B*/"T"`, then the DTB length, the decoded length and the filter flag as numbers. The header says why each step has the form it has.
- The charset: `template.html` declares windows-1252 (`<meta charset=l1>`, the shortest WHATWG label for it), so every byte of the file is one character. Every byte decodes to its own code point except NUL, which the HTML parser turns into U+FFFD, and 27 of 0x80 to 0x9F, which become typographic code points (0x80 is U+20AC); T, written as raw bytes, is decoded the same way, which is how the unpacker undoes both. The meta must stay inside the first 1,024 bytes and before any byte above 0x7F, and the file must not start with a byte order mark.
- The HTML hazards of a raw payload inside a script, and what handles each: CR (and CR LF) would become LF, so CR is escaped; `</script` would end the script, so a `/` after `<` is escaped; `<!--` would start an escaped state in which `</script>` no longer ends it, so a `!` after `<` is escaped; `*/` would end the comment, so every `*` is escaped. LF, quotes, backslash and C1 controls are harmless in a comment.

## How the packer inlines this directory (`tools/pack.js`)
- One classic script, in this order: the emulator modules (each after the ones it imports), the inspector's `emulator/disasm.js`, `term.js`, `loop.js`, the template's script, `cm.js`, `unpack.js`. It is minified with terser, top-level names included.
- Imports must be single-line named imports from a sibling file, `import { a, b } from './x.js';`, with no `as`; they are deleted. Exports must be `export const`, `export let`, `export function` or `export class`; the `export` is dropped. Any other form (`export default`, a multi-line import, `import * as`, `import { a as b }`) makes the build fail, and so does a top-level `const`, `let` or `class` name declared twice across the files. Two top-level `function` declarations of one name are not caught (a classic script allows them; the later one wins), so function names must stay unique by hand (today `machine`, `model` and `uncm`).
- The inlined code runs as sloppy classic-script code, not as a strict module.
- **Reserved page globals: `t`, `p`, `show`, `boot`.** The template assigns them at load, so no module may declare one of these names at its top level. The keydown handler keeps the mapped key `k` as a parameter (`(e, k = key(e)) => …`), so a key press creates no global.

## The `show`/`term` contract
- The inline script expects `term` in its own script scope. The packer inlines `term.js`, with `export` dropped, ahead of it. The template on its own renders the `<pre>` with its static message.
- The script creates one model with `term()`, once, and defines a top-level `show(bytes, x)` for the run loop (#37) to call. `show` feeds the bytes and sets the `<pre>`'s `textContent` to the lines joined with `\n`, followed by `x` when given, then scrolls to the bottom. The loop calls it with one argument; `x` is appended as `[x]`, so an omitted (undefined) `x` adds nothing, but 0 or false would print, so never pass those.
- Guest bytes reach the DOM only through `textContent`, never `innerHTML` or similar, so markup in the output shows as text.
- Call `term()` with no arguments: its parameters are its state.

## Exact arity
Several functions keep their state or locals in spare default parameters after the real ones, which saves bytes but means an extra argument would silently replace a local. Call them with exactly the arguments listed: `term()`, `loop(m, o, show, now, later, cancel)` (six), `key(e)` (one), `boot(image, dtb)` (two), and the page's keydown handler (one, the event, as the browser calls it). `send(text)` is the exception: its spare parameter is assigned before it is read, so the page passes `e.preventDefault()`'s undefined as a second argument to save 2 B.

## The `boot` contract (#38)
- The inline script also defines a global `boot(image, dtb)`, and expects `machine` (from `emulator/machine.js`), `loop` and `key` in its scope next to `term`. The packer inlines them.
- `image` and `dtb` are Uint8Arrays. The unpacker calls `boot` once, after decoding.
- The loop's output callback (its third argument) is called with one argument, a batch's bytes, and only for a batch that printed something. It calls `show(bytes)`, then looks for the boot timeline's unrecorded markers (#42, below).
- `boot` builds the machine `m` with an output array `o`, starts `loop(m, o, b => …, Date.now, setTimeout, clearTimeout)` (`Date.now` needs no `this`, so it is passed unbound), and sets `onkeydown` on the window and `onpaste` on the document (Window has no `onpaste`: a bare `onpaste=` is a plain variable and never fires).
- `keydown`: when `key(e)` gives bytes, the default is prevented and they go to `send`; otherwise the event is left alone, so F5, F12, Ctrl+V, the Ctrl zoom keys and the Meta shortcuts keep working. The key is held in the handler's spare parameter `k`, so it is local.
- `paste`: the clipboard's text goes to `send`, which turns CRLF and LF into CR. `getData` is called as a tagged template, so its argument is `['text']`, which the browser turns into the string `text`.
- Poweroff or restart stops the loop and leaves the last output on screen; there is no reboot.

## The hold flag (#39)
- The loop reads `m.h` once at the start of every batch. While it is truthy, a batch does nothing: no steps, no `show`, nothing scheduled, so the loop stops.
- While held, the inspector may call `m.run(1)` to step and read the machine's state.
- To resume, clear `m.h` and call `send('')`, which is also the plain wake call (it queues nothing).

## Run controls (#39)
- `boot` keeps the machine in its spare parameter `m`, so it is a `boot` local, not a page global. The keydown handler tests `e.key` before the `key(e)` path; `key()` gives a falsy value for both keys, so they never reach the guest. Their browser default is not prevented.
- **F8** pauses and resumes: `m.h ^= 1` (the machine starts with `h` undefined, and `undefined ^ 1` is 1). When that leaves `m.h` falsy, the handler calls `send('')`, so a batch runs at once. Either way it then renders, as `show(o, (m.h ^= 1) ? P() : s(''))`: `o` is always empty here, because every batch and step empties it, and `send` returns undefined, which appends nothing.
- **F9** steps one instruction: it sets `m.h` (step pauses, also when the machine was running), calls `m.run(1)` so steps and guest time are counted, and shows the output and the panel at once with `show(o.splice(m.run(m.h = 1)), P())`. This relies on `machine.run` returning undefined on every path: `splice(undefined)` empties `o` from index 0.
- Input while paused is queued, not dropped: keys and paste still go to `send`, which pushes onto `m.rx`, and the held batch runs nothing. The guest reads the bytes when stepping or after resume.
- While held, the panel below is the paused indicator; there is no key hint. A Mac keyboard needs Fn+F8 and Fn+F9.

## The CPU panel (#40)
- The panel is shown exactly while the machine is held. The F8 pause and every F9 render the terminal text followed by the panel, through `show`'s second argument, so it is text only (`textContent`) and scrolled into view. F8 resume first runs the resume batch with `send('')`, then renders the terminal text alone, so the panel goes at once even when that batch prints nothing. The five window keys (#41, below) re-render it; other keys and paste while held render nothing, so the panel stays.
- It is built only in the F8 and F9 branches. Nothing of it runs per instruction or per batch while the machine runs: the loop's callback renders the terminal only (and looks for the timeline markers, #42).
- Format: a newline, then 7 lines; every value is 8 lowercase hex digits, zero-padded, so a negative register shows in two's complement. No labels (size); the legend is here.
  1. `pc word text`: pc, the 32-bit word at pc and `disasm(word, pc)`, the node runner's trace line. When pc is outside RAM (`0x80000000` to `0x83ffffff`, for example pc 0 after a trap with mtvec 0) the line is `pc ????????`. Devices are never read (a read would have side effects, such as taking a byte off the UART); the runner would read them. Unspecified: a pc in the last 3 bytes of RAM, where the word read runs off the end.
  2. to 5. `x0` to `x31`, eight per line (`x0`..`x7`, `x8`..`x15`, ...).
  6. the trap CSRs in the node runner's order: mstatus mie mip mtvec mscratch mepc mcause mtval.
  7. the privilege as a number: `00000003` is M-mode, `00000000` is U-mode.
- The line-1 instruction is the next one to run, the word at pc. If an interrupt is pending and enabled (mip & mie, with mstatus.MIE set), the next step takes the trap instead of running it.
- **Names the template uses:** from the inlined script `term`, `loop`, `key`, `machine`, `disasm` and memory.js's `hex`; from the browser `prompt` (F2, #41). The panel builder `P`, its value formatter `h`, the map pairs `M`, the view base `B`, and the timeline's marker list `K` are `boot` spare parameters, so they add no page global. `P` is called with no arguments and `disasm` with exactly `(word, pc)`, their exact-arity rules.
- From the machine the page reads `cpu.pc`, `cpu.regs`, `cpu.c`, `cpu.p`, `cpu.bus.go` (line 1 of the panel only), `cpu.bus.ram`, `cpu.bus.regions` and `steps` (the boot timeline, #42). Besides `h`, it writes only the timeline's counts, as the machine object's keys `0` to `3` (the machine has no numeric keys, so they clash with nothing and save a counts array), and `cpu.t`, the CPU's existing trap hook, which records the init stage on our kernel (below).
- The decoder's bytes are the report's `inspector` row (`tools/README.md`); the panel glue, the memory view and the run controls live in the template's script and count in the page row.

## The memory map and hex view (#41)
- While held, the panel is followed by 6 map lines and 16 view lines, in the same text and built at the same times (F8 pause, F9, and the five window keys below). Nothing of it runs while the machine runs.
- **Map**, one line per range, `start end name`, both as 8 hex digits, end exclusive:
  1. to 4. the bus regions in bus order, named by position `ram`, `uart`, `clint`, `syscon`, taken from `cpu.bus.regions` (not constants);
  5. `image`: `80000000` to `80000000` + the image length;
  6. `dtb`: a1 to a1 + the DTB length. a1 (`cpu.regs[11]`) is where `machine()` put the DTB (the RISC-V Linux boot protocol), read once in `boot` before the loop's first batch, because the guest overwrites it. It shows as unsigned.
  - The initramfs has no line: the reference kernel links it into the image, so it lies inside the `image` range, and finding it would need a symbol. Revisit with Milestone 5's own kernel.
- **View**, 16 rows of 16 bytes from the base B: `address` then 16 bytes as 2 lowercase hex digits, then the 16 bytes as ASCII. Row k starts at B + 16k; every address is taken mod 2^32 (a window across 0xffffffff is unspecified).
  - A byte outside RAM (`0x80000000` up to `0x80000000` + `bus.ram.length`) shows as `??` and `.`.
  - ASCII shows 0x20 to 0x7e as the character and every other byte as `.`, so CR, LF, ESC and NUL in guest memory cannot break the layout. Text only: a guest `<` or `&` shows as itself.
  - **Devices are never read.** The view indexes `bus.ram` directly; `bus.go` would read a device, and a UART read takes a byte off the receive queue. Device registers therefore show `??`.
- **B** starts at `0x80000000` and has no alignment: the window starts exactly at the target, so after Home the first 4 bytes are the instruction at pc, little-endian. It is kept over F9, resume and the next pause.
- **Window keys, only while held** (`m.h` truthy). Each one sets B, re-renders the held text scrolled to the end, and cancels the event (the handler returns false), so the browser does not scroll the `<pre>`. It runs no step or batch and sets no timer.

  | Key | B becomes |
  | --- | --- |
  | PageDown | B + 256 |
  | PageUp | B − 256 |
  | Home | pc |
  | End | sp (x2) |
  | F2 | `parseInt(text, 16)` of one `prompt()`. A `0x` prefix is accepted. Cancel or text that is not hex keeps B; so does 0. More than 8 digits is unspecified. |

  While the machine runs these keys are untouched: not cancelled, nothing drawn, no prompt, B unchanged. `key()` maps none of them, so they never reach the guest. A Mac needs Fn+Up, Fn+Down, Fn+Left, Fn+Right and Fn+F2. Keys with modifiers are unspecified.
- The prompt's text only ever reaches `parseInt`, never the DOM.

## The boot timeline (#42)
- While held, the hex view is followed by 5 lines, in the same text and built at the same times (F8 pause, F9 and the five window keys). Nothing of it is drawn while the machine runs; there is no live progress display.
- **Format.** Four stage lines, `count marker`, in boot order, then `count now`:

  ```
  2048 Linux version
  3072 init process
  4096 login:
  - # 
  4096 now
  ```

  `count` is the instruction count (`m.steps`) at which the console first showed the stage's marker, in decimal and unpadded, or `-` if it has not yet. The last line is `m.steps` read at render time, so each F9 adds 1 to it while the stage counts stay put.
- **Markers, which are also the labels** (no second name table):

  | Stage | Marker | Reference image line that carries it | Our 6.18 kernel's line (version 2, `PRINTK=n`, #81) | Printed by |
  | --- | --- | --- | --- | --- |
  | kernel up, console up | `Linux version` | `[    0.000000] Linux version 6.1.14 ...` | none, stays `-`: the kernel prints nothing (version 1, tag `v1-410k`, printed `Linux version 6.18.64 ...`) | kernel |
  | init started | `init process` | `Run /init as init process` | the first ECALL from U-mode, through the trap hook: init's first system call (`vfork`); version 1 printed `Run /init as init process` | kernel (text), CPU trap (hook) |
  | login prompt | `login:` | `buildroot login: ` | none, stays `-`: our init runs our shell (#54) directly, with no getty | userland (getty) |
  | shell prompt | `# ` | `~ # ` | our shell's `# ` (#54) | userland (shell) |

  No "first instruction" stage: it is always step 0. No "rootfs mounted" stage: the reference kernel prints no line when it unpacks the initramfs.
- **Detection rules.**
  - Every marker is console text (on our kernel, `init process` is recorded by the trap hook instead, below). The page looks for it in the terminal text (the term model's lines joined by `\n`, exactly what `show` writes before any held suffix), never in the panel, the hex view's ASCII column or the timeline's own labels, so the held text cannot trigger a stage.
  - The search runs only when the loop hands a batch's output to its callback, after `show(bytes)`: a batch that printed nothing does no timeline work, and nothing runs per instruction or inside `m.run`.
  - **Unordered:** each marker is looked for on its own, at every batch with output, until it is found, so stages can be recorded in any order and several in one batch, which then share its count. Unordered because our kernel prints no banner: an ordered rule would never look for our shell's `# `. On a log whose stages first appear in order (the reference) it gives the same counts as the ordered rule did; test K9b checks this on the real boot. `# ` is matched anywhere in the terminal text, so a `# ` in any earlier line (a kernel line, the login banner) records the shell stage at that line's batch, even before `login:`. The reference image has none. Every batch with output searches for every unrecorded marker: on the reference the searches stop once all four are recorded; on our kernel `Linux version` and `login:` never appear, so every batch with output does two searches for the rest of the session. With a prompt that has no `# ` (a non-root `$ ` shell), later command output containing `# ` (for example `cat` of a file with comments) records a wrong shell stage.
  - **Init by trap, on a kernel with no banner.** The page sets the CPU's existing trap hook `cpu.t` before the first batch runs. While stage 0 (`Linux version`) is unrecorded, the first trap with cause exactly 8 (ECALL from U-mode) records `init process`. On our kernel that is `/init`'s first system call (`vfork`): no U-mode code runs before `/init`, since kernel threads run in M-mode. Exactly 8, because an interrupt taken in U-mode has a negative cause. On the reference, `Linux version` is recorded long before init runs, so the hook does nothing and `init process` keeps its text rule; the guard is how the page tells the two kernels apart. On our page the line means "init's first system call", not the kernel's `Run /init` line. The hook stays set: after it has recorded, each trap (system calls and timer ticks, not instructions) costs one comparison.
  - **The whole terminal text is searched, not only the new bytes,** so a marker split across two batches is found at the batch that completes it.
  - The markers are matched with `String.prototype.match`, which is shorter than `includes` and equivalent only because no marker holds a regex special character. A new marker must keep it that way.
  - Counts are set once and never changed; a resume or a pause keeps them.
- **Precision: one batch.** A stage gets `m.steps` at the end of the batch that printed its marker, so it can be up to one batch late (at most 20 ms of instructions). An F9 step that completes a marker records nothing itself; today the next loop batch with output records it, with its own count; on an idle guest that can be much later (the next typed key). Which of the two records it is unspecified, and no test asserts either. The trap hook reads `m.steps` inside the batch, where it is the count at the start of the machine's current 1,024-step chunk (the machine adds a chunk's steps after it returns), so the init stage can be up to 1,023 steps early; during an F9 step it is exact. Both are deterministic for a given boot.
- **Count, not time.** `m.steps` is exact and deterministic. It is not guest time, because the loop fast-forwards idle time (#37); the printk timestamps in the log above already show guest seconds. It is also not the Node runner's count, which spins through WFI and so is larger (61,472,768 steps to login).
- **One CPU event, through the existing hook.** The init stage uses the trap hook `cpu.t` that the emulator already calls once per trap, so it adds no emulator bytes and no per-instruction check: the cost is one comparison per trap. Other guest-state tests, such as a first U-mode step, a privilege-change event or a first UART byte (on our kernel that is the prompt's `#`, so it would only repeat the shell stage), were declined: they need emulator bytes on the hot path or give no new stage.
- **Our kernel prints no boot messages, so only two stages are recorded on `linux.html`.** Since version 2 the kernel is built with `PRINTK=n` (#81). `Linux version` is a kernel message, so it is never printed and stays `-`. `init process` comes from the trap hook (above). `# ` comes from our shell and is recorded at the batch that printed the first prompt. Nothing prints `login:`, so it stays `-`. The timeline still records all four stages from text on `linux-ref.html`, whose reference kernel prints both kernel markers and `login:`.
- **Known limits.**
  - Typed text that the guest echoes counts as console text, so typing `# ` at `login:` records the shell stage. Likewise a guest can fake the init stage with any ECALL from U-mode before the banner. Every recorded value is the page's own `m.steps`, never a guest value; faked stages are not guarded against.
  - The markers fit the reference image. Our own kernel prints no kernel messages (above) and nothing prints `login:`, so on `linux.html` those two stages show `-`, while init and the shell prompt are recorded once (`kernel-boot.test.mjs` checks this on the page). Version 1 (tag `v1-410k`) printed `Linux version` and `Run %s as init process`, so it recorded the first two from text.

## Why the page looks the way it does
- `*{margin:0}` covers both the body's and the `<pre>`'s default margins, so the `<pre>` at `height:100vh` fills the window without a page scrollbar; `overflow:auto` gives it its own.
- `color-scheme:dark` makes the browser draw a dark canvas with light default text, shorter than setting a background and a colour.
- `white-space:pre-wrap` plus `word-break:break-all` wraps long lines anywhere (the kernel banner is 204 characters), because the model keeps a line whole and has no width.
- `show` sets `scrollTop` to `1e9`: past any real height, and the browser clamps it to the end.
- The `<pre>` is found as `document.body.firstChild`, so nothing may come between `<body>` (implied) and `<pre>`.
