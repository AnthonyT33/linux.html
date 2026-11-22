// The shared "trap check" (test-only, never shipped): what every step that traps must
// look like from the outside, whatever the cause.
//
// A trap ends the step without retiring anything: pc is the handler (mtvec), mepc is
// the pc the step started on, mcause and mtval hold the cause and the value the
// spec names, the privilege p is back to 3 (M), and registers, RAM and every CSR other
// than mstatus, mepc, mcause and mtval are as they were. The mstatus value is the
// caller's: trap entry copies MIE to MPIE, clears MIE and records p in MPP, so it
// depends on the preset.
//
// Use arm(cpu) after building the machine and before the step (mtvec and a stale
// mtval, so a step that forgets to write mtval shows), then expectTrap(cpu, ...)
// around the one step that must trap.

import assert from 'node:assert/strict';
import { RAM_BASE, hex } from '../emulator/memory.js';

export const V = RAM_BASE + 0x800; // the handler address armed into mtvec; above 2**31, so a signed pc shows
export const STALE = 0x5a5a; // mtval before the trap
export const MSTATUS = 0x300, MIE = 0x304, MTVEC = 0x305, MEPC = 0x341, MCAUSE = 0x342, MTVAL = 0x343, MIP = 0x344;

export function arm(cpu, vector = V) {
  cpu.c[MTVEC] = vector;
  cpu.c[MTVAL] = STALE;
}

export const snapshot = (cpu) => ({
  pc: cpu.pc,
  regs: Int32Array.from(cpu.regs),
  c: Int32Array.from(cpu.c),
  ram: Uint8Array.from(cpu.bus.ram),
});

const TOUCHED = [MSTATUS, MEPC, MCAUSE, MTVAL];

// `before` is snapshot(cpu) taken just ahead of the trapping step. mstatus defaults to
// the value a preset of mstatus 0 and p 3 gives on entry (MPP = 3).
export function assertTrap(cpu, before, cause, tval, { mstatus = 0x1800, mepc = before.pc, vector = V, label = '' } = {}) {
  const tag = label + ' cause ' + hex(cause >>> 0) + ': ';
  assert.strictEqual(cpu.pc, vector, tag + 'pc ' + hex(cpu.pc));
  assert.strictEqual(cpu.c[MEPC] >>> 0, mepc, tag + 'mepc ' + hex(cpu.c[MEPC] >>> 0));
  assert.strictEqual(cpu.c[MCAUSE] >>> 0, cause >>> 0, tag + 'mcause ' + hex(cpu.c[MCAUSE] >>> 0));
  assert.strictEqual(cpu.c[MTVAL] >>> 0, tval, tag + 'mtval ' + hex(cpu.c[MTVAL] >>> 0));
  assert.strictEqual(cpu.c[MSTATUS] >>> 0, mstatus >>> 0, tag + 'mstatus ' + hex(cpu.c[MSTATUS] >>> 0));
  assert.strictEqual(cpu.p, 3, tag + 'p');
  assert.deepEqual(cpu.regs, before.regs, tag + 'registers changed');
  assert.ok(cpu.bus.ram.every((b, i) => b === before.ram[i]), tag + 'RAM changed');
  for (let n = 0; n < before.c.length; n++) {
    if (!TOUCHED.includes(n)) assert.equal(cpu.c[n], before.c[n], tag + 'CSR 0x' + n.toString(16) + ' changed');
  }
}

// One step that must trap.
export function expectTrap(cpu, cause, tval, opts) {
  const before = snapshot(cpu);
  cpu.step();
  assertTrap(cpu, before, cause, tval, opts);
}
