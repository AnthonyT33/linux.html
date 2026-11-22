# web/

The page side of `linux.html`: the HTML template, the terminal and the run loop, later the inspector. Everything here ends up inside the single output file.

- `term.js`: the terminal text model. `term()` returns `write(bytes)`; each call feeds UART bytes (a Uint8Array or an Array) and returns the screen as an array of line strings. It handles printable text, CR, LF, BS, TAB, a 1,000-line scrollback, `ESC[H` and `ESC[J`, and swallows every other escape (colours are out of scope). The header has the byte table and why. **`term.js` must stay free of imports, DOM and Node APIs**, so the same file runs in the page and under `node --test` (`tests/term.test.mjs`, `tests/template.test.mjs` P4).
- `loop.js`: the run loop and the keyboard map. `loop(m, o, show, now, later, cancel)` runs the machine in batches of up to 20 ms, yields with `later`, sleeps while the guest waits in WFI, and returns `send(text)`; `key(e)` turns a KeyboardEvent into the bytes a serial terminal sends, or a falsy value for keys the browser keeps (Meta, Ctrl+V, Ctrl with a key below `@` such as Ctrl+- and Ctrl+0, unmapped keys). The header has the batch rules and the time model. **`loop.js` stays free of imports, DOM and Node APIs** (`tests/loop.test.mjs` L7): the host passes its clock and timers in, so Node drives it with fakes.
- `template.html`: the page. Inline CSS, one empty `<pre>` and one inline classic script. No external resources and no HTML or CSS comments, because they would ship; explanations go here or in a JS comment inside the script.
- `unpack.js`: the stage-1 unpacker, one statement (175 B in the packed file). It base64-decodes the payload with `atob`, gunzips it with `DecompressionStream('gzip')` and calls `boot(image, dtb)` once, with the payload split at the DTB length. `PAYLOAD` and `SPLIT` in it are placeholders that `tools/pack.js` fills in after minification: the payload as a string literal and the DTB length as a number. The header says why each step has the form it has. Browser floor: `Response.bytes()` needs Chrome 132+, Firefox 128+ or Safari 18+ (`DecompressionStream` alone is lower); input for the browser matrix (#43).

## How the packer inlines this directory (`tools/pack.js`)
- One classic script, in this order: the emulator modules (each after the ones it imports), the inspector's `emulator/disasm.js`, `term.js`, `loop.js`, the template's script, `unpack.js`. It is minified with terser, top-level names included.
- Imports must be single-line named imports from a sibling file, `import { a, b } from './x.js';`, with no `as`; they are deleted. Exports must be `export const`, `export let`, `export function` or `export class`; the `export` is dropped. Any other form (`export default`, a multi-line import, `import * as`, `import { a as b }`) makes the build fail, and so does a top-level `const`, `let` or `class` name declared twice across the files. Two top-level `function` declarations of one name are not caught (a classic script allows them; the later one wins), so function names must stay unique by hand (today only `machine` is one).
- The inlined code runs as sloppy classic-script code, not as a strict module.
- **Reserved page globals: `t`, `p`, `show`, `boot`.** The template assigns them at load, so no module may declare one of these names at its top level. The keydown handler keeps the mapped key `k` as a parameter (`(e, k = key(e)) => …`), so a key press creates no global.

## The `show`/`term` contract
- The inline script expects `term` in its own script scope. The packer inlines `term.js`, with `export` dropped, ahead of it. The template on its own renders an empty `<pre>`.
- The script creates one model with `term()`, once, and defines a top-level `show(bytes, x)` for the run loop (#37) to call. `show` feeds the bytes and sets the `<pre>`'s `textContent` to the lines joined with `\n`, followed by `x` when given, then scrolls to the bottom. The loop calls it with one argument; `x` is appended as `[x]`, so an omitted (undefined) `x` adds nothing, but 0 or false would print, so never pass those.
- Guest bytes reach the DOM only through `textContent`, never `innerHTML` or similar, so markup in the output shows as text.
- Call `term()` with no arguments: its parameters are its state.

## Exact arity
Several functions keep their state or locals in spare default parameters after the real ones, which saves bytes but means an extra argument would silently replace a local. Call them with exactly the arguments listed: `term()`, `loop(m, o, show, now, later, cancel)` (six), `key(e)` (one), `boot(image, dtb)` (two), and the page's keydown handler (one, the event, as the browser calls it). `send(text)` is the exception: its spare parameter is assigned before it is read, so the page passes `e.preventDefault()`'s undefined as a second argument to save 2 B.

## The `boot` contract (#38)
- The inline script also defines a global `boot(image, dtb)`, and expects `machine` (from `emulator/machine.js`), `loop` and `key` in its scope next to `term`. The packer inlines them.
- `image` and `dtb` are Uint8Arrays. The unpacker calls `boot` once, after decoding.
- `boot` builds the machine `m` with an output array `o`, starts `loop(m, o, show, Date.now, setTimeout, clearTimeout)` (`Date.now` needs no `this`, so it is passed unbound), and sets `onkeydown` on the window and `onpaste` on the document (Window has no `onpaste`: a bare `onpaste=` is a plain variable and never fires).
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
- The panel is shown exactly while the machine is held. The F8 pause and every F9 render the terminal text followed by the panel, through `show`'s second argument, so it is text only (`textContent`) and scrolled into view. F8 resume first runs the resume batch with `send('')`, then renders the terminal text alone, so the panel goes at once even when that batch prints nothing. Other keys and paste while held render nothing, so the panel stays.
- It is built only in the F8 and F9 branches. Nothing runs per instruction or per batch while the machine runs: the loop's own `show(bytes)` calls render the terminal only.
- Format: a newline, then 7 lines; every value is 8 lowercase hex digits, zero-padded, so a negative register shows in two's complement. No labels (size); the legend is here.
  1. `pc word text`: pc, the 32-bit word at pc and `disasm(word, pc)`, the node runner's trace line. When pc is outside RAM (`0x80000000` to `0x83ffffff`, for example pc 0 after a trap with mtvec 0) the line is `pc ????????`. Devices are never read (a read would have side effects, such as taking a byte off the UART); the runner would read them. Unspecified: a pc in the last 3 bytes of RAM, where the word read runs off the end.
  2. to 5. `x0` to `x31`, eight per line (`x0`..`x7`, `x8`..`x15`, ...).
  6. the trap CSRs in the node runner's order: mstatus mie mip mtvec mscratch mepc mcause mtval.
  7. the privilege as a number: `00000003` is M-mode, `00000000` is U-mode.
- The line-1 instruction is the next one to run, the word at pc. If an interrupt is pending and enabled (mip & mie, with mstatus.MIE set), the next step takes the trap instead of running it.
- **Names the template uses from the inlined script:** `term`, `loop`, `key`, `machine`, `disasm` and memory.js's `hex`. The panel builder `P` and its value formatter `h` are `boot` spare parameters, so they add no page global. `disasm` is called with exactly `(word, pc)`, its exact-arity rule.
- The decoder's bytes are the report's `inspector` row (`tools/README.md`); the panel glue and the run controls live in the template's script and count in the page row.

## Why the page looks the way it does
- `*{margin:0}` covers both the body's and the `<pre>`'s default margins, so the `<pre>` at `height:100vh` fills the window without a page scrollbar; `overflow:auto` gives it its own.
- `color-scheme:dark` makes the browser draw a dark canvas with light default text, shorter than setting a background and a colour.
- `white-space:pre-wrap` plus `word-break:break-all` wraps long lines anywhere (the kernel banner is 204 characters), because the model keeps a line whole and has no width.
- `show` sets `scrollTop` to `1e9`: past any real height, and the browser clamps it to the end.
- The `<pre>` is found as `document.body.firstChild`, so nothing may come between `<body>` (implied) and `<pre>`.
