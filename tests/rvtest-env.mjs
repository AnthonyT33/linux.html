// The environment the official riscv-tests "p" start-up code expects (test-only,
// never shipped), and a run loop that decides pass or fail from the guest's result.
//
// How riscv-tests signals a result (env/p/riscv_test.h, run unmodified):
//   - Every test case sets TESTNUM (register gp, x3) to its case number, then checks.
//   - Pass is RVTEST_PASS: `li gp,1; li a7,93; li a0,0; ecall`. Fail is
//     RVTEST_FAIL: gp = (case << 1) | 1 before the ECALL, so the failing case
//     number is recovered as tohost >> 1.
//   - ECALL traps to `trap_vector`, which reads mcause, accepts 8, 9 or 11 and
//     falls into `write_tohost`: `sw gp, tohost; sw zero, tohost+4`, then spins.
//     `tohost` is an ordinary word in RAM; on real hardware or in spike the host
//     polls it. So the run loop does the same: read it after every step and stop
//     at the first nonzero value. 1 means pass, anything else is (case << 1) | 1.
//   - Before the test body, the start-up code writes a handful of CSRs
//     (mtvec, satp, PMP, mie, medeleg, mideleg, mstatus, mepc, mnstatus), reads
//     mhartid (any hart but 0 spins forever, RISCV_MULTICORE_DISABLE) and enters
//     the test with MRET. The writes to CSRs this hart lacks are guarded by a
//     trap to mtvec, which skips each one.
//
// What is real and what is stubbed here:
//   Real (the emulator under test): every RV32I instruction, FENCE and FENCE.I,
//     the ECALL/EBREAK legality plus the cpu.ecall hook, and the six Zicsr
//     instructions with the CSR file cpu.c (masks, read-only and unimplemented CSRs).
//   Stubbed (this file, until traps exist in #26): MRET only sets pc to mepc (no
//     privilege modes, no MIE/MPIE/MPP); ECALL and EBREAK set mepc and mcause and
//     jump to mtvec (no mtval, no mstatus update); and a Zicsr word the real handler
//     rejects (the start-up code's guarded writes to mnstatus, satp, PMP, medeleg
//     and mideleg, and `unimp`) traps with mcause 2, which is how the start-up code
//     skips what the hart lacks. Any other error propagates out of step() and the
//     test fails with it.
//
// The MRET guard: the pinned CHECK_XLEN (`li a0,1; slli a0,a0,31; bltz a0,1f;
// RVTEST_PASS`) runs before the MRET into the test body. An emulator whose BLT or
// SLLI is broken falls through to RVTEST_PASS right there and would write
// tohost = 1 for every test. A test therefore passes only if tohost == 1 and an
// MRET ran first, which proves the start-up code ran to its end.

import { Cpu, IllegalInstructionError } from '../emulator/cpu.js';
import { Bus } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';
import { loadElf } from './elf.mjs';

const MRET = 0x30200073, MEPC = 0x341, MCAUSE = 0x342, MTVEC = 0x305;

// Call after rv32i(cpu). Returns { mret }, which turns true when the guest executes MRET.
export function rvtestEnv(cpu) {
  const state = { mret: false };
  const emulated = cpu.handlers[0x73];
  // Jumps use the emulator's convention: set pc to target - 4 and step() adds 4.
  const jump = (target) => { cpu.pc = (target >>> 0) - 4; };
  const trap = (c, cause) => { c.c[MEPC] = c.pc; c.c[MCAUSE] = cause; jump(c.c[MTVEC]); };

  cpu.register(0x73, (c, w) => {
    if (w === MRET) {
      state.mret = true;
      return jump(c.c[MEPC]);
    }
    try {
      emulated(c, w);
    } catch (e) {
      if (!(e instanceof IllegalInstructionError && w >> 12 & 3)) throw e; // funct3 1-3 and 5-7 are Zicsr
      trap(c, 2);
    }
  });

  cpu.ecall = (c, w) => trap(c, w >> 20 ? 3 : 8); // EBREAK : ECALL from U-mode (MPP is 0 after the start-up code)
  return state;
}

// Runs an ELF until the guest writes `tohost`. `setup(cpu, state)` runs after the
// ELF is loaded and before the first step. Returns { tohost, mret, steps }.
export function run(bytes, setup = () => {}, limit = 100000) {
  const bus = new Bus(1 << 20);
  const cpu = new Cpu(bus);
  rv32i(cpu);
  const state = rvtestEnv(cpu);
  const { entry, symbols } = loadElf(bytes, bus);
  if (symbols.tohost === undefined) throw new Error('ELF has no tohost symbol');
  cpu.pc = entry;
  setup(cpu, state);
  let steps = 0, tohost;
  // A node:test timeout cannot interrupt this synchronous loop, so the limit is the hang guard.
  while (!(tohost = bus.load32(symbols.tohost))) {
    if (steps === limit) throw new Error('step limit ' + limit + ' reached');
    cpu.step();
    steps++;
  }
  return { tohost, mret: state.mret, steps };
}

// Every pass/fail decision goes through here (see the MRET guard above).
export const passed = (r) => r.tohost === 1 && r.mret === true;
