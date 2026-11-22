// The terminal text model in web/term.js (issue #36): UART bytes in, an array of line strings out.
// The reference log is tests/term-capture.bin, made by tests/term-capture.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Loaded inside each test so that a missing module fails the tests that need it but not the fixture check R0.
const mod = import('../web/term.js');
mod.catch(() => {});

const w = async s => (await mod).term()(Buffer.from(s, 'latin1'));
const sp = n => ' '.repeat(n);
const cap = readFileSync(new URL('./term-capture.bin', import.meta.url));
const pre = async n => [...(await mod).term()(cap.subarray(0, n))];

test('T1 printable bytes are written at the cursor and overwrite what is there', async () => {
  assert.deepStrictEqual(await w('hi'), ['hi']);
  assert.deepStrictEqual(await w('abc\rX'), ['Xbc']);
  assert.deepStrictEqual([...(await mod).term()([])], ['']);
});

test('T2 LF moves down and keeps the column, adding a line only at the end', async () => {
  assert.deepStrictEqual(await w('a\nb'), ['a', ' b']);
  assert.deepStrictEqual(await w('a\r\n'), ['a', '']);
  assert.deepStrictEqual(await w('a\r\nb\x1b[Hc\nd'), ['c', 'bd']);
});

test('T3 BS moves left, stops at column 0 and erases nothing', async () => {
  assert.deepStrictEqual(await w('ab\b\bc'), ['cb']);
  assert.deepStrictEqual(await w('\bab'), ['ab']);
  assert.deepStrictEqual(await w('ab\b'), ['ab']);
});

test('T4 TAB jumps to the next multiple of 8 strictly above the column and writes nothing', async () => {
  assert.deepStrictEqual(await w('a\tb'), ['a' + sp(7) + 'b']);
  assert.deepStrictEqual(await w('abcdefgh\tx'), ['abcdefgh' + sp(8) + 'x']);
  assert.deepStrictEqual(await w('\t\tx'), [sp(16) + 'x']);
  assert.deepStrictEqual(await w('a\t\r\n'), ['a', '']);
});

test('T5 control bytes other than CR, LF, BS, TAB and ESC are ignored', async () => {
  assert.deepStrictEqual(await w('a\x00\x07\x0b\x0c\x0e\x1fb'), ['ab']);
});

test('T6 escape sequences: H homes, J cuts, every other final is swallowed', async () => {
  const rows = [
    ['\x1b[1;34mbin\x1b[m ok', ['bin ok']],
    ['x\x1b[?25ly', ['xy']],
    ['abc\r\x1b[Kd', ['dbc']],
    ['a\r\nb\x1b[Ac', ['a', 'bc']],
    ['a\x1bcb', ['ab']],
    ['ab\r\ncd\x1b[HX', ['Xb', 'cd']],
    ['abc\r\ndef\r\nghi\x1b[H\nd\x1b[J', ['abc', 'd']],
  ];
  for (const [input, lines] of rows) assert.deepStrictEqual(await w(input), lines, JSON.stringify(input));
});

test('T7 an escape sequence and the whole log can be split across write calls anywhere', async () => {
  const { term } = await mod;
  const t = term();
  t(Buffer.from('a\x1b'));
  t(Buffer.from('[1;3'));
  assert.deepStrictEqual(t(Buffer.from('4mb')), ['ab']);

  const bytes = cap.subarray(0, 3950);
  const whole = [...term()(bytes)];
  const one = term();
  let last;
  for (const b of bytes) last = one([b]);
  assert.deepStrictEqual([...last], whole);
});

test('T8 scrollback keeps the newest 1000 lines and the cursor stays on the last one', async () => {
  const { term } = await mod;
  const t = term();
  let s = '';
  for (let i = 0; i < 1500; i++) s += 'x' + i + '\r\n';
  const lines = [...t(Buffer.from(s))];
  assert.equal(lines.length, 1000);
  assert.equal(lines[0], 'x501');
  assert.equal(lines[998], 'x1499');
  assert.equal(lines[999], '');
  const after = t(Buffer.from('y'));
  assert.equal(after.length, 1000);
  assert.equal(after[999], 'y');
});

test('T9 two models do not share state', async () => {
  const { term } = await mod;
  const a = term(), b = term();
  const la = [...a(Buffer.from('a'))];
  const lb = [...b(Buffer.from('b'))];
  assert.deepStrictEqual(la, ['a']);
  assert.deepStrictEqual(lb, ['b']);
  assert.deepStrictEqual([...a([])], ['a']);
});

test('T10 a Uint8Array and an Array of the same bytes give the same strings', async () => {
  const { term } = await mod;
  const bytes = [...Buffer.from('ab\r\ncd\t\x1b[1mx', 'latin1')];
  const fromTyped = [...term()(Uint8Array.from(bytes))];
  const fromArray = [...term()(bytes)];
  assert.deepStrictEqual(fromTyped, fromArray);
  assert.deepStrictEqual(fromArray, ['ab', 'cd' + sp(6) + 'x']);
  for (const l of fromArray) assert.equal(typeof l, 'string');
});

test('R0 the reference log is 4010 bytes with the pinned SHA-256', () => {
  assert.equal(cap.length, 4010);
  assert.equal(createHash('sha256').update(cap).digest('hex'), '1f232b02afe574675480b20764cdabce79b1f415d28c76457baf6d3582b30b04');
});

test('R1 the boot log up to the login prompt renders as its text with CRs removed', async () => {
  const lines = await pre(3394);
  const oracle = cap.subarray(0, 3394).toString('latin1').replace(/\r/g, '').split('\n');
  assert.equal(oracle.length, 50);
  assert.deepStrictEqual(lines, oracle);
  assert.equal(lines[0], '[    0.000000] Linux version 6.1.14 (cnlohr@cnlohr-1520) (riscv32-buildroot-linux-uclibc-gcc.br_real (Buildroot 2023.02-145-gf6c5488ad2) 12.2.0, GNU ld (GNU Binutils) 2.38) #4 Sat Mar 25 09:20:08 EDT 2023');
  assert.equal(lines[1], '[    0.000000] Machine model: riscv-minimal-nommu,qemu');
  assert.equal(lines[44], '[   34.758656] Run /init as init process');
  assert.equal(lines[45], '');
  assert.equal(lines[46], 'Welcome to Buildroot');
  assert.equal(lines[47], 'buildroot login: root');
  assert.equal(lines[48], "Jan  1 00:00:59 login[29]: root login on 'console'");
  assert.equal(lines[49], '~ # ');
});

test('R2 the shell session renders after each prompt', async () => {
  const last = async (n, k) => (await pre(n)).slice(-k);
  assert.deepStrictEqual(await last(3482, 3), [
    '~ # uname -a',
    'Linux buildroot 6.1.14 #4 Sat Mar 25 09:20:08 EDT 2023 riscv32 GNU/Linux',
    '~ # ',
  ]);
  assert.deepStrictEqual(await last(3822, 5), [
    '~ # ls /',
    'bin      init     linuxrc  opt      run      tmp',
    'dev      lib      media    proc     sbin     usr',
    'etc      lib32    mnt      root     sys      var',
    '~ # ',
  ]);
  const cpu = [['processor', 7], ['hart', 12], ['isa', 13], ['mmu', 13], ['mvendorid', 7], ['marchid', 9], ['mimpid', 10]];
  const vals = ['0', '0', 'rv32ima', 'none', '0x0', '0x0', '0x0'];
  assert.deepStrictEqual(await last(3950, 10), [
    '~ # cat /proc/cpuinfo',
    ...cpu.map(([k, pad], i) => k + sp(pad) + ': ' + vals[i]),
    '',
    '~ # ',
  ]);
  assert.deepStrictEqual(await last(3972, 3), ['~ # echo hi', 'hi', '~ # ']);
  assert.deepStrictEqual(await pre(3989), ['~ # ']);
  assert.deepStrictEqual(await pre(4010), ['~ # echo done', 'done', '~ # ']);
});
