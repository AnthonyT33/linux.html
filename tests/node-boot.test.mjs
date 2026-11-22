// Headless boot of the reference image (issue #32): machine() in-process, no CLI.
//
// Boots build/ref/Image with build/dts/ref.dtb (both made by `make ref-image`) to the
// login prompt, logs in as root, and runs one command. The step counts and wall time go
// out as test diagnostics: they are the measurement #34 needs. With either file missing
// the test fails in the container (every container run of make sets LHTML_IN_CONTAINER=1,
// so a missing build can never pass silently) and is skipped on a developer's host.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { machine } from '../emulator/node-runner.js';

const IMAGE = fileURLToPath(new URL('../build/ref/Image', import.meta.url));
const DTB = fileURLToPath(new URL('../build/dts/ref.dtb', import.meta.url));
const missing = [IMAGE, DTB].filter((f) => !existsSync(f));
const MISSING = `${missing.join(' and ')} missing: run \`make ref-image\` to fetch them`;

// Same convention as riscv-tests.test.mjs: runs normally, fails in the container, or is skipped on a host.
function needsBuild(name, opts, fn) {
  if (missing.length === 0) return test(name, opts, fn);
  if (process.env.LHTML_IN_CONTAINER === '1') return test(name, () => assert.fail(MISSING));
  test(name, { ...opts, skip: MISSING }, fn);
}

const GUARD_STEPS = 2e9;
const CHUNK = 65536;

needsBuild('the reference image boots headless to a login prompt, a root shell, and a command that prints 42',
  { timeout: 600000 },
  (t) => {
    const out = [];
    const m = machine(new Uint8Array(readFileSync(IMAGE)), new Uint8Array(readFileSync(DTB)), (b) => out.push(b));
    const all = () => Buffer.from(out).toString('latin1');
    const tail = () => all().slice(-2048);
    const started = Date.now();

    // Runs in chunks until done(output since `from`) holds; fails with the output tail on a hang or an early stop.
    const runUntil = (from, done, what) => {
      while (!done(all().slice(from))) {
        if (m.steps >= GUARD_STEPS) assert.fail(`no ${what} after ${m.steps} steps; last 2 KB of output:\n${tail()}`);
        if (m.stopped) assert.fail(`guest stopped (0x${m.stopped.toString(16)}) before ${what}; last 2 KB of output:\n${tail()}`);
        m.run(CHUNK);
      }
    };
    const type = (s) => m.rx.push(...Buffer.from(s, 'latin1'));

    runUntil(0, (o) => o.endsWith('login: '), 'login prompt');
    assert.ok(all().includes('Linux version 6.1.14'), 'kernel banner missing; last 2 KB:\n' + tail());
    const loginSteps = m.steps;

    let mark = out.length;
    type('root\n');
    runUntil(mark, (o) => o.endsWith('# '), 'shell prompt');
    const promptSteps = m.steps;

    mark = out.length;
    type('echo $((6*7))\n');
    runUntil(mark, (o) => o.endsWith('# '), 'prompt after the command');
    assert.ok(all().slice(mark).includes('42'), 'command output missing; last 2 KB:\n' + tail());
    assert.strictEqual(m.stopped, 0);

    const secs = (Date.now() - started) / 1000;
    t.diagnostic(`steps to login: ${loginSteps}; steps to the first shell prompt: ${promptSteps}; steps total: ${m.steps}; wall ${secs.toFixed(1)} s; ${Math.round(m.steps / secs)} steps/s`);
  });
