// Tests for cpu.run(n, f) and the trap hook cpu.t(cause, pc) (issue #31): emulator/cpu.js.
//
// run(n) is a batch of up to n steps (run(1) is step()). With a trace callback f it is
// the slow loop: f is called before each step and a truthy return stops the batch before
// that step. cpu.t is an optional property called once at the end of trap entry, with
// the int32 mcause and the uint32 mepc. Run-until-trap needs no code of its own: the hook
// sets a flag and the callback returns it.
//
// Every case builds a real Bus and Cpu and compares against a "twin": a second machine
// built the same way and advanced with plain step() calls.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cpu } from '../emulator/cpu.js';
import { Bus, RAM_BASE } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';
import { V, MSTATUS, MIE, MEPC, MCAUSE, MIP, arm, snapshot } from './trap-check.mjs';

const PC = RAM_BASE;
const MTIP_CAUSE = -2147483641;

// Program L at PC, its handler at V (offset 0x800 in the 4096-byte RAM): a loop that
// runs a0 from 3 to 0 and a1 up to 3, an ECALL (cause 11) at PC+16, then a handler whose
// first instruction bumps a2 and whose second is illegal (cause 2, back to V).
const L = [
  [0, [0x00300513, 0x00158593, 0xfff50513, 0xfe051ce3, 0x00000073]],
  [0x800, [0x00160613, 0]],
];
// The pc before each of L's first 13 steps.
const P13 = [PC, PC + 4, PC + 8, PC + 12, PC + 4, PC + 8, PC + 12, PC + 4, PC + 8, PC + 12, PC + 16, V, V + 4];

function rig(program = L, { pc = PC, c = {} } = {}) {
  const bus = new Bus(4096);
  const cpu = new Cpu(bus);
  rv32i(cpu);
  for (const [offset, words] of program) {
    words.forEach((w, i) => bus.ram.set([w & 0xff, w >>> 8 & 0xff, w >>> 16 & 0xff, w >>> 24 & 0xff], offset + 4 * i));
  }
  cpu.pc = pc;
  arm(cpu);
  for (const n in c) cpu.c[n] = c[n];
  return cpu;
}

function twin(steps, program, opts) {
  const cpu = rig(program, opts);
  for (let i = 0; i < steps; i++) cpu.step();
  return cpu;
}

function assertSame(cpu, other, label = '') {
  const a = snapshot(cpu), b = snapshot(other);
  assert.strictEqual(a.pc, b.pc, label + 'pc');
  assert.strictEqual(cpu.p, other.p, label + 'p');
  assert.deepStrictEqual(Array.from(a.regs), Array.from(b.regs), label + 'registers');
  for (const key of ['c', 'ram']) {
    const i = a[key].findIndex((v, j) => v !== b[key][j]);
    assert.strictEqual(i, -1, label + key + ' differs at index ' + i);
  }
}

const A0 = 10, A1 = 11, A2 = 12;
const mepc = (cpu) => cpu.c[MEPC] >>> 0;

// --- run equals step ---------------------------------------------------------------

test('run(n) leaves the same state as n step() calls, run(1) equals one step(), and two batches equal one', () => {
  const a = rig();
  a.run(13);
  assertSame(a, twin(13), 'run(13): ');
  assert.strictEqual(a.pc, V);
  assert.deepEqual([a.regs[A0], a.regs[A1], a.regs[A2]], [0, 3, 1]);

  const b = rig();
  b.run(1);
  assertSame(b, twin(1), 'run(1): ');

  const c = rig();
  c.run(5);
  c.run(8);
  assertSame(c, twin(13), 'run(5) then run(8): ');
});

test('the fast loop makes no property read per instruction beyond what a step() loop makes', () => {
  const reads = (use, n) => {
    let count = 0;
    const proxy = new Proxy(rig(), { get(target, key, receiver) { count++; return Reflect.get(target, key, receiver); } });
    count = 0;
    use(proxy, n);
    return count;
  };
  const loop = (cpu, n) => { for (let i = 0; i < n; i++) cpu.step(); };
  const run = (cpu, n) => cpu.run(n);
  const perBatchLoop = reads(loop, 26) - reads(loop, 13);
  const perBatchRun = reads(run, 26) - reads(run, 13);
  assert.ok(perBatchLoop > 0, 'the step() loop reads properties per step');
  assert.ok(perBatchRun <= perBatchLoop, `run reads ${perBatchRun} properties for 13 more steps, a step() loop reads ${perBatchLoop}`);
});

// --- trace callback ----------------------------------------------------------------

test('f is called before every step: with the pc each step starts on, 13 times for run(13)', () => {
  const cpu = rig();
  const seen = [];
  cpu.run(13, () => { seen.push(cpu.pc); });
  assert.deepStrictEqual(seen, P13);
  assertSame(cpu, twin(13));
});

test('a truthy return from f stops the batch before that step runs', () => {
  const cpu = rig();
  let calls = 0;
  cpu.run(13, () => ++calls === 5);
  assert.strictEqual(calls, 5);
  assertSame(cpu, twin(4));
  assert.strictEqual(cpu.pc, PC + 4);
  assert.deepEqual([cpu.regs[A0], cpu.regs[A1]], [2, 1]);
});

test('run(0) runs nothing and never calls f, and run(Infinity, f) runs until f stops it', () => {
  const a = rig();
  a.run(0);
  assertSame(a, rig(), 'run(0): ');

  const b = rig();
  let called = 0;
  b.run(0, () => { called++; });
  assert.strictEqual(called, 0, 'run(0, f) calls f');
  assertSame(b, rig(), 'run(0, f): ');

  const c = rig();
  let calls = 0;
  c.run(Infinity, () => {
    if (++calls > 12) throw new Error('f was called again after it returned true');
    return calls === 12;
  });
  assert.strictEqual(calls, 12);
  assertSame(c, twin(11));
  assert.strictEqual(c.pc, V);
  assert.strictEqual(c.regs[A2], 0);
  assert.strictEqual(c.c[MCAUSE], 11);
});

// --- trap hook ---------------------------------------------------------------------

const LW_ZERO = 0x00002503, SW_ZERO = 0x00a02023, ADDI = 0x00300513, ECALL = 0x00000073;

test('cpu.t is called once per trap, for every cause, after entry is complete, with the int32 cause and the uint32 mepc', () => {
  const rows = [
    ['fetch fault', { pc: 0 }, [], 1, 0],
    ['unregistered opcode', {}, [0], 2, PC],
    ['ECALL from M', {}, [ECALL], 11, PC],
    ['load fault', {}, [LW_ZERO], 5, PC],
    ['store fault', {}, [SW_ZERO], 7, PC],
    ['MTIP', { c: { [MSTATUS]: 8, [MIE]: 0x80, [MIP]: 0x80 } }, [ADDI], MTIP_CAUSE, PC],
  ];
  for (const [name, opts, words, cause, pc] of rows) {
    const cpu = rig([[0, words]], opts);
    const calls = [];
    cpu.t = (...args) => calls.push({
      args, pc: cpu.pc, p: cpu.p, mepc: cpu.c[MEPC] >>> 0, mcause: cpu.c[MCAUSE], mtval: cpu.c[0x343] >>> 0,
    });
    cpu.step();
    assert.strictEqual(calls.length, 1, name + ': calls');
    const [call] = calls;
    assert.strictEqual(call.args[0], cause, name + ': cause');
    assert.strictEqual(call.args[1], pc, name + ': pc');
    assert.strictEqual(call.pc, V, name + ': cpu.pc at call time');
    assert.strictEqual(call.p, 3, name + ': p at call time');
    assert.strictEqual(call.mepc, pc, name + ': mepc at call time');
    assert.strictEqual(call.mcause, cause, name + ': mcause at call time');
    assert.strictEqual(call.mtval, 0, name + ': mtval at call time');
  }
});

test('step(), run(n) and run(n, f) call the hook identically, and setting cpu.t to undefined turns it off', () => {
  const expected = [[11, PC + 16], [2, V + 4]];
  const withSpy = (go) => {
    const cpu = rig();
    const calls = [];
    cpu.t = (cause, pc) => calls.push([cause, pc]);
    go(cpu);
    return { cpu, calls };
  };
  const viaStep = withSpy((cpu) => { for (let i = 0; i < 13; i++) cpu.step(); });
  assert.deepStrictEqual(viaStep.calls, expected, 'step()');
  assert.deepStrictEqual(withSpy((cpu) => cpu.run(13)).calls, expected, 'run(13)');
  assert.deepStrictEqual(withSpy((cpu) => cpu.run(13, () => 0)).calls, expected, 'run(13, f)');

  const off = rig();
  let called = 0;
  off.t = () => { called++; };
  off.t = undefined;
  off.run(13);
  assert.strictEqual(called, 0);
  assertSame(off, viaStep.cpu);
});

test('errors: a host error is not a trap, a throwing hook or f propagates unchanged, and run stops at it', () => {
  const host = new Error('host');
  const a = rig([[0, [0x0000000b]]]);
  a.register(0x0b, () => { throw host; });
  let called = 0;
  a.t = () => { called++; };
  assert.throws(() => a.step(), (e) => e === host);
  assert.strictEqual(called, 0, 'hook called for a host error');
  assert.strictEqual(a.pc, PC);
  assert.strictEqual(a.c[MCAUSE], 0);

  const boom = new Error('hook');
  const hooked = () => { const cpu = rig([[0, [0]]]); cpu.t = () => { throw boom; }; return cpu; };
  const b = hooked();
  assert.throws(() => b.step(), (e) => e === boom);
  assert.deepEqual([b.pc, b.c[MCAUSE], mepc(b)], [V, 2, PC], 'step(): trap entry complete');
  const c = hooked();
  assert.throws(() => c.run(5), (e) => e === boom);
  assert.deepEqual([c.pc, c.c[MCAUSE], mepc(c)], [V, 2, PC], 'run(5): one step only, no second trap at V');
  assertSame(c, b);

  const stop = new Error('f');
  const d = rig();
  let calls = 0;
  assert.throws(() => d.run(13, () => { if (++calls === 3) throw stop; }), (e) => e === stop);
  assertSame(d, twin(2));
});

// --- run until trap, run until interrupt -------------------------------------------

test('run until trap: the hook sets a flag, f returns it, and the batch stops at mtvec before the handler runs', () => {
  const cpu = rig();
  let hit = 0, calls = 0;
  cpu.t = () => { hit = 1; };
  cpu.run(100, () => (calls++, hit));
  assert.strictEqual(calls, 12);
  assertSame(cpu, twin(11));
  assert.strictEqual(cpu.pc, V);
  assert.strictEqual(cpu.regs[A2], 0, 'the handler ran');
  assert.strictEqual(cpu.c[MCAUSE], 11);
  assert.strictEqual(mepc(cpu), PC + 16);
});

test('run until interrupt: the hook flags only negative causes, so the batch stops at the interrupt entry', () => {
  const cpu = rig(L, { c: { [MSTATUS]: 8, [MIE]: 0x80 } });
  let hit = false, calls = 0;
  cpu.t = (cause) => { hit = cause < 0; };
  cpu.run(100, () => {
    if (++calls === 3) cpu.c[MIP] |= 0x80;
    return hit;
  });
  assert.strictEqual(calls, 4);
  assert.strictEqual(cpu.pc, V);
  assert.strictEqual(cpu.regs[A2], 0, 'the handler ran');
  assert.strictEqual(mepc(cpu), PC + 8);
  assert.strictEqual(cpu.c[MCAUSE], MTIP_CAUSE);
  assert.deepEqual([cpu.regs[A0], cpu.regs[A1]], [3, 1]);
});
