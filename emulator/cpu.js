// The CPU core: registers, program counter, privilege, the CSR file and the
// fetch-decode-execute cycle.
//
// step() runs one instruction:
//   fetch    read the 32-bit word at pc from the bus (memory.js)
//   decode   the low 7 bits are the opcode; look up its handler
//   execute  the handler changes registers, memory or pc
//   advance  move pc to the next instruction
//
// Each instruction family registers a handler for its opcode (rv32i.js), so
// adding one does not change this loop.
//
// Traps. A step either retires one instruction or takes one trap; there is
// one trap-entry routine, the catch in step(), for every cause:
//
//   1 fetch access fault     5 load access fault (an AMO's read too)
//   2 illegal instruction    7 store access fault (SC, an AMO's write)
//   3 EBREAK                 8 ECALL from U, 11 ECALL from M
//   interrupts: bit 31 set, plus 3 (MSIP), 7 (MTIP) or 11 (MEIP)
//
// The signal is a throw, because a handler such as `regs[rd] = bad ?
// trap() : v` needs the trap call never to return. A thrown number is the
// cause. A MemoryAccessError from the Bus is a fetch fault when its address
// is pc (if the fetch at pc had worked, any access of 4 bytes or fewer
// there would too), else a load or store fault by its kind. Anything else
// is an emulator or host bug and propagates untouched, so it is never
// hidden as a guest trap. Every handler throws before its first write, so a
// trap leaves registers, RAM and the other CSRs as they were.
//
// Entry: mepc = the pc the step started on, mcause = cause, mtval = the
// guest address for an access fault and 0 otherwise (a number has no
// .address, which the Int32Array stores as 0; the priv spec allows 0 for
// the rest). mstatus: MPIE = MIE, MIE = 0, MPP = p (0 or 3, both MPP bits),
// other bits kept. Then p = 3, pc = mtvec read unsigned, and the LR
// reservation is cleared, so a handler's SC cannot pair with an LR from
// before the trap. A fault at mtvec traps again forever, as on hardware;
// there is no double-fault check.
//
// Privilege p is 3 (M) or 0 (U); there is no S-mode. The CSR file is c, an
// Int32Array(4096) indexed by CSR number (see rv32i.js). It lives here
// because step() reads it, so a bare Cpu has it too.
//
// Interrupts are checked at the start of every step, before the fetch. x =
// mip & mie is taken when nonzero and either p < 3 or mstatus.MIE is set
// (U-mode code cannot mask M-mode interrupts). MEIP ranks first, then MSIP,
// then MTIP, as the priv spec orders them. mepc is the instruction that has
// not run yet. Devices raise and lower their line by setting and clearing
// bits in c[0x344] (mip) directly; the trap leaves mip alone, because the
// device clears its own bit.
//
// Running. run(n, f) runs up to n steps; run(1) is step(). n is a
// non-negative integer or Infinity (until f stops it or something throws);
// anything else, and the return value, are unspecified. Without f it calls
// step() exactly n times and does not stop at traps. With f, f() is called
// before each step and a truthy return stops the batch before that step
// runs, so run(0, f) never calls f. f may change machine state; the next step
// sees it. The untraced loop is the old caller loop moved inside, with no
// per-step test, so tracing off costs nothing. Always call step() with no
// arguments: its parameters are its locals.
//
// cpu.t(cause, pc), if set, is called once per trap, after entry is
// complete (pc = mtvec, p = 3, the CSRs written, the reservation cleared):
// cause is the int32 mcause (interrupts negative), pc the uint32 mepc. It is
// never called for a host error. A throw from cpu.t propagates out of step()
// and run(), and a throw from f out of run(), unchanged. Run until trap: hit = 0, cpu.t = () => hit
// = 1, cpu.run(n, () => hit) stops at mtvec before the handler's first
// instruction; until interrupt, cpu.t = cause => hit = cause < 0.

import { RAM_BASE } from './memory.js';

export class Cpu {
  constructor(bus) {
    this.bus = bus;
    this.regs = new Int32Array(32); // int32 so register arithmetic wraps like hardware
    this.pc = RAM_BASE; // kept unsigned (see step) so it compares and prints naturally
    this.handlers = []; // per instance, so CPUs never share handlers
    this.p = 3;
    // Every CSR resets to 0 except misa: RV32 (MXL 1) with A, I, M and U.
    (this.c = new Int32Array(4096))[0x301] = 0x40101101;
  }

  /** Install handler(cpu, instruction) for an opcode (0..127); replaces any earlier one. */
  register(opcode, handler) {
    // Masking to 7 bits changes anything that is not an integer in 0..127.
    if (opcode !== (opcode & 127)) throw RangeError();
    this.handlers[opcode] = handler;
  }

  // The locals are default parameters (callers pass none), read before
  // anything runs: pc is the mepc of any trap, and s (mstatus) and p are
  // still what the trap must save, since nothing throws after a write.
  step(c = this.c, pc = this.pc, p = this.p, s = c[0x300], x = c[0x344] & c[0x304]) {
    try {
      if (x && p < 3 | s & 8) throw (x & 2048 ? 11 : x & 8 ? 3 : 7) | 1 << 31;
      const instruction = this.bus.go(pc, 4), handler = this.handlers[instruction & 127];
      if (!handler) throw 2;

      // pc still points at this instruction here, which is what jumps and
      // auipc-style handlers need.
      handler(this, instruction);

      // Handlers write cpu.regs[rd] directly, even when rd is 0. One reset
      // after every handler enforces "x0 is always zero" in a single place.
      this.regs[0] = 0;

      // `>>> 0` keeps pc an unsigned Number: `+` on a high address stays
      // positive, and the wrap past 2**32 matches a 32-bit register.
      this.pc = this.pc + 4 >>> 0;
    } catch (e) {
      if (!e.kind && e !== +e) throw e;
      c[0x341] = pc;
      c[0x342] = e.kind ? e.address - pc ? e.kind < 's' ? 5 : 7 : 1 : e;
      c[0x343] = e.address;
      c[0x300] = s & ~0x1888 | s << 4 & 128 | p << 11;
      this.p = 3;
      this.r = c; // "none": no int32 address is === the CSR array
      this.pc = c[0x305] >>> 0;
      // Last, so the hook sees entry complete; outside the try, so its throw propagates.
      this.t?.(c[0x342], pc);
    }
  }

  // Two loops, chosen once per batch (see Running above).
  run(n, f) {
    if (f) while (n-- && !f()) this.step();
    else while (n--) this.step();
  }
}
