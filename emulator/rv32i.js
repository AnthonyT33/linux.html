// RV32I, the whole base integer set: LUI, AUIPC, OP-IMM (0x13) and OP (0x33),
// the loads (LOAD 0x03) and stores (STORE 0x23), control flow: the
// conditional branches (BRANCH 0x63), JALR (0x67) and JAL (0x6F), and the
// system instructions: FENCE and FENCE.I (MISC-MEM 0x0F), ECALL, EBREAK,
// WFI and MRET (SYSTEM 0x73). Plus the M extension: MUL, MULH, MULHSU, MULHU, DIV, DIVU,
// REM and REMU, which are OP words with funct7 0x01, the A extension's
// word ops: LR.W, SC.W and the nine AMOs (AMO 0x2F), and Zicsr: CSRRW, CSRRS,
// CSRRC and their immediate forms CSRRWI, CSRRSI, CSRRCI (SYSTEM 0x73).
//
// Every instruction is one 32-bit word; the low 7 bits (the opcode) pick the
// handler in cpu.js. The rest of the word is laid out by format:
//
//   R-type  funct7[31:25] rs2[24:20] rs1[19:15] funct3[14:12] rd[11:7]  opcode   (OP)
//   I-type  imm[31:20]               rs1[19:15] funct3[14:12] rd[11:7]  opcode   (OP-IMM, LOAD, JALR)
//   S-type  imm[31:25]    rs2[24:20] rs1[19:15] funct3[14:12] imm[11:7] opcode   (STORE)
//   B-type  imm[12|10:5]  rs2[24:20] rs1[19:15] funct3[14:12] imm[4:1|11] opcode (BRANCH)
//   U-type  imm[31:12]                                        rd[11:7]  opcode   (LUI, AUIPC)
//   J-type  imm[20|10:1|11|19:12]                             rd[11:7]  opcode   (JAL)
//
// The fields sit at the same place in every format, so one decode serves all:
// rd is the destination, rs1/rs2 the sources, funct3 the operation. A store
// has no rd, so its 12-bit offset is split: imm[4:0] goes where rd would be
// and imm[11:5] where funct7 would be. That keeps rs1, rs2 and funct3 in
// their usual places, so the hardware reads register numbers before it knows
// the format. Bit 30 (in funct7) turns ADD into SUB and SRL into SRA; the
// other funct7 bits must be zero in OP (where 0x01 alone selects an M op),
// and in the shift-immediates, whose imm[11:5] is a funct7.
//
// Loads and stores: memory is little-endian (the lowest address holds the
// least significant byte), which the Bus handles. LB and LH sign-extend the
// value they read (byte 0x80 becomes -128), LBU and LHU zero-extend it (0x80
// stays 128). Misaligned addresses are allowed and behave like aligned ones,
// which the ISA permits; they never trap.
//
// Sign extension: the I immediate is a signed 12-bit number, so its top bit
// (bit 31 of the word) fills everything above it. The handler gets the word
// unsigned, and `word >> 20` converts it to int32 first, so the arithmetic
// shift does the sign extension for free: 0xFFF becomes -1, 0x800 -2048.
//
// Two's complement compares: registers are int32, so `<` is the signed SLT.
// SLTU needs the same bits read as unsigned, which `>>> 0` does on both sides,
// so 0x80000000 is the smallest signed value but above 0x7FFFFFFF unsigned.
//
// Results are stored straight into the Int32Array registers, which wraps
// add/sub modulo 2**32 and turns compare booleans into 1/0, and JS shifts use
// only the low 5 bits of the amount, so no masking or normalising is needed.
//
// Multiply: MUL is the low 32 bits of the product, the same signed or not,
// which Math.imul gives exactly. MULH, MULHSU and MULHU want the high 32 bits,
// with both sources signed, rs1 signed and rs2 unsigned, or both unsigned
// (`>>> 0`). One helper computes hi = round((a * b - lo) / 2**32), with lo the
// exact low word from Math.imul read unsigned. The product is below 2**64, so
// the double a * b is off by at most 2**10 and the subtraction adds at most
// 2**10 more; after the exact divide the result is within 2**-21 of hi, and
// rounding gives it exactly. BigInt would allocate on every call.
//
// Divide: DIV and REM are signed, DIVU and REMU unsigned (`>>> 0` on both
// sources). They use the plain double quotient a / b and JS `%`, and need no
// `| 0`: the register store's ToInt32 truncates toward zero, which is the
// rounding RISC-V wants, and a double quotient of two 32-bit values never
// rounds across an integer. `%` already takes the dividend's sign. Division
// never traps, because the ISA leaves the zero test to software (one branch
// there): x / 0 gives -1 (all ones) for DIV and DIVU, and the dividend for REM
// and REMU. The one overflow, 0x80000000 / -1, is 2**31 as a double, which
// ToInt32 wraps to 0x80000000; its remainder is -0, stored as 0. So zero is
// the only special case.
//
// Branches and jumps: B and J immediates are offsets from this instruction's
// address (pc-relative), always even, because instructions are at least
// 2-aligned, so bit 0 is not stored and the range doubles: +-4 KiB for a
// branch, +-1 MiB for JAL. Their bits look shuffled, but the sign is always
// bit 31 and most bits sit where S (B-type) or I (J-type) keeps them, so the
// hardware's immediate selection needs few multiplexers. JAL rd,off and
// JALR rd,imm(rs1) store the return address pc + 4 in rd: `jal ra,f` is a
// call, `jalr x0,0(ra)` the return, and `jal x0,off` the plain jump `j`.
// JALR clears bit 0 of rs1 + imm, which keeps targets 2-aligned and lets
// software keep a tag in the low bit of a function pointer. It reads rs1
// before writing rd, so rd == rs1 works. Targets and links wrap mod 2**32.
//
// Targets are not checked for alignment: an address outside memory faults on
// the next fetch (cause 1, mepc the target), and a 2-aligned one in RAM just
// runs, which the C extension (Milestone 7) makes legal anyway.
//
// A taken jump sets cpu.pc = target - 4, and the `pc + 4 >>> 0` that step()
// runs after every handler completes it and keeps pc unsigned, so step()
// needs no "pc was changed" flag. cpu.pc holds the unfinished value only for
// the rest of the handler, where nothing reads it.
//
// FENCE orders this hart's memory accesses as other harts and devices see
// them, and FENCE.I makes earlier stores visible to instruction fetch. There
// is one hart, every load and store completes in program order before the
// next instruction starts, and every step() fetches through the Bus with no
// decoded-instruction cache, so there is nothing to order or flush: both are
// no-ops and only pc moves. Their unused rd/rs1 fields, FENCE's fm/pred/succ
// bits and FENCE.I's immediate are ignored, as the manual requires of a base
// implementation (so FENCE.TSO and PAUSE are plain fences). Caveat: if a
// later speed slice adds a decode cache, FENCE.I must flush it.
//
// ECALL and EBREAK are requests to the execution environment. In Linux, a
// user program's ECALL is a system call that traps into the kernel; EBREAK is
// the debugger breakpoint. Both trap (see cpu.js): ECALL with cause 8 + p
// (8 from U, 11 from M), EBREAK with 3. WFI waits for an interrupt, and a
// no-op is a legal wait: step() checks interrupts before every fetch anyway.
// It also sets cpu.w (truthy), a hint for the host that the guest is idle.
// There is no TW bit and no S-mode, so WFI is legal in U too. MRET returns
// from a trap: p = MPP, MIE = MPIE, MPIE = 1, MPP = 0 (other mstatus bits
// kept), pc = mepc; in U it is illegal. Of the SYSTEM words with funct3 0 or
// 4, only those four exact words are legal: SRET, URET, SFENCE.VMA, funct3
// 4 (reserved) and any stray rd or rs1 bit are illegal.
//
// Privilege is cpu.p: 3 for M, 0 for U. A CSR number's bits 9:8 give the
// lowest mode that may touch it, and every implemented CSR is M-level (3),
// so the rule "bits 9:8 above p is illegal" is the same as "every Zicsr word
// in U is illegal", which is the form the code tests. The field rule must
// replace it once a U-level CSR (a counter) exists.
//
// CSRs (control and status registers) are 32-bit machine registers outside
// the 32 general ones, named by a 12-bit number in word bits 31:20. A Zicsr
// instruction reads the old value into rd and writes a new one: CSRRW
// writes src, CSRRS old | src, CSRRC old & ~src. src is register rs1, or for
// the I forms (funct3 bit 2) the 5-bit rs1 field itself, zero-extended. src
// and old are read before anything is written, so rd == rs1 works.
//
// The CSR file is cpu.c, an Int32Array(4096) indexed by CSR number, one per
// Cpu, created by the Cpu constructor. A typed array needs no name-to-slot
// mapping, and the short name matters because property names survive
// minification. Host code (trap entry, MRET and devices) writes cpu.c
// directly, without masks; only CSR instructions apply them. The
// implemented CSRs, machine mode only:
//
//   mstatus  0x300  mask 0x1888 (MIE bit 3, MPIE 7, MPP 12:11)
//   misa     0x301  mask 0, reads 0x40101101: MXL 1 (RV32) in bits 31:30,
//                   and the extension letters A (bit 0), I (8), M (12)
//                   and U (20)
//   mie      0x304  mask 0x888 (MSIE, MTIE, MEIE)
//   mtvec    0x305  mask 0xFFFFFFFC: direct mode only, so the mode bits read 0
//   mscratch 0x340, mcause 0x342, mtval 0x343  mask 0xFFFFFFFF
//   mepc     0x341  mask 0xFFFFFFFC (instructions are 4-aligned until the C
//                   extension, which makes it 0xFFFFFFFE)
//   mip      0x344  mask 0: only devices set its bits
//   mvendorid, marchid, mimpid, mhartid  0xF11 to 0xF14, read-only, all 0
//
// Any other number is illegal, reads included. There is no S-mode (the
// kernel runs in M-mode with no MMU), so satp, medeleg, mideleg and the S
// CSRs are absent, as the privileged spec requires without S. There are no
// counters (cycle, time, instret, mcycle, minstret): M-mode Linux reads time
// from the CLINT's memory-mapped mtime, and a counter is a live count, not
// storage, so it costs code; a later slice adds one if the boot needs it.
//
// The stored value is old & ~mask | new & mask: the bits the mask allows
// take the new value and every other bit keeps its own, so a device's mip
// bit or an unwritable mstatus bit survives a guest write. That one rule is
// the WARL ("write any, read legal") behaviour for every CSR. The code uses
// the equal form old ^ change & mask, where change is the bits the op would
// flip: RW src ^ old, RS src & ~old, RC old & src (shorter, one mask read).
//
// MPP is WARL too, with legal values 0 (U) and 3 (M): after any guest write
// to mstatus, bit 11 takes bit 12's value, so 1 reads as 0 and 2 as 3. Trap
// entry and MRET only ever write legal values, so they need no fix-up.
//
// CSRRS and CSRRC (and their I forms) with an rs1 *field* of 0 do not write,
// even when another register or immediate holds 0; CSRRW(I) always writes.
// That is how `csrr` reads a read-only CSR, those whose number has bits
// 11:10 = 3, without a fault, and a write to one is illegal. Every legal
// step still stores, because a no-write form changes no bit (src is 0): the rule only decides legality. The legality test
// comes first, so an illegal word changes no register, CSR or pc.
//
// Atomics: an AMO word is R-type with funct3 2 (a 32-bit word), and
// funct5 (bits 31:27) picks the op:
//
//   00010 LR    00011 SC    00001 SWAP  00000 ADD
//   00100 XOR   01100 AND   01000 OR
//   10000 MIN   10100 MAX   11000 MINU  11100 MAXU
//
// Every other funct5 is reserved: the legal ones are 0 to 3 and the
// multiples of 4. An AMO loads the word m at rs1, stores op(m, rs2) there
// and writes the old m to rd, all in one step, so no other access can come
// in between. ADD, XOR, OR and AND are the alu entries; MIN, MAX, MINU and
// MAXU pick m or rs2 with the SLT and SLTU entries. The Bus returns the load
// unsigned, so m is made int32 (`| 0`) first, or MIN and MAX would compare
// 0x80000001 as a large positive number.
//
// LR loads m and reserves its address; SC stores rs2 only if that exact
// address is still reserved (the smallest reservation set the ISA allows),
// writes 0 to rd on success and 1 on failure, and clears the reservation
// either way, so a lost race makes the guest's LR/SC loop retry. The
// reservation is the property cpu.r, one per Cpu: the address as an int32,
// or "none", which is any value no int32 is === to. A fresh Cpu has none
// (undefined), and SC leaves its own result there, true (failed) or the
// store's undefined (succeeded): none either way. Trap entry also sets none
// (see cpu.js), so a handler's SC can never pair with an LR from before the
// trap; the privileged spec does not require it, and Linux also clears it
// itself (a dummy SC on exception return). Ordinary stores and AMOs neither
// set nor break a reservation, which the ISA allows on one hart, and a
// failing SC does not touch the Bus.
//
// aq and rl (bits 26 and 25) ask for acquire/release ordering against other
// harts and devices. One hart completes every access in program order, so
// they are ignored, like FENCE.
//
// Two deviations from the A spec, both kept because Linux's atomics are
// aligned and never fault (fixing both costs about 30 B): a misaligned AMO
// runs like an aligned one, where the spec wants a trap without Zam, and an
// AMO whose read faults reports a load fault (5) where spike reports a
// store fault (7).

// Shared by every handler that rejects reserved encodings: a call in a `&&`
// chain is shorter than an `if` with its own throw at each site. It throws
// a trap cause for step() to catch (see cpu.js): 2, illegal instruction, by
// default; ECALL and EBREAK pass their own.
const illegal = (cause = 2) => { throw cause; },
  // The write mask of each writable CSR (see the header); a key's presence
  // means implemented. The read-only ones are a range test in the handler,
  // shorter than four more keys.
  csrMasks = { 0x300: 0x1888, 0x301: 0, 0x304: 0x888, 0x305: -4, 0x340: -1, 0x341: -4, 0x342: -1, 0x343: -1, 0x344: 0 };

// The M helpers (see the header): the high word of a product, an op with
// both operands read unsigned, and the division pair with their x / 0 results.
const high = (a, b) => Math.round((a * b - (Math.imul(a, b) >>> 0)) / 2 ** 32),
  unsigned = op => (a, b) => op(a >>> 0, b >>> 0),
  div = (a, b) => b ? a / b : -1,
  rem = (a, b) => b ? a % b : a,
  // Indexed by funct3, plus 8 for the M ops; `sub` is bit 30 where it
  // selects SUB or SRA. MUL is Math.imul itself.
  alu = [
    (a, b, sub) => sub ? a - b : a + b,
    (a, b) => a << b,
    (a, b) => a < b,
    (a, b) => a >>> 0 < b >>> 0,
    (a, b) => a ^ b,
    (a, b, sub) => sub ? a >> b : a >>> b,
    (a, b) => a | b,
    (a, b) => a & b,
    Math.imul,
    high,
    (a, b) => high(a, b >>> 0),
    unsigned(high),
    div,
    unsigned(div),
    rem,
    unsigned(rem),
  ];

// One handler for OP and OP-IMM: opcode bit 5 is set only for OP (0x33), and
// the two differ just in operand b and which funct3 values have a funct7.
// Its locals are default parameters, like the AMO handler's (step() passes
// exactly two arguments), so the body is one expression.
const arith = (cpu, word, regs = cpu.regs, funct3 = word >> 12 & 7, funct7 = word >>> 25, isOp = word & 32) =>
  // Every OP word, and the OP-IMM shifts (funct3 1 and 5), carry a funct7.
  // It may be 0, or 1 in OP (the M ops), and above that only 0x20, for
  // funct3 0 (SUB) and 5 (SRA/SRAI), the two values where `funct3 % 5` is 0.
  // So 0x21 is illegal, and SLLI with 0x20 falls out of the same rule.
  // The check is the first test of the rd write, and illegal throws before
  // the store, so an illegal word changes nothing.
  // `funct7 % 2 * isOp / 4` is 8 for an OP word with funct7 bit 0 set,
  // which the check leaves only for 0x01, and 0 in OP-IMM, where those bits
  // are immediate. In OP-IMM funct3 0 (ADDI), bit 30 is not SUB either.
  regs[word >> 7 & 31] = (isOp || funct3 % 4 == 1) && funct7 > !!isOp && (funct7 & 95 || funct3 % 5)
    ? illegal()
    : alu[funct3 | funct7 % 2 * isOp / 4](regs[word >> 15 & 31], isOp ? regs[word >> 20 & 31] : word >> 20, (isOp || funct3) && funct7);

// LUI (0x37) and AUIPC (0x17) differ only in opcode bit 5: AUIPC adds the
// address of this instruction, which cpu.pc still holds during the handler.
const upper = (cpu, word) => cpu.regs[word >> 7 & 31] = (word & -4096) + (word & 32 ? 0 : cpu.pc);

// One handler for LOAD (0x03) and STORE (0x23), told apart by opcode bit 5 as
// in arith. funct3 bits 1:0 give the width (1, 2 or 4 bytes) and, for loads,
// bit 2 means zero-extend (LBU, LHU) instead of sign-extend (LB, LH).
//
// The Bus does the rest: it wraps the address with `>>> 0`, assembles bytes
// little-endian, checks the whole range before touching anything (so a fault
// changes nothing), and takes any byte address, so misaligned accesses just
// work, as the RISC-V spec allows. A Bus fault becomes a load (5) or store
// (7) access-fault trap in step().
// A load into x0 still goes to the Bus, so it can still fault; step() then
// re-zeroes x0. The locals are default parameters, as in arith.
const memory = (cpu, word, regs = cpu.regs, funct3 = word >> 12 & 7, rd = word >> 7 & 31, isStore = word & 32,
  // Sign extension by a shift pair: JS uses the shift amount mod 32, so
  // -8 << funct3 is 24 for LB, 16 for LH and 0 for LW, and also 0 for LBU
  // and LHU (-128, -256), whose Bus value is already zero-extended.
  shift = -8 << funct3) =>
  // Bit funct3 (+ 8 for a store) of 0xf8c8 is set for the reserved encodings:
  // LOAD funct3 3, 6, 7 and STORE funct3 3 to 7. It is the first test of the
  // rd write, so an illegal word throws before the Bus call and never faults
  // on memory or writes it.
  // One Bus call for both, through bus.go, which takes the width as a number
  // where the named load8..store32 wrappers would need a six-way choice.
  // The S offset is the I offset (word >> 20, sign-extended) with its low
  // five bits, which hold rs2 in a store, replaced by the rd field.
  // Adding isStore (32) to a register index pushes it past the 32-entry
  // Int32Array, where a read gives undefined and a write is ignored: so a
  // load passes value undefined (go's "this is a load"), and a store's
  // result (undefined, shifted to 0) is dropped. rd is written only after
  // the Bus returns, so a faulting load leaves it alone.
  regs[rd | isStore] = 0xf8c8 >> funct3 + isStore / 4 & 1
    ? illegal()
    : cpu.bus.go(
      regs[word >> 15 & 31] + (isStore ? word >> 20 & -32 | rd : word >> 20),
      1 << (funct3 & 3),
      regs[word >> 20 & 31 | 32 - isStore]
    ) << shift >> shift;

// One handler for BRANCH (0x63), JALR (0x67) and JAL (0x6F): opcode bit 2 is
// set for the two that link, and bit 3 only for JAL. The locals are default
// parameters, as in arith.
//
// rs1 is read in the defaults, before the link write, so JALR with
// rd == rs1 jumps through the old value. For JAL these bits are immediate
// and `a` goes unused. `imm` is the sign-extended I immediate, the base of
// the B and J ones, and its low 5 bits are the rs2 field.
const jump = (cpu, word, regs = cpu.regs, funct3 = word >> 12 & 7, a = regs[word >> 15 & 31], imm = word >> 20) =>
  // Bit funct3 + 2 * (word & 12) of 0xfe0c is set for the reserved encodings:
  // BRANCH funct3 2 and 3 (bits 2, 3) and JALR funct3 1 to 7 (bits 9 to 15).
  // JAL lands on bits 24 to 31, all clear, as it has no funct3. Tested
  // first, so an illegal word throws before anything is written.
  0xfe0c >> funct3 + (word & 12) * 2 & 1
    ? illegal()
  // JAL and JALR: the link uses cpu.pc before it moves. The J immediate keeps
  // imm's sign (bits 20 up) and imm[10:1]; imm[19:12] are word bits 19:12 in
  // place, and imm[11] is word bit 20. `& -2` clears JALR's bit 0 and leaves
  // the always-even JAL target alone.
    : word & 4
    ? (regs[word >> 7 & 31] = cpu.pc + 4,
      cpu.pc = (word & 8 ? cpu.pc + (imm & -1046530 | word & 0xff000 | word >> 9 & 2048) : a + imm) - 4 & -2)
  // Branches. BEQ/BNE subtract (alu 0 with sub set), BLT/BGE and BLTU/BGEU
  // use SLT and SLTU (alu 2 and 3, at funct3 >> 1). `!` makes "equal" and
  // "not less" true, and bit funct3 of 0x52 flips that back for BNE, BLT and
  // BLTU. The B immediate is the S one (imm & -32 | word >> 7 & 31) with its
  // bit 0, B's imm[11], moved to bit 11, where S has a copy of the sign.
  // A branch not taken leaves pc alone, and step() adds the 4.
    : !alu[funct3 >> 1](a, regs[imm & 31], 1) ^ 0x52 >> funct3 & 1
      && (cpu.pc += (imm & -2080 | word >> 7 & 30 | word << 4 & 2048) - 4);

/** Registers the RV32IMA handlers on a Cpu. */
export const rv32i = cpu => {
  // OP-IMM 0x13 and OP 0x33 sit 4 below AUIPC 0x17 and LUI 0x37, and 16
  // above LOAD 0x03 and STORE 0x23.
  [0x13, 0x33].map(opcode => (cpu.register(opcode, arith), cpu.register(opcode + 4, upper), cpu.register(opcode - 16, memory)));
  // Listed rather than a stride loop, which would also claim the reserved 0x6B.
  [0x63, 0x67, 0x6f].map(opcode => cpu.register(opcode, jump));
  // MISC-MEM: FENCE and FENCE.I are funct3 0 and 1, the two values with
  // funct3 bits 2:1 clear, so the handler is only that legality check.
  cpu.register(0x0f, (cpu, word) => word >> 13 & 3 && illegal());
  // AMO (see the header). The locals are spare parameters, so the handler is
  // one expression: step() always calls it with exactly two arguments, so
  // the defaults always run, left to right, and a and b are read before rd is
  // written. m and r have no default and start undefined.
  cpu.register(0x2f, (cpu, word, m, r, regs = cpu.regs, bus = cpu.bus, funct5 = word >>> 27, a = regs[word >> 15 & 31], rs2 = word >> 20 & 31, b = regs[rs2]) =>
    // rd is written last: the register store happens after the right side.
    // Legality is its first test, so it runs before any Bus call, and
    // illegal throws before the write: funct3 2, a legal funct5, and rs2 0
    // for LR. (`?:` binds looser than `||`, so the whole chain is the test.)
    // SC (funct5 3) stores b only if the reservation is a; rd and cpu.r both
    // get true (1, failed) or the Bus store's undefined (0, succeeded), so
    // a device's store() must return nothing.
    // Everything else loads m first, so a fault there changes nothing. The
    // four bits of 0x33227640 from bit funct5 up are the alu index: 0 for
    // ADD (and the unused SWAP and LR), 4, 6 and 7 for XOR, OR and AND
    // (funct5 4, 8, 12), 2 (SLT) for MIN and MAX, 3 (SLTU) for MINU and MAXU.
    // The compare picks m for MIN and MINU when m is below b; funct5 bit 2
    // flips it for MAX and MAXU. Of the rest only SWAP has bit 0 set and
    // only LR bit 1, and LR reserves a instead of storing.
    regs[word >> 7 & 31] = word >> 12 & 7 ^ 2 || funct5 > 3 && funct5 & 3 || funct5 == 2 && rs2
      ? illegal()
      : funct5 - 3
      ? (r = alu[0x33227640 >> funct5 & 15](m = bus.go(a, 4) | 0, b),
        funct5 & 2 ? cpu.r = a : bus.go(a, 4, funct5 & 1 ? b : funct5 > 15 ? r ^ funct5 >> 2 & 1 ? m : b : r), m)
      : cpu.r = cpu.r !== a || bus.go(a, 4, b));
  // SYSTEM. funct3 1 to 3 and 5 to 7 (bits 1:0 nonzero) are Zicsr; funct3 is
  // left unmasked, since only its low bits are tested. The locals are spare
  // parameters, as in the AMO handler, so src and old are read before the
  // stores. n is the CSR number, s the rs1 field, and v starts undefined.
  cpu.register(0x73, (cpu, word, regs = cpu.regs, c = cpu.c, n = word >>> 20, s = word >> 15 & 31, funct3 = word >> 12,
    old = c[n], src = funct3 & 4 ? s : regs[s], v) =>
    // rd is 0 in the legal funct3 0 words, so the store is harmless there.
    regs[word >> 7 & 31] = funct3 & 3
      // Illegal: any Zicsr word in U (p 0), a number neither in the table
      // nor in 0xF11 to 0xF14, or a write to a read-only number (bits 11:10
      // = 3, so above 3071). A write is a nonzero rs1 field or CSRRW(I),
      // whose funct3 bit 1 is clear.
      ? !cpu.p || !(n in csrMasks) && n - 0xf11 >>> 0 > 3 || n > 3071 && s | ~funct3 & 2
        ? illegal()
        // A read-only CSR has no mask: `& undefined` is 0, so its no-write
        // form stores old unchanged. Then MPP is made legal in mstatus:
        // bit 11 takes bit 12's value.
        : (c[n] = (v = old ^ (funct3 & 2 ? funct3 & 1 ? old & src : src & ~old : src ^ old) & csrMasks[n])
          ^ (n == 0x300 && (v >> 1 ^ v) & 2048), old)
      // MRET, legal only in M (p 3 is truthy, 0 is not): p = MPP, MIE =
      // MPIE, MPIE = 1, MPP = 0, and the jump to mepc, which step()'s + 4
      // completes.
      : word == 0x30200073 && cpu.p
      ? (cpu.p = (v = c[0x300]) >> 11 & 3, c[0x300] = v & ~0x1888 | v >> 4 & 8 | 128, cpu.pc = c[0x341] - 4)
      // WFI sets cpu.w, so a host run loop can see the guest is idle and
      // sleep; nothing in emulator/ reads or clears it. The 1 also lands in
      // x0, which step() resets. Otherwise, once the opcode is
      // 0x73, `word >> 7 & -8193` is zero only for ECALL and EBREAK:
      // EBREAK's one extra bit, 20, lands on bit 13 and is masked out, and
      // `>>` makes a word with bit 31 set negative, never zero. Their causes
      // are 3 for EBREAK (word >> 20 is 1) and 8 + p for ECALL (8 from U, 11
      // from M); every other word is illegal.
      : word - 0x10500073 ? illegal(word >> 7 & -8193 ? 2 : word >> 20 ? 3 : 8 + cpu.p) : cpu.w = 1);
};
