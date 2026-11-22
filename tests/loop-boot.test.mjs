// Boot of the reference image through the yielding run loop (issue #37): machine() from
// emulator/machine.js driven by web/loop.js on a virtual clock, with keys sent as
// send(key(event)) and output fed through the real term(). It needs build/ref/Image and
// build/dts/ref.dtb, which `make ref-image` makes, and fails in the container or is skipped
// on a host without them (the rule of node-boot.test.mjs).
//
// The host is virtual: now() is the milliseconds slept plus m.steps / 1e4, a 10 MIPS machine,
// and `later` only stores the one callback, which pump() runs, adding its delay to the sleep.
// So the run is deterministic and takes as long as the emulator does, not as long as the guest
// sleeps. Latencies and the idle cost go out as diagnostics (#37's measurements).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const IMAGE = fileURLToPath(new URL('../build/ref/Image', import.meta.url));
const DTB = fileURLToPath(new URL('../build/dts/ref.dtb', import.meta.url));
const missing = [IMAGE, DTB].filter((f) => !existsSync(f));
const MISSING = `${missing.join(' and ')} missing: run \`make ref-image\` to fetch them`;

function needsBuild(name, opts, fn) {
  if (missing.length === 0) return test(name, opts, fn);
  if (process.env.LHTML_IN_CONTAINER === '1') return test(name, () => assert.fail(MISSING));
  test(name, { ...opts, skip: MISSING }, fn);
}

// Steps an idle guest may run in 2,000 virtual ms: 10% of the 20 million a busy one runs in that time (10 MIPS).
// The reference guest wakes about every 7 ms and costs about 1.02 million, so 1e6 would be too tight.
const IDLE_STEPS = 2e6;
const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];

needsBuild('the reference image boots through the run loop: login, shell, idle cost, idle and busy echo, Ctrl-C, a 90-character line and a multi-line send',
  { timeout: 600000 },
  async (t) => {
    const { machine } = await import('../emulator/machine.js');
    const { loop, key } = await import('../web/loop.js');
    const { term } = await import('../web/term.js');
    const o = [];
    const m = machine(new Uint8Array(readFileSync(IMAGE)), new Uint8Array(readFileSync(DTB)), (b) => o.push(b));
    const write = term();
    let slept = 0, live = null, ids = 0, log = '', lines = [''];
    const delays = [];
    const now = () => slept + m.steps / 1e4;
    const later = (fn, ms) => {
      assert.ok(!live, 'later was called while an earlier callback is still pending');
      delays.push(ms);
      live = { id: ++ids, fn, ms };
      return ids;
    };
    const cancel = (id) => { if (live && live.id === id) live = null; };
    const show = (bytes) => {
      for (const b of bytes) log += String.fromCharCode(b);
      lines = write(bytes);
    };
    const tail = () => log.slice(-2048);

    // Runs pending callbacks until cond() holds, failing with the output tail on a stop, a dead loop or a guard.
    const pump = (what, cond, { steps = 2e9, ms = 6e4 } = {}) => {
      const s0 = m.steps, t0 = slept;
      while (!cond()) {
        const end = () => `${what}; last 2 KB of output:\n${tail()}`;
        if (m.stopped) assert.fail(`guest stopped (0x${m.stopped.toString(16)}) before ${end()}`);
        if (m.steps - s0 >= steps) assert.fail(`${steps} steps spent before ${end()}`);
        if (slept - t0 >= ms) assert.fail(`${ms} virtual ms asleep before ${end()}`);
        assert.ok(live, `the loop left nothing scheduled before ${end()}`);
        const p = live;
        live = null;
        if (p.ms > 0) slept += p.ms;
        p.fn();
      }
    };

    const send = loop(m, o, show, now, later, cancel);
    const press = (k, mods) => send(key({ key: k, ctrlKey: false, altKey: false, metaKey: false, ...mods }));
    const typeText = (s) => { for (const c of s) press(c); };
    const started = Date.now();

    pump('the login prompt', () => log.endsWith('login: '));
    const loginSteps = m.steps;

    let mark = log.length;
    typeText('root');
    press('Enter');
    pump('the shell prompt after root', () => log.slice(mark).endsWith('# '));
    const promptSteps = m.steps;

    const idle = { steps: m.steps, slept, delays: delays.length };
    pump('2000 virtual ms of idle within 2e6 steps', () => slept - idle.slept >= 2000, { steps: 2e6 });
    const idleSteps = m.steps - idle.steps, naps = delays.slice(idle.delays).filter((ms) => ms > 0);
    t.diagnostic(`idle: ${Math.round(idleSteps / (slept - idle.slept) * 1000)} steps per virtual second; delay P min ${Math.min(...naps)} median ${median(naps)} max ${Math.max(...naps)} ms (${naps.length} sleeps)`);
    assert.ok(idleSteps <= IDLE_STEPS, `an idle guest ran ${idleSteps} steps in ${slept - idle.slept} virtual ms`);

    mark = log.length;
    let t1 = now();
    press('e');
    pump('the echo of e', () => log.slice(mark).includes('e') || now() - t1 > 100);
    let latency = now() - t1;
    t.diagnostic(`idle echo latency ${latency.toFixed(1)} virtual ms`);
    assert.ok(log.slice(mark).includes('e') && latency <= 100, `idle echo of e took ${latency} virtual ms (limit 100); output: ${JSON.stringify(log.slice(mark))}`);
    press('Backspace');
    pump('the prompt line after Backspace', () => lines.at(-1) === '~ # ');

    mark = log.length;
    typeText('while :; do :; done');
    press('Enter');
    pump('the echoed newline of the busy loop command', () => log.slice(mark).endsWith('\r\n'));
    const busy = { slept, mark: log.length, t: now() };
    pump('200 virtual ms of the busy loop', () => now() - busy.t >= 200);
    assert.ok(slept === busy.slept, `a busy guest slept ${slept - busy.slept} virtual ms`);
    assert.ok(!log.slice(busy.mark).includes('# '), `the busy loop printed a prompt: ${JSON.stringify(log.slice(busy.mark))}`);
    mark = log.length;
    t1 = now();
    press('x');
    pump('the echo of x in the busy loop', () => log.slice(mark).includes('x') || now() - t1 > 100);
    latency = now() - t1;
    t.diagnostic(`busy echo latency ${latency.toFixed(1)} virtual ms`);
    assert.ok(log.slice(mark).includes('x') && latency <= 100, `busy echo of x took ${latency} virtual ms (limit 100)`);

    mark = log.length;
    t1 = now();
    press('c', { ctrlKey: true });
    pump('the prompt after Ctrl-C', () => log.slice(mark).endsWith('# ') || now() - t1 > 2000);
    assert.ok(log.slice(mark).endsWith('# '), `no prompt within ${now() - t1} virtual ms of Ctrl-C; output: ${JSON.stringify(tail())}`);

    mark = log.length;
    typeText('echo ' + 'x'.repeat(90));
    press('Enter');
    pump('the prompt after the 90-character echo', () => log.slice(mark).endsWith('# '));
    const out7 = log.slice(mark);
    t.diagnostic('lines holding the 90-character input: ' + JSON.stringify(lines.filter((l) => l.includes('xxxxx'))));
    assert.ok(out7.includes('\r\n' + 'x'.repeat(90) + '\r\n'), `the 90 x line is missing: ${JSON.stringify(out7)}`);

    mark = log.length;
    send('echo a\necho b\n');
    const prompts = () => log.slice(mark).split('# ').length - 1;
    pump('two prompts after two lines', () => log.slice(mark).endsWith('# ') && prompts() >= 2);
    const out8 = log.slice(mark);
    assert.ok(out8.includes('\r\na\r\n'), `line a is missing: ${JSON.stringify(out8)}`);
    assert.ok(out8.includes('\r\nb\r\n'), `line b is missing: ${JSON.stringify(out8)}`);

    assert.strictEqual(m.stopped, 0);
    const secs = (Date.now() - started) / 1000;
    t.diagnostic(`steps to login: ${loginSteps}; to the first prompt: ${promptSteps}; total: ${m.steps}; wall ${secs.toFixed(1)} s; ${Math.round(m.steps / secs)} steps/s`);
  });
