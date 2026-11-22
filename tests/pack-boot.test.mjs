// The packed page boots (issue #38): `node tools/pack.js` on the reference Image and DTB, then the script of the output
// run in node:vm with the real DecompressionStream and no boot spy, so the unpacker, the inlined modules (now sloppy
// classic-script code, minified with top-level mangling) and the template's glue run together to a root prompt.
//
// The clock is virtual: Date.now() advances 1 ms per call plus every delay the page sleeps, and setTimeout keeps one
// pending callback and fails on a second, as in loop-boot.test.mjs. Needs terser and build/ref/Image and
// build/dts/ref.dtb: fails in the container, skipped on a host, with a hint each time.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REF_DTB, REF_IMAGE, REPO, needsBuild, openPage, pack } from './pack-page.mjs';

const GUARD_CALLBACKS = 200000;

needsBuild('the packed page boots the reference image to a login prompt and a root shell through its own keydown handler', { timeout: 600000 }, async (t) => {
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

    const started = Date.now();
    await pump('login: ', 'the login prompt');
    t.diagnostic(`wall ${((Date.now() - started) / 1000).toFixed(1)} s to login`);

    const onkeydown = page.ctx.onkeydown;
    assert.equal(typeof onkeydown, 'function', 'the page set no onkeydown');
    let prevented = 0;
    for (const k of ['r', 'o', 'o', 't', 'Enter']) {
      onkeydown({ key: k, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, preventDefault: () => { prevented++; } });
    }
    await pump('# ', 'the shell prompt after root');
    assert.equal(prevented, 5);
  } finally {
    page.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
