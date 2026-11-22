// The terminal page web/template.html and the browser-safety of web/term.js (issue #36).
// Node has no DOM and no network, so P1, P2 and P4 scan the shipped source and P3 runs the
// inline script in node:vm against a stub <pre>.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { machine as realMachine } from '../emulator/machine.js';
import { disasm } from '../emulator/disasm.js';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const html = () => read('../web/template.html');

const FORBIDDEN = ['src', 'href', 'url(', '@import', 'import', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon', 'http:', 'https:', '<link', '<iframe', '<img', '<object', '<embed'];
const externals = text => FORBIDDEN.filter(f => text.toLowerCase().includes(f.toLowerCase()));

test('P1 the page names no external resource, and the checker flags each kind', () => {
  assert.deepStrictEqual(externals(html()), []);
  for (const bad of ['<script src=a.js>', '<link href=x.css>', 'body{background:url(x.png)}', '@import "x.css"', 'import("./term.js")', 'fetch("x")', '<img src=x>', 'new XMLHttpRequest', '<a href="https://x">']) {
    assert.notDeepStrictEqual(externals(bad), [], bad);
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

// A <pre> that clamps scrollTop to the current scrollHeight, as a browser does, and refuses any markup route.
function stubPage() {
  const pre = {
    textContent: '',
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
    rx: [], stopped: 0, cpu: {}, timer: { r: undefined, tick() {} }, h: false,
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

// The run controls (issue #39). The clock advances 100 ms per call, so every batch is exactly one run(1024), and the
// timers record their callbacks so a test fires the pending one by hand. makeMachine(image, dtb, out) builds the fake or real machine.
async function controlPage(makeMachine, image = new Uint8Array(3), dtb = new Uint8Array(4)) {
  const { term } = await import('../web/term.js');
  const { loop, key } = await import('../web/loop.js');
  const script = html().match(/<script>([\s\S]*?)<\/script>/)[1];
  const { pre, document } = stubPage();
  const timers = [], listeners = {};
  let t = 0, m;
  const Date = { now: () => (t += 100) };
  const setTimeout = (fn, ms) => timers.push({ fn, ms, cancelled: false, ran: false }) - 1;
  const clearTimeout = (id) => { if (timers[id]) timers[id].cancelled = true; };
  const addEventListener = (type, fn) => { listeners[type] = fn; };
  document.addEventListener = addEventListener;
  const machine = (i, d, o) => (m = makeMachine(i, d, o));
  const ctx = vm.createContext({ term, loop, key, Date, document, setTimeout, clearTimeout, machine, addEventListener });
  vm.runInContext(script, ctx);
  vm.runInContext('boot', ctx)(image, dtb);
  const pending = () => timers.filter((x) => !x.cancelled && !x.ran);
  const firePending = () => { const x = pending().at(-1); x.ran = true; x.fn(); };
  return { m, pre, ctx, timers, pending, firePending, handler: handlerOf(ctx, document, listeners) };
}

// No own `h`, as the real machine. run(1) calls onStep(out, how many single steps so far), which a test uses to print.
function fakeMachine(onStep = () => {}) {
  const runs = [];
  return (i, d, out) => ({
    rx: [], stopped: 0, cpu: {}, timer: { r: undefined, tick() {} }, runs,
    run(n) { runs.push(n); if (n === 1) onStep(out, runs.filter((r) => r === 1).length); },
  });
}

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
  assert.equal(pre.textContent, '');

  const timersBefore = timers.length;
  firePending();
  assert.deepStrictEqual(m.runs, [1024], 'the held batch ran nothing');
  assert.equal(timers.length, timersBefore, 'the held batch scheduled nothing');
  assert.equal(pre.textContent, '');

  keydown(f8());
  assert.ok(!m.h, 'resumed: m.h is falsy');
  assert.deepStrictEqual(m.runs, [1024, 1024], 'a batch ran before the handler returned');
  assert.equal(timers.length, timersBefore + 1, 'and scheduled the next one');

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
  assert.equal(pre.textContent, 'x');
  assert.ok(m.h, 'still held');
  assert.equal(timers.length, timersBefore, 'no setTimeout');

  keydown(f9());
  assert.deepStrictEqual(m.runs, [1024, 1, 1]);
  assert.equal(pre.textContent, 'x');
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

test('R5 F8 and F9 send nothing to the guest and leave no page globals behind', async () => {
  const { m, ctx, handler } = await controlPage(fakeMachine());
  const keydown = handler('keydown');
  const names = () => Object.getOwnPropertyNames(ctx).sort();
  const afterBoot = names();
  for (const k of ['F8', 'F9', 'F8', 'F9', 'F9', 'F8']) {
    keydown(keyEvent(k));
    assert.deepStrictEqual(m.rx, [], k);
  }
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

test('R6 with the real machine one F9 is one instruction, its output is shown at once, and resume continues from there', async () => {
  const image = Uint8Array.from(PRINT_X.flatMap(([w]) => [w & 255, w >>> 8 & 255, w >>> 16 & 255, w >>> 24 & 255]));
  const { m: M, pre, firePending, handler } = await controlPage(realMachine, image, new Uint8Array(1536));
  const keydown = handler('keydown');
  assert.equal(M.steps, 1024);
  assert.equal(pre.textContent, 'x'.repeat(511));

  keydown(f8());
  firePending();
  assert.equal(M.steps, 1024);

  const seen = [];
  for (let i = 0; i < 4; i++) {
    keydown(f9());
    seen.push([M.steps, pre.textContent.length, M.cpu.pc]);
  }
  assert.deepStrictEqual(seen, [
    [1025, 512, 0x8000000c],
    [1026, 512, 0x80000008],
    [1027, 513, 0x8000000c],
    [1028, 513, 0x80000008],
  ]);

  keydown(f8());
  assert.equal(M.steps, 2052);
  assert.equal(pre.textContent.length, 1025);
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
