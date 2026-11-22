// Tests for emulator/cpu.js: processor state and the fetch-decode-execute cycle.
//
// A CPU is a loop that repeats three things, forever:
//   fetch    read the 32-bit instruction at pc from memory (via the bus);
//   decode   look at the low 7 bits of the word, the "opcode", to pick the
//            handler that knows what that kind of instruction does;
//   execute  run the handler, then move pc on to the next instruction.
//
// step() is exactly one turn of that loop. This slice has no real RISC-V
// instructions yet, so the tests register their own handler on opcode 0x0B
// (RISC-V "custom-0", which RV32IMA never uses) and check the machinery
// around it:
//   - the initial state: 32 registers, pc at the start of RAM (0x80000000);
//   - pc moves by 4 after each instruction, and is still the address of the
//     current instruction while its handler runs;
//   - x0 is hard-wired to zero, however a handler writes it;
//   - a word whose opcode has no handler is an illegal instruction, and the
//     error leaves pc and registers as they were;
//   - fetching from an address outside memory is a bus error, which passes
//     through unchanged (it is not an illegal instruction).
//
// Memory-map details (little-endian words, RAM base) live in memory.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cpu, IllegalInstructionError } from '../emulator/cpu.js';
import { Bus, MemoryAccessError } from '../emulator/memory.js';

const E = 0x80001000; // end of new Bus(4096)
const CUSTOM0 = 0x0b;

// Writes a 32-bit word into guest RAM at byte offset `at`, little-endian,
// straight into bus.ram so these tests do not depend on store32.
function putWord(bus, at, word) {
  bus.ram.set([word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff], at);
}

function setup() {
  const bus = new Bus(4096);
  const cpu = new Cpu(bus);
  const calls = [];
  const h = (c, instruction) => calls.push({ cpu: c, instruction, pc: c.pc });
  return { bus, cpu, calls, h };
}

// --- initial state ----------------------------------------------------------

test('a new Cpu has 32 zeroed int32 registers and pc at the start of RAM', () => {
  const bus = new Bus(4096);
  const cpu = new Cpu(bus);
  assert.equal(cpu.bus, bus);
  assert.ok(cpu.regs instanceof Int32Array);
  assert.equal(cpu.regs.length, 32);
  assert.ok(cpu.regs.every((r) => r === 0));
  assert.strictEqual(cpu.pc, 0x80000000);
});

test('handlers registered on one Cpu do not leak into another', () => {
  const bus = new Bus(4096);
  const a = new Cpu(bus);
  const b = new Cpu(bus);
  putWord(bus, 0, 0x0000000b);
  a.register(CUSTOM0, () => {});
  assert.throws(() => b.step(), IllegalInstructionError);
  a.step();
});

// --- pc and opcode decoding -------------------------------------------------

test('step calls the handler for opcode 0x0B once with (cpu, instruction) and advances pc by 4', () => {
  const { bus, cpu, calls, h } = setup();
  putWord(bus, 0, 0x0000000b);
  cpu.register(CUSTOM0, h);
  assert.equal(cpu.step(), undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cpu, cpu);
  assert.equal(calls[0].instruction, 0x0000000b);
  assert.strictEqual(cpu.pc, 0x80000004);
});

test('two steps run two instructions; pc is the current instruction address inside the handler', () => {
  const { bus, cpu, calls, h } = setup();
  putWord(bus, 0, 0x0000000b);
  putWord(bus, 4, 0x0000008b); // opcode bits [6:0] are 0x0B, bit 7 (rd) is set
  cpu.register(CUSTOM0, h);
  cpu.step();
  cpu.step();
  assert.deepEqual(calls.map((c) => c.instruction), [0x0b, 0x8b]);
  assert.deepEqual(calls.map((c) => c.pc), [0x80000000, 0x80000004]);
  assert.strictEqual(cpu.pc, 0x80000008);
});

test('the handler receives the instruction word as unsigned even when bit 31 is set', () => {
  const { bus, cpu, calls, h } = setup();
  putWord(bus, 0, 0x8000008b);
  cpu.register(CUSTOM0, h);
  cpu.step();
  assert.strictEqual(calls[0].instruction, 0x8000008b);
});

// --- x0 ---------------------------------------------------------------------

test('x0 is forced back to 0 after a handler writes it, other registers keep their value', () => {
  const { bus, cpu } = setup();
  putWord(bus, 0, 0x0000000b);
  cpu.register(CUSTOM0, (c) => { c.regs[0] = 7; c.regs[5] = 9; });
  cpu.step();
  assert.equal(cpu.regs[0], 0);
  assert.equal(cpu.regs[5], 9);
});

test('a handler never sees a non-zero x0 left over from an earlier instruction', () => {
  const { bus, cpu } = setup();
  putWord(bus, 0, 0x0000000b);
  putWord(bus, 4, 0x0000000b);
  const seen = [];
  cpu.register(CUSTOM0, (c) => {
    seen.push(c.regs[0]);
    if (seen.length === 1) c.regs[0] = -1;
  });
  cpu.step();
  cpu.step();
  assert.deepEqual(seen, [0, 0]);
  assert.equal(cpu.regs[0], 0);
});

// --- illegal instructions ---------------------------------------------------

test('an all-zero word with no handlers throws IllegalInstructionError and changes no state', () => {
  const { cpu } = setup();
  cpu.regs[1] = 42;
  assert.throws(() => cpu.step(), (e) => {
    assert.ok(e instanceof IllegalInstructionError);
    assert.equal(e.name, 'IllegalInstructionError');
    assert.ok(!(e instanceof MemoryAccessError));
    assert.equal(e.pc, 0x80000000);
    assert.equal(e.instruction, 0);
    return true;
  });
  assert.strictEqual(cpu.pc, 0x80000000);
  assert.equal(cpu.regs[1], 42);
});

test('the illegal-instruction error reports the unsigned word and the pc of that instruction', () => {
  const { bus, cpu } = setup();
  cpu.pc = 0x80000008;
  putWord(bus, 8, 0xffffffff);
  assert.throws(() => cpu.step(), (e) => {
    assert.ok(e instanceof IllegalInstructionError);
    assert.strictEqual(e.pc, 0x80000008);
    assert.strictEqual(e.instruction, 0xffffffff);
    assert.match(e.message, /0x80000008/);
    assert.match(e.message, /0xffffffff/);
    return true;
  });
});

test('opcodes 0x13 and 0x4B stay illegal when only 0x0B is registered, and the handler is not called', () => {
  for (const word of [0x00000013, 0x0000004b]) {
    const { bus, cpu, calls, h } = setup();
    putWord(bus, 0, word);
    cpu.register(CUSTOM0, h);
    assert.throws(() => cpu.step(), (e) => {
      assert.ok(e instanceof IllegalInstructionError);
      assert.equal(e.instruction, word);
      return true;
    });
    assert.equal(calls.length, 0);
    assert.strictEqual(cpu.pc, 0x80000000);
  }
});

// --- fetch outside memory ---------------------------------------------------

test('fetching from address 0 throws the bus error unchanged and leaves pc alone', () => {
  const { cpu } = setup();
  cpu.pc = 0;
  assert.throws(() => cpu.step(), (e) => {
    assert.ok(e instanceof MemoryAccessError);
    assert.equal(e.address, 0);
    assert.equal(e.size, 4);
    assert.equal(e.kind, 'load');
    return true;
  });
  assert.strictEqual(cpu.pc, 0);
});

test('a fetch that straddles the end of RAM reports the pc as the error address', () => {
  const { cpu } = setup();
  cpu.pc = E - 2;
  assert.throws(() => cpu.step(), (e) => {
    assert.ok(e instanceof MemoryAccessError);
    assert.equal(e.address, E - 2);
    return true;
  });
  assert.strictEqual(cpu.pc, E - 2);
});

// --- register() -------------------------------------------------------------

test('register rejects opcodes outside 0..127 and non-integers, and accepts both ends of the range', () => {
  const { cpu, h } = setup();
  assert.throws(() => cpu.register(128, h), RangeError);
  assert.throws(() => cpu.register(-1, h), RangeError);
  assert.throws(() => cpu.register(1.5, h), RangeError);
  assert.equal(cpu.register(0, h), undefined);
  assert.equal(cpu.register(127, h), undefined);
});

test('registering the same opcode again replaces the earlier handler', () => {
  const { bus, cpu } = setup();
  putWord(bus, 0, 0x0000000b);
  const first = [];
  const second = [];
  cpu.register(CUSTOM0, (c, i) => first.push(i));
  cpu.register(CUSTOM0, (c, i) => second.push(i));
  cpu.step();
  assert.equal(first.length, 0);
  assert.deepEqual(second, [0x0b]);
});
