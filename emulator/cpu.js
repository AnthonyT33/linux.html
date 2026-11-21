// The CPU core: registers, program counter and the fetch-decode-execute cycle.
//
// step() runs one instruction:
//   fetch    read the 32-bit word at pc from the bus (memory.js)
//   decode   the low 7 bits are the opcode; look up its handler
//   execute  the handler changes registers, memory or pc
//   advance  move pc to the next instruction
//
// There are no real instructions yet. Each instruction family registers a
// handler for its opcode, so adding RV32I later does not change this loop.

import { RAM_BASE } from './memory.js';

const OPCODE_COUNT = 128; // opcode is bits [6:0] of the word, so 2**7 values

/** Thrown when the fetched word's opcode has no handler. */
export class IllegalInstructionError extends Error {
  constructor(pc, instruction) {
    super(`illegal instruction ${hex32(instruction)} at pc ${hex32(pc)}`);
    this.name = 'IllegalInstructionError';
    this.pc = pc;
    this.instruction = instruction;
  }
}

function hex32(n) {
  return '0x' + n.toString(16).padStart(8, '0');
}

export class Cpu {
  constructor(bus) {
    this.bus = bus;
    this.regs = new Int32Array(32); // int32 so register arithmetic wraps like hardware
    this.pc = RAM_BASE; // kept unsigned (see step) so it compares and prints naturally
    this.handlers = new Array(OPCODE_COUNT).fill(null); // per instance, so CPUs never share handlers
  }

  /** Install handler(cpu, instruction) for an opcode (0..127); replaces any earlier one. */
  register(opcode, handler) {
    if (!Number.isInteger(opcode) || opcode < 0 || opcode >= OPCODE_COUNT) {
      throw new RangeError(`opcode must be an integer from 0 to 127, got ${opcode}`);
    }
    this.handlers[opcode] = handler;
  }

  step() {
    // A fetch error propagates untouched: pc and registers are still as before.
    const instruction = this.bus.load32(this.pc);

    const handler = this.handlers[instruction & 0x7F];
    if (handler === null) {
      // pc has not advanced yet, so the error names the offending instruction.
      throw new IllegalInstructionError(this.pc, instruction);
    }

    // pc still points at this instruction here, which is what jumps and
    // auipc-style handlers will need.
    handler(this, instruction);

    // Handlers write cpu.regs[rd] directly, even when rd is 0. One reset
    // after every handler enforces "x0 is always zero" in a single place.
    this.regs[0] = 0;

    // `>>> 0` keeps pc an unsigned Number: `+` on a high address stays
    // positive, and the wrap past 2**32 matches a 32-bit register.
    this.pc = (this.pc + 4) >>> 0;
  }
}
