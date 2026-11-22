// Tests for emulator/disasm.js: disasm(word, pc = 0), one line of assembler text for one 32-bit word.
//
// The text is objdump's `-M no-aliases` form (ABI register names, 13 CSR names, absolute
// branch targets) with one space after the mnemonic. Three kinds of evidence:
//   - tests/disasm-golden.txt, generated once by tests/disasm-golden.sh from the container's objdump
//     and committed, so these tests need no objdump (AC-D1);
//   - hand rows for every reserved encoding and every deliberate difference from objdump (AC-D2 to D9);
//   - an agreement sweep against the emulator's own illegal-instruction trap (AC-D10): a word prints
//     as `.word` exactly when a fresh Cpu running rv32i traps on it with mcause 2.
// Words are literal hex from the spec, checked against the RISC-V bit layouts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { disasm } from '../emulator/disasm.js';
import { Cpu } from '../emulator/cpu.js';
import { Bus, RAM_BASE } from '../emulator/memory.js';
import { rv32i } from '../emulator/rv32i.js';

const MNEMONICS = [
  'lui', 'auipc', 'jal', 'jalr', 'beq', 'bne', 'blt', 'bge', 'bltu', 'bgeu',
  'lb', 'lh', 'lw', 'lbu', 'lhu', 'sb', 'sh', 'sw',
  'addi', 'slti', 'sltiu', 'xori', 'ori', 'andi', 'slli', 'srli', 'srai',
  'add', 'sub', 'sll', 'slt', 'sltu', 'xor', 'srl', 'sra', 'or', 'and',
  'fence', 'fence.i', 'ecall', 'ebreak', 'mret', 'wfi',
  'mul', 'mulh', 'mulhsu', 'mulhu', 'div', 'divu', 'rem', 'remu',
  'lr.w', 'sc.w', 'amoswap.w', 'amoadd.w', 'amoxor.w', 'amoand.w', 'amoor.w',
  'amomin.w', 'amomax.w', 'amominu.w', 'amomaxu.w',
  'csrrw', 'csrrs', 'csrrc', 'csrrwi', 'csrrsi', 'csrrci',
];

// The table parser strips \r because a Windows checkout may add it.
const rows = readFileSync(new URL('./disasm-golden.txt', import.meta.url), 'utf8')
  .split('\n')
  .map(line => line.replace(/\r$/, ''))
  .filter(line => line !== '' && !line.startsWith('#'))
  .map(line => {
    const m = /^([0-9a-f]{8}) ([0-9a-f]{8}) (.+)$/.exec(line);
    assert.ok(m, 'bad golden row: ' + line);
    return { pc: parseInt(m[1], 16), word: parseInt(m[2], 16), text: m[3] };
  });

const unknown = word => '.word 0x' + word.toString(16);

function expectAll(table, label) {
  const bad = [];
  for (const [word, want] of table) {
    const got = disasm(word);
    if (got !== want) bad.push('0x' + word.toString(16) + ': got ' + JSON.stringify(got) + ' want ' + JSON.stringify(want));
  }
  assert.equal(bad.length, 0, label + ': ' + bad.length + ' of ' + table.length + ' rows differ: ' + bad.slice(0, 6).join(' | '));
}

const expectUnknown = (words, label) => expectAll(words.map(w => [w, unknown(w)]), label);

test('AC-D1: every golden row prints as objdump does, for uint32 and int32 input', () => {
  const stems = new Set(rows.map(r => r.text.split(' ')[0].replace(/\.(aqrl|aq|rl)$/, '')));
  const missing = MNEMONICS.filter(m => !stems.has(m));
  assert.deepEqual(missing, [], 'golden table lacks mnemonics: ' + missing.join(' '));
  for (const suffix of ['.aq', '.rl', '.aqrl']) {
    assert.ok(rows.some(r => r.text.split(' ')[0].endsWith(suffix)), 'no row with suffix ' + suffix);
  }
  assert.ok(rows.length >= 300, 'only ' + rows.length + ' golden rows');

  const bad = [];
  for (const { pc, word, text } of rows) {
    for (const [form, input] of [['uint32', word], ['int32', word | 0]]) {
      const got = disasm(input, pc);
      if (got !== text) bad.push(form + ' pc ' + pc.toString(16) + ' word ' + word.toString(16) + ': got ' + JSON.stringify(got) + ' want ' + JSON.stringify(text));
    }
  }
  assert.equal(bad.length, 0, bad.length + ' mismatches, first: ' + bad.slice(0, 6).join(' | '));
});

test('AC-D2: unknown opcodes and compressed words print as .word with unpadded lowercase hex', () => {
  assert.equal(disasm(0x00000000), '.word 0x0');
  assert.equal(disasm(0xffffffff), '.word 0xffffffff');
  assert.equal(disasm(-1), '.word 0xffffffff');
  assert.equal(disasm(0x00004501), '.word 0x4501');
  assert.equal(disasm(0x0000006b), '.word 0x6b');
  assert.equal(disasm(0x00000007), '.word 0x7');
  assert.equal(disasm(0x00000053), '.word 0x53');
  assert.equal(disasm(0x0000001b), '.word 0x1b');
  assert.equal(disasm(0x0000003b), '.word 0x3b');
  assert.equal(disasm(0x0000007f), '.word 0x7f');
});

test('AC-D3: reserved funct7 and shift-amount bits in OP and OP-IMM print as .word', () => {
  expectUnknown([
    0x42b50533, 0x04b50533, 0x80b50533, 0x40b51533, 0x40b52533,
    0x40351513, 0x02351513, 0x02355513, 0x42355513,
  ], 'OP and OP-IMM');
});

test('AC-D4: reserved LOAD, STORE, BRANCH and JALR funct3 print as .word', () => {
  expectUnknown([0x00053503, 0x00056503, 0x00057503], 'LOAD');
  expectUnknown([0x00b53023, 0x00b54023, 0x00b55023, 0x00b56023, 0x00b57023], 'STORE');
  expectUnknown([0x00b52063, 0x00b53063], 'BRANCH');
  expectUnknown([0x000510e7, 0x000570e7], 'JALR');
});

test('AC-D5: reserved AMO funct3 and funct5, and LR with rs2 set, print as .word', () => {
  expectUnknown([0x00c5b52f, 0x00c5952f], 'AMO funct3');
  expectUnknown([0x28c5a52f, 0x38c5a52f, 0x48c5a52f, 0xf8c5a52f], 'AMO funct5 5, 7, 9, 31');
  expectUnknown([0x10c5a52f], 'LR with rs2');
});

test('AC-D6: SYSTEM words other than the exact ecall, ebreak, mret and wfi print as .word', () => {
  expectUnknown([0x00004073], 'funct3 4');
  expectUnknown([0x10200073, 0x00200073, 0x12000073, 0x7b200073, 0x00d00073], 'other funct3 0 instructions');
  expectUnknown([0x000000f3, 0x00008073, 0x302000f3, 0x10508073, 0x80000073], 'stray rd, rs1 or bit 31');
});

test('AC-D7: FENCE prints its pred and succ sets and ignores fm, rd and rs1; FENCE.I ignores its fields', () => {
  expectAll([
    [0x0000000f, 'fence 0,0'],
    [0x0100000f, 'fence w,0'],
    [0x8330000f, 'fence rw,rw'],
    [0x0ff5050f, 'fence iorw,iorw'],
    [0x0010100f, 'fence.i'],
    [0x0005150f, 'fence.i'],
  ], 'fence rows');
  expectUnknown([0x0000200f, 0x0000300f, 0x0000700f], 'MISC-MEM funct3 2, 3, 7');
});

test('AC-D8: CSR numbers without a name print as hex, in every Zicsr form', () => {
  expectAll([
    [0x18002573, 'csrrs a0,0x180,zero'],
    [0xc0002573, 'csrrs a0,0xc00,zero'],
    [0x3b051073, 'csrrw zero,0x3b0,a0'],
    [0x7c045073, 'csrrwi zero,0x7c0,8'],
    [0x30202573, 'csrrs a0,0x302,zero'],
    [0x30302573, 'csrrs a0,0x303,zero'],
    [0x30602573, 'csrrs a0,0x306,zero'],
    [0x30802573, 'csrrs a0,0x308,zero'],
    [0x33f02573, 'csrrs a0,0x33f,zero'],
    [0x34502573, 'csrrs a0,0x345,zero'],
    [0x34802573, 'csrrs a0,0x348,zero'],
    [0xf1002573, 'csrrs a0,0xf10,zero'],
    [0xf1502573, 'csrrs a0,0xf15,zero'],
    [0x00002573, 'csrrs a0,0x0,zero'],
  ], 'unnamed CSRs');
});

test('AC-D9: targets are pc plus offset mod 2^32, pc defaults to 0, and calls keep no state', () => {
  assert.equal(disasm(0x010000ef), 'jal ra,0x10');
  assert.equal(disasm(0x010000ef, 0x80000000), 'jal ra,0x80000010');
  assert.equal(disasm(0x010000ef, 0xfffffff8), 'jal ra,0x8');
  assert.equal(disasm(0xfeb50ee3), 'beq a0,a1,0xfffffffc');
  assert.equal(disasm(0xfeb50ee3, 0x80000004), 'beq a0,a1,0x80000000');
  assert.equal(disasm(0x00b50533, 0x1234), 'add a0,a0,a1');

  assert.equal(disasm(0x00000517, 0x80000000), 'auipc a0,0x0');
  assert.equal(disasm(0x01050513, 0x80000004), 'addi a0,a0,16');
  assert.equal(disasm(0x00000517, 0x80000000), 'auipc a0,0x0');
});

test('AC-D10: .word appears exactly when the emulator traps as illegal, and no word throws or prints undefined or NaN', () => {
  const ILLEGAL = 2, SENTINEL = 0x7777, MCAUSE = 0x342;
  const SYSTEM = 0x73;

  // The emulator's verdict: does a fresh M-mode Cpu take an illegal-instruction trap on this word?
  function trapsAsIllegal(word) {
    const bus = new Bus(4096);
    const cpu = new Cpu(bus);
    rv32i(cpu);
    cpu.pc = RAM_BASE + 0x400;
    bus.ram.set([word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff], 0x400);
    cpu.c[MCAUSE] = SENTINEL;
    cpu.step();
    return cpu.c[MCAUSE] === ILLEGAL;
  }

  const words = [];
  for (let opcode = 0; opcode < 128; opcode++) {
    for (let funct3 = 0; funct3 < 8; funct3++) {
      for (const funct7 of [0x00, 0x01, 0x20, 0x21, 0x7f]) {
        for (const rs2 of [0, 12]) {
          words.push(((funct7 << 25) | (rs2 << 20) | (11 << 15) | (funct3 << 12) | (10 << 7) | opcode) >>> 0);
        }
      }
    }
  }
  for (const exact of [0x00000073, 0x00100073, 0x30200073, 0x10500073]) {
    words.push(exact);
    for (let bit = 0; bit < 32; bit++) words.push((exact ^ (1 << bit)) >>> 0);
  }
  let seed = 0x2545f491;
  for (let i = 0; i < 4096; i++) {
    seed ^= seed << 13; seed >>>= 0;
    seed ^= seed >>> 17;
    seed ^= seed << 5; seed >>>= 0;
    words.push(seed);
  }

  const bad = [];
  for (const word of words) {
    let text;
    try {
      text = disasm(word);
    } catch (e) {
      bad.push('0x' + word.toString(16) + ' threw ' + e);
      continue;
    }
    if (typeof text !== 'string' || text === '' || /undefined|NaN/.test(text)) {
      bad.push('0x' + word.toString(16) + ' printed ' + JSON.stringify(text));
      continue;
    }
    const csr = (word & 0x7f) === SYSTEM && [1, 2, 3, 5, 6, 7].includes((word >>> 12) & 7);
    const isWord = text.startsWith('.word ');
    if (csr) {
      if (isWord) bad.push('0x' + word.toString(16) + ' is a Zicsr word but printed ' + text);
    } else if (isWord !== trapsAsIllegal(word)) {
      bad.push('0x' + word.toString(16) + ' printed ' + JSON.stringify(text) + ' but the emulator ' + (isWord ? 'executes' : 'traps on') + ' it');
    }
  }
  assert.ok(words.length > 10000, 'word set too small: ' + words.length);
  assert.equal(bad.length, 0, bad.length + ' of ' + words.length + ' words disagree, first: ' + bad.slice(0, 6).join(' | '));
});
