# Size tricks

Every technique we used to make `linux.html` smaller, with what it saved and what it cost. Written for readers who want to borrow the ideas. Each entry says where it lives, so you can read the real code.

Rules of the game: the source stays plain and readable (comments explain why), a minifier shortens names and strips comments and whitespace, and only what a browser ships may be used. Byte figures are estimates unless marked "measured". Candidates we declined are in [notes/size-candidates.md](notes/size-candidates.md).

## Emulator (JavaScript)

### One table beats a switch
Instruction groups that differ only in a small field share one table indexed by that field. RV32I `OP` and `OP-IMM` (register-register and immediate arithmetic) use one 8-entry ALU table keyed by `funct3`; the two opcodes differ only in where operand b comes from. Saves a second copy of eight operations. (`emulator/rv32i.js`, #16)

### One handler for look-alike opcodes, split on an opcode bit
`OP`/`OP-IMM` (0x33/0x13), `LUI`/`AUIPC` (0x37/0x17) and `LOAD`/`STORE` (0x03/0x23) pair up so that a single opcode bit says which one it is. One function reads that bit and picks its behaviour instead of two near-identical functions. (#16, #17)

### Register handlers in a loop
The pairs above sit a fixed distance apart (+4, -16), so one `for` loop with an offset registers all of them. Shorter than separate `register` calls and keeps the pairing visible. (#16, #17)

### Let the language do the arithmetic
- Registers are an `Int32Array`, so `+`, `-` and shifts wrap modulo 2^32 and comparison booleans store as 1/0 with no masking or normalising code.
- JavaScript uses only the low 5 bits of a shift amount, so RISC-V's "shift amount is the low 5 bits" rule needs no `& 31`.
- `word >> 20` turns the unsigned instruction word into an int32 and sign-extends the 12-bit immediate in one operation.
- A shift pair `x << s >> s` sign-extends a byte or halfword. Because shift amounts wrap mod 32, `s = -8 << funct3` is 24, 16 or 0 for LB, LH, LW, and also 0 for LBU and LHU (whose value is already zero-extended), so zero extension needs no branch. (#16, #17)

### A bitmask instead of a list of illegal cases
Reserved load/store `funct3` values are one 16-bit constant: bit `funct3 + 8*isStore` of `0xf8c8` is set when the encoding is reserved. One expression replaces two comparisons. A single boolean expression also covers every illegal `funct7` for OP and the shift immediates. (#16, #17)

### Reuse a decoded field twice
The store offset is the load offset with its low five bits (which hold rs2 in a store) replaced by the `rd` field: `word >> 20 & -32 | rd`. One decode feeds both formats. (#17)

### Out-of-range typed-array indexes as a free "no-op" and "undefined"
Adding 32 to a register index pushes it past the end of the 32-entry `Int32Array`. Reading there gives `undefined`, which the bus takes to mean "this is a load". Writing there is silently ignored. One expression, one Bus call, serves both loads and stores. Saves about 20 bytes over an if/else. Cost: about 3 to 5% of step speed (measured), and it depends on the register file being exactly 32 entries. (#17)

### No defensive code the spec does not ask for
No alignment checks (the bus already reads byte by byte, so misaligned access just works), no `rd = x0` special cases (one `regs[0] = 0` after every step covers every handler), no result normalisation, no try/catch. (#15, #16, #17)

### One access path in the bus
RAM is just the first entry of the device table, so there is no special case for it; all loads and stores go through one function that takes the width as a number. Error messages are short. (#15)

### Jump by `target - 4`
`Cpu.step()` always adds 4 to `pc` after a handler. A taken branch or jump sets `pc = target - 4` and lets that same `+ 4 >>> 0` finish the job, so `cpu.js` needs no jump path, no return value from handlers and no second `pc` write. Also keeps `pc` an unsigned Number across the 2^32 wrap. (`emulator/rv32i.js`, #18)

### Branch conditions from the ALU table
`BEQ/BNE/BLT/BGE/BLTU/BGEU` need no compare table of their own. `alu[funct3 >> 1](a, b, 1)` gives `a - b` (zero when equal), signed less-than, or unsigned less-than from entries that already exist, and one bit of the constant `0x52` flips the result for the "not" forms (`BNE`, `BGE`, `BGEU`). Dense, but 23 bytes smaller than a nested ternary and the same speed (measured). (#18)

### One bitmask for every reserved encoding in a handler
BRANCH, JALR and JAL share one handler, and one constant (`0xfe0c`, indexed by `funct3` plus two opcode bits) says which `funct3` values are reserved for each opcode. (#17, #18)

### One shared `word >> 20`
The sign-extended top 12 bits serve as the I offset, the base of the S, B and J immediates (patched with a few more masks), and the rs2 field. Computing it once saved 9 to 10 bytes. (#17, #18)

### A shared `illegal` helper once it pays
Two `throw new IllegalInstructionError(cpu.pc, word)` sites were cheaper inline; with a third (#18) a helper saves 8 bytes minified, 14 with compression. Count before extracting. (#18)

### `.map` over `for..of` for the registration list
`[0x63, 0x67, 0x6f].map(...)` saved 4 bytes over a `for..of` loop, and an explicit list leaves unregistered opcodes (like 0x6B) unregistered. (#18)

### One mask for "exactly these two words"
ECALL (0x00000073) and EBREAK (0x00100073) differ only in word bit 20. `word >> 7 & -8193` is nonzero for any other bit set except 20, so one test accepts both and rejects everything else (including bit 31, which `>>` sign-extends into the mask). The whole SYSTEM handler is about 52 bytes minified. (#19)

### Pick the function, then call it once
`(bad ? illegal : cpu.ecall || illegal)(cpu, word)`: the optional host hook has the same signature as the error helper, so "no hook installed" falls through to `illegal` with no extra branch or `typeof` check (about 3 bytes). (#19)

### Two legal values in one test
`word >> 13 & 3` is zero only for FENCE (`funct3` 0) and FENCE.I (1), so a no-op handler is just its legality check: 37 bytes including registration. (#19)

### Measure compressed size too
Joining two handlers saved 2 bytes minified but cost 6 bytes gzipped, because the repeated `register(...)` text compresses well. The final container format decides which measure wins. (#19)

### A built-in as a table entry
`Math.imul` is the MUL entry of the ALU table itself, with no wrapper arrow function. Saves 12 B over `(a,b)=>Math.imul(a,b)`. (`emulator/rv32i.js`, #23)

### The exact high word from a double
MULH, MULHSU and MULHU need bits 32 to 63 of a 64-bit product, which a double cannot hold. `Math.round((a*b - (Math.imul(a,b)>>>0)) / 2**32)` subtracts the exact low word first: the rounding error is under 2^-21, so rounding gives the exact answer. No BigInt (an allocation per call, larger). One helper serves all three ops. (#23)

### A wrapper that makes an operation unsigned
`op => (a,b) => op(a>>>0, b>>>0)` builds MULHU, DIVU and REMU from MULH, DIV and REM. Saves 35 B over three hand-written unsigned variants. (#23)

### Let the register store truncate and wrap
The registers are an `Int32Array`, so storing a double applies ToInt32: division truncates toward zero and `0x80000000 / -1` wraps to `0x80000000` with no overflow check and no `| 0` (which would cost 4 B). (#23)

### One comparison folds in the new legality rule
`funct7 > !!isOp` accepts funct7 0x01 for OP only; the table index comes from the opcode and funct7 bits. Saves 5 B over a separate "is M" flag. Declaring the helpers in the same `const` as the table saved 6 B more. Total for the eight M instructions: 179 B minified. (#23)

### Atomic ops from the same ALU table
The nine AMO operations need no code of their own: ADD, XOR, OR and AND are the existing entries, and MIN, MAX, MINU, MAXU are the SLT and SLTU entries plus one flip bit that picks which operand to keep. A packed constant `0x33227640 >> funct5 & 15` holds the table index for all nine ops, so there is no switch. (#24)

### "No reservation" is an unset property
The LR/SC reservation lives in `cpu.r`. A fresh CPU has it `undefined`, which never equals an address, so the constructor does not change and "no reservation" needs no code. SC writes its result and clears the reservation in one assignment (`cpu.r = cpu.r !== a || bus.go(a, 4, b)`, where `true` stores as 1 and `undefined` as 0). Cost: it relies on a RAM store returning nothing. (#24)

### Spare parameters as local variables
Handlers take trailing default parameters instead of `const` locals: `(cpu, word, regs = cpu.regs, bus = cpu.bus, funct5 = word >>> 27, a = regs[word >> 15 & 31], ...) =>`. That drops `{`, `const`, `;` and `}` and makes the body one expression; later defaults can use earlier ones. It is safe only because `step()` always calls a handler with exactly two arguments, so a third argument from any caller would silently replace a local. The AMO handler saved 18 B this way (and 10 B more by being registered inline instead of as a named `const`), then `arith`, `memory` and `jump` saved 9, 9 and 15 B. (#24)

### Legality as the first arm of the result ternary
`X && illegal(cpu, word); regs[rd] = V` becomes `regs[rd] = X ? illegal(cpu, word) : V`. `?:` binds looser than `||` and `&&`, so a bare chain of tests needs no parentheses, and because `illegal` throws, neither the store nor anything on the right (Bus calls included) runs. Saves the `&&`, the `;` and the repeated statement, 11 B in the AMO handler. Cost: comments sit between ternary arms. In `jump` an `if/else if` became a chained ternary. (#24)

### The legal funct5 set in one test
`funct5 > 3 && funct5 & 3` rejects every reserved AMO encoding: only 0 to 3 and the values with both low bits clear are legal. (#24) Total for the A extension: 259 B minified.

### The CSR file is a typed array indexed by CSR number
`cpu.c = new Int32Array(4096)` needs no mapping from CSR number to storage, and `misa`'s reset value is one indexed assignment. Which CSRs exist is one object keyed by number whose values are the write masks, so "implemented" and "write mask" are the same lookup. (#25)

### WARL for every CSR in one expression
`old ^ change & mask` stores the new value only in the bits the mask allows and leaves every other bit alone, for every CSR. `change` is the bits an op flips (RW `src ^ old`, RS `src & ~old`, RC `old & src`); it is 4 B shorter than `old & ~mask | new & mask` and reads the mask once. A read-only CSR has no mask entry, so `& undefined` is 0 and it stores itself. (#25)

### Read-only from the CSR number, "no write" from the field
Bits 11:10 of a CSR number are 3 for the read-only ones, so `n > 3071` replaces a per-CSR flag. Whether an instruction writes is decided from the rs1 *field* (and CSRRW), not the register value, so `csrr` needs no special case. Total for Zicsr and the CSR file: 276 B minified. (#25)

### A trap is a thrown number, caught once
Handlers already throw before writing, so a trap needs no return codes: `illegal` throws the cause number, ECALL throws `8 + p`, and one `catch` in `step()` is the only trap-entry code. Bus faults arrive as `MemoryAccessError` and are recognised by `e.kind` (no import, about 35 B less than `instanceof`). An unregistered opcode is `throw 2`. Anything else rethrows, so host bugs are never hidden as guest traps. (`emulator/cpu.js`, #26)

### One mtval write for every cause
`mtval = e.address`: for a thrown number the property is `undefined`, which an `Int32Array` store turns into 0, so illegal instructions, ECALL and EBREAK need no case. A fetch fault is the memory fault whose address equals pc. (#26)

### Interrupts through the same door
The interrupt check is a `throw` of the cause at the start of `step()`, so it reuses trap entry (about 70 B instead of a second routine). "No reservation" after a trap is `cpu.r = c`, any non-number, shorter than a dedicated sentinel. (#26)

### MRET reuses the jump rule, MPP by XOR
MRET sets `pc = mepc - 4` like every jump. MPP only holds 0 or 3, so a CSR write to mstatus is fixed by XOR-ing bit 11 with `(v >> 1 ^ v) & 2048` inside the store expression, 4 B less than a separate step. Total for traps, interrupts and U-mode: 126 B minified. (#26)

### A device as one expression
The CLINT (`emulator/clint.js`, 150 B minified) keeps its registers in a plain object keyed by `offset % 3` (offsets 0, 0x4000, 0x4004 become 0, 1, 2), so a store needs no decode and an unwritten mtimecmp sums to NaN, which never fires, with no reset code. mtime is one double, so a tick has no carry and the Bus's own mask turns it into two words (`t` and `t / 2**32`). A store recomputes by calling `tick(0)`, and the device writes mip in one assignment. The cost is that out-of-spec stores alias a register (documented in the header). Using a method for `store` rather than an arrow keeps it returning nothing, which SC.W needs. (#27)

### The UART is two methods and one kept register
The UART (`emulator/uart.js`, 105 B minified) holds no register file: only LCR is kept, as a third factory parameter (closure state for free, about 11 B less than a body with `let`). The host owns both directions: output is one callback, input is the host's own array. An empty `shift()` gives undefined, which the Bus mask turns into 0, and the data-ready bit is `0 in rx` (4 B shorter than `rx.length > 0`; valid because the host only pushes and the device only shifts, so `rx` has no holes). A THR store is dropped while the divisor latch is open by one test, `offset | lcr & 128`. No interrupt line, so no IER or IIR state: the guest polls. Cost: wider-than-byte and out-of-range accesses are unspecified (documented in the header). (#28)

### Two exact values as chained subtractions
The syscon (`emulator/syscon.js`, 73 B minified) has no state: `load(){}` returns undefined, which the Bus mask turns into 0 (also exactly what regmap's read-before-write needs), and the raw stored value is the reason, so the device carries no strings or exit codes. The two-value match is `v - 0x5555 && v - 0x7777 || stop(v)`: a difference is 0 only on an exact match, and `a && b || call` is 1 B shorter than `v == a | v == b && call` (74 B). The same `x || call` shape is in the UART's THR test. No offset or width decode: Linux makes one 32-bit store at offset 0, and an `sb` can never match. (#29)

### A disassembler is one table and one template language
`emulator/disasm.js` is 1,337 B minified (898 B gzipped). It was estimated at ~1,050 B; the overrun came from the per-family special cases (AMO names and suffixes, the exact SYSTEM words, CSR immediate forms, OP-IMM's `i`). What kept it there:
- One string table with a `|`-separated entry per `opcode >> 2`: operand template first, then the names in key order. A reserved encoding is an empty or missing name slot, so it prints `.word` with no legality code.
- Bit 5 of the opcode is flipped by `op ^ 35` before indexing, so the 21 entries pack with no gaps; a word whose low bits are not 11 gives a fractional index and finds nothing (about -12 B together).
- Templates use digits 0-9 for operands, expanded by one `replace` (-28 B against letters).
- Names built from names: OP-IMM is OP's list plus `i` (`sltu` to `sltiu` by `/u?$/`), CSR immediates add `i`, AMO is `amo` + name + `.w` + suffix. CSR names live in the register string without their leading `m`.
- One hex formatter and one `word >> 20` for every immediate; FENCE sets from one `[4, 8].map`.
- Locals as spare default parameters (as in `rv32i.js`), so the function is one expression. Cost: calling it with a third argument corrupts decoding (`words.map(disasm)` is wrong); callers pass exactly `(word, pc)`.
Tried and rejected: template literal with newline separators (+20 B, terser escapes them), a separate OP-IMM name list (+30), generated register names, regex or `indexOf` CSR lookup, `m` stored in the CSR strings (+2 to +3). Cut-first if the inspector budget ever needs it: CSR names (about 100 B), which then print as hex. (#30)

### Tracing for 88 B: two loops, one hook, no stop mode
`cpu.run(n, f)` and the trap hook `cpu.t(cause, pc)` grew `cpu.js` by 88 B minified (653 to 741; 39 B gzipped). (#31)
- Two loops chosen once per batch: `if (f) while (n-- && !f()) this.step(); else while (n--) this.step();`. The fast loop is the old caller loop moved inside `run`, with no per-instruction test, so the 2% hot-loop rule holds. One loop with `f?.()` would be about 25 B smaller but puts a test in every step.
- Run-until-trap has no code of its own: the hook sets a flag and the trace callback returns it (0 B). A dedicated mode or a `step()` return value would cost about 20 B and change `step()`.
- `n--` as the counter: `Infinity - 1` is `Infinity`, so `run(Infinity, f)` runs until stopped for free. Cost: a negative or fractional `n` never ends.
- The hook is an unset property called with `?.`, so no constructor change; it reads the cause back from the CSR array, so no extra local.
- `f` gets no arguments; the consumer holds the cpu (-4 B against `f(cpu)`).

### The terminal in 298 B: one `forEach`, one ternary chain (#36)
`web/term.js` is 298 B minified (234 gzipped); `web/template.html` is 289 B raw. The model is one function whose state is spare default parameters (`lines, row, col, esc`), so callers must call `term()` with no arguments.
- CR, BS and TAB are one subtraction: `col -= byte==13 ? col : byte==8 ? col>0 : byte==9 && col%8-8`. Any other control byte subtracts `false` (0), so "ignore other C0" costs nothing. Beat `(c|7)+1` and `c+8&-8`.
- `++col` inside the right-hand `slice` does the col+1 step and skips the replaced character in one go.
- Escape state in one variable: 0 text, 2 just after ESC (then `esc = byte==91`), `true` inside a CSI; a CSI ends at the first byte `> 63`. Saved 3 B over `esc = byte==91 && 2`.
- `J` is `lines.splice(row, 1e9, lines[row].slice(0, col))`: cut the line and drop everything below in one call.
- Scrollback: `lines[++row] ??= ''` then `1e3 in lines && lines.shift(row--)`; `shift` ignores its argument, which saves 3 B.
- `bytes.forEach` instead of `for...of`: about 6 B, at the cost of accepting only arrays and typed arrays.
- Page: `color-scheme:dark` for a dark canvas and light text is 9 B shorter than `background` plus `color`; `join` as a tagged template; `scrollTop = 1e9` relies on the browser clamping to the end; no explanatory comments in the page (they go in `web/README.md`: the page measure is raw bytes).
Costs: the ternary chain is dense (every trick has a comment); unspecified bytes (0x7F to 0xFF, parameters on H and J) behave however the cheapest code does.

### The run loop in 572 B: spare parameters and chained comparisons (#37)
`web/loop.js` is 572 B minified (421 gzipped); the template grew from 289 to 484 B raw; the emulator additions are +21 B (WFI flag +5, CLINT `r` +8, `timer` in `machine()` +8).
- State lives in spare parameters of `loop` (`s`, `id`, the cpu and timer aliases, `go`), so callers must pass exactly the documented arguments. `send` keeps its loop variable as a spare parameter too, so the template can write `s(k, e.preventDefault())` (-2 B).
- The batch test is one chained comparison: `now() - t < 20 > (m.stopped | c.w)`. `stopped | w` is 0 or at least 1 and only `true > 0` holds, so it replaces `!m.stopped && !c.w && ...` (-2 B). It relies on `stopped` and `w` being numbers.
- `/v/i.test(k)` unanchored (-2 B): no mapped key name contains a v. The flags are combined with bitwise `|` and `&` (-2 B).
- WFI sets `cpu.w` and the loop reads it once per 1024-step sub-batch; the idle sleep is the CLINT's own `mtimecmp - mtime` (`timer.r`), computed inside the existing MTIP test, so it costs 8 B and the hot loop is unchanged.
- The Ctrl guard is one ternary: `e.ctrlKey > e.altKey ? k > "?" && char : k` (+8 B), and AltGr still types.
Costs: spare parameters and numeric-typed flags are load-bearing, and the page-global `k` in the template (+1 B to make it local) can clash with inlined code in #38.

### Run controls in 73 B (#39)
Two keys in the existing handler, nothing else.
- `m.h^=1` as a toggle (undefined^1 is 1), then `||s('')` to resume only when the result is 0.
- `o.splice(m.run(m.h=1))`: pause, run one step and flush in one expression, relying on `run()` returning undefined and `splice(undefined)` emptying the array.
- Measured and equal (1,541): the F-key branch after the key path, an extra `c=e.key` local, reading `e.key` twice. A `c<'F8'|c>'F9'` chain was 1,546.
- The zoom fix `!k||s(...)` costs 1 B; making `key()` return 0 also costs 1 B and would block AltGr characters below "@" on some layouts if folded into its first test.

### The CPU panel in 225 B (#40)
- One callback does the layout: `h=(v,i)=>(i%8?' ':'\n')+hex(v).slice(2)` is passed straight to `map`; the index is undefined when called as `h(pc)`, which yields the leading newline for line 1 too (-19 B against a helper plus a wrapping map).
- `a=c.pc` as a spare parameter (-5 B); the fault guard is a range test `a>>>26^32` (shorter than try/catch); CSR numbers as offsets from 768.
- `show(o,...)` instead of `show([],...)` on F8 (-1 B), valid because `o` is empty there.
- Measured and not smaller: `' \n'[+!(i%8)]`, a literal `[768,...]` list, subarray or string CSR tables, folding priv into the map.

### The memory view in 473 B (#41)
- One concatenation, one join: `P()` returns an array and the map and view are `.concat`ed before a single `.join` (separate joins +6 B).
- The key arm is an object lookup built only while held: `m.h&&c in(n={...})` (`in` binds tighter than `&&`). F2 is `n` itself, still undefined while the table is built, so `??` falls through to `parseInt(prompt(),16)||B`.
- `i` (the image) is reused to hold a1 once `machine()` is done with it; the base is `B=2**31`.
- `r+j^1<<31` as the RAM index: ToInt32 does the wrap, so out-of-RAM is just undefined (no bounds check).
- The ASCII filter `.replace(/[^ -~]/g,'.')` beats a range test inside the map (+1 to +3 B).
- Measured and not smaller: a ternary chain for the keys, a merged F9 and nav arm (+6), a named 16-entry array (+4), a cached `c=m.cpu` (costs 8, saves 8), `+('0x'+prompt())` (-8 B but rejects a 0x answer, which the spec requires).

### The boot timeline in 165 B (#42)
- Counts sit on the machine object (`m[0..3]`) instead of an array (-5 B); the loop callback is `t=>{for(show(t);C<4&&p.textContent.match(k[C]);)h[C++]=h.steps}` style: one `for` both searches and advances, and after the last stage the test is one comparison.
- String markers passed to `match` become RegExps for free (-3 B against `includes`); safe only while no marker has a regex special character.
- Measured and not smaller: `K[j]&&` (+1), a `.split` marker list (+1), `${k}` in the template (+2), the now line folded into the map (+4), `every`/`some` (+4/+6).

### The packer: where the bytes went (#38)
`tools/pack.js` builds one payload (DTB then image), compresses it once and inlines the emulator. The page costs: unpacker 175 B, template 486 B raw, emulator 4,134 B minified, whole script 5,402 B.
- Layout header: none. The DTB length is a literal in the unpacker (4 digits with the DTB first; 7 with the image first), and `machine()` already places both parts.
- Unpacker: `new Response(u8).body.pipeThrough(new DecompressionStream('gzip'))`, `Response.bytes()`, `slice`, unpadded base64 (`atob` accepts it). Floor: Chrome 132+, Firefox 128+, Safari 18+.
- Compressor choice is the biggest single lever so far: GNU `gzip -9n` beats Node zlib level 9 by 1.7% on the reference payload (-35.7 KB in the file).
- terser: `-c passes=3` saves 18 B over one pass (4 or 6 passes: nothing more); `ascii_only` costs 18 B (ESC and DEL escaped so every byte is printable ASCII); top-level mangling is safe because nothing outside the script names its variables.
- Measured and rejected: `--ecma 2020`, `unsafe`, `unsafe_math`, `pure_getters`, `passes=5`, `wrap_func_args=false` (0 B each); `unsafe_methods` (+20 B).
Costs: the build needs terser and GNU gzip in the image; the packer fails loudly on any import form other than `import { a, b } from './x.js';`.

### Context-mixing payload in place of xz (#77, version 3)
- Replaces xz + a 1,948 B LZMA2 decoder with a 2,841 B CM decoder: stream 359,902 -> 298,415 B, file -61,042 B net. Cost: about 8 s decode and 42 MB of tables.
- One model source shared by encoder and decoder (no drift); integer-exact tables; a lead byte 0x01 keeps netcheck skipping the payload comment; the unpacker runs from a 99 ms timer so a static message paints first.
- Own JAL/AUIPC filter, bijective, with a raw fallback when it would not be.

## Habits

- Write the size estimate in the spec before any code; the reviewer treats bloat as a required fix, not a trim.
- Measure with comments and whitespace stripped, but remember it overstates the real minified size because names are still long.
- Count when a shared helper pays off: a one-use or two-use helper often costs more than it saves.

## Build and image

Entries for the kernel, compression and packing go in [SIZE.md](SIZE.md) as they land; the format here is the same: what, where, bytes saved, cost.

### Shell (#54)
- End main with `exit(0)` instead of `return 0`: main then needs no epilogue (-52 B).
- Tried and not smaller: forcing helpers out of line (+28 B), ternary separator in echo (+32 B), three writes for `[exit N]` (+8 B), `noreturn` on main (0 B).
- Under `-mno-relax` each call is 8 B, so about 20 B per `put`; code size is dominated by call sites.

### Tools (#55)
- `fail` writes its fixed text as one counted write, so each program has one `put` call and gcc inlines it: -56 to -100 B per tool.
- ls finds a name end with its own loop and turns the NUL into a newline so one write prints the line; no-operand case is `*argv-- = "."`.
- The flat layout pads .text to a 32 B step before .data, so a one-instruction saving only shows when it crosses a step.
- Not smaller: `exit(r)` instead of `return r` once main is a leaf (0 to +32 B).
- No `close` calls: the shell passes at most 511 operands.

### Pipes and redirection (#56)
- Restores of fds 0 and 1 go through the same `mv` helper as the moves, and `mv` skips the close for fds 10 and 11: -76 B text (-96 B file). It keeps `dup3` at three call sites; with five, gcc -Os outlined it as `dup3.isra.0`, which costs a function plus its eh_frame entry.
- One shared literal `"< >>"` for all three operators, indexed by `c - '<'`: -4 B.
- Not smaller: always_inline on `mv`, `noreturn` on main, merging the target flag into the word flag (+4), testing operators in their own branch first (+8), the three spellings of the openat flags (identical code).
- `#pragma GCC optimize("no-asynchronous-unwind-tables")` does nothing per function; the 152 B .eh_frame of sh stays a flatcc.sh candidate (see size-candidates.md).

### Version 2: no printk (#81)
- `CONFIG_PRINTK` off removes the message strings, the log ring, vsprintf share and the boot log: -34,143 B in the file (Image -111,520 B raw). The 8250 console still registers, so `/dev/console` and the shell work; the cost is a silent failed boot.
- `INIT_STACK_NONE` instead of the default `INIT_STACK_ALL_ZERO` drops the stack zero-fill code: -3,201 B. Fine for a guest that runs only our own programs.
- Removing a program from the archive can save less than its size: `dmesg` freed 512 B of archive but only 107 B in the file, because the freed bytes became alignment padding in the Image.
