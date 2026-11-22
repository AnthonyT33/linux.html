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

test('P3 the inline script keeps one model across show calls, sets text only through textContent and scrolls to the end', async () => {
  const { term } = await import('../web/term.js');
  const script = html().match(/<script>([\s\S]*?)<\/script>/)[1];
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
