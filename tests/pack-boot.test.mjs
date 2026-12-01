// The packed page boots (issue #38): `node tools/pack.js` on the reference Image and DTB, then the script of the output
// run in node:vm with no boot spy and no Blob, Response or DecompressionStream (the page unpacks with its own context-mixing
// decoder, spec 0058, in slices of one timer callback each, spec 0064, so that the message in the <pre> can paint), so the unpacker, the inlined modules
// (sloppy classic-script code, minified with top-level mangling) and the template's glue run together to a root prompt. The
// stub <pre> starts with the file's static text, and once the login prompt shows, that text must be gone.
//
// The clock is virtual: Date.now() advances 1 ms per call plus every delay the page sleeps, and setTimeout keeps one
// pending callback and fails on a second, as in loop-boot.test.mjs. Needs terser and build/ref/Image and
// build/dts/ref.dtb: fails in the container, skipped on a host, with a hint each time.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { disasm } from '../emulator/disasm.js';
import { REF_DTB, REF_IMAGE, REPO, needsBuild, openPage, pack, staticText } from './pack-page.mjs';

const GUARD_CALLBACKS = 200000;

needsBuild('the packed page boots the reference image to a login prompt and a root shell through its own keydown handler, shows a real panel, memory map and hex view on F8 and F9, moves the window with Home and End and resumes on F8', { timeout: 600000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-boot-'));
  const out = join(dir, 'linux.html');
  const r = pack(REPO, REF_IMAGE, REF_DTB, out);
  assert.equal(r.status, 0, `pack failed (${r.status}): ${r.stderr}`);
  const page = openPage(out);
  try {
    assert.equal(page.loadError, null, `loading the script threw: ${page.loadError?.stack}`);
    const tail = () => `last 300 characters of the page: ${JSON.stringify(page.pre.textContent.slice(-300))}`;

    // Runs the page's callbacks until the text ends with `end`.
    const pump = async (end, what) => {
      await page.wait(() => page.live !== null || page.pre.textContent.endsWith(end), `the page scheduled something for ${what}`);
      for (let n = 0; !page.pre.textContent.endsWith(end); n++) {
        assert.ok(n < GUARD_CALLBACKS, `${GUARD_CALLBACKS} callbacks ran before ${what}; ${tail()}`);
        assert.ok(page.live, `the page left nothing scheduled before ${what}; ${tail()}`);
        page.fire();
      }
    };

    const message = staticText(readFileSync(out));
    assert.ok(message.length > 0, 'the page has no static message');
    assert.equal(page.pre.textContent, message, 'the stub pre does not start with the static message');
    const started = Date.now();
    await pump('login: ', 'the login prompt');
    assert.ok(!page.pre.textContent.includes(message), `the message ${JSON.stringify(message)} is still on the page at the login prompt; ${tail()}`);
    t.diagnostic(`wall ${((Date.now() - started) / 1000).toFixed(1)} s to login`);

    const onkeydown = page.ctx.onkeydown;
    assert.equal(typeof onkeydown, 'function', 'the page set no onkeydown');
    let prevented = 0;
    for (const k of ['r', 'o', 'o', 't', 'Enter']) {
      onkeydown({ key: k, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, preventDefault: () => { prevented++; } });
    }
    await pump('# ', 'the shell prompt after root');
    assert.equal(prevented, 5);

    // The held text is what follows the shell prompt: a newline, then 34 lines. Lines 1 to 7 are the CPU panel (the instruction line,
    // four register rows, the CSR row, priv), 8 to 13 the RAM map, 14 to 29 the hex view at `base` and 30 to 34 the boot timeline
    // (four stages, each with the step count at which the console first showed its marker, then the step count now). The prompt is
    // taken from the text before F8, because the view's ASCII column may itself hold "# ".
    const STAGES = ['Linux version', 'init process', 'login:', '# '];
    const h8 = (v) => (v >>> 0).toString(16).padStart(8, '0');
    const imageLength = readFileSync(REF_IMAGE).length, dtbLength = readFileSync(REF_DTB).length;
    const press = (name) => {
      let prevented = 0;
      const r = onkeydown({ key: name, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, preventDefault() { prevented++; } });
      return { r, prevented };
    };
    const key = (name) => {
      const { r } = press(name);
      assert.notStrictEqual(r, false, `${name}: the handler returned false, which cancels the event`);
    };
    const nav = (name) => {
      const { r, prevented } = press(name);
      assert.ok(r === false || prevented > 0, `${name}: the window key was not cancelled`);
    };
    const prompted = page.pre.textContent;
    assert.ok(prompted.endsWith('# '), `the shell prompt; ${tail()}`);
    const checkPanel = (when, base) => {
      const text = page.pre.textContent;
      assert.ok(text.startsWith(prompted) && text.slice(prompted.length).startsWith('\n'), `${when}: no panel after the prompt; ${tail()}`);
      const lines = text.slice(prompted.length + 1).replace(/\s+$/, '').split('\n');
      assert.equal(lines.length, 34,`${when}: ${lines.length} lines; ${tail()}`);
      const m = /^([0-9a-f]{8}) ([0-9a-f]{8}) (.+)$/.exec(lines[0]);
      assert.ok(m, `${when}: the instruction line is ${JSON.stringify(lines[0])}`);
      assert.equal(m[3], disasm(parseInt(m[2], 16), parseInt(m[1], 16)), `${when}: the text for word ${m[2]} at ${m[1]}`);
      for (const l of lines.slice(1, 6)) assert.match(l, /^([0-9a-f]{8} ){7}[0-9a-f]{8}$/, `${when}: ${JSON.stringify(l)}`);
      assert.match(lines[6], /^0000000[03]$/, `${when}: priv line ${JSON.stringify(lines[6])}`);
      assert.deepStrictEqual(lines.slice(7, 11), ['80000000 84000000 ram', '10000000 10000100 uart', '11000000 11010000 clint', '11100000 11101000 syscon'], `${when}: the bus regions`);
      assert.equal(lines[11], `80000000 ${h8(0x80000000 + imageLength)} image`, `${when}: the image line`);
      assert.equal(lines[12], `${h8(0x84000000 - 192 - dtbLength)} ${h8(0x84000000 - 192)} dtb`, `${when}: the dtb line`);
      lines.slice(13, 29).forEach((l, k) => {
        assert.match(l, /^[0-9a-f]{8}( ([0-9a-f]{2}|\?\?)){16} [\x20-\x7e]{16}$/, `${when}: view row ${k} is ${JSON.stringify(l)}`);
        assert.equal(l.slice(0, 8), h8(base + 16 * k), `${when}: view row ${k} address`);
      });
      const counts = lines.slice(29, 33).map((l, k) => {
        const stage = /^([1-9][0-9]*) (Linux version|init process|login:|# )$/.exec(l);
        assert.ok(stage, `${when}: timeline line ${k + 1} is ${JSON.stringify(l)}`);
        assert.equal(stage[2], STAGES[k], `${when}: timeline line ${k + 1} label`);
        return Number(stage[1]);
      });
      counts.forEach((c, k) => assert.ok(k === 0 || c > counts[k - 1], `${when}: the stage counts ${counts} do not increase`));
      const now = /^([0-9]+) now$/.exec(lines[33]);
      assert.ok(now, `${when}: the now line is ${JSON.stringify(lines[33])}`);
      assert.ok(Number(now[1]) >= counts[3], `${when}: now ${now[1]} is before the shell stage ${counts[3]}`);
      return lines;
    };

    key('F8');
    if (page.live) page.fire();
    const held = checkPanel('after F8', 0x80000000);
    const [pc, word] = held[0].split(' ');
    nav('Home');
    const home = checkPanel('after Home', parseInt(pc, 16));
    assert.equal(home[13].slice(0, 8), pc, 'Home: the view starts at pc');
    assert.equal(home[13].split(' ').slice(1, 5).reverse().join(''), word, 'Home: the first four bytes are the word at pc, little-endian');
    const sp = held[1].split(' ')[2];
    nav('End');
    const end = checkPanel('after End', parseInt(sp, 16));
    assert.equal(end[13].slice(0, 8), sp, 'End: the view starts at x2');
    key('F9');
    const stepped = checkPanel('after F9', parseInt(sp, 16));
    assert.deepStrictEqual(stepped.slice(29, 33), end.slice(29, 33), 'F9 leaves the four stage lines alone');
    assert.equal(stepped[33], `${Number(end[33].split(' ')[0]) + 1} now`, 'one F9 is one step on the now line');
    key('F8');
    assert.ok(page.pre.textContent.endsWith('# '), `the panel is still there after the resume; ${tail()}`);
    for (const k of ['e', 'c', 'h', 'o', ' ', 'o', 'k', 'Enter']) key(k);
    await pump('ok\n~ # ', 'the output of echo ok after the resume');
  } finally {
    page.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
