// The terminal page web/template.html and the browser-safety of web/term.js (issue #36).
// Node has no DOM and no network, so P1, P2 and P4 scan the shipped source and P3 runs the
// inline script in node:vm against a stub <pre>.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { machine as realMachine } from '../emulator/machine.js';
import { disasm } from '../emulator/disasm.js';
import { MemoryAccessError, hex } from '../emulator/memory.js';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const html = () => read('../web/template.html');

test('P1 the page has no netcheck finding, and the checker flags each kind of external load', async () => {
  const { netcheck } = await import('../tools/netcheck.js');
  assert.deepStrictEqual(netcheck(html()), []);
  for (const bad of ['<script src=a.js>', '<link href=x.css>', 'body{background:url(x.png)}', '@import "x.css"', 'import("./term.js")', 'fetch("x")', '<img src=x>', 'new XMLHttpRequest', '<a href="https://x">']) {
    assert.notDeepStrictEqual(netcheck(bad), [], bad);
  }
});

test('P2 the page has only the allowed tags, one pre, one style and one attribute-less script, and no comments', () => {
  const text = html();
  const allowed = ['!doctype', 'html', 'head', 'body', 'meta', 'title', 'style', 'pre', 'script'];
  const tags = [...text.matchAll(/<\/?([a-z!][a-z0-9-]*)/gi)].map(m => m[1].toLowerCase());
  assert.deepStrictEqual(tags.filter(t => !allowed.includes(t)), []);
  assert.equal((text.match(/<pre\b/gi) || []).length, 1);
  assert.equal((text.match(/<style\b/gi) || []).length, 1);
  assert.equal((text.match(/<script\b/gi) || []).length, 1);
  assert.equal((text.match(/<script>/g) || []).length, 1);
  assert.ok(!text.includes('<!--'));
});

// A <pre> that clamps scrollTop to the current scrollHeight, as a browser does, always holds a string in textContent
// (null and undefined give '', anything else is converted), and refuses any markup route.
function stubPage() {
  const pre = {
    _text: '',
    get textContent() { return this._text; },
    set textContent(v) { this._text = v == null ? '' : String(v); },
    _top: 0,
    get scrollTop() { return this._top; },
    set scrollTop(v) { this._top = Math.min(v, this.scrollHeight); },
    get scrollHeight() { return 16 * this.textContent.split('\n').length; },
    set innerHTML(v) { throw new Error('innerHTML'); },
    set outerHTML(v) { throw new Error('outerHTML'); },
    insertAdjacentHTML() { throw new Error('insertAdjacentHTML'); },
  };
  const document = {
    body: { firstChild: pre, firstElementChild: pre, children: [pre] },
    querySelector: () => pre,
    getElementsByTagName: () => [pre],
  };
  return { pre, document };
}

test('P3 the inline script keeps one model across show calls, sets text only through textContent and scrolls to the end', async () => {
  const { term } = await import('../web/term.js');
  const script = html().match(/<script>([\s\S]*?)<\/script>/)[1];
  const { pre, document } = stubPage();
  const ctx = vm.createContext({ term, document });
  vm.runInContext(script, ctx);
  const show = vm.runInContext('show', ctx);

  show(Uint8Array.from(Buffer.from('a\r\nb')));
  assert.equal(pre.textContent, 'a\nb');
  assert.ok(pre.scrollTop >= 32, 'scrollTop ' + pre.scrollTop);

  show([0x63]);
  assert.equal(pre.textContent, 'a\nbc');

  show(Buffer.from('\r\n<b>&amp;</b>'));
  assert.ok(pre.textContent.endsWith('\n<b>&amp;</b>'), JSON.stringify(pre.textContent));
  assert.ok(pre.scrollTop >= pre.scrollHeight, `scrollTop ${pre.scrollTop} < scrollHeight ${pre.scrollHeight}`);
});

test('P4 term.js is free of imports and of DOM and Node names, and has an export', () => {
  const code = read('../web/term.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const name of ['import', 'require', 'process', 'Buffer', 'document', 'window', 'globalThis', 'self', 'navigator']) {
    assert.ok(!new RegExp('\\b' + name + '\\b').test(code), name);
  }
  assert.ok(/\bexport\b/.test(code));
});

// The inline script against a fake machine that prints "hi" on its first run, and fake timers that never fire.
async function bootedPage() {
  const { term } = await import('../web/term.js');
  const { loop, key } = await import('../web/loop.js');
  const script = html().match(/<script>([\s\S]*?)<\/script>/)[1];
  const { pre, document } = stubPage();
  const calls = { machine: [], ids: [], clears: [] };
  const listeners = {};
  let out, first = true;
  const m = {
    rx: [], stopped: 0, cpu: fakeCpu(), timer: { r: undefined, tick() {} }, h: false,
    run() { if (first) { first = false; out(104); out(105); } },
  };
  const machine = (i, d, o) => { calls.machine.push([i, d, o]); out = o; return m; };
  const setTimeout = () => { calls.ids.push(100 + calls.ids.length); return calls.ids.at(-1); };
  const clearTimeout = (id) => calls.clears.push(id);
  const addEventListener = (type, fn) => { listeners[type] = fn; };
  document.addEventListener = addEventListener;
  const ctx = vm.createContext({ term, loop, key, Date, performance, document, setTimeout, clearTimeout, machine, addEventListener });
  vm.runInContext(script, ctx);
  const image = new Uint8Array(3), dtb = new Uint8Array(4);
  vm.runInContext('boot', ctx)(image, dtb);
  return { m, pre, calls, image, dtb, handler: handlerOf(ctx, document, listeners), ctx };
}

// A browser's Window has on<type> only for some events: keydown yes, paste no (oncopy/oncut/onpaste live on Document and
// HTMLElement), so assigning a bare global onpaste makes a plain variable that no event ever reaches.
// An on<type> handler that returns exactly false cancels the event, as preventDefault() does; addEventListener ignores the return.
const handlerOf = (ctx, document, listeners, windowHas = new Set(['keydown'])) => (type) => {
  const prop = [windowHas.has(type) ? ctx['on' + type] : undefined, document['on' + type]].find((f) => typeof f === 'function');
  if (!prop) return listeners[type];
  return function (e) {
    const r = prop.call(this, e);
    if (r === false && e && typeof e === 'object') e.defaultPrevented = true;
    return r;
  };
};

const keyEvent = (key, mods = {}) => {
  const e = { key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mods, prevented: 0, defaultPrevented: false };
  e.preventDefault = () => { e.prevented++; e.defaultPrevented = true; };
  return e;
};

test('P5 boot wires the machine, the loop and keydown: mapped keys reach the guest and are prevented, unmapped keys are left to the browser', async () => {
  const { m, pre, calls, image, dtb, handler } = await bootedPage();
  assert.equal(calls.machine.length, 1);
  assert.strictEqual(calls.machine[0][0], image);
  assert.strictEqual(calls.machine[0][1], dtb);
  assert.equal(typeof calls.machine[0][2], 'function');
  assert.equal(pre.textContent, 'hi');
  assert.ok(calls.ids.length >= 1, 'setTimeout was called');

  const keydown = handler('keydown');
  assert.equal(typeof keydown, 'function', 'a keydown handler');
  const a = keyEvent('a');
  keydown(a);
  assert.equal(m.rx.at(-1), 97);
  assert.equal(a.prevented, 1);
  assert.ok(calls.clears.includes(calls.ids[0]), 'clearTimeout got the id setTimeout returned: ' + calls.clears);

  const before = [...m.rx];
  const shift = keyEvent('Shift', { shiftKey: true });
  keydown(shift);
  assert.equal(shift.prevented, 0);
  assert.deepStrictEqual(m.rx, before);

  const ctrlC = keyEvent('c', { ctrlKey: true });
  keydown(ctrlC);
  assert.equal(m.rx.at(-1), 3);
  assert.equal(ctrlC.prevented, 1);
});

test('P6 boot wires paste: the clipboard text, read as text, goes to the guest with its CRLF as CR', async () => {
  const { m, handler } = await bootedPage();
  const paste = handler('paste');
  assert.equal(typeof paste, 'function', 'no paste handler is delivered: document.onpaste is not set (a bare global onpaste is inert in a browser, Window has no onpaste)');
  const asked = [];
  const before = m.rx.length;
  paste({ clipboardData: { getData: (type) => (asked.push(type), 'ls\r\n') }, preventDefault() {} });
  assert.deepStrictEqual(m.rx.slice(before), [108, 115, 13]);
  assert.equal(asked.length, 1);
  assert.ok(['text', 'text/plain'].includes(String(asked[0])), 'getData asked for ' + asked[0]);
});

test('P7 a key press leaves no global k behind: the handler keeps its mapped key local', async () => {
  const { m, handler, ctx } = await bootedPage();
  handler('keydown')(keyEvent('a'));
  assert.equal(m.rx.at(-1), 97, 'the key reached the guest, so the handler ran');
  assert.ok(!Object.prototype.hasOwnProperty.call(ctx, 'k'), 'the context has an own property k: ' + JSON.stringify(ctx.k));
  assert.equal(vm.runInContext('typeof k', ctx), 'undefined');
});

// The run controls (issue #39) and the panels (issue #40). The clock advances 100 ms per call, so every batch is exactly one
// run(1024), and the timers record their callbacks so a test fires the pending one by hand. makeMachine(image, dtb, out)
// builds the fake or real machine. The context offers what the packed script has and the page may use besides the
// template's own names: disasm (a wrapper that counts calls and their argument counts, and passes every argument on) and
// memory.js's hex, and prompt (a fake that returns the queued answers, then null as a cancelled dialog does, and counts its
// calls), nothing more.
async function controlPage(makeMachine, image = new Uint8Array(3), dtb = new Uint8Array(4), answers = []) {
  const { term } = await import('../web/term.js');
  const { loop, key } = await import('../web/loop.js');
  const script = html().match(/<script>([\s\S]*?)<\/script>/)[1];
  const { pre, document } = stubPage();
  const timers = [], listeners = {}, disasmArgs = [];
  let t = 0, m;
  const Date = { now: () => (t += 100) };
  const setTimeout = (fn, ms) => timers.push({ fn, ms, cancelled: false, ran: false }) - 1;
  const clearTimeout = (id) => { if (timers[id]) timers[id].cancelled = true; };
  const addEventListener = (type, fn) => { listeners[type] = fn; };
  document.addEventListener = addEventListener;
  const machine = (i, d, o) => (m = makeMachine(i, d, o));
  const counted = (...a) => (disasmArgs.push(a.length), disasm(...a));
  const asked = { calls: 0, queue: [...answers] };
  const prompt = () => (asked.calls++, asked.queue.length ? asked.queue.shift() : null);
  const ctx = vm.createContext({ term, loop, key, disasm: counted, hex, prompt, Date, document, setTimeout, clearTimeout, machine, addEventListener });
  vm.runInContext(script, ctx);
  vm.runInContext('boot', ctx)(image, dtb);
  const pending = () => timers.filter((x) => !x.cancelled && !x.ran);
  const firePending = () => { const x = pending().at(-1); x.ran = true; x.fn(); };
  return { m, pre, ctx, timers, pending, firePending, disasmArgs, asked, handler: handlerOf(ctx, document, listeners) };
}

// The cpu fields the panel reads. bus.go is as strict as the real one: a method (it uses this), it takes any address
// as int32 or uint32, and it throws MemoryAccessError unless all n bytes lie in RAM, [0x80000000, 0x80000000 + ram.length).
// bus.ram is the byte array and bus.regions the [base, end] pairs of the real bus (4 of them, RAM first; a real region also
// has a device as its third element, which the page must never use).
const REAL_REGIONS = [[0x80000000, 0x84000000], [0x10000000, 0x10000100], [0x11000000, 0x11010000], [0x11100000, 0x11101000]];
function fakeCpu({ pc = 0x80000000, p = 3, words = {}, regs = [], csrs = {}, ram = new Uint8Array(0x4000000), regions = REAL_REGIONS } = {}) {
  const cpu = {
    regs: new Int32Array(32), pc, p, c: new Int32Array(4096),
    bus: {
      calls: [], words, ram, regions: regions.map((r) => [...r]),
      go(a, n) {
        this.calls.push([a, n]);
        a >>>= 0;
        if (a < 0x80000000 || a + n > 0x80000000 + this.ram.length) throw new MemoryAccessError(a, n, 'load');
        return (this.words[a] ?? 0x13) >>> 0;
      },
    },
  };
  cpu.c[0x301] = 0x40101101;
  regs.forEach((v, i) => { cpu.regs[i] = v; });
  for (const [n, v] of Object.entries(csrs)) cpu.c[n] = v;
  return cpu;
}

// No own `h`, as the real machine. run(1) calls onStep(out, how many single steps so far), which a test uses to print;
// every other run calls onBatch(out, how many such runs so far). Both also get the cpu, so a test can write RAM or a1.
// steps counts as the real machine does: every run(n) adds n before onStep or onBatch is called, so after batch k of the
// default 1024-step runs it is 1024 * k, and one F9 adds 1.
function fakeMachine(onStep = () => {}, { onBatch = () => {}, ...cpuInit } = {}) {
  const runs = [];
  return (i, d, out) => {
    const cpu = fakeCpu(cpuInit);
    const m = {
      rx: [], stopped: 0, cpu, timer: { r: undefined, tick() {} }, runs, steps: 0,
      run(n) {
        runs.push(n);
        m.steps += n;
        if (n === 1) onStep(out, runs.filter((r) => r === 1).length, cpu);
        else onBatch(out, runs.filter((r) => r !== 1).length, cpu);
      },
    };
    return m;
  };
}

// Prints text through the machine's out(), one char code per call, as the UART does.
const say = (out, text) => { for (const ch of text) out(ch.charCodeAt()); };

// Panel text: "\n" then the current-instruction line, then 41 values in rows of eight (x0..x31, the eight trap CSRs, priv).
// Written out as literals; each instruction line is checked against disasm when the file loads.
const instrLine = (line) => {
  const [pc, word, ...text] = line.trim().split(' ');
  const got = disasm(parseInt(word, 16), parseInt(pc, 16));
  if (got !== text.join(' ')) throw new Error(`fixture "${line}": ${word} at ${pc} disassembles to "${got}"`);
  return line;
};
const ZERO_ROW = '00000000 00000000 00000000 00000000 00000000 00000000 00000000 00000000';
const ZERO_TAIL = [ZERO_ROW, ZERO_ROW, ZERO_ROW, ZERO_ROW, ZERO_ROW, '00000003'].join('\n');
const D = '\n' + instrLine('80000000 00000013 addi zero,zero,0') + '\n' + ZERO_TAIL;
const FAULT_D = '\n00000000 ????????\n' + ZERO_TAIL;

// The memory block that follows the panel while held (issue #41): six map lines (the four bus regions, then the image and the
// dtb), then the 16-line hex view. S is the default one: the default fake (image 3 bytes, dtb 4 bytes, a1 0) with the window at
// 0x80000000 over zeroed RAM. The helpers below build the other expected blocks.
const MAP_REGIONS = '\n80000000 84000000 ram\n10000000 10000100 uart\n11000000 11010000 clint\n11100000 11101000 syscon';
const mapOf = (image, dtb) => `${MAP_REGIONS}\n${image} image\n${dtb} dtb`;
const MAP_DEFAULT = mapOf('80000000 80000003', '00000000 00000004');
const S = MAP_DEFAULT + [
  '\n80000000 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n80000010 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n80000020 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n80000030 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n80000040 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n80000050 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n80000060 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n80000070 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n80000080 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n80000090 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n800000a0 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n800000b0 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n800000c0 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n800000d0 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n800000e0 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
  '\n800000f0 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ................',
].join('');
const h8 = (v) => hex(v).slice(2);
const zeroRow = (a) => `\n${h8(a)}${' 00'.repeat(16)} ${'.'.repeat(16)}`;
const outRow = (a) => `\n${h8(a)}${' ??'.repeat(16)} ${'.'.repeat(16)}`;
const rowOf = (a, bytes, ascii) => `\n${h8(a)} ${bytes} ${ascii}`;
const view = (base, row = zeroRow, row0 = row(base)) => row0 + Array.from({ length: 15 }, (_, k) => row(base + 16 * (k + 1))).join('');
// The boot timeline (issue #42) is the 5 lines after the view: four stages, each `<instruction count> <marker>` or `- <marker>`
// while not reached, then `<m.steps> now`. TL0 is the form with no stage reached. Whole texts are compared with trimEnd(); the
// fourth line ends in a space but is not the last line, so it is compared exactly.
const TL0 = (now) => `\n- Linux version\n- init process\n- login:\n- # \n${now} now`;
const lastLines = (pre, from, to) => '\n' + pre.textContent.trimEnd().split('\n').slice(from, to).join('\n');
const viewOf = (pre) => lastLines(pre, -21, -5);
const tlOf = (pre) => lastLines(pre, -5);

// A handler that returns exactly false cancels the event, so a key press fails if it does.
const press = (keydown, name) => {
  const e = keyEvent(name);
  const r = keydown(e);
  assert.notStrictEqual(r, false, `${name}: the handler returned false, which cancels the event`);
  return e;
};

// The five window keys while held are cancelled, by a false return or by preventDefault().
const nav = (keydown, name) => {
  const e = keyEvent(name);
  keydown(e);
  assert.equal(e.defaultPrevented, true, `${name} was not cancelled`);
  return e;
};

const f8 = () => keyEvent('F8');
const f9 = () => keyEvent('F9');

test('R1 F8 pauses the loop, and the next F8 resumes it with a batch run at once', async () => {
  const { m, pre, timers, firePending, handler } = await controlPage(fakeMachine());
  const keydown = handler('keydown');
  assert.deepStrictEqual(m.runs, [1024]);

  keydown(f8());
  assert.ok(m.h, 'paused: m.h is truthy');
  assert.deepStrictEqual(m.runs, [1024]);
  assert.deepStrictEqual(m.rx, []);
  assert.equal(pre.textContent.trimEnd(), D + S + TL0(m.steps));

  const timersBefore = timers.length;
  firePending();
  assert.deepStrictEqual(m.runs, [1024], 'the held batch ran nothing');
  assert.equal(timers.length, timersBefore, 'the held batch scheduled nothing');
  assert.equal(pre.textContent.trimEnd(), D + S + TL0(m.steps));

  keydown(f8());
  assert.ok(!m.h, 'resumed: m.h is falsy');
  assert.deepStrictEqual(m.runs, [1024, 1024], 'a batch ran before the handler returned');
  assert.equal(timers.length, timersBefore + 1, 'and scheduled the next one');
  assert.equal(pre.textContent, '', 'the panel is gone');

  firePending();
  assert.deepStrictEqual(m.runs, [1024, 1024, 1024], 'the loop is running again');
});

test('R2 F9 while paused runs exactly one step, shows its output before returning and never resumes', async () => {
  const { m, pre, timers, pending, firePending, handler } = await controlPage(fakeMachine((out, n) => { if (n === 1) out(120); }));
  const keydown = handler('keydown');
  keydown(f8());
  firePending();
  const timersBefore = timers.length;

  keydown(f9());
  assert.deepStrictEqual(m.runs, [1024, 1], 'one run(1)');
  assert.equal(pre.textContent.trimEnd(), 'x' + D + S + TL0(m.steps));
  assert.ok(m.h, 'still held');
  assert.equal(timers.length, timersBefore, 'no setTimeout');

  keydown(f9());
  assert.deepStrictEqual(m.runs, [1024, 1, 1]);
  assert.equal(pre.textContent.trimEnd(), 'x' + D + S + TL0(m.steps));
  assert.ok(m.h, 'still held');
  assert.equal(timers.length, timersBefore, 'no setTimeout');
  assert.equal(pending().length, 0, 'nothing is pending');

  keydown(f8());
  assert.deepStrictEqual(m.runs, [1024, 1, 1, 1024], 'F8 resumes after stepping');
});

test('R3 F9 while running pauses the machine, so the pending batch then runs nothing', async () => {
  const { m, firePending, handler } = await controlPage(fakeMachine());
  assert.ok(!m.h, 'running at boot');
  handler('keydown')(f9());
  assert.ok(m.h, 'paused');
  assert.deepStrictEqual(m.runs, [1024, 1]);
  firePending();
  assert.deepStrictEqual(m.runs, [1024, 1], 'the pending batch ran nothing');
});

test('R4 keys and paste while paused are queued for the guest and do not resume the loop', async () => {
  const { m, firePending, handler } = await controlPage(fakeMachine());
  const keydown = handler('keydown');
  keydown(f8());
  firePending();

  const a = keyEvent('a');
  keydown(a);
  assert.deepStrictEqual(m.rx, [97]);
  assert.equal(a.prevented, 1);
  assert.deepStrictEqual(m.runs, [1024]);

  handler('paste')({ clipboardData: { getData: () => 'b\n' }, preventDefault() {} });
  assert.deepStrictEqual(m.rx, [97, 98, 13]);
  assert.deepStrictEqual(m.runs, [1024]);

  keydown(f8());
  assert.deepStrictEqual(m.runs, [1024, 1024], 'resume runs a batch');
  assert.deepStrictEqual(m.rx, [97, 98, 13], 'the queued bytes are still there for the guest');
});

test('R5 F8, F9 and the window keys send nothing to the guest and leave no page globals behind', async () => {
  const { m, ctx, asked, handler } = await controlPage(fakeMachine(), undefined, undefined, ['80000000']);
  const keydown = handler('keydown');
  const names = () => Object.getOwnPropertyNames(ctx).sort();
  const afterBoot = names();
  for (const k of ['F8', 'F9', 'PageDown', 'PageUp', 'Home', 'End', 'F2', 'F8', 'PageDown', 'Home', 'End', 'F2', 'F9', 'F8']) {
    keydown(keyEvent(k));
    assert.deepStrictEqual(m.rx, [], k);
  }
  assert.equal(asked.calls, 1, 'prompt is called by F2 while held, and by nothing else');
  keydown(keyEvent('a'));
  assert.equal(m.rx.at(-1), 97);
  assert.deepStrictEqual(names(), afterBoot);
});

// lui a0,0x10000 / addi a1,x0,120 / sb a1,0(a0) / jal x0,-4: print "x" forever.
const PRINT_X = [
  [0x10000537, 'lui a0,0x10000'],
  [0x07800593, 'addi a1,zero,120'],
  [0x00b50023, 'sb a1,0(a0)'],
  [0xffdff06f, 'jal zero,0x80000008'],
];
PRINT_X.forEach(([word, text], i) => {
  const got = disasm(word, 0x80000000 + 4 * i);
  if (got !== text) throw new Error(`fixture PRINT_X[${i}]: ${word.toString(16)} disassembles to "${got}", expected "${text}"`);
});

const S_X = mapOf('80000000 80000010', '83fff940 83ffff40')
  + view(0x80000000, zeroRow, rowOf(0x80000000, '37 05 00 10 93 05 80 07 23 00 b5 00 6f f0 df ff', '7.......#...o...'));
const PANEL_A = '\n' + instrLine('80000008 00b50023 sb a1,0(a0)') + '\n' + [
  ZERO_ROW,
  '00000000 00000000 10000000 00000078 00000000 00000000 00000000 00000000',
  ZERO_ROW, ZERO_ROW, ZERO_ROW, '00000003',
].join('\n') + S_X;
const PANEL_B = '\n' + instrLine('8000000c ffdff06f jal zero,0x80000008') + PANEL_A.slice(PANEL_A.indexOf('\n', 1));

test('C2 with the real machine one F9 is one instruction, its output and the state after it are shown at once, and resume continues from there', async () => {
  const image = Uint8Array.from(PRINT_X.flatMap(([w]) => [w & 255, w >>> 8 & 255, w >>> 16 & 255, w >>> 24 & 255]));
  const { m: M, pre, firePending, handler } = await controlPage(realMachine, image, new Uint8Array(1536));
  const keydown = handler('keydown');
  assert.equal(M.steps, 1024);
  assert.equal(pre.textContent, 'x'.repeat(511));

  press(keydown, 'F8');
  firePending();
  assert.equal(M.steps, 1024);
  assert.equal(pre.textContent.trimEnd(), 'x'.repeat(511) + PANEL_A + TL0(1024));

  const seen = [], texts = [];
  for (let i = 0; i < 4; i++) {
    press(keydown, 'F9');
    seen.push([M.steps, pre.textContent.indexOf('\n'), M.cpu.pc]);
    texts.push(pre.textContent.trimEnd());
  }
  assert.deepStrictEqual(seen, [
    [1025, 512, 0x8000000c],
    [1026, 512, 0x80000008],
    [1027, 513, 0x8000000c],
    [1028, 513, 0x80000008],
  ]);
  assert.deepStrictEqual(texts, [
    'x'.repeat(512) + PANEL_B + TL0(1025),
    'x'.repeat(512) + PANEL_A + TL0(1026),
    'x'.repeat(513) + PANEL_B + TL0(1027),
    'x'.repeat(513) + PANEL_A + TL0(1028),
  ]);

  press(keydown, 'F8');
  assert.equal(M.steps, 2052);
  assert.equal(pre.textContent, 'x'.repeat(1025));
});

test('C1 F8 pause shows the current instruction, x0 to x31, the eight trap CSRs in the runner order and the privilege, in a text that ends at the bottom of the view', async () => {
  const { m, pre, handler, disasmArgs } = await controlPage(fakeMachine(undefined, {
    pc: 0x80000010, p: 0, words: { 0x80000010: 0x00051463 },
    regs: Array.from({ length: 32 }, (_, i) => -i),
    csrs: { 0x300: 1, 0x304: 2, 0x344: 3, 0x305: 4, 0x340: 5, 0x341: 6, 0x342: 7, 0x343: 8 },
  }));
  press(handler('keydown'), 'F8');
  assert.equal(pre.textContent.trimEnd(), [
    '',
    instrLine('80000010 00051463 bne a0,zero,0x80000018'),
    '00000000 ffffffff fffffffe fffffffd fffffffc fffffffb fffffffa fffffff9',
    'fffffff8 fffffff7 fffffff6 fffffff5 fffffff4 fffffff3 fffffff2 fffffff1',
    'fffffff0 ffffffef ffffffee ffffffed ffffffec ffffffeb ffffffea ffffffe9',
    'ffffffe8 ffffffe7 ffffffe6 ffffffe5 ffffffe4 ffffffe3 ffffffe2 ffffffe1',
    '00000001 00000002 00000003 00000004 00000005 00000006 00000007 00000008',
    '00000000',
  ].join('\n') + mapOf('80000000 80000003', 'fffffff5 fffffff9') + view(0x80000000) + TL0(m.steps));
  assert.ok(pre.scrollTop >= pre.scrollHeight, `scrollTop ${pre.scrollTop} < scrollHeight ${pre.scrollHeight}`);
  assert.ok(m.cpu.bus.calls.every(([a, n]) => a === 0x80000010 && n === 4), 'the word is read with go(pc, 4): ' + JSON.stringify(m.cpu.bus.calls));
  assert.ok(disasmArgs.length >= 1 && disasmArgs.every((n) => n === 2), 'disasm is called with exactly (word, pc): ' + disasmArgs);
});

test('C3 F8 resume removes the panel even when the resume batch prints nothing, and a later batch does not bring it back', async () => {
  const { m, pre, firePending, handler } = await controlPage(fakeMachine());
  const keydown = handler('keydown');
  press(keydown, 'F8');
  firePending();
  assert.equal(pre.textContent.trimEnd(), D + S + TL0(m.steps));

  press(keydown, 'F8');
  assert.equal(pre.textContent, '');
  assert.deepStrictEqual(m.runs, [1024, 1024], 'the resume batch ran before the handler returned');

  firePending();
  assert.deepStrictEqual(m.runs, [1024, 1024, 1024]);
  assert.equal(pre.textContent, '');
});

test('C4 while the machine runs no panel work is done, before, during or after a pause', async () => {
  const printed = fakeMachine(undefined, { onBatch: (out, k) => out(0x60 + k) });
  const { m, pre, firePending, handler, disasmArgs } = await controlPage(printed);
  const keydown = handler('keydown');
  const work = () => [disasmArgs.length, m.cpu.bus.calls.length];
  for (let i = 0; i < 3; i++) firePending();
  assert.equal(pre.textContent, 'abcd');
  assert.deepStrictEqual(work(), [0, 0]);

  press(keydown, 'F8');
  assert.ok(disasmArgs.length >= 1, 'the pause disassembled the current instruction');
  const held = work();

  press(keydown, 'F8');
  for (let i = 0; i < 3; i++) firePending();
  assert.deepStrictEqual(work(), held);
  assert.equal(pre.textContent, 'abcdefgh');
});

test('C5 a pc that no bus region maps shows ???????? for the instruction and does not throw, on F8 and on F9', async () => {
  const { m, pre, firePending, handler } = await controlPage(fakeMachine((out, n) => { if (n === 1) out(120); }, { pc: 0 }));
  const keydown = handler('keydown');
  assert.doesNotThrow(() => press(keydown, 'F8'));
  firePending();
  assert.equal(pre.textContent.trimEnd(), FAULT_D + S + TL0(m.steps));

  assert.doesNotThrow(() => press(keydown, 'F9'));
  assert.equal(m.runs.at(-1), 1);
  assert.equal(pre.textContent.trimEnd(), 'x' + FAULT_D + S + TL0(m.steps));
});

for (const pc of [0x7ffffffc, 0x84000000, 0x90000000, 0xfffffffc]) {
  test(`C5b pc ${hex(pc)} is outside RAM and shows ???????? without reading the bus, on F8 and on F9`, async () => {
    const { m, pre, firePending, handler } = await controlPage(fakeMachine((out, n) => { if (n === 1) out(120); }, { pc }));
    const keydown = handler('keydown');
    const fault = `\n${hex(pc).slice(2)} ????????\n${ZERO_TAIL}`;
    assert.doesNotThrow(() => press(keydown, 'F8'));
    firePending();
    assert.equal(pre.textContent.trimEnd(), fault + S + TL0(m.steps));

    assert.doesNotThrow(() => press(keydown, 'F9'));
    assert.equal(pre.textContent.trimEnd(), 'x' + fault + S + TL0(m.steps));
    assert.deepStrictEqual(m.cpu.bus.calls, [], 'the bus was read for a pc outside RAM');
  });
}

test('C5c the last full word of RAM, pc 0x83fffffc, is read and shown decoded, not as ????????', async () => {
  const { m, pre, handler } = await controlPage(fakeMachine(undefined, { pc: 0x83fffffc }));
  press(handler('keydown'), 'F8');
  assert.equal(pre.textContent.trimEnd(), '\n' + instrLine('83fffffc 00000013 addi zero,zero,0') + '\n' + ZERO_TAIL + S + TL0(m.steps));
  assert.deepStrictEqual(m.cpu.bus.calls, [[0x83fffffc, 4]]);
});

// The memory map and hex view (issue #41). Every test here is held (F8) unless it says otherwise.
const M1_ROWS = [
  ['00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f', '................'],
  ['10 11 12 13 14 15 16 17 18 19 1a 1b 1c 1d 1e 1f', '................'],
  ['20 21 22 23 24 25 26 27 28 29 2a 2b 2c 2d 2e 2f', ' !"#$%&\'()*+,-./'],
  ['30 31 32 33 34 35 36 37 38 39 3a 3b 3c 3d 3e 3f', '0123456789:;<=>?'],
  ['40 41 42 43 44 45 46 47 48 49 4a 4b 4c 4d 4e 4f', '@ABCDEFGHIJKLMNO'],
  ['50 51 52 53 54 55 56 57 58 59 5a 5b 5c 5d 5e 5f', 'PQRSTUVWXYZ[\\]^_'],
  ['60 61 62 63 64 65 66 67 68 69 6a 6b 6c 6d 6e 6f', '`abcdefghijklmno'],
  ['70 71 72 73 74 75 76 77 78 79 7a 7b 7c 7d 7e 7f', 'pqrstuvwxyz{|}~.'],
  ['80 81 82 83 84 85 86 87 88 89 8a 8b 8c 8d 8e 8f', '................'],
  ['90 91 92 93 94 95 96 97 98 99 9a 9b 9c 9d 9e 9f', '................'],
  ['a0 a1 a2 a3 a4 a5 a6 a7 a8 a9 aa ab ac ad ae af', '................'],
  ['b0 b1 b2 b3 b4 b5 b6 b7 b8 b9 ba bb bc bd be bf', '................'],
  ['c0 c1 c2 c3 c4 c5 c6 c7 c8 c9 ca cb cc cd ce cf', '................'],
  ['d0 d1 d2 d3 d4 d5 d6 d7 d8 d9 da db dc dd de df', '................'],
  ['e0 e1 e2 e3 e4 e5 e6 e7 e8 e9 ea eb ec ed ee ef', '................'],
  ['f0 f1 f2 f3 f4 f5 f6 f7 f8 f9 fa fb fc fd fe ff', '................'],
];

const P_M1 = '\n' + instrLine('80000040 00000013 addi zero,zero,0') + '\n' + [
  ZERO_ROW,
  '00000000 00000000 00000000 00000078 00000000 00000000 00000000 00000000',
  ZERO_ROW, ZERO_ROW, ZERO_ROW, '00000003',
].join('\n');

test('M1 F8 shows the RAM map, then 16 rows of the 256 bytes at 0x80000000 as address, hex bytes and printable ASCII, below the panel', async () => {
  const regs = [];
  regs[11] = 0x83fff000;
  const { m, pre, handler, disasmArgs } = await controlPage(
    fakeMachine(undefined, { pc: 0x80000040, regs, onBatch: (out, k, cpu) => { cpu.regs[11] = 0x78; } }),
    new Uint8Array(0x123), new Uint8Array(0x100));
  m.cpu.bus.ram.set(Uint8Array.from({ length: 256 }, (_, j) => j));
  press(handler('keydown'), 'F8');
  assert.equal(pre.textContent.trimEnd(),
    P_M1 + mapOf('80000000 80000123', '83fff000 83fff100') + M1_ROWS.map(([bytes, ascii], k) => rowOf(0x80000000 + 16 * k, bytes, ascii)).join('') + TL0(m.steps));
  assert.ok(pre.scrollTop >= pre.scrollHeight, `scrollTop ${pre.scrollTop} < scrollHeight ${pre.scrollHeight}`);
  assert.ok(m.cpu.bus.calls.length >= 1 && m.cpu.bus.calls.every(([a, n]) => a === 0x80000040 && n === 4), 'only the word at pc is read through go: ' + JSON.stringify(m.cpu.bus.calls));
  assert.ok(disasmArgs.length >= 1 && disasmArgs.every((n) => n === 2), 'disasm is called with exactly (word, pc): ' + disasmArgs);
});

test('M2 PageDown and PageUp move the window by 256 bytes while held, the base survives resume and pause, and each key redraws the whole text and is cancelled', async () => {
  const { m, pre, timers, firePending, handler } = await controlPage(fakeMachine(undefined, { onBatch: (out, k) => { if (k === 1) out(113); } }));
  const keydown = handler('keydown');
  m.cpu.bus.ram[0] = 0x11;
  m.cpu.bus.ram[0x100] = 0xaa;
  const at0 = 'q' + D + MAP_DEFAULT + view(0x80000000, zeroRow, rowOf(0x80000000, '11' + ' 00'.repeat(15), '.'.repeat(16)));
  const at100 = 'q' + D + MAP_DEFAULT + view(0x80000100, zeroRow, rowOf(0x80000100, 'aa' + ' 00'.repeat(15), '.'.repeat(16)));
  const below = 'q' + D + MAP_DEFAULT + view(0x7fffff00, outRow);
  const quiet = (name, text) => {
    const runs = [...m.runs], timerCount = timers.length;
    pre.scrollTop = 0;
    nav(keydown, name);
    assert.equal(pre.textContent.trimEnd(), text + TL0(m.steps), name);
    assert.deepStrictEqual(m.runs, runs, `${name} ran something`);
    assert.equal(timers.length, timerCount, `${name} scheduled a timer`);
    assert.deepStrictEqual(m.rx, [], `${name} reached the guest`);
    assert.ok(pre.scrollTop >= pre.scrollHeight, `${name}: scrollTop ${pre.scrollTop} < scrollHeight ${pre.scrollHeight}`);
  };

  press(keydown, 'F8');
  firePending();
  assert.equal(pre.textContent.trimEnd(), at0 + TL0(m.steps));
  quiet('PageDown', at100);

  press(keydown, 'F8');
  assert.equal(pre.textContent, 'q', 'resume shows the terminal text only');
  firePending();
  press(keydown, 'F8');
  assert.equal(pre.textContent.trimEnd(), at100 + TL0(m.steps), 'the base is kept over the resume');

  quiet('PageUp', at0);
  quiet('PageUp', below);
});

test('M3 Home moves the window to pc and End to sp (as an unsigned address, not x1 or x3), and neither runs a step', async () => {
  const { m, pre, handler } = await controlPage(fakeMachine(undefined, {
    pc: 0x80000010, words: { 0x80000010: 0x00051463 }, regs: [0, 0x80002000, 0x80ffe000, 0x80003000],
  }));
  const keydown = handler('keydown');
  const ram = m.cpu.bus.ram;
  ram.set([0x63, 0x14, 0x05, 0x00], 0x10);
  ram.set([0xde, 0xad, 0xbe, 0xef], 0xffe000);
  ram.set([0x21, 0x22, 0x23, 0x24], 0x2000);
  ram.set([0x31, 0x32, 0x33, 0x34], 0x3000);
  const P = '\n' + instrLine('80000010 00051463 bne a0,zero,0x80000018') + '\n' + [
    '00000000 80002000 80ffe000 80003000 00000000 00000000 00000000 00000000',
    ZERO_ROW, ZERO_ROW, ZERO_ROW, ZERO_ROW, '00000003',
  ].join('\n');
  const mapText = mapOf('80000000 80000003', '00000000 00000004');

  press(keydown, 'F8');
  nav(keydown, 'Home');
  assert.equal(pre.textContent.trimEnd(), P + mapText + view(0x80000010, zeroRow, rowOf(0x80000010, '63 14 05 00' + ' 00'.repeat(12), 'c' + '.'.repeat(15))) + TL0(m.steps));
  nav(keydown, 'End');
  assert.equal(pre.textContent.trimEnd(), P + mapText + view(0x80ffe000, zeroRow, rowOf(0x80ffe000, 'de ad be ef' + ' 00'.repeat(12), '.'.repeat(16))) + TL0(m.steps));
  assert.deepStrictEqual(m.runs, [1024], 'no step or batch ran');
  assert.deepStrictEqual(m.rx, []);
});

test('M4 F2 asks once for a hex address and jumps there, shows ?? past the end of RAM, and a cancelled, bad or 0x-prefixed answer is handled', async () => {
  const ram = new Uint8Array(0x4000000);
  ram.set([0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48], 0x3fffff8);
  const { m, pre, asked, handler } = await controlPage(fakeMachine(undefined, { ram }), undefined, undefined, ['83fffff8', null, 'zz', '0x10000000']);
  const keydown = handler('keydown');
  const withView = (v) => D + MAP_DEFAULT + v + TL0(m.steps);
  const edge = withView(view(0x83fffff8, outRow, rowOf(0x83fffff8, '41 42 43 44 45 46 47 48' + ' ??'.repeat(8), 'ABCDEFGH........')));

  press(keydown, 'F8');
  nav(keydown, 'F2');
  assert.equal(pre.textContent.trimEnd(), edge, 'the address 83fffff8');
  nav(keydown, 'F2');
  assert.equal(pre.textContent.trimEnd(), edge, 'a cancelled prompt leaves the base alone');
  nav(keydown, 'F2');
  assert.equal(pre.textContent.trimEnd(), edge, 'text that is not hex leaves the base alone');
  nav(keydown, 'F2');
  assert.equal(pre.textContent.trimEnd(), withView(view(0x10000000, outRow)), 'a 0x prefix is accepted');
  assert.equal(asked.calls, 4, 'one prompt per F2');
  assert.ok(m.cpu.bus.calls.every(([a, n]) => a === 0x80000000 && n === 4), 'only the word at pc is read through go: ' + JSON.stringify(m.cpu.bus.calls));
  assert.deepStrictEqual(m.runs, [1024]);
});

test('M5 with the real machine the view never reads a device: the UART window shows ?? and a queued key stays queued', async () => {
  const image = Uint8Array.from(PRINT_X.flatMap(([w]) => [w & 255, w >>> 8 & 255, w >>> 16 & 255, w >>> 24 & 255]));
  const { m: M, pre, firePending, handler } = await controlPage(realMachine, image, new Uint8Array(1536), ['10000000']);
  const keydown = handler('keydown');
  press(keydown, 'F8');
  firePending();
  keydown(keyEvent('a'));
  assert.deepStrictEqual(M.rx, [97], 'the key is queued while held');

  nav(keydown, 'F2');
  assert.equal(viewOf(pre), view(0x10000000, outRow));
  assert.deepStrictEqual(M.rx, [97], 'the UART receive queue was not read');
  assert.equal(M.steps, 1024);
});

test('M6 while the machine runs the five window keys are not cancelled, ask for nothing, draw nothing and leave the base alone', async () => {
  const { m, pre, asked, handler, disasmArgs } = await controlPage(fakeMachine());
  const keydown = handler('keydown');
  for (const name of ['PageDown', 'PageUp', 'Home', 'End', 'F2']) {
    const e = keyEvent(name);
    keydown(e);
    assert.equal(e.prevented, 0, `${name} was prevented by preventDefault`);
    assert.equal(e.defaultPrevented, false, `${name} was cancelled`);
    assert.equal(asked.calls, 0, `${name} called prompt`);
    assert.equal(pre.textContent, '', `${name} set the text`);
    assert.deepStrictEqual(m.rx, [], `${name} reached the guest`);
    assert.deepStrictEqual(m.runs, [1024], `${name} ran something`);
  }
  assert.deepStrictEqual([m.cpu.bus.calls.length, disasmArgs.length], [0, 0], 'no panel work while running');
  press(keydown, 'F8');
  assert.equal(pre.textContent.trimEnd(), D + S + TL0(m.steps), 'the base is still 0x80000000');
});

test('M7 F9 re-reads memory after its step and keeps the base the window was moved to', async () => {
  const { m, pre, handler } = await controlPage(fakeMachine((out, n, cpu) => { cpu.bus.ram[0x100] = 0x41; }));
  const keydown = handler('keydown');
  press(keydown, 'F8');
  nav(keydown, 'PageDown');
  assert.equal(viewOf(pre), view(0x80000100));
  press(keydown, 'F9');
  assert.deepStrictEqual(m.runs, [1024, 1]);
  assert.equal(viewOf(pre), view(0x80000100, zeroRow, rowOf(0x80000100, '41' + ' 00'.repeat(15), 'A' + '.'.repeat(15))));
});

test('M8 the map regions and the end of RAM come from the bus, not from constants', async () => {
  const ram = new Uint8Array(0x10000);
  ram.set([0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48], 0xfff8);
  const regions = [[0x80000000, 0x80010000], [0x20000000, 0x20000100], [0x21000000, 0x21010000], [0x21100000, 0x21101000]];
  const { m, pre, handler } = await controlPage(fakeMachine(undefined, { ram, regions }), undefined, undefined, ['8000fff8']);
  const keydown = handler('keydown');
  press(keydown, 'F8');
  nav(keydown, 'F2');
  assert.equal(pre.textContent.trimEnd(), D
    + '\n80000000 80010000 ram\n20000000 20000100 uart\n21000000 21010000 clint\n21100000 21101000 syscon\n80000000 80000003 image\n00000000 00000004 dtb'
    + view(0x8000fff8, outRow, rowOf(0x8000fff8, '41 42 43 44 45 46 47 48' + ' ??'.repeat(8), 'ABCDEFGH........')) + TL0(m.steps));
});

test('R7 browser shortcuts Ctrl+minus, Ctrl+equals and Ctrl+0 are neither sent to the guest nor cancelled, while a plain key is still prevented once and sent', async () => {
  const { m, handler } = await controlPage(fakeMachine());
  const keydown = handler('keydown');
  for (const k of ['-', '=', '0']) {
    const e = keyEvent(k, { ctrlKey: true });
    keydown(e);
    assert.deepStrictEqual(m.rx, [], `Ctrl+${k} reached the guest`);
    assert.equal(e.prevented, 0, `Ctrl+${k} was prevented by preventDefault`);
    assert.equal(e.defaultPrevented, false, `Ctrl+${k} was cancelled (preventDefault or a false return)`);
  }
  const a = keyEvent('a');
  keydown(a);
  assert.deepStrictEqual(m.rx, [97]);
  assert.equal(a.prevented, 1);
  assert.equal(a.defaultPrevented, true);
});

// The boot timeline (issue #42). The default fake counts 1024 steps per batch and the boot batch is batch 1, so after batch k
// m.steps is 1024 * k. says({ k: text }) prints text, with CRLF line ends as the guest does, in batch k.
const says = (script) => ({ onBatch: (out, k) => { if (k in script) say(out, script[k]); } });

test('T1 a stage is recorded at the batch that printed its marker, shown only while held, and kept over a resume', async () => {
  const { m, pre, ctx, firePending, handler } = await controlPage(fakeMachine(undefined, says({
    2: 'Linux version 6\r\n', 3: 'Run /init as init process\r\n', 4: 'login: ', 5: '~ # ',
  })));
  const keydown = handler('keydown');
  const globalsAfterBoot = Object.getOwnPropertyNames(ctx).sort();
  const text = 'Linux version 6\nRun /init as init process\nlogin: ';
  for (let i = 0; i < 3; i++) firePending();
  assert.equal(m.steps, 4096);
  assert.equal(pre.textContent, text, 'no timeline while running');

  press(keydown, 'F8');
  assert.equal(pre.textContent.trimEnd(), text + D + S + '\n2048 Linux version\n3072 init process\n4096 login:\n- # \n4096 now');

  press(keydown, 'F8');
  assert.equal(pre.textContent, text + '~ # ', 'no timeline after the resume');

  firePending();
  press(keydown, 'F8');
  assert.equal(pre.textContent.trimEnd(), text + '~ # ' + D + S + '\n2048 Linux version\n3072 init process\n4096 login:\n5120 # \n6144 now');
  assert.deepStrictEqual(Object.getOwnPropertyNames(ctx).sort(), globalsAfterBoot, 'recording stages and drawing the timeline leave no global behind');
});

test('T2 a marker split across two batches is found at the batch that completes it, and two stages in one batch share its count', async () => {
  const { pre, firePending, handler } = await controlPage(fakeMachine(undefined, says({
    2: 'Linux ver', 3: 'sion 6\r\nRun /init as init process\r\n', 4: 'z',
  })));
  for (let i = 0; i < 3; i++) firePending();
  press(handler('keydown'), 'F8');
  assert.equal(pre.textContent.trimEnd(), 'Linux version 6\nRun /init as init process\nz' + D + S
    + '\n3072 Linux version\n3072 init process\n- login:\n- # \n4096 now');
});

test('T3 stages are recorded in any order: login: and # printed before the kernel line keep their own batch', async () => {
  const { pre, firePending, handler } = await controlPage(fakeMachine(undefined, says({
    2: 'login: \r\n# \r\n', 3: 'Linux version 6\r\n',
  })));
  for (let i = 0; i < 2; i++) firePending();
  press(handler('keydown'), 'F8');
  assert.equal(pre.textContent.trimEnd(), 'login: \n# \nLinux version 6\n' + D + S
    + '\n3072 Linux version\n- init process\n2048 login:\n2048 # \n3072 now');
});

test('T4 a recorded count is fixed, and the now line is read again at every render', async () => {
  const { pre, firePending, handler } = await controlPage(fakeMachine(undefined, says({ 2: 'Linux version\r\n' })));
  const keydown = handler('keydown');
  const text = 'Linux version\n';
  const tl = (now) => `\n2048 Linux version\n- init process\n- login:\n- # \n${now} now`;
  firePending();

  press(keydown, 'F8');
  assert.equal(pre.textContent.trimEnd(), text + D + S + tl(2048));
  press(keydown, 'F9');
  assert.equal(pre.textContent.trimEnd(), text + D + S + tl(2049));
  press(keydown, 'F9');
  assert.equal(pre.textContent.trimEnd(), text + D + S + tl(2050));
  nav(keydown, 'PageDown');
  assert.equal(pre.textContent.trimEnd(), text + D + MAP_DEFAULT + view(0x80000100) + tl(2050));
});

test('T5 the held text never feeds the scan: its own label and the view ASCII holding the marker record nothing', async () => {
  const { m, pre, firePending, handler } = await controlPage(fakeMachine(undefined, { onBatch: (out, k) => { if (k >= 2) say(out, 'x'); } }));
  const keydown = handler('keydown');
  m.cpu.bus.ram.set(Buffer.from('Linux version'));
  const marked = view(0x80000000, zeroRow, rowOf(0x80000000, '4c 69 6e 75 78 20 76 65 72 73 69 6f 6e 00 00 00', 'Linux version...'));
  const held = (when, expectView) => {
    if (expectView) assert.equal(viewOf(pre), marked, `${when}: the view holds the marker as ASCII`);
    assert.equal(tlOf(pre), TL0(m.steps), when);
  };

  press(keydown, 'F8');
  held('F8', true);
  nav(keydown, 'PageDown');
  held('PageDown', false);
  nav(keydown, 'PageUp');
  held('PageUp', true);
  nav(keydown, 'Home');
  held('Home', true);
  press(keydown, 'F9');
  held('F9', true);

  press(keydown, 'F8');
  assert.equal(pre.textContent, 'x', 'resumed, the held text is gone');
  firePending();
  press(keydown, 'F8');
  assert.equal(m.steps, 3073);
  held('F8 after the resume batch printed over a held screen', true);
});

// A test simulates a trap by calling cpu.t(cause, pc) from a batch; the optional call does nothing when the page set no hook.
// A hook call inside batch k sees m.steps = 1024 * k. MTIP is the machine timer interrupt as the int32 mcause.
const MTIP = -2147483641;
const trap = (cpu, cause) => cpu.t?.(cause, 0x80000000);

test('T6 the shell prompt alone is recorded at the batch that printed it, and a later prompt does not move it', async () => {
  const { pre, firePending, handler } = await controlPage(fakeMachine(undefined, says({ 2: '# ', 3: '# ' })));
  for (let i = 0; i < 2; i++) firePending();
  press(handler('keydown'), 'F8');
  assert.equal(tlOf(pre), '\n- Linux version\n- init process\n- login:\n2048 # \n3072 now');
});

test('T7a a trap in the boot batch counts: the hook is installed before the first batch runs', async () => {
  const { pre, handler } = await controlPage(fakeMachine(undefined, { onBatch: (out, k, cpu) => { if (k === 1) trap(cpu, 8); } }));
  press(handler('keydown'), 'F8');
  assert.equal(tlOf(pre), '\n- Linux version\n1024 init process\n- login:\n- # \n1024 now');
});

test('T7b init is the first trap of cause 8 only, and a later cause 8 does not move it', async () => {
  const { pre, firePending, handler } = await controlPage(fakeMachine(undefined, {
    onBatch: (out, k, cpu) => {
      if (k === 2) { say(out, 'x'); trap(cpu, 11); trap(cpu, MTIP); }
      if (k === 3) trap(cpu, 8);
      if (k === 4) { trap(cpu, 8); say(out, '# '); }
    },
  }));
  for (let i = 0; i < 3; i++) firePending();
  press(handler('keydown'), 'F8');
  assert.equal(tlOf(pre), '\n- Linux version\n3072 init process\n- login:\n4096 # \n4096 now');
});

test('T8 once the kernel line is recorded a trap records nothing, and the text rule gives init its own batch', async () => {
  const { pre, firePending, handler } = await controlPage(fakeMachine(undefined, {
    onBatch: (out, k, cpu) => {
      if (k === 2) say(out, 'Linux version 6\r\n');
      if (k === 3) trap(cpu, 8);
      if (k === 4) say(out, 'Run /init as init process\r\n');
    },
  }));
  for (let i = 0; i < 3; i++) firePending();
  press(handler('keydown'), 'F8');
  assert.equal(tlOf(pre), '\n2048 Linux version\n4096 init process\n- login:\n- # \n4096 now');
});
