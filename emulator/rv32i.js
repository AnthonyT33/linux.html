// RV32I, the whole base integer set: LUI, AUIPC, OP-IMM (0x13) and OP (0x33),
// the loads (LOAD 0x03) and stores (STORE 0x23), control flow: the
// conditional branches (BRANCH 0x63), JALR (0x67) and JAL (0x6F), and the
// system instructions: FENCE and FENCE.I (MISC-MEM 0x0F), ECALL and EBREAK
// (SYSTEM 0x73). Plus the M extension: MUL, MULH, MULHSU, MULHU, DIV, DIVU,
// REM and REMU, which are OP words with funct7 0x01.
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
// stays 128). Misaligned addresses are allowed and behave like aligned ones;
// Milestone 3 (traps) may revisit that.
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
// the next fetch, and a 2-aligned one in RAM just runs. Milestone 3 (traps)
// and Milestone 7 (C extension, where 2-aligned targets become legal) revisit
// that.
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
// the debugger breakpoint. Until traps exist (Milestone 3) the environment is
// a host hook: cpu.ecall(cpu, word), an optional property the host sets on
// the Cpu after rv32i(cpu). It runs with cpu.pc still on the instruction and
// the registers as they were; word (0x00000073 or 0x00100073, so word >> 20
// is 0 or 1) tells the two apart. If it returns, step() moves pc past the
// instruction as usual, or to `target` if the hook set pc = target - 4. If it
// throws, the error leaves step() unchanged and pc stays on the instruction.
// With no hook, both are illegal. Only those two exact SYSTEM words are
// legal: CSR instructions, MRET, SRET, WFI, SFENCE.VMA and any stray bit are
// rejected before the hook runs. See the SYSTEM handler for the Milestone 3
// seam.

import { IllegalInstructionError } from './cpu.js';

// Shared by every handler that rejects reserved encodings: a call in a `&&`
// chain is shorter than an `if` with its own throw at each site. It also has
// the handler signature, so it doubles as the "no ecall hook" default.
const illegal = (cpu, word) => { throw new IllegalInstructionError(cpu.pc, word); };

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
const arith = (cpu, word) => {
  const regs = cpu.regs, funct3 = word >> 12 & 7, funct7 = word >>> 25, isOp = word & 32;
  // Every OP word, and the OP-IMM shifts (funct3 1 and 5), carry a funct7.
  // It may be 0, or 1 in OP (the M ops), and above that only 0x20, for
  // funct3 0 (SUB) and 5 (SRA/SRAI), the two values where `funct3 % 5` is 0.
  // So 0x21 is illegal, and SLLI with 0x20 falls out of the same rule.
  // Checked before the write so an illegal word changes nothing.
  (isOp || funct3 % 4 == 1) && funct7 > !!isOp && (funct7 & 95 || funct3 % 5) && illegal(cpu, word);
  // `isOp >> 2 & funct7 << 3` is 8 for an OP word with funct7 bit 0 set,
  // which the check leaves only for 0x01, and 0 in OP-IMM, where those bits
  // are immediate. In OP-IMM funct3 0 (ADDI), bit 30 is not SUB either.
  regs[word >> 7 & 31] = alu[funct3 | isOp >> 2 & funct7 << 3](regs[word >> 15 & 31], isOp ? regs[word >> 20 & 31] : word >> 20, (isOp || funct3) && funct7);
};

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
// work. The RISC-V spec allows that; Milestone 3 (traps) may revisit it.
// A load into x0 still goes to the Bus, so it can still fault; step() then
// re-zeroes x0.
const memory = (cpu, word) => {
  const regs = cpu.regs, funct3 = word >> 12 & 7, rd = word >> 7 & 31, isStore = word & 32,
    // Sign extension by a shift pair: JS uses the shift amount mod 32, so
    // -8 << funct3 is 24 for LB, 16 for LH and 0 for LW, and also 0 for LBU
    // and LHU (-128, -256), whose Bus value is already zero-extended.
    shift = -8 << funct3;
  // Bit funct3 (+ 8 for a store) of 0xf8c8 is set for the reserved encodings:
  // LOAD funct3 3, 6, 7 and STORE funct3 3 to 7. Checked before the Bus call
  // so an illegal word never faults on memory or writes it.
  0xf8c8 >> funct3 + isStore / 4 & 1 && illegal(cpu, word);
  // One Bus call for both, through bus.go, which takes the width as a number
  // where the named load8..store32 wrappers would need a six-way choice.
  // The S offset is the I offset (word >> 20, sign-extended) with its low
  // five bits, which hold rs2 in a store, replaced by the rd field.
  // Adding isStore (32) to a register index pushes it past the 32-entry
  // Int32Array, where a read gives undefined and a write is ignored: so a
  // load passes value undefined (go's "this is a load"), and a store's
  // result (undefined, shifted to 0) is dropped. rd is written only after
  // the Bus returns, so a faulting load leaves it alone.
  regs[rd | isStore] = cpu.bus.go(
    regs[word >> 15 & 31] + (isStore ? word >> 20 & -32 | rd : word >> 20),
    1 << (funct3 & 3),
    regs[word >> 20 & 31 | 32 - isStore]
  ) << shift >> shift;
};

// One handler for BRANCH (0x63), JALR (0x67) and JAL (0x6F): opcode bit 2 is
// set for the two that link, and bit 3 only for JAL.
const jump = (cpu, word) => {
  // rs1 is read here, before the link write, so JALR with rd == rs1 jumps
  // through the old value. For JAL these bits are immediate and `a` goes
  // unused. `imm` is the sign-extended I immediate, the base of the B and J
  // ones, and its low 5 bits are the rs2 field.
  const regs = cpu.regs, funct3 = word >> 12 & 7, a = regs[word >> 15 & 31], imm = word >> 20;
  // Bit funct3 + 2 * (word & 12) of 0xfe0c is set for the reserved encodings:
  // BRANCH funct3 2 and 3 (bits 2, 3) and JALR funct3 1 to 7 (bits 9 to 15).
  // JAL lands on bits 24 to 31, all clear, as it has no funct3.
  0xfe0c >> funct3 + (word & 12) * 2 & 1 && illegal(cpu, word);
  // JAL and JALR: the link uses cpu.pc before it moves. The J immediate keeps
  // imm's sign (bits 20 up) and imm[10:1]; imm[19:12] are word bits 19:12 in
  // place, and imm[11] is word bit 20. `& -2` clears JALR's bit 0 and leaves
  // the always-even JAL target alone.
  if (word & 4)
    regs[word >> 7 & 31] = cpu.pc + 4,
    cpu.pc = (word & 8 ? cpu.pc + (imm & -1046530 | word & 0xff000 | word >> 9 & 2048) : a + imm) - 4 & -2;
  // Branches. BEQ/BNE subtract (alu 0 with sub set), BLT/BGE and BLTU/BGEU
  // use SLT and SLTU (alu 2 and 3, at funct3 >> 1). `!` makes "equal" and
  // "not less" true, and bit funct3 of 0x52 flips that back for BNE, BLT and
  // BLTU. The B immediate is the S one (imm & -32 | word >> 7 & 31) with its
  // bit 0, B's imm[11], moved to bit 11, where S has a copy of the sign.
  // A branch not taken leaves pc alone, and step() adds the 4.
  else if (!alu[funct3 >> 1](a, regs[imm & 31], 1) ^ 0x52 >> funct3 & 1)
    cpu.pc += (imm & -2080 | word >> 7 & 30 | word << 4 & 2048) - 4;
};

/** Registers the RV32IM handlers on a Cpu. */
export const rv32i = cpu => {
  // OP-IMM 0x13 and OP 0x33 sit 4 below AUIPC 0x17 and LUI 0x37, and 16
  // above LOAD 0x03 and STORE 0x23.
  [0x13, 0x33].map(opcode => (cpu.register(opcode, arith), cpu.register(opcode + 4, upper), cpu.register(opcode - 16, memory)));
  // Listed rather than a stride loop, which would also claim the reserved 0x6B.
  [0x63, 0x67, 0x6f].map(opcode => cpu.register(opcode, jump));
  // MISC-MEM: FENCE and FENCE.I are funct3 0 and 1, the two values with
  // funct3 bits 2:1 clear, so the handler is only that legality check.
  cpu.register(0x0f, (cpu, word) => word >> 13 & 3 && illegal(cpu, word));
  // SYSTEM: once the opcode is 0x73, `word >> 7 & -8193` is zero only for
  // ECALL and EBREAK. EBREAK's one extra bit, 20, lands on bit 13 and is
  // masked out; `>>` makes a word with bit 31 set negative, never zero. Then
  // one call site serves all three cases: the illegal word, the hook, and
  // `illegal` again as the "no host" default. cpu.ecall is read here, at run
  // time, so a host can install, swap or remove it between steps.
  //
  // Milestone 3 seam: that fallback slot is where ECALL/EBREAK trap entry
  // (cause 8 from U-mode, 11 from M-mode, and 3) goes, and `illegal` becomes
  // an illegal-instruction trap (cause 2) for every handler at once; step()'s
  // own unregistered-opcode throw must become one too. CSR instructions, MRET and WFI then
  // join the legal set here, or a replacement 0x73 handler is registered.
  cpu.register(0x73, (cpu, word) => (word >> 7 & -8193 ? illegal : cpu.ecall || illegal)(cpu, word));
};
