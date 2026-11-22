// The terminal page web/template.html and the browser-safety of web/term.js (issue #36).
// Node has no DOM and no network, so P1, P2 and P4 scan the shipped source and P3 runs the
// inline script in node:vm against a stub <pre>.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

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
  // A browser's Window has on<type> only for some events: keydown yes, paste no (oncopy/oncut/onpaste live on Document and
  // HTMLElement), so assigning a bare global onpaste makes a plain variable that no event ever reaches.
  const windowHas = new Set(['keydown']);
  const handler = (type) => [windowHas.has(type) ? ctx['on' + type] : undefined, document['on' + type], listeners[type]].find((f) => typeof f === 'function');
  return { m, pre, calls, image, dtb, handler, ctx };
}

const keyEvent = (key, mods = {}) => {
  const e = { key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mods, prevented: 0 };
  e.preventDefault = () => { e.prevented++; };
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
