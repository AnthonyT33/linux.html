// Tests for web/loop.js (issue #37): loop(m, o, show, now, later, cancel), the yielding run
// loop, and key(e), which turns a KeyboardEvent into the bytes a serial terminal sends.
//
// Node drives the loop with fakes. The fake machine counts every run(n) and advances a fake
// clock by `step` ms per call; a per-test script plays what the guest does (push output, set
// cpu.w for WFI, set stopped, consume rx). The fake `later` keeps the one live callback and
// fails the test if the loop schedules a second one without running or cancelling the first.
// Batches are numbered from 1 by the entry points (go, send, pending), so a script can say
// "run 3 of batch 1".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function rig({ step = 1, r, rx = [], script = () => {} } = {}) {
  const w = { clock: 0, batch: 0, k: 0, h: false, hReads: 0, runs: [], ticks: [], delays: [], shows: [], cancelled: [], ids: 0, live: null };
  const o = [];
  const m = {
    rx, stopped: 0, cpu: {}, timer: { r, tick: (...a) => w.ticks.push(a) },
    run(...a) {
      if (w.runs.length >= 10000) throw new Error('more than 10000 runs');
      w.runs.push(a);
      w.k++;
      w.clock += step;
      script({ m, o, k: w.k, n: w.runs.length, batch: w.batch });
    },
    get h() { w.hReads++; return w.h; },
  };
  const show = (bytes) => w.shows.push({ bytes: Array.from(bytes), isArray: Array.isArray(bytes) });
  const later = (fn, ms) => {
    assert.ok(!w.live, 'later was called while an earlier callback is still pending');
    w.delays.push(ms);
    w.live = { id: ++w.ids, fn, ms };
    return w.ids;
  };
  const cancel = (id) => {
    w.cancelled.push(id);
    if (w.live && w.live.id === id) w.live = null;
  };
  const begin = () => { w.batch++; w.k = 0; };
  let sendFn;
  return {
    w, m, o,
    async go() {
      const { loop } = await import('../web/loop.js');
      begin();
      sendFn = loop(m, o, show, () => w.clock, later, cancel);
      return sendFn;
    },
    send(text) { begin(); return sendFn(text); },
    pending() {
      const p = w.live;
      assert.ok(p, 'no callback is pending');
      w.live = null;
      w.clock += p.ms > 0 ? p.ms : 0;
      begin();
      p.fn();
    },
  };
}

const notPositive = (ms) => !(ms > 0);

test('L1 a batch runs 1024-step sub-batches until the time slice is used up, then yields with no delay', async () => {
  const a = rig({ step: 1 });
  const send = await a.go();
  assert.ok(a.w.runs.length >= 10 && a.w.runs.length <= 26, 'runs at 1 ms: ' + a.w.runs.length);
  assert.ok(a.w.runs.every((args) => args.length === 1 && args[0] === 1024), 'every run(1024), no second argument');
  assert.equal(a.w.delays.length, 1);
  assert.ok(notPositive(a.w.delays[0]), 'busy delay ' + a.w.delays[0]);
  assert.equal(typeof send, 'function');
  const first = a.w.runs.length;
  a.pending();
  const second = a.w.runs.length - first;
  assert.ok(second >= 10 && second <= 26, 'second batch runs at 1 ms: ' + second);

  const b = rig({ step: 7 });
  await b.go();
  assert.ok(b.w.runs.length >= 2 && b.w.runs.length <= 5, 'runs at 7 ms: ' + b.w.runs.length);

  const c = rig({ step: 100 });
  await c.go();
  assert.equal(c.w.runs.length, 1, 'batch 1');
  c.pending();
  assert.equal(c.w.runs.length, 2, 'batch 2');
  c.pending();
  assert.equal(c.w.runs.length, 3, 'batch 3');
});

test('L2 a batch calls show once with all its bytes in order, never with none, and empties o', async () => {
  const r = rig({
    script: ({ o, k, batch }) => {
      if (batch === 1 && k === 1) o.push(104, 105);
      if (batch === 1 && k === 3) o.push(33);
      if (batch === 3 && k === 1) o.push(1);
    },
  });
  await r.go();
  assert.deepStrictEqual(r.w.shows, [{ bytes: [104, 105, 33], isArray: true }]);
  assert.deepStrictEqual(r.o, []);

  r.pending();
  assert.equal(r.w.shows.length, 1, 'a batch with no output does not call show');

  r.pending();
  assert.deepStrictEqual(r.w.shows[1], { bytes: [1], isArray: true });
  assert.equal(r.w.shows.length, 2);
  assert.deepStrictEqual(r.o, []);
});

test('L3 on WFI the loop skips the guest clock to the deadline and sleeps d/1000 ms, but never sleeps while input is waiting', async () => {
  const wfiAt3 = ({ m, k, batch }) => { if (batch === 1 && k === 3) m.cpu.w = 1; };

  const a = rig({ r: 5000, script: wfiAt3 });
  await a.go();
  assert.equal(a.w.runs.length, 3, 'a: WFI ends the batch');
  assert.deepStrictEqual(a.w.ticks, [[5000]]);
  assert.ok(a.w.delays[0] === 5, 'a: delay ' + a.w.delays[0]);
  a.pending();
  assert.ok(a.w.runs.length - 3 >= 10, 'a: the next batch ran ' + (a.w.runs.length - 3) + ' runs, so the old flag was cleared');
  assert.ok(notPositive(a.w.delays[1]), 'a: next delay ' + a.w.delays[1]);
  assert.equal(a.w.ticks.length, 1, 'a: the busy batch ticks nothing');

  for (const d of [0, -3, NaN, undefined]) {
    const b = rig({ r: d, script: wfiAt3 });
    await b.go();
    assert.equal(b.w.runs.length, 3, 'b r ' + d + ': runs');
    assert.deepStrictEqual(b.w.ticks, [], 'b r ' + d + ': no tick');
    assert.ok(notPositive(b.w.delays[0]), 'b r ' + d + ': delay ' + b.w.delays[0]);
  }

  const c = rig({ r: 5000, rx: [65], script: wfiAt3 });
  await c.go();
  assert.deepStrictEqual(c.w.ticks, [[5000]], 'c: tick');
  assert.ok(notPositive(c.w.delays[0]), 'c: delay ' + c.w.delays[0]);

  const d = rig({
    r: 5000,
    script: ({ m, k }) => { if (k === 1) m.cpu.w = 1; m.rx.splice(0); },
  });
  const sendD = await d.go();
  assert.equal(typeof sendD, 'function');
  d.send('a');
  d.pending();
  assert.deepStrictEqual(d.w.delays, [5, 0, 5], 'd: delays');
  assert.deepStrictEqual(d.w.ticks, [[5000], [5000], [5000]], 'd: ticks');

  const e = rig({
    r: 5000,
    script: ({ m, k, batch }) => { if (k === 1) m.cpu.w = 1; if (batch >= 3) m.rx.splice(0); },
  });
  await e.go();
  e.send('a');
  e.pending();
  e.pending();
  assert.deepStrictEqual(e.w.delays.slice(1), [0, 0, 5], 'e: delays after loop()');
  assert.deepStrictEqual(e.w.ticks, [[5000], [5000], [5000], [5000]], 'e: ticks');
});

test('L4 send appends the text to rx with CRLF and LF as CR, cancels the pending callback and runs a batch before returning', async () => {
  const r = rig({ rx: [1] });
  await r.go();
  const first = r.w.live.id;
  const runs = r.w.runs.length;
  r.send('ab');
  assert.deepStrictEqual(r.m.rx, [1, 97, 98]);
  assert.ok(r.w.runs.length > runs, 'a batch ran inside send');
  assert.ok(r.w.cancelled.includes(first), 'the pending callback was cancelled');
  assert.ok(r.w.live, 'the batch scheduled again');

  r.send('a\r\nb\nc\rd');
  assert.deepStrictEqual(r.m.rx.slice(3), [97, 13, 98, 13, 99, 13, 100]);

  const before = [...r.m.rx], runs2 = r.w.runs.length;
  r.send('');
  assert.deepStrictEqual(r.m.rx, before);
  assert.ok(r.w.runs.length > runs2, 'send("") runs a batch');
});

test('L5 m.h is read once per batch, and a true h makes the batch do nothing until it is cleared and send("") resumes', async () => {
  const r = rig();
  await r.go();
  assert.equal(r.w.hReads, 1, 'one busy batch reads h once');

  r.w.h = true;
  r.o.push(9);
  const runs = r.w.runs.length, delays = r.w.delays.length;
  r.pending();
  assert.equal(r.w.hReads, 2);
  assert.equal(r.w.runs.length, runs, 'no run while held');
  assert.deepStrictEqual(r.w.shows, [], 'no show while held');
  assert.equal(r.w.delays.length, delays, 'no later while held');

  r.w.h = false;
  r.send('');
  assert.equal(r.w.hReads, 3);
  assert.ok(r.w.runs.length > runs, 'resumed');
  assert.equal(r.w.delays.length, delays + 1, 'scheduled again');
  assert.deepStrictEqual(r.w.shows, [{ bytes: [9], isArray: true }]);
});

test('L6 after poweroff or restart the batch stops at that sub-batch, shows its output and schedules nothing, even after send', async () => {
  for (const stopped of [0x5555, 0x7777]) {
    const r = rig({
      script: ({ m, o, n }) => {
        if (n === 1) o.push(7);
        if (n === 2) m.stopped = stopped;
      },
    });
    await r.go();
    assert.equal(r.w.runs.length, 2, 'runs for ' + stopped);
    assert.deepStrictEqual(r.w.shows, [{ bytes: [7], isArray: true }]);
    assert.equal(r.w.delays.length, 0, 'no later for ' + stopped);

    r.send('x');
    assert.equal(r.m.rx.at(-1), 120);
    assert.equal(r.w.delays.length, 0, 'still no later after send for ' + stopped);
  }
});

test('L7 loop.js is free of imports and of DOM and Node names, and has an export', () => {
  const code = readFileSync(new URL('../web/loop.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const name of ['import', 'require', 'process', 'Buffer', 'document', 'window', 'globalThis', 'self', 'navigator']) {
    assert.ok(!new RegExp('\\b' + name + '\\b').test(code), name);
  }
  assert.ok(/\bexport\b/.test(code));
});

const ev = (key, mods = {}) => ({ key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mods });

test('K1 key maps text, Ctrl letters, Enter, Backspace, Tab, Escape and the arrows to the bytes a serial terminal sends', async () => {
  const { key } = await import('../web/loop.js');
  const rows = [
    [ev('a'), 'a'],
    [ev('A', { shiftKey: true }), 'A'],
    [ev(' '), ' '],
    [ev('~', { shiftKey: true }), '~'],
    [ev('@', { ctrlKey: true, altKey: true }), '@'],
    [ev('{', { ctrlKey: true, altKey: true }), '{'],
    [ev('Enter'), '\r'],
    [ev('Backspace'), '\x7f'],
    [ev('Tab'), '\t'],
    [ev('Escape'), '\x1b'],
    [ev('ArrowUp'), '\x1b[A'],
    [ev('ArrowDown'), '\x1b[B'],
    [ev('ArrowRight'), '\x1b[C'],
    [ev('ArrowLeft'), '\x1b[D'],
    [ev('c', { ctrlKey: true }), '\x03'],
    [ev('C', { ctrlKey: true, shiftKey: true }), '\x03'],
    [ev('a', { ctrlKey: true }), '\x01'],
    [ev('d', { ctrlKey: true }), '\x04'],
    [ev('l', { ctrlKey: true }), '\x0c'],
    [ev('z', { ctrlKey: true }), '\x1a'],
  ];
  for (const [e, bytes] of rows) assert.strictEqual(key(e), bytes, JSON.stringify(e));
});

test('K2 key returns a falsy value for modifier, function and navigation keys, Ctrl+V and every Meta combination', async () => {
  const { key } = await import('../web/loop.js');
  const rows = [
    ...['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'F5', 'F12', 'Home', 'Delete', 'PageUp', 'Dead', 'Unidentified', 'Process'].map((k) => ev(k)),
    ev('v', { ctrlKey: true }),
    ev('V', { ctrlKey: true, shiftKey: true }),
    ev('v', { metaKey: true }),
    ev('c', { metaKey: true }),
    ev('a', { metaKey: true }),
    ev('ArrowLeft', { metaKey: true }),
    ev('Backspace', { metaKey: true }),
  ];
  for (const e of rows) assert.ok(!key(e), JSON.stringify(e) + ' gave ' + JSON.stringify(key(e)));
});

test('K3 Ctrl with a 1-character key below @ is left to the browser, Ctrl with a key from @ up maps to its code & 31, and AltGr types its character', async () => {
  const { key } = await import('../web/loop.js');
  for (const k of ['-', '0', '+', '=', ' ', '?', '>']) {
    const e = ev(k, { ctrlKey: true });
    assert.ok(!key(e), JSON.stringify(e) + ' gave ' + JSON.stringify(key(e)));
  }
  const rows = [
    [ev('[', { ctrlKey: true }), '\x1b'],
    [ev('_', { ctrlKey: true }), '\x1f'],
    [ev('@', { ctrlKey: true }), '\x00'],
    [ev('c', { ctrlKey: true }), '\x03'],
    [ev('#', { ctrlKey: true, altKey: true }), '#'],
    [ev('-', { ctrlKey: true, altKey: true }), '-'],
  ];
  for (const [e, bytes] of rows) assert.strictEqual(key(e), bytes, JSON.stringify(e));
});
