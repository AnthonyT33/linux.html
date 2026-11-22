// RV32I arithmetic and logic: LUI, AUIPC, OP-IMM (0x13) and OP (0x33), and
// the loads (LOAD 0x03) and stores (STORE 0x23).
//
// Every instruction is one 32-bit word; the low 7 bits (the opcode) pick the
// handler in cpu.js. The rest of the word is laid out by format:
//
//   R-type  funct7[31:25] rs2[24:20] rs1[19:15] funct3[14:12] rd[11:7]  opcode   (OP)
//   I-type  imm[31:20]               rs1[19:15] funct3[14:12] rd[11:7]  opcode   (OP-IMM, LOAD)
//   S-type  imm[31:25]    rs2[24:20] rs1[19:15] funct3[14:12] imm[11:7] opcode   (STORE)
//   U-type  imm[31:12]                                        rd[11:7]  opcode   (LUI, AUIPC)
//
// The fields sit at the same place in every format, so one decode serves all:
// rd is the destination, rs1/rs2 the sources, funct3 the operation. A store
// has no rd, so its 12-bit offset is split: imm[4:0] goes where rd would be
// and imm[11:5] where funct7 would be. That keeps rs1, rs2 and funct3 in
// their usual places, so the hardware reads register numbers before it knows
// the format. Bit 30 (in funct7) turns ADD into SUB and SRL into SRA; the
// other funct7 bits must be zero in OP, and in the shift-immediates, whose
// imm[11:5] is a funct7.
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

import { IllegalInstructionError } from './cpu.js';

// Indexed by funct3; `sub` is bit 30 where it selects SUB or SRA.
const alu = [
  (a, b, sub) => sub ? a - b : a + b,
  (a, b) => a << b,
  (a, b) => a < b,
  (a, b) => a >>> 0 < b >>> 0,
  (a, b) => a ^ b,
  (a, b, sub) => sub ? a >> b : a >>> b,
  (a, b) => a | b,
  (a, b) => a & b,
];

// One handler for OP and OP-IMM: opcode bit 5 is set only for OP (0x33), and
// the two differ just in operand b and which funct3 values have a funct7.
const arith = (cpu, word) => {
  const regs = cpu.regs, funct3 = word >> 12 & 7, funct7 = word >>> 25, isOp = word & 32;
  // Every OP word, and the OP-IMM shifts (funct3 1 and 5), carry a funct7.
  // Besides bit 30 (0x20) it must be zero, and 0x20 is allowed only for
  // funct3 0 (SUB) and 5 (SRA/SRAI), the two values where `funct3 % 5` is 0.
  // SLLI with 0x20 falls out of the same rule. Checked before the write so an
  // illegal word changes nothing.
  if ((isOp || funct3 % 4 == 1) && (funct7 & 95 || funct7 && funct3 % 5))
    throw new IllegalInstructionError(cpu.pc, word);
  // In OP-IMM funct3 0 (ADDI), bit 30 is just an immediate bit, not SUB.
  regs[word >> 7 & 31] = alu[funct3](regs[word >> 15 & 31], isOp ? regs[word >> 20 & 31] : word >> 20, (isOp || funct3) && funct7);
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
  if (0xf8c8 >> funct3 + isStore / 4 & 1) throw new IllegalInstructionError(cpu.pc, word);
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

/** Registers the RV32I arithmetic, logic, load and store handlers on a Cpu. */
export const rv32i = cpu => {
  // OP-IMM 0x13 and OP 0x33 sit 4 below AUIPC 0x17 and LUI 0x37, and 16
  // above LOAD 0x03 and STORE 0x23.
  for (const opcode of [0x13, 0x33]) cpu.register(opcode, arith), cpu.register(opcode + 4, upper), cpu.register(opcode - 16, memory);
};
