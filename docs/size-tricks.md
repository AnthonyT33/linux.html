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

## Habits

- Write the size estimate in the spec before any code; the reviewer treats bloat as a required fix, not a trim.
- Measure with comments and whitespace stripped, but remember it overstates the real minified size because names are still long.
- Count when a shared helper pays off: a one-use or two-use helper often costs more than it saves.

## Build and image

Entries for the kernel, compression and packing go in [SIZE.md](SIZE.md) as they land; the format here is the same: what, where, bytes saved, cost.
