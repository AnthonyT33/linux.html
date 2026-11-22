// The official riscv-tests rv32ui, rv32um, rv32ua and rv32mi "p" suites against our emulator (issues #20, #23, #24, #26).
//
// Three layers, in file order:
//   1. Self-tests of the harness (always run): the ELF loader on hand-built ELFs,
//      and the MRET observer in rvtest-env.mjs on single instruction words.
//   2. The run loop and the named rv32ui-p, rv32um-p, rv32ua-p and rv32mi-p tests, which need the ELFs
//      that `make riscv-tests` builds into build/riscv-tests (override: RVT_DIR).
//   3. Mutation checks: break one instruction in the emulator from the outside and
//      show the harness notices, and only for the instruction that is broken.
//
// Without a suite's build output that suite's tests of layers 2 and 3 fail when LHTML_IN_CONTAINER=1
// (every container run of make sets it, so a missing build can never pass silently)
// and are skipped on a developer's host.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cpu } from '../emulator/cpu.js';
import { Bus, RAM_BASE } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';
import { loadElf } from './elf.mjs';
import { rvtestEnv, run, passed } from './rvtest-env.mjs';
import { arm, expectTrap } from './trap-check.mjs';

// --- ELF loader ---------------------------------------------------------------

// Builds an ELF32 file: header, program headers, segment bytes, then a symbol table
// (with its string table) and four section headers: null, PROGBITS, SYMTAB, STRTAB.
function buildElf({ segments, entry, symbols, magic = 0x7f454c46, cls = 1, data = 1, machine = 243 }) {
  const names = Object.keys(symbols), strtab = ['', ...names].join('\0') + '\0';
  const phOff = 52, dataOff = phOff + 32 * segments.length;
  let at = dataOff;
  const placed = segments.map((s) => { const o = at; at += s.bytes.length; return { ...s, o }; });
  const symOff = at, strOff = symOff + 16 * (names.length + 1), shOff = strOff + strtab.length;
  const out = new Uint8Array(shOff + 4 * 40), v = new DataView(out.buffer);
  v.setUint32(0, magic);
  out[4] = cls; out[5] = data; out[6] = 1;
  v.setUint16(16, 2, true); v.setUint16(18, machine, true); v.setUint32(20, 1, true);
  v.setUint32(24, entry, true); v.setUint32(28, phOff, true); v.setUint32(32, shOff, true);
  v.setUint16(40, 52, true); v.setUint16(42, 32, true); v.setUint16(44, segments.length, true);
  v.setUint16(46, 40, true); v.setUint16(48, 4, true);
  placed.forEach((s, i) => {
    const p = phOff + 32 * i;
    [s.type ?? 1, s.o, s.vaddr ?? s.paddr, s.paddr, s.bytes.length, s.memsz ?? s.bytes.length]
      .forEach((x, j) => v.setUint32(p + 4 * j, x, true));
    out.set(s.bytes, s.o);
  });
  let nameAt = 1;
  names.forEach((name, i) => {
    v.setUint32(symOff + 16 * (i + 1), nameAt, true);
    v.setUint32(symOff + 16 * (i + 1) + 4, symbols[name], true);
    nameAt += name.length + 1;
  });
  out.set(Buffer.from(strtab), strOff);
  [[1, dataOff, 4, 0], [2, symOff, 16 * (names.length + 1), 3], [3, strOff, strtab.length, 0]].forEach(([type, off, size, link], i) => {
    const h = shOff + 40 * (i + 1);
    [0, type, 0, 0, off, size, link].forEach((x, j) => v.setUint32(h + 4 * j, x, true));
  });
  return out;
}

const ramWith = (fill) => { const bus = new Bus(4096); bus.ram.fill(fill); return bus; };
const elfArgs = (over = {}) => ({
  entry: RAM_BASE + 0x100,
  symbols: { _start: RAM_BASE + 0x100, tohost: RAM_BASE + 0x1000 },
  segments: [{ paddr: RAM_BASE + 0x100, vaddr: 0x1000, bytes: [1, 2, 3, 4, 5, 6, 7, 8], memsz: 16 }],
  ...over,
});
const segment = (over) => ({ paddr: RAM_BASE + 0x100, bytes: [9, 9, 9, 9], ...over });

test('loadElf copies PT_LOAD segments to p_paddr, zero-fills p_memsz, ignores other segment types and reports entry and symbols', () => {
  const bus = ramWith(0xaa);
  const { entry, symbols } = loadElf(buildElf(elfArgs({
    segments: [
      segment({ bytes: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8), memsz: 16, vaddr: 0x1000 }),
      segment({ bytes: Uint8Array.of(0xde, 0xad, 0xbe, 0xef), paddr: RAM_BASE + 0x200 }),
      segment({ type: 4, bytes: Uint8Array.of(7, 7, 7, 7), paddr: RAM_BASE + 0x300 }),
    ],
  })), bus);
  assert.deepEqual([...bus.ram.subarray(0x100, 0x110)], [1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual([...bus.ram.subarray(0x200, 0x204)], [0xde, 0xad, 0xbe, 0xef]);
  assert.equal(bus.ram[0x110], 0xaa);
  assert.equal(bus.ram[0x204], 0xaa);
  assert.ok(bus.ram.subarray(0x300).every((b) => b === 0xaa), 'a PT_NOTE segment must not be loaded');
  assert.strictEqual(entry, RAM_BASE + 0x100);
  assert.strictEqual(symbols.tohost, RAM_BASE + 0x1000);
  assert.strictEqual(symbols._start, RAM_BASE + 0x100);
});

test('loadElf rejects a bad magic, a 64-bit class, big-endian data and a non-RISC-V machine, leaving RAM unchanged', () => {
  for (const [what, over] of [['magic', { magic: 0x7f454c47 }], ['class', { cls: 2 }], ['data', { data: 2 }], ['machine', { machine: 62 }]]) {
    const bus = ramWith(0xaa);
    assert.throws(() => loadElf(buildElf(elfArgs(over)), bus), Error, what);
    assert.ok(bus.ram.every((b) => b === 0xaa), what + ' left RAM changed');
  }
});

test('loadElf throws for a segment that starts below RAM or ends past it', () => {
  for (const paddr of [0x1000, RAM_BASE + 4090]) {
    assert.throws(() => loadElf(buildElf(elfArgs({ segments: [segment({ paddr, memsz: 16 })] })), ramWith(0)), Error, 'paddr ' + paddr);
  }
});

// --- MRET observer -------------------------------------------------------------

const PC = RAM_BASE + 0x400;
const MEPC = 0x341;

function mretAt(p) {
  const bus = new Bus(4096), cpu = new Cpu(bus);
  rv32i(cpu);
  const state = rvtestEnv(cpu);
  cpu.pc = PC;
  bus.ram.set([0x73, 0x00, 0x20, 0x30], 0x400); // mret
  arm(cpu);
  cpu.c[MEPC] = RAM_BASE + 0x800;
  cpu.p = p;
  return { cpu, state };
}

test('the harness notes an MRET that completes in M-mode, and not an MRET that traps in U-mode', () => {
  const m = mretAt(3);
  assert.strictEqual(m.state.mret, false);
  m.cpu.step();
  assert.strictEqual(m.cpu.pc, RAM_BASE + 0x800);
  assert.strictEqual(m.state.mret, true);

  const u = mretAt(0);
  expectTrap(u.cpu, 2, 0, { mstatus: 0 });
  assert.strictEqual(u.state.mret, false);
});

// --- Run loop and the rv32ui-p, rv32um-p and rv32ua-p suites ----------------------------

const RVT_DIR = process.env.RVT_DIR ? resolve(process.env.RVT_DIR) : fileURLToPath(new URL('../build/riscv-tests', import.meta.url));
const SUITES = ['rv32ui', 'rv32um', 'rv32ua', 'rv32mi'];
const makefrag = (suite) => RVT_DIR + '/src/isa/' + suite + '/Makefrag';
const MISSING = 'riscv-tests build output not found in ' + RVT_DIR + ': run make riscv-tests';
const elf = (name, suite = 'rv32ui') => readFileSync(RVT_DIR + '/' + suite + '-p-' + name);
const wrap = (opcode, patch) => (cpu) => { const real = cpu.handlers[opcode]; cpu.register(opcode, (c, w) => patch(real, c, w)); };

// A test that needs a suite's build: runs normally, fails in the container, or is skipped on a host.
function needsBuild(name, fn, suite = 'rv32ui') {
  if (existsSync(makefrag(suite))) return test(name, fn);
  if (process.env.LHTML_IN_CONTAINER === '1') return test(name, () => assert.fail(MISSING));
  test(name, { skip: MISSING }, fn);
}

// Upstream's list of tests per suite: <suite>_sc_tests in the verified Makefrag.
const namesOf = (suite) => existsSync(makefrag(suite))
  ? readFileSync(makefrag(suite), 'utf8').replace(/\\\r?\n/g, ' ').match(new RegExp('^' + suite + '_sc_tests\\s*=(.*)$', 'm'))[1].trim().split(/\s+/)
  : [];

// Suite, then name, to reason. A reason names what the hart lacks and must be one of S-mode, counters,
// PMP, triggers or misaligned traps (docs/specs/0025-traps.md); a test that fails for any other reason is a defect.
// Empty: every test is expected to pass.
const EXCLUDED = {
  rv32ui: {}, rv32um: {}, rv32ua: {},
  rv32mi: {
    csr: 'counters: writes mcounteren and reads cycle, which no hart here has',
    zicntr: 'counters: reads cycle, instret and their high halves',
    instret_overflow: 'counters: writes minstret and mcountinhibit',
    pmpaddr: 'PMP: writes pmpcfg0 and pmpaddr0',
    ma_fetch: 'misaligned traps: a jump to a 2-aligned address runs, as it must once C exists',
    breakpoint: 'triggers: writes tselect, tdata1 and tdata2',
  },
};

needsBuild('rv32ui-p-simple runs to a pass: entry at the link address, tohost on a 4 KiB boundary above it', () => {
  const r = run(elf('simple'));
  assert.equal(r.tohost, 1);
  assert.equal(r.mret, true);
  assert.ok(r.steps > 31 && r.steps < 100000, 'steps ' + r.steps);
  const { entry, symbols } = loadElf(elf('simple'), new Bus(1 << 20));
  assert.strictEqual(entry, RAM_BASE);
  assert.equal(symbols.tohost % 4096, 0);
  assert.ok(symbols.tohost > entry);
});

needsBuild('the step limit stops a run that is too short and a hart that spins in RISCV_MULTICORE_DISABLE', () => {
  assert.throws(() => run(elf('simple'), () => {}, 50), /step limit 50 reached/);
  assert.throws(() => run(elf('simple'), (cpu) => { cpu.c[0xf14] = 1; }, 10000), /step limit 10000 reached/);
});

for (const suite of SUITES) {
  if (existsSync(makefrag(suite))) {
    for (const name of namesOf(suite)) {
      const title = suite + '-p-' + name;
      if (name in EXCLUDED[suite]) { test(title, { skip: EXCLUDED[suite][name] }, () => {}); continue; }
      test(title, () => {
        const r = run(elf(name, suite));
        assert.ok(passed(r), 'tohost ' + r.tohost + ' (failing case ' + (r.tohost >>> 1) + '), mret ' + r.mret);
      });
    }
  } else needsBuild(suite + '-p-* (all tests)', () => {}, suite);

  needsBuild('the ' + suite + ' Makefrag test names equal the isa/' + suite + ' sources listed in SHA256SUMS', () => {
    const sums = readFileSync(new URL('../tools/riscv-tests/SHA256SUMS', import.meta.url), 'utf8');
    const listed = [...sums.matchAll(new RegExp('^[0-9a-f]{64} {2}isa/' + suite + '/(\\S+)\\.S$', 'gm'))].map((m) => m[1]);
    assert.deepEqual([...namesOf(suite)].sort(), listed.sort());
  }, suite);
}

// --- Mutation checks ----------------------------------------------------------

// SUB computes ADD: bit 30 (the SUB/ADD selector) is cleared before the real handler sees it.
const subIsAdd = wrap(0x33, (real, c, w) => real(c, w >>> 25 === 0x20 && (w >> 12 & 7) === 0 ? (w & ~(1 << 30)) >>> 0 : w));

needsBuild('a SUB that computes ADD fails rv32ui-p-sub at case 3 and leaves add and addi passing', () => {
  const r = run(elf('sub'), subIsAdd);
  assert.equal(r.tohost, 7);
  assert.equal(r.mret, true);
  assert.equal(passed(r), false);
  for (const control of ['add', 'addi']) assert.ok(passed(run(elf(control), subIsAdd)), control + ' must still pass');
});

needsBuild('a BLT that is never taken lets CHECK_XLEN fake a pass before MRET, and passed() refuses it', () => {
  const r = run(elf('simple'), wrap(0x63, (real, c, w) => { if ((w >> 12 & 7) !== 4) real(c, w); }));
  assert.equal(r.tohost, 1);
  assert.equal(r.mret, false);
  assert.equal(passed(r), false);
});

// csrw mtvec does nothing, so the start-up code's first guarded write traps to mtvec 0.
const csrwMtvecIsNop = wrap(0x73, (real, c, w) => { if (w >>> 20 !== 0x305 || (w >> 12 & 7) !== 1) real(c, w); });

needsBuild('a csrw mtvec that does nothing makes the start-up code trap to address 0 and run(rv32ui-p-simple) hit the step limit on a fetch fault there', () => {
  assert.ok(passed(run(elf('simple'))), 'the unbroken run passes');
  let hart;
  assert.throws(() => run(elf('simple'), (cpu, state) => { hart = cpu; csrwMtvecIsNop(cpu, state); }), /step limit 100000 reached/);
  assert.equal(hart.c[0x342], 1, 'mcause: fetch access fault');
  assert.equal(hart.c[0x341], 0, 'mepc');
  assert.equal(hart.c[0x343], 0, 'mtval');
});

// DIV by zero writes 0 instead of -1, so rv32um-p-div fails at its x/0 cases.
const divByZeroIsZero = wrap(0x33, (real, c, w) => {
  const rd = w >> 7 & 31;
  if (w >>> 25 !== 1 || (w >> 12 & 7) !== 4 || c.regs[w >> 20 & 31] !== 0) return real(c, w);
  if (rd) c.regs[rd] = 0;
});

needsBuild('a DIV by zero that gives 0 fails rv32um-p-div and leaves mul and rem passing', () => {
  const r = run(elf('div', 'rv32um'), divByZeroIsZero);
  assert.equal(r.mret, true);
  assert.equal(r.tohost % 2, 1);
  assert.ok(r.tohost > 1, 'tohost ' + r.tohost);
  assert.equal(passed(r), false);
  for (const control of ['mul', 'rem']) assert.ok(passed(run(elf(control, 'rv32um'), divByZeroIsZero)), control + ' must still pass');
}, 'rv32um');

// SC always stores rs2 and reports success, so rv32ua-p-lrsc fails where it expects an SC to fail.
const scAlwaysSucceeds = wrap(0x2f, (real, c, w) => {
  if ((w >> 12 & 7) !== 2 || w >>> 27 !== 3) return real(c, w);
  const rd = w >> 7 & 31;
  c.bus.store32(c.regs[w >> 15 & 31], c.regs[w >> 20 & 31]);
  if (rd) c.regs[rd] = 0;
});

needsBuild('an SC that always succeeds fails rv32ua-p-lrsc and leaves amoadd_w and amoswap_w passing', () => {
  const r = run(elf('lrsc', 'rv32ua'), scAlwaysSucceeds);
  assert.equal(r.mret, true);
  assert.equal(r.tohost % 2, 1);
  assert.ok(r.tohost > 1, 'tohost ' + r.tohost);
  assert.equal(passed(r), false);
  for (const control of ['amoadd_w', 'amoswap_w']) assert.ok(passed(run(elf(control, 'rv32ua'), scAlwaysSucceeds)), control + ' must still pass');
}, 'rv32ua');
