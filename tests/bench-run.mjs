// Manual benchmark for the hot loop (issue #31, not a test: its name does not match
// node --test's patterns, so `make test` never runs it).
//
//   node tests/bench-run.mjs
//
// It times a loop that never traps and mixes ALU, a load, a store and a taken branch,
// run as a plain `step()` loop and, when Cpu.prototype.run exists, as `run(n)`. Seven
// interleaved rounds of 2,000,000 steps after a warm-up; it prints the median ns per
// step of each. Run it at the base commit (only the step() loop prints) and at the head
// on the same machine, and compare: the head run(n) median should be at most 1.02
// times the base step() median. A miss is worth rerunning twice, because 2% is close to
// the noise of a shared machine.

import { Cpu } from '../emulator/cpu.js';
import { Bus, RAM_BASE } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';

const STEPS = 2_000_000, ROUNDS = 7, WARMUP = 300_000;

// At RAM_BASE; t0 (x5) points at RAM_BASE + 0x400.
const LOOP = [
  0x00150513, // addi a0,a0,1
  0x00a2a023, // sw   a0,0(t0)
  0x0002a583, // lw   a1,0(t0)
  0x00b60633, // add  a2,a2,a1
  0x00c6c6b3, // xor  a3,a3,a2
  0xfe0516e3, // bne  a0,zero,-20 (taken: a0 only counts up, so it is never 0)
];

function machine() {
  const bus = new Bus(4096);
  const cpu = new Cpu(bus);
  rv32i(cpu);
  LOOP.forEach((w, i) => bus.store32(RAM_BASE + 4 * i, w));
  cpu.regs[5] = RAM_BASE + 0x400;
  return cpu;
}

const modes = { 'step() loop': (cpu, n) => { for (let i = 0; i < n; i++) cpu.step(); } };
if (Cpu.prototype.run) modes['run(n)'] = (cpu, n) => cpu.run(n);

const time = (go, n) => {
  const cpu = machine();
  const start = process.hrtime.bigint();
  go(cpu, n);
  const ns = Number(process.hrtime.bigint() - start) / n;
  if (cpu.c[0x342] !== 0) throw new Error('the benchmark loop trapped');
  return ns;
};

for (const go of Object.values(modes)) time(go, WARMUP);
const samples = Object.fromEntries(Object.keys(modes).map((name) => [name, []]));
for (let round = 0; round < ROUNDS; round++) {
  for (const [name, go] of Object.entries(modes)) samples[name].push(time(go, STEPS));
}

const median = (xs) => xs.slice().sort((a, b) => a - b)[xs.length >> 1];
for (const [name, xs] of Object.entries(samples)) {
  console.log(name.padEnd(12), median(xs).toFixed(2), 'ns/step (median of', ROUNDS + ')');
}
