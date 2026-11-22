// Tests for emulator/machine.js (issue #37): machine(image, dtb, out), moved out of
// node-runner.js so the browser can load it, and now also returning `timer`, the CLINT
// mapped at 0x11000000. The rest of machine()'s contract (layout, UART, the tick rule,
// stops) stays covered by node-runner.test.mjs through the re-export.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const CMP_LO = 0x11004000, CMP_HI = 0x11004004, TIME_LO = 0x1100bff8;

test('M1 machine() returns the CLINT as timer, and node-runner.js exports the same machine', async () => {
  const { machine } = await import('../emulator/machine.js');
  const m = machine(new Uint8Array(4), new Uint8Array(1536), () => {});
  m.cpu.bus.go(CMP_LO, 4, 7000);
  m.cpu.bus.go(CMP_HI, 4, 0);
  assert.ok(m.timer.r === 7000, 'r ' + m.timer.r);
  m.timer.tick(9);
  assert.equal(m.cpu.bus.go(TIME_LO, 4), 9);
  assert.strictEqual((await import('../emulator/node-runner.js')).machine, machine);
});

const strip = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const NODE_NAMES = /node:|\b(?:require|process|Buffer)\b/;
const imports = (code) => [...code.matchAll(/\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2]);

// Every module reachable from `entry` through its relative import specifiers, as { href: code without comments },
// plus the specifiers that are not relative (those name a package or node:).
function closure(entry, readText = (url) => readFileSync(url, 'utf8')) {
  const files = {}, bare = [], todo = [new URL(entry, import.meta.url)];
  while (todo.length) {
    const url = todo.pop();
    if (files[url.href]) continue;
    files[url.href] = strip(readText(url));
    for (const spec of imports(files[url.href])) spec.startsWith('.') ? todo.push(new URL(spec, url)) : bare.push(spec);
  }
  return { files, bare };
}

test('E1 machine.js and every module it imports are free of node:, require, process and Buffer, and machine.js has an export', () => {
  const src = {
    'a.js': ["import { b } from './b.js';", "export { c } from './c.js';", "import './d.js';"].join('\n'),
    'b.js': ['const x = 1; // process', '/* Buffer */'].join('\n'),
    'c.js': 'export const c = process.argv;',
    'd.js': "import fs from 'node:fs';",
  };
  const fake = closure('file:///a.js', (url) => src[url.pathname.slice(1)]);
  assert.deepStrictEqual(Object.keys(fake.files).sort(), ['file:///a.js', 'file:///b.js', 'file:///c.js', 'file:///d.js']);
  assert.deepStrictEqual(Object.entries(fake.files).filter(([, code]) => NODE_NAMES.test(code)).map(([k]) => k).sort(), ['file:///c.js', 'file:///d.js']);
  assert.deepStrictEqual(fake.bare, ['node:fs']);

  const real = closure('../emulator/machine.js');
  assert.ok(Object.keys(real.files).length >= 4, 'import walk found ' + Object.keys(real.files));
  assert.deepStrictEqual(real.bare, []);
  for (const [name, code] of Object.entries(real.files)) assert.ok(!NODE_NAMES.test(code), name + ' names ' + code.match(NODE_NAMES)?.[0]);
  assert.ok(/\bexport\b/.test(real.files[new URL('../emulator/machine.js', import.meta.url).href]));
});
