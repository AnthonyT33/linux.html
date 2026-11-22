// Generator for tests/term-capture.bin, the fixture of tests/term.test.mjs (issue #36).
// Not a test: its name does not match node --test's patterns, so `make test` never runs it.
//
// It boots the reference Image in-process, logs in as root, runs six commands
// (uname -a, ls /, cat /proc/cpuinfo, a typo fixed with DEL, clear, echo done) and
// writes every byte the guest sent to the UART. Regenerate it only inside the
// container, after `make ref-image`, from the repo root:
//
//   docker run --rm -e LHTML_IN_CONTAINER=1 -v "$PWD":/work -w /work linuxhtml-tools node tests/term-capture.mjs
//
// The result must keep the size (4,010 bytes) and SHA-256 asserted by test R0 in
// tests/term.test.mjs, which the final line prints. Those only change if the emulator
// or the reference image changes on purpose, and then the offsets in R1 and R2 must be
// re-derived from the new bytes.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { machine } from '../emulator/node-runner.js';

const out = [];
const m = machine(new Uint8Array(readFileSync('build/ref/Image')), new Uint8Array(readFileSync('build/dts/ref.dtb')), b => out.push(b));
const s = () => Buffer.from(out).toString('latin1');
const until = (from, end) => { while (!s().slice(from).endsWith(end)) { if (m.steps > 2e9 || m.stopped) throw new Error('stuck: ' + JSON.stringify(s().slice(-300))); m.run(65536); } };
const type = t => m.rx.push(...Buffer.from(t, 'latin1'));
until(0, 'login: ');
const login = out.length;
type('root\n'); until(login, '# ');
for (const c of ['uname -a\n', 'ls /\n', 'cat /proc/cpuinfo\n', 'echx\x7fo hi\n', 'clear\n', 'echo done\n']) { const k = out.length; type(c); until(k, '# '); }
const bytes = Buffer.from(out);
writeFileSync('tests/term-capture.bin', bytes);
console.log(bytes.length, createHash('sha256').update(bytes).digest('hex'));
